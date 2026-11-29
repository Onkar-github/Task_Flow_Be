
import { prisma } from "../../config/database.js";
import { AppError } from "../../utils/app-error.js";
import { handlePrismaError } from "../../utils/prisma-error.js";
import { requireWorkspaceRole } from "../workspace/workspace.authorization.js";
import { createActivity } from "../activity/activity.service.js";

import type {
  CreateBoardInput,
  UpdateBoardInput,
} from "./board.validation.js";

const VIEW_ROLES = ["OWNER", "ADMIN", "MEMBER", "VIEWER"] as const;
const MANAGE_ROLES = ["OWNER", "ADMIN"] as const;

// 1. Create board

export const createBoard = async (
  workspaceId: string,
  userId: string,
  input: CreateBoardInput,
) => {
  return prisma.$transaction(async (tx) => {
    await requireWorkspaceRole(
      tx,
      userId,
      workspaceId,
      MANAGE_ROLES,
    );

    try {
      const createdBoard = await tx.board.create({
        data: {
          name: input.name,
          description: input.description,
          workspaceId,
          createdById: userId,

          columns: {
            create: [
              { name: "To Do", position: 0 },
              { name: "In Progress", position: 1 },
              { name: "Done", position: 2 },
            ],
          },
        },
        select: {
          id: true,
          name: true,
          description: true,
          workspaceId: true,
          createdById: true,
          archivedAt: true,
          createdAt: true,
          updatedAt: true,
          columns: {
            orderBy: {
              position: "asc",
            },
            select: {
              id: true,
              name: true,
              position: true,
            },
          },
        },
      });

      await createActivity(tx, {
        workspaceId,
        boardId: createdBoard.id,
        actorId: userId,
        action: "BOARD_CREATED",
        entityType: "BOARD",
        entityId: createdBoard.id,
        metadata: {
          name: createdBoard.name,
        },
      });

      return createdBoard;
    } catch (error) {
      handlePrismaError(error, {
        P2002: {
          message:
            "A board with this name already exists in this workspace",
          statusCode: 409,
        },
      });
    }
  });
};


// 2. List active boards
export const getWorkspaceBoards = async (
  workspaceId: string,
  userId: string,
) => {
  return prisma.$transaction(async (tx) => {
    await requireWorkspaceRole(
      tx,
      userId,
      workspaceId,
      VIEW_ROLES,
    );

    const boards = await tx.board.findMany({
      where: {
        workspaceId,
        archivedAt: null,
      },
      select: {
        id: true,
        name: true,
        description: true,
        workspaceId: true,
        createdById: true,
        archivedAt: true,
        createdAt: true,
        updatedAt: true,
      },
      orderBy: {
        createdAt: "desc",
      },
    });

    return {
      boards,
      count: boards.length,
    };
  });
};

// 3. Get board details
export const getBoardById = async (
  workspaceId: string,
  boardId: string,
  userId: string,
) => {
  return prisma.$transaction(async (tx) => {
    await requireWorkspaceRole(
      tx,
      userId,
      workspaceId,
      VIEW_ROLES,
    );

    const board = await tx.board.findFirst({
      where: {
        id: boardId,
        workspaceId,
        archivedAt: null,
      },
      select: {
        id: true,
        name: true,
        description: true,
        workspaceId: true,
        createdById: true,
        archivedAt: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    if (!board) {
      throw new AppError("Board not found", 404);
    }

    return board;
  });
};

// 4. Update board
export const updateBoard = async (
  workspaceId: string,
  boardId: string,
  userId: string,
  input: UpdateBoardInput,
) => {
  return prisma.$transaction(async (tx) => {
    await requireWorkspaceRole(
      tx,
      userId,
      workspaceId,
      MANAGE_ROLES,
    );

    const lockedBoards = await tx.$queryRaw<Array<{
      id: string;
      name: string;
      description: string | null;
    }>>`
      SELECT "id", "name", "description"
      FROM "Board"
      WHERE "id" = ${boardId}::uuid
        AND "workspaceId" = ${workspaceId}::uuid
        AND "archivedAt" IS NULL
      FOR UPDATE
    `;
    const existingBoard = lockedBoards[0];
    if (!existingBoard) {
      throw new AppError("Board not found", 404);
    }

    try {
      const updatedBoard = await tx.board.update({
        where: {
          id: boardId,
          workspaceId,
          archivedAt: null,
        },
        data: {
          ...input,
        },
        select: {
          id: true,
          name: true,
          description: true,
          workspaceId: true,
          createdById: true,
          archivedAt: true,
          createdAt: true,
          updatedAt: true,
        },
      });

      const changes: Record<string, { old: string | null; new: string | null }> = {};
      if (input.name !== undefined && input.name !== existingBoard.name) {
        changes.name = { old: existingBoard.name, new: input.name };
      }
      if (
        input.description !== undefined &&
        input.description !== existingBoard.description
      ) {
        changes.description = {
          old: existingBoard.description,
          new: input.description,
        };
      }

      if (Object.keys(changes).length > 0) {
        await createActivity(tx, {
          workspaceId,
          boardId,
          actorId: userId,
          action: "BOARD_UPDATED",
          entityType: "BOARD",
          entityId: boardId,
          metadata: { changes },
        });
      }

      return updatedBoard;
    } catch (error) {
      handlePrismaError(error, {
        P2002: {
          message: "A board with this name already exists in this workspace",
          statusCode: 409,
        },
        P2025: {
          message: "Board not found",
          statusCode: 404,
        },
      });
    }

  });
};

// 5. Archive board
export const archiveBoard = async (
  workspaceId: string,
  boardId: string,
  userId: string,
) => {
  return prisma.$transaction(async (tx) => {
    await requireWorkspaceRole(
      tx,
      userId,
      workspaceId,
      MANAGE_ROLES,
    );

    const lockedBoards = await tx.$queryRaw<Array<{
      id: string;
      archivedAt: Date | null;
    }>>`
      SELECT "id", "archivedAt"
      FROM "Board"
      WHERE "id" = ${boardId}::uuid
        AND "workspaceId" = ${workspaceId}::uuid
      FOR UPDATE
    `;
    const board = lockedBoards[0];

    if (!board) {
      throw new AppError("Board not found", 404);
    }

    if (board.archivedAt) {
      throw new AppError("Board is already archived", 409);
    }

    const archivedBoard = await tx.board.update({
      where: {
        id: boardId,
      },
      data: {
        archivedAt: new Date(),
      },
      select: {
        id: true,
        name: true,
        archivedAt: true,
        updatedAt: true,
      },
    });

    await createActivity(tx, {
      workspaceId,
      boardId,
      actorId: userId,
      action: "BOARD_ARCHIVED",
      entityType: "BOARD",
      entityId: boardId,
      metadata: { name: archivedBoard.name },
    });

    return archivedBoard;
  });
};

// 6. Restore board
export const restoreBoard = async (
  workspaceId: string,
  boardId: string,
  userId: string,
) => {
  return prisma.$transaction(async (tx) => {
    await requireWorkspaceRole(
      tx,
      userId,
      workspaceId,
      MANAGE_ROLES,
    );

    const lockedBoards = await tx.$queryRaw<Array<{
      id: string;
      archivedAt: Date | null;
    }>>`
      SELECT "id", "archivedAt"
      FROM "Board"
      WHERE "id" = ${boardId}::uuid
        AND "workspaceId" = ${workspaceId}::uuid
      FOR UPDATE
    `;
    const board = lockedBoards[0];

    if (!board) {
      throw new AppError("Board not found", 404);
    }

    if (!board.archivedAt) {
      throw new AppError("Board is not archived", 409);
    }

    const restoredBoard = await tx.board.update({
      where: {
        id: boardId,
      },
      data: {
        archivedAt: null,
      },
      select: {
        id: true,
        name: true,
        archivedAt: true,
        updatedAt: true,
      },
    });

    await createActivity(tx, {
      workspaceId,
      boardId,
      actorId: userId,
      action: "BOARD_RESTORED",
      entityType: "BOARD",
      entityId: boardId,
      metadata: { name: restoredBoard.name },
    });

    return restoredBoard;
  });
};

// 7. Permanently delete board (Owner only)
export const deleteBoard = async (
  workspaceId: string,
  boardId: string,
  userId: string,
) => {
  return prisma.$transaction(async (tx) => {
    // Only the workspace Owner can permanently delete a board.
    await requireWorkspaceRole(tx, userId, workspaceId, ["OWNER"]);

    // Lock the board row so task/column mutations cannot race with deletion.
    const rows = await tx.$queryRaw<Array<{
      id: string;
      name: string;
      archivedAt: Date | null;
    }>>`
      SELECT "id", "name", "archivedAt"
      FROM "Board"
      WHERE "id" = ${boardId}::uuid
        AND "workspaceId" = ${workspaceId}::uuid
      FOR UPDATE
    `;

    const board = rows[0];
    if (!board) {
      throw new AppError("Board not found", 404);
    }

    if (!board.archivedAt) {
      throw new AppError(
        "Board must be archived before it can be permanently deleted",
        409,
      );
    }

    // Explicit deletion order is required because all dependent relations use Restrict.
    await tx.task.deleteMany({ where: { boardId } });
    await tx.boardColumn.deleteMany({ where: { boardId } });

    await createActivity(tx, {
      workspaceId,
      boardId,
      actorId: userId,
      action: "BOARD_DELETED",
      entityType: "BOARD",
      entityId: boardId,
      metadata: { name: board.name },
    });

    return tx.board.delete({
      where: { id: boardId },
      select: {
        id: true,
        name: true,
        workspaceId: true,
      },
    });
  });
};


