import { prisma } from "../../config/database.js";
import { AppError } from "../../utils/app-error.js";
import { Prisma, type Notification, type TaskPriority } from "../../generated/prisma/client.js";
import {
  lockWorkspaceShared,
  requireWorkspaceRole,
} from "../workspace/workspace.authorization.js";
import { createActivity } from "../activity/activity.service.js";
import {
  createNotification,
  emitNotificationsAfterCommit,
} from "../notification/notification.service.js";
import { emitBoardEvent } from "../realtime/realtime.service.js";
import type {
  CreateTaskInput,
  MoveTaskInput,
  ReorderTasksInput,
  UpdateTaskInput,
} from "./task.validation.js";

const VIEW_ROLES = ["OWNER", "ADMIN", "MEMBER", "VIEWER"] as const;
const TASK_WRITE_ROLES = ["OWNER", "ADMIN", "MEMBER"] as const;
const ASSIGNABLE_ROLES = ["OWNER", "ADMIN", "MEMBER"] as const;

/**
 * Single-board task mutations lock only the parent Board row (FOR NO KEY UPDATE).
 * When a mutation also assigns a workspace member, it acquires a shared
 * Workspace lock first (Workspace -> Board) to serialize against concurrent
 * membership removal or role demotion.
 */
const lockAndCheckBoard = async (
  tx: Prisma.TransactionClient,
  workspaceId: string,
  boardId: string,
) => {
  const rows = await tx.$queryRaw<Array<{ id: string; archivedAt: Date | null }>>`
    SELECT "id", "archivedAt"
    FROM "Board"
    WHERE "id" = ${boardId}::uuid
      AND "workspaceId" = ${workspaceId}::uuid
    FOR NO KEY UPDATE
  `;

  const board = rows[0];
  if (!board || board.archivedAt) {
    throw new AppError("Board not found", 404);
  }
  return board;
};

const requireBoardRole = async (
  tx: Prisma.TransactionClient,
  workspaceId: string,
  boardId: string,
  userId: string,
  allowedRoles: readonly ("OWNER" | "ADMIN" | "MEMBER" | "VIEWER")[],
  lock = false,
  lockWorkspaceForAssignment = false,
) => {
  if (lock) {
    if (lockWorkspaceForAssignment) {
      await lockWorkspaceShared(tx, workspaceId);
    }
    await requireWorkspaceRole(tx, userId, workspaceId, allowedRoles);
    await lockAndCheckBoard(tx, workspaceId, boardId);
    return;
  }

  await requireWorkspaceRole(tx, userId, workspaceId, allowedRoles);

  const board = await tx.board.findFirst({
    where: { id: boardId, workspaceId, archivedAt: null },
    select: { id: true },
  });
  if (!board) throw new AppError("Board not found", 404);
};

const verifyAssignableMember = async (
  tx: Prisma.TransactionClient,
  workspaceId: string,
  assigneeId: string,
) => {
  const membership = await tx.workspaceMember.findUnique({
    where: {
      userId_workspaceId: { userId: assigneeId, workspaceId },
    },
    select: { role: true },
  });

  if (!membership || !ASSIGNABLE_ROLES.some((role) => role === membership.role)) {
    throw new AppError(
      "Assignee must be an Owner, Admin, or Member of this workspace",
      400,
    );
  }
};

const ensureColumnBelongsToBoard = async (
  tx: Prisma.TransactionClient,
  boardId: string,
  columnId: string,
) => {
  const column = await tx.boardColumn.findFirst({
    where: { id: columnId, boardId },
    select: { id: true },
  });
  if (!column) throw new AppError("Column not found in this board", 404);
  return column;
};

const batchUpdateTaskPositions = async (
  tx: Prisma.TransactionClient,
  updates: Array<{ id: string; position: number }>,
) => {
  if (updates.length === 0) {
    return;
  }

  if (updates.length === 1) {
    const only = updates[0]!;
    await tx.task.update({
      where: { id: only.id },
      data: { position: only.position },
    });
    return;
  }

  const values = updates.map(
    (item) => Prisma.sql`(${item.id}::uuid, ${item.position}::integer)`,
  );

  await tx.$executeRaw`
    UPDATE "Task" AS t
    SET "position" = v."position",
        "updatedAt" = NOW()
    FROM (VALUES ${Prisma.join(values)}) AS v("id", "position")
    WHERE t."id" = v."id"
  `;
};

const compactColumnPositions = async (
  tx: Prisma.TransactionClient,
  columnId: string,
) => {
  const tasks = await tx.task.findMany({
    where: { columnId },
    orderBy: [{ position: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    select: { id: true, position: true },
  });

  const updates = tasks
    .map((task, position) => ({
      id: task.id,
      position,
      changed: task.position !== position,
    }))
    .filter((item) => item.changed);

  await batchUpdateTaskPositions(tx, updates);
};

const recordTaskAssignment = async (
  tx: Prisma.TransactionClient,
  params: {
    workspaceId: string;
    boardId: string;
    taskId: string;
    taskTitle: string;
    actorId: string;
    previousAssigneeId: string | null;
    newAssigneeId: string | null;
  },
) => {
  const {
    workspaceId,
    boardId,
    taskId,
    taskTitle,
    actorId,
    previousAssigneeId,
    newAssigneeId,
  } = params;

  if (previousAssigneeId === newAssigneeId) {
    return [] as Notification[];
  }

  const createdNotifications: Notification[] = [];
  const isUnassigned = newAssigneeId === null;
  const assignmentActivity = await createActivity(tx, {
    workspaceId,
    boardId,
    actorId,
    action: isUnassigned ? "TASK_UNASSIGNED" : "TASK_ASSIGNED",
    entityType: "TASK",
    entityId: taskId,
    metadata: {
      previousAssigneeId,
      newAssigneeId,
    },
  });

  // Notify the newly assigned user. Do not notify the actor when they
  // assign the task to themselves.
  if (newAssigneeId !== null && newAssigneeId !== actorId) {
    const notification = await createNotification(tx, {
      workspaceId,
      recipientId: newAssigneeId,
      actorId,
      activityLogId: assignmentActivity.id,
      type: "TASK_ASSIGNED",
      title: "You've been assigned a task",
      message: `You were assigned to "${taskTitle}".`,
      entityType: "TASK",
      entityId: taskId,
    });
    createdNotifications.push(notification);
  }

  // Notify the previous assignee when explicitly unassigned. Do not
  // notify the actor if they are removing themselves from the task.
  if (
    isUnassigned &&
    previousAssigneeId !== null &&
    previousAssigneeId !== actorId
  ) {
    const notification = await createNotification(tx, {
      workspaceId,
      recipientId: previousAssigneeId,
      actorId,
      activityLogId: assignmentActivity.id,
      type: "TASK_UNASSIGNED",
      title: "You've been unassigned from a task",
      message: `You are no longer assigned to "${taskTitle}".`,
      entityType: "TASK",
      entityId: taskId,
    });
    createdNotifications.push(notification);
  }

  return createdNotifications;
};

const taskInclude = {
  assignee: { select: { id: true, name: true, email: true } },
  createdBy: { select: { id: true, name: true, email: true } },
  column: { select: { id: true, name: true, position: true } },
} satisfies Prisma.TaskInclude;

export const createTask = async (
  workspaceId: string,
  boardId: string,
  userId: string,
  input: CreateTaskInput,
) => {
  const { createdTaskId, pendingNotifications } = await prisma.$transaction(async (tx) => {
    await requireBoardRole(
      tx,
      workspaceId,
      boardId,
      userId,
      TASK_WRITE_ROLES,
      true,
      Boolean(input.assigneeId),
    );
    await ensureColumnBelongsToBoard(tx, boardId, input.columnId);

    if (input.assigneeId) {
      await verifyAssignableMember(tx, workspaceId, input.assigneeId);
    }

    const lastTask = await tx.task.aggregate({
      where: { columnId: input.columnId },
      _max: { position: true },
    });
    const position = (lastTask._max.position ?? -1) + 1;

    const createdTask = await tx.task.create({
      data: {
        title: input.title,
        description: input.description ?? null,
        priority: (input.priority ?? "MEDIUM") as TaskPriority,
        position,
        boardId,
        columnId: input.columnId,
        createdById: userId,
        assigneeId: input.assigneeId ?? null,
        dueDate: input.dueDate ? new Date(input.dueDate) : null,
      },
      select: { id: true },
    });

    await createActivity(tx, {
      workspaceId,
      boardId,
      actorId: userId,
      action: "TASK_CREATED",
      entityType: "TASK",
      entityId: createdTask.id,
      metadata: {
        title: input.title,
        priority: input.priority ?? "MEDIUM",
        columnId: input.columnId,
        ...(input.assigneeId ? { assigneeId: input.assigneeId } : {}),
      },
    });

    const pendingNotifications = input.assigneeId
      ? await recordTaskAssignment(tx, {
          workspaceId,
          boardId,
          taskId: createdTask.id,
          taskTitle: input.title,
          actorId: userId,
          previousAssigneeId: null,
          newAssigneeId: input.assigneeId,
        })
      : [];

    return { createdTaskId: createdTask.id, pendingNotifications };
  });

  // Emit immediately after commit. The event contains identifiers/metadata;
  // clients can fetch the authoritative task representation through REST.
  emitBoardEvent("task:created", {
    workspaceId,
    boardId,
    actorId: userId,
    entityId: createdTaskId,
    metadata: {
      title: input.title,
      columnId: input.columnId,
      priority: input.priority ?? "MEDIUM",
    },
  });
  emitNotificationsAfterCommit(pendingNotifications);

  // Load relations outside the transaction to preserve the existing pg adapter
  // workaround for relation loading on interactive transaction connections.
  const task = await prisma.task.findUnique({
    where: { id: createdTaskId },
    include: taskInclude,
  });
  if (!task) throw new AppError("Task not found", 404);
  return task;
};

export const getBoardTasks = async (
  workspaceId: string,
  boardId: string,
  userId: string,
  columnId?: string,
) => {
  // Keep authorization and active-board checks together, but perform relation
  // loading after the transaction to avoid pg adapter query overlap warnings.
  await prisma.$transaction(async (tx) => {
    await requireBoardRole(tx, workspaceId, boardId, userId, VIEW_ROLES);
  });

  return prisma.task.findMany({
    where: { boardId, ...(columnId ? { columnId } : {}) },
    orderBy: [
      { columnId: "asc" },
      { position: "asc" },
    ],
    include: taskInclude,
  });
};

export const getTaskById = async (
  workspaceId: string,
  boardId: string,
  taskId: string,
  userId: string,
) => {
  await prisma.$transaction(async (tx) => {
    await requireBoardRole(tx, workspaceId, boardId, userId, VIEW_ROLES);

    const task = await tx.task.findFirst({
      where: { id: taskId, boardId },
      select: { id: true },
    });
    if (!task) throw new AppError("Task not found", 404);
  });

  const task = await prisma.task.findFirst({
    where: { id: taskId, boardId },
    include: taskInclude,
  });
  if (!task) throw new AppError("Task not found", 404);
  return task;
};

export const updateTask = async (
  workspaceId: string,
  boardId: string,
  taskId: string,
  userId: string,
  input: UpdateTaskInput,
) => {
  let eventMetadata: Record<string, unknown> = {};

  const { updatedTaskId, pendingNotifications } = await prisma.$transaction(async (tx) => {
    await requireBoardRole(
      tx,
      workspaceId,
      boardId,
      userId,
      TASK_WRITE_ROLES,
      true,
      Boolean(input.assigneeId),
    );

    const existingTask = await tx.task.findFirst({
      where: { id: taskId, boardId },
      select: {
        id: true,
        title: true,
        description: true,
        priority: true,
        dueDate: true,
        assigneeId: true,
      },
    });
    if (!existingTask) throw new AppError("Task not found", 404);

    if (input.assigneeId) {
      await verifyAssignableMember(tx, workspaceId, input.assigneeId);
    }

    const data: Prisma.TaskUpdateInput = {};
    if (input.title !== undefined) data.title = input.title;
    if (input.description !== undefined) data.description = input.description;
    if (input.priority !== undefined) data.priority = input.priority;
    if (input.dueDate !== undefined) {
      data.dueDate = input.dueDate === null ? null : new Date(input.dueDate);
    }
    if (input.assigneeId !== undefined) {
      data.assignee = input.assigneeId === null
        ? { disconnect: true }
        : { connect: { id: input.assigneeId } };
    }

    const updatedTask = await tx.task.update({
      where: { id: taskId },
      data,
      select: { id: true },
    });

    // Record ordinary field changes separately from assignment changes so
    // consumers can render precise, human-readable activity entries.
    const changes: Record<string, { old: string | number | null; new: string | number | null }> = {};

    if (input.title !== undefined && input.title !== existingTask.title) {
      changes.title = { old: existingTask.title, new: input.title };
    }
    if (input.description !== undefined && input.description !== existingTask.description) {
      changes.description = { old: existingTask.description, new: input.description };
    }
    if (input.priority !== undefined && input.priority !== existingTask.priority) {
      changes.priority = { old: existingTask.priority, new: input.priority };
    }
    if (input.dueDate !== undefined) {
      const oldDueDate = existingTask.dueDate?.toISOString() ?? null;
      const newDueDate = input.dueDate === null ? null : new Date(input.dueDate).toISOString();
      if (oldDueDate !== newDueDate) {
        changes.dueDate = { old: oldDueDate, new: newDueDate };
      }
    }

    if (Object.keys(changes).length > 0) {
      await createActivity(tx, {
        workspaceId,
        boardId,
        actorId: userId,
        action: "TASK_UPDATED",
        entityType: "TASK",
        entityId: taskId,
        metadata: { changes },
      });
    }

    const pendingNotifications =
      input.assigneeId !== undefined &&
      input.assigneeId !== existingTask.assigneeId
        ? await recordTaskAssignment(tx, {
            workspaceId,
            boardId,
            taskId,
            taskTitle: input.title ?? existingTask.title,
            actorId: userId,
            previousAssigneeId: existingTask.assigneeId,
            newAssigneeId: input.assigneeId,
          })
        : [];

    eventMetadata = {
      changedFields: Object.keys(changes),
      assignmentChanged:
        input.assigneeId !== undefined &&
        input.assigneeId !== existingTask.assigneeId,
      ...(input.assigneeId !== undefined &&
      input.assigneeId !== existingTask.assigneeId
        ? {
            previousAssigneeId: existingTask.assigneeId,
            newAssigneeId: input.assigneeId,
          }
        : {}),
    };

    return { updatedTaskId: updatedTask.id, pendingNotifications };
  });

  emitBoardEvent("task:updated", {
    workspaceId,
    boardId,
    actorId: userId,
    entityId: updatedTaskId,
    metadata: eventMetadata,
  });
  emitNotificationsAfterCommit(pendingNotifications);

  const task = await prisma.task.findUnique({
    where: { id: updatedTaskId },
    include: taskInclude,
  });
  if (!task) throw new AppError("Task not found", 404);
  return task;
};

export const deleteTask = async (
  workspaceId: string,
  boardId: string,
  taskId: string,
  userId: string,
) => {
  const deleted = await prisma.$transaction(async (tx) => {
    await requireBoardRole(tx, workspaceId, boardId, userId, TASK_WRITE_ROLES, true);

    const task = await tx.task.findFirst({
      where: { id: taskId, boardId },
      select: { id: true, columnId: true, title: true },
    });
    if (!task) throw new AppError("Task not found", 404);

    const deleted = await tx.task.delete({
      where: { id: task.id },
      select: { id: true, title: true, boardId: true, columnId: true },
    });

    await createActivity(tx, {
      workspaceId,
      boardId,
      actorId: userId,
      action: "TASK_DELETED",
      entityType: "TASK",
      entityId: deleted.id,
      metadata: {
        title: deleted.title,
        columnId: deleted.columnId,
      },
    });

    await compactColumnPositions(tx, task.columnId);
    return deleted;
  });

  emitBoardEvent("task:deleted", {
    workspaceId,
    boardId,
    actorId: userId,
    entityId: deleted.id,
    metadata: { title: deleted.title, columnId: deleted.columnId },
  });

  return deleted;
};

export const moveTask = async (
  workspaceId: string,
  boardId: string,
  taskId: string,
  userId: string,
  input: MoveTaskInput,
) => {
  let moveMetadata: Record<string, unknown> = {};
  let hasChanged = false;

  const movedTaskId = await prisma.$transaction(async (tx) => {
    await requireBoardRole(tx, workspaceId, boardId, userId, TASK_WRITE_ROLES, true);
    await ensureColumnBelongsToBoard(tx, boardId, input.targetColumnId);

    const task = await tx.task.findFirst({
      where: { id: taskId, boardId },
      select: { id: true, columnId: true, position: true },
    });
    if (!task) throw new AppError("Task not found", 404);

    const sourceTasks = await tx.task.findMany({
      where: { columnId: task.columnId, id: { not: taskId } },
      orderBy: [{ position: "asc" }, { createdAt: "asc" }, { id: "asc" }],
      select: { id: true, position: true },
    });

    const sameColumn = task.columnId === input.targetColumnId;
    const targetTasks = sameColumn
      ? sourceTasks
      : await tx.task.findMany({
        where: { columnId: input.targetColumnId },
        orderBy: [{ position: "asc" }, { createdAt: "asc" }, { id: "asc" }],
        select: { id: true, position: true },
      });

    if (input.position > targetTasks.length) {
      throw new AppError(
        `Position must be between 0 and ${targetTasks.length}`,
        400,
      );
    }

    const reorderedTarget = [...targetTasks];
    reorderedTarget.splice(input.position, 0, {
      id: taskId,
      position: task.position,
    });

    if (!sameColumn) {
      hasChanged = true;
      await tx.task.update({
        where: { id: taskId },
        data: { columnId: input.targetColumnId, position: input.position },
      });

      const sourceUpdates = sourceTasks
        .map((item, position) => ({
          id: item.id,
          position,
          changed: item.position !== position,
        }))
        .filter((item) => item.changed);

      const targetUpdates = reorderedTarget
        .map((item, position) => ({
          id: item.id,
          position,
          changed: item.id !== taskId && item.position !== position,
        }))
        .filter((item) => item.changed);

      await batchUpdateTaskPositions(tx, [...sourceUpdates, ...targetUpdates]);

      await createActivity(tx, {
        workspaceId,
        boardId,
        actorId: userId,
        action: "TASK_MOVED",
        entityType: "TASK",
        entityId: taskId,
        metadata: {
          previousColumnId: task.columnId,
          newColumnId: input.targetColumnId,
          newPosition: input.position,
        },
      });
    } else {
      const updates = reorderedTarget
        .map((item, position) => ({
          id: item.id,
          position,
          changed: item.position !== position,
        }))
        .filter((item) => item.changed);

      hasChanged = updates.length > 0;
      await batchUpdateTaskPositions(tx, updates);
    }

    moveMetadata = {
      previousColumnId: task.columnId,
      newColumnId: input.targetColumnId,
      previousPosition: task.position,
      newPosition: input.position,
    };

    return taskId;
  });

  if (hasChanged) {
    emitBoardEvent("task:moved", {
      workspaceId,
      boardId,
      actorId: userId,
      entityId: movedTaskId,
      metadata: moveMetadata,
    });
  }

  const task = await prisma.task.findUnique({
    where: { id: movedTaskId },
    include: taskInclude,
  });
  if (!task) throw new AppError("Task not found", 404);
  return task;
};

export const reorderTasks = async (
  workspaceId: string,
  boardId: string,
  columnId: string,
  userId: string,
  input: ReorderTasksInput,
) => {
  let hasChanges = false;

  const reorderedTaskIds = await prisma.$transaction(async (tx) => {
    await requireBoardRole(tx, workspaceId, boardId, userId, TASK_WRITE_ROLES, true);
    await ensureColumnBelongsToBoard(tx, boardId, columnId);

    const existingTasks = await tx.task.findMany({
      where: { boardId, columnId },
      select: { id: true, position: true },
    });
    const positionById = new Map(
      existingTasks.map((task) => [task.id, task.position]),
    );
    const requestedIds = new Set(input.taskIds);

    if (
      positionById.size !== requestedIds.size ||
      !input.taskIds.every((id) => positionById.has(id))
    ) {
      throw new AppError(
        "Please provide all task IDs belonging to this column exactly once",
        400,
      );
    }

    const updates = input.taskIds
      .map((id, position) => ({
        id,
        position,
        changed: positionById.get(id) !== position,
      }))
      .filter((item) => item.changed);

    hasChanges = updates.length > 0;
    await batchUpdateTaskPositions(tx, updates);

    return input.taskIds;
  });

  if (reorderedTaskIds.length === 0) return [];

  if (hasChanges) {
    emitBoardEvent("task:reordered", {
      workspaceId,
      boardId,
      actorId: userId,
      entityId: columnId,
      metadata: { columnId, taskIds: reorderedTaskIds },
    });
  }

  const tasks = await prisma.task.findMany({
    where: {
      boardId,
      columnId,
      id: { in: reorderedTaskIds },
    },
    include: taskInclude,
  });

  const tasksById = new Map(tasks.map((task) => [task.id, task]));
  const reorderedTasks = reorderedTaskIds.map((id) => {
    const task = tasksById.get(id);
    if (!task) throw new AppError("Task not found after reordering", 404);
    return task;
  });

  return reorderedTasks;
};
