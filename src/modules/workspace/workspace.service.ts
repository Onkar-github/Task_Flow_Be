import { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../config/database.js";
import { AppError } from "../../utils/app-error.js";
import { createActivity } from "../activity/activity.service.js";
import { createNotification } from "../notification/notification.service.js";
import { removeUserFromWorkspaceRooms } from "../realtime/realtime.service.js";
import type {
  AddWorkspaceMemberInput,
  CreateWorkspaceInput,
  TransferWorkspaceOwnershipInput,
  UpdateWorkspaceInput,
  UpdateWorkspaceMemberRoleInput,
} from "./workspace.validation.js";
import {
  lockWorkspace,
  requireWorkspaceRole,
  type WorkspaceRole,
} from "./workspace.authorization.js";

const generateSlugBase = (name: string): string => {
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
};

const isUniqueConstraintError = (error: unknown): boolean =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

const ALL_WORKSPACE_ROLES: readonly WorkspaceRole[] = [
  "OWNER",
  "ADMIN",
  "MEMBER",
  "VIEWER",
];

const MEMBER_SELECT = {
  id: true,
  role: true,
  joinedAt: true,
  user: {
    select: {
      id: true,
      name: true,
      email: true,
    },
  },
} satisfies Prisma.WorkspaceMemberSelect;

export const createWorkspace = async (
  input: CreateWorkspaceInput,
  userId: string,
) => {
  const slugBase = generateSlugBase(input.name);

  if (!slugBase) {
    throw new AppError(
      "Workspace name must contain at least one English letter or number",
      400,
    );
  }

  // The unique index remains the final concurrency guard for slug creation.
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      return await prisma.$transaction(async (tx) => {
        let slug = slugBase;
        let suffix = 2;

        while (await tx.workspace.findUnique({
          where: { slug },
          select: { id: true },
        })) {
          slug = `${slugBase}-${suffix}`;
          suffix++;
        }

        const workspace = await tx.workspace.create({
          data: {
            name: input.name,
            slug,
            members: {
              create: { userId, role: "OWNER" },
            },
          },
          select: {
            id: true,
            name: true,
            slug: true,
            createdAt: true,
            members: {
              where: { userId },
              select: { role: true, joinedAt: true },
            },
          },
        });

        return {
          id: workspace.id,
          name: workspace.name,
          slug: workspace.slug,
          createdAt: workspace.createdAt,
          role: workspace.members[0]?.role,
          joinedAt: workspace.members[0]?.joinedAt,
        };
      });
    } catch (error) {
      if (isUniqueConstraintError(error) && attempt < 4) continue;
      if (isUniqueConstraintError(error)) {
        throw new AppError(
          "Unable to generate a unique workspace slug. Please try again.",
          409,
        );
      }
      throw error;
    }
  }

  throw new AppError("Unable to create workspace", 500);
};

export const getUserWorkspaces = async (userId: string) => {
  const workspaces = await prisma.workspace.findMany({
    where: { members: { some: { userId } } },
    select: {
      id: true,
      name: true,
      slug: true,
      createdAt: true,
      updatedAt: true,
      members: {
        where: { userId },
        select: { role: true, joinedAt: true },
      },
    },
    orderBy: { createdAt: "desc" },
  });

  return workspaces.map((workspace) => ({
    id: workspace.id,
    name: workspace.name,
    slug: workspace.slug,
    createdAt: workspace.createdAt,
    updatedAt: workspace.updatedAt,
    role: workspace.members[0]?.role,
    joinedAt: workspace.members[0]?.joinedAt,
  }));
};

export const getWorkspaceById = async (
  workspaceId: string,
  userId: string,
) => {
  const workspace = await prisma.workspace.findFirst({
    where: {
      id: workspaceId,
      members: { some: { userId } },
    },
    select: {
      id: true,
      name: true,
      slug: true,
      createdAt: true,
      updatedAt: true,
      members: {
        where: { userId },
        select: { role: true, joinedAt: true },
      },
    },
  });

  if (!workspace) throw new AppError("Workspace not found", 404);

  return {
    id: workspace.id,
    name: workspace.name,
    slug: workspace.slug,
    createdAt: workspace.createdAt,
    updatedAt: workspace.updatedAt,
    role: workspace.members[0]?.role,
    joinedAt: workspace.members[0]?.joinedAt,
  };
};

export const updateWorkspace = async (
  workspaceId: string,
  userId: string,
  input: UpdateWorkspaceInput,
) => {
  return prisma.$transaction(async (tx) => {
    await lockWorkspace(tx, workspaceId);
    const membership = await requireWorkspaceRole(
      tx, userId, workspaceId, ["OWNER", "ADMIN"],
    );

    const current = await tx.workspace.findUniqueOrThrow({
      where: { id: workspaceId },
      select: { name: true },
    });

    const workspace = await tx.workspace.update({
      where: { id: workspaceId },
      data: { name: input.name },
      select: {
        id: true,
        name: true,
        slug: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    if (current.name !== input.name) {
      await createActivity(tx, {
        workspaceId,
        actorId: userId,
        action: "WORKSPACE_UPDATED",
        entityType: "WORKSPACE",
        entityId: workspaceId,
        metadata: { oldName: current.name, newName: input.name },
      });
    }

    return { ...workspace, role: membership.role };
  });
};

export const getWorkspaceMembers = async (
  workspaceId: string,
  userId: string,
) => {
  return prisma.$transaction(async (tx) => {
    await requireWorkspaceRole(tx, userId, workspaceId, ALL_WORKSPACE_ROLES);
    const members = await tx.workspaceMember.findMany({
      where: { workspaceId },
      select: MEMBER_SELECT,
      orderBy: { joinedAt: "asc" },
    });
    return { members, count: members.length };
  });
};

export const addWorkspaceMember = async (
  workspaceId: string,
  userId: string,
  input: AddWorkspaceMemberInput,
) => {
  try {
    return await prisma.$transaction(async (tx) => {
      await lockWorkspace(tx, workspaceId);
      const requester = await requireWorkspaceRole(
        tx, userId, workspaceId, ["OWNER", "ADMIN"],
      );

      if (requester.role === "ADMIN" && input.role === "ADMIN") {
        throw new AppError("Only the workspace Owner can assign the Admin role", 403);
      }

      const user = await tx.user.findUnique({
        where: { email: input.email },
        select: { id: true, name: true, email: true },
      });
      if (!user) {
        throw new AppError("No registered user found with this email", 404);
      }

      const existing = await tx.workspaceMember.findUnique({
        where: { userId_workspaceId: { userId: user.id, workspaceId } },
        select: { id: true },
      });
      if (existing) {
        throw new AppError("User is already a member of this workspace", 409);
      }

      const member = await tx.workspaceMember.create({
        data: { userId: user.id, workspaceId, role: input.role },
        select: MEMBER_SELECT,
      });

      await createActivity(tx, {
        workspaceId,
        actorId: userId,
        action: "MEMBER_ADDED",
        entityType: "MEMBER",
        entityId: member.id,
        metadata: {
          memberUserId: user.id,
          memberEmail: user.email,
          memberName: user.name,
          role: member.role,
        },
      });

      return member;
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new AppError("User is already a member of this workspace", 409);
    }
    throw error;
  }
};

export const updateWorkspaceMemberRole = async (
  workspaceId: string,
  requesterId: string,
  memberId: string,
  input: UpdateWorkspaceMemberRoleInput,
) => {
  return prisma.$transaction(async (tx) => {
    await lockWorkspace(tx, workspaceId);
    const requester = await requireWorkspaceRole(
      tx, requesterId, workspaceId, ["OWNER", "ADMIN"],
    );

    const target = await tx.workspaceMember.findFirst({
      where: { id: memberId, workspaceId },
      select: { id: true, userId: true, role: true, user: { select: { name: true, email: true } } },
    });
    if (!target) throw new AppError("Workspace member not found", 404);
    if (target.userId === requesterId) {
      throw new AppError("You cannot change your own workspace role", 403);
    }
    if (target.role === "OWNER") {
      throw new AppError("The Owner role cannot be changed through this operation", 403);
    }
    if (requester.role === "ADMIN" && target.role === "ADMIN") {
      throw new AppError("Admins cannot manage other Admins", 403);
    }
    if (requester.role === "ADMIN" && input.role === "ADMIN") {
      throw new AppError("Only the workspace Owner can assign the Admin role", 403);
    }

    if (target.role === input.role) {
      return tx.workspaceMember.findUniqueOrThrow({
        where: { id: memberId },
        select: MEMBER_SELECT,
      });
    }

    const updated = await tx.workspaceMember.update({
      where: { id: memberId },
      data: { role: input.role },
      select: MEMBER_SELECT,
    });

    const activity = await createActivity(tx, {
      workspaceId,
      actorId: requesterId,
      action: "MEMBER_ROLE_CHANGED",
      entityType: "MEMBER",
      entityId: target.id,
      metadata: {
        memberUserId: target.userId,
        memberEmail: target.user.email,
        memberName: target.user.name,
        oldRole: target.role,
        newRole: input.role,
      },
    });

    if (target.userId !== requesterId) {
      await createNotification(tx, {
        workspaceId,
        recipientId: target.userId,
        actorId: requesterId,
        activityLogId: activity.id,
        type: "ROLE_CHANGED",
        title: "Workspace role updated",
        message: `Your role in this workspace changed from ${target.role} to ${input.role}.`,
        entityType: "MEMBER",
        entityId: target.id,
      });
    }

    return updated;
  });
};

export const removeWorkspaceMember = async (
  workspaceId: string,
  requesterId: string,
  memberId: string,
) => {
  const result = await prisma.$transaction(async (tx) => {
    await lockWorkspace(tx, workspaceId);
    const requester = await requireWorkspaceRole(
      tx, requesterId, workspaceId, ["OWNER", "ADMIN"],
    );

    const target = await tx.workspaceMember.findFirst({
      where: { id: memberId, workspaceId },
      select: {
        id: true,
        userId: true,
        role: true,
        user: { select: { id: true, name: true, email: true } },
      },
    });
    if (!target) throw new AppError("Workspace member not found", 404);
    if (target.userId === requesterId) {
      throw new AppError("You cannot remove yourself from the workspace", 403);
    }
    if (target.role === "OWNER") {
      throw new AppError("The workspace Owner cannot be removed", 403);
    }
    if (requester.role === "ADMIN" && target.role === "ADMIN") {
      throw new AppError("Admins cannot remove other Admins", 403);
    }

    await createActivity(tx, {
      workspaceId,
      actorId: requesterId,
      action: "MEMBER_REMOVED",
      entityType: "MEMBER",
      entityId: target.id,
      metadata: {
        memberUserId: target.userId,
        memberEmail: target.user.email,
        memberName: target.user.name,
        role: target.role,
      },
    });

    await tx.workspaceMember.delete({ where: { id: target.id } });
    return { removedMember: target };
  });

  // Revoke all existing real-time subscriptions only after membership removal
  // has committed. If the transaction rolls back, sockets remain untouched.
  await removeUserFromWorkspaceRooms(result.removedMember.userId, workspaceId);

  return result;
};


export const transferWorkspaceOwnership = async (
  workspaceId: string,
  requesterId: string,
  input: TransferWorkspaceOwnershipInput,
) => {
  return prisma.$transaction(async (tx) => {
    await lockWorkspace(tx, workspaceId);
    await requireWorkspaceRole(tx, requesterId, workspaceId, ["OWNER"]);

    const currentOwner = await tx.workspaceMember.findUniqueOrThrow({
      where: { userId_workspaceId: { userId: requesterId, workspaceId } },
      select: { id: true, role: true, user: { select: { name: true, email: true } } },
    });
    const nextOwner = await tx.workspaceMember.findFirst({
      where: { id: input.memberId, workspaceId },
      select: { id: true, userId: true, role: true, user: { select: { name: true, email: true } } },
    });

    if (!nextOwner) throw new AppError("Workspace member not found", 404);
    if (nextOwner.userId === requesterId) {
      throw new AppError("You are already the workspace Owner", 409);
    }

    const workspace = await tx.workspace.findUniqueOrThrow({
      where: { id: workspaceId },
      select: { name: true },
    });

    const previousOwner = await tx.workspaceMember.update({
      where: { id: currentOwner.id },
      data: { role: "ADMIN" },
      select: MEMBER_SELECT,
    });
    const newOwner = await tx.workspaceMember.update({
      where: { id: nextOwner.id },
      data: { role: "OWNER" },
      select: MEMBER_SELECT,
    });

    await createActivity(tx, {
      workspaceId,
      actorId: requesterId,
      action: "MEMBER_ROLE_CHANGED",
      entityType: "MEMBER",
      entityId: previousOwner.id,
      metadata: {
        memberUserId: requesterId,
        memberEmail: currentOwner.user.email,
        memberName: currentOwner.user.name,
        oldRole: "OWNER",
        newRole: "ADMIN",
        reason: "OWNERSHIP_TRANSFER",
      },
    });
    const newOwnerActivity = await createActivity(tx, {
      workspaceId,
      actorId: requesterId,
      action: "MEMBER_ROLE_CHANGED",
      entityType: "MEMBER",
      entityId: newOwner.id,
      metadata: {
        memberUserId: nextOwner.userId,
        memberEmail: nextOwner.user.email,
        memberName: nextOwner.user.name,
        oldRole: nextOwner.role,
        newRole: "OWNER",
        reason: "OWNERSHIP_TRANSFER",
      },
    });

    await createNotification(tx, {
      workspaceId,
      recipientId: nextOwner.userId,
      actorId: requesterId,
      activityLogId: newOwnerActivity.id,
      type: "ROLE_CHANGED",
      title: "Workspace ownership transferred",
      message: `You are now the Owner of "${workspace.name}".`,
      entityType: "MEMBER",
      entityId: newOwner.id,
    });

    return { previousOwner, newOwner };
  });
};

export const deleteWorkspace = async (
  workspaceId: string,
  requesterId: string,
) => {
  return prisma.$transaction(async (tx) => {
    await lockWorkspace(tx, workspaceId);
    await requireWorkspaceRole(tx, requesterId, workspaceId, ["OWNER"]);

    const workspace = await tx.workspace.findUniqueOrThrow({
      where: { id: workspaceId },
      select: { id: true, name: true },
    });
    const boardIds = (await tx.board.findMany({
      where: { workspaceId },
      select: { id: true },
    })).map((board) => board.id);

    let deletedTasks = 0;
    let deletedColumns = 0;
    let deletedBoards = 0;
    if (boardIds.length > 0) {
      deletedTasks = (await tx.task.deleteMany({
        where: { boardId: { in: boardIds } },
      })).count;
      deletedColumns = (await tx.boardColumn.deleteMany({
        where: { boardId: { in: boardIds } },
      })).count;
      deletedBoards = (await tx.board.deleteMany({
        where: { workspaceId },
      })).count;
    }

    const deletedMembers = (await tx.workspaceMember.deleteMany({
      where: { workspaceId },
    })).count;

    // Activity logs and notifications are workspace-owned and cascade here.
    await tx.workspace.delete({ where: { id: workspaceId } });

    return {
      deleted: true,
      workspace,
      deletedMembers,
      deletedBoards,
      deletedColumns,
      deletedTasks,
    };
  });
};
