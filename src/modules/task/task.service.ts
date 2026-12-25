import { taskWhere, type TaskQuery } from "./task-query.js";
import { clearTargetNotifications } from "../notification/cleanup.js";
import { watcherNotifications } from "./watcher-notifications.js";
import { workflowChange } from "./workflow.js";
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
 * Take the shared Workspace lock before Board for task and watcher writes.
 * This serializes membership and label cleanup against notification recipient selection.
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

export const requireBoardRole = async (
  tx: Prisma.TransactionClient,
  workspaceId: string,
  boardId: string,
  userId: string,
  allowedRoles: readonly ("OWNER" | "ADMIN" | "MEMBER" | "VIEWER")[],
  lock = false,
) => {
  if (lock) {
    await lockWorkspaceShared(tx, workspaceId);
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
    select: { id: true, name: true, category: true },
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

  if (newAssigneeId) {
    await tx.taskWatcher.createMany({
      data: [{ taskId, userId: newAssigneeId }], skipDuplicates: true,
    });
  }
  const createdNotifications: Notification[] = [];
  const isUnassigned = newAssigneeId === null;
  const people = await tx.user.findMany({
    where: { id: { in: [previousAssigneeId, newAssigneeId].filter((id): id is string => id !== null) } },
    select: { id: true, name: true },
  });
  const assignmentActivity = await createActivity(tx, {
    workspaceId,
    boardId,
    actorId,
    action: isUnassigned ? "TASK_UNASSIGNED" : "TASK_ASSIGNED",
    entityType: "TASK",
    entityId: taskId,
    metadata: {
      previousAssigneeId,
      previousAssigneeName: people.find(p => p.id === previousAssigneeId)?.name ?? null,
      newAssigneeId,
      newAssigneeName: people.find(p => p.id === newAssigneeId)?.name ?? null,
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

async function resolveLabel(tx: Prisma.TransactionClient, workspaceId: string, id?: string | null) {
  if (!id) return null;
  const label = await tx.label.findFirst({ where: { id, workspaceId }, select: { id: true, name: true } });
  if (!label) throw new AppError("Label not found in this workspace", 404);
  return label;
}

const minutes = (hours?: number | null) => hours == null ? null : hours * 60;
const hours = (value: number | null) => value === null ? null : value / 60;

function taskResponse<T extends { estimatedMinutes: number | null }>(task: T) {
  const { estimatedMinutes, ...rest } = task;
  return { ...rest, estimatedHours: hours(estimatedMinutes) };
}

const taskInclude = {
  label: { select: { id: true, name: true, color: true } },
  assignee: { select: { id: true, name: true, email: true } },
  createdBy: { select: { id: true, name: true, email: true } },
  column: { select: { id: true, name: true, category: true, position: true } },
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
    );
    const column = await ensureColumnBelongsToBoard(tx, boardId, input.columnId);
    const workflow = workflowChange(null, column);
    const label = await resolveLabel(tx, workspaceId, input.labelId);

    if (input.assigneeId) {
      await verifyAssignableMember(tx, workspaceId, input.assigneeId);
    }

    const lastTask = await tx.task.aggregate({
      where: { columnId: input.columnId },
      _max: { position: true },
    });
    const position = (lastTask._max.position ?? -1) + 1;

    // The workspace is share-locked. Serialize numbers on a separate row
    // so concurrent boards never need to upgrade the workspace lock.
    const { taskPrefix } = await tx.workspace.findUniqueOrThrow({
      where: { id: workspaceId }, select: { taskPrefix: true },
    });
    const { lastNumber } = await tx.taskCounter.update({
      where: { workspaceId }, data: { lastNumber: { increment: 1 } },
    });
    const createdTask = await tx.task.create({
      data: {
        taskKey: taskPrefix + "-" + lastNumber,
        ...workflow.timestamp,
        labelId: label?.id ?? null,
        estimatedMinutes: minutes(input.estimatedHours),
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

    await tx.taskWatcher.create({ data: { taskId: createdTask.id, userId } });
    await createActivity(tx, {
      workspaceId,
      boardId,
      actorId: userId,
      action: "TASK_CREATED",
      entityType: "TASK",
      entityId: createdTask.id,
      metadata: {
        ...workflow.metadata,
        label,
        estimatedHours: input.estimatedHours ?? null,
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
  return taskResponse(task);
};

export const getBoardTasks = async (
  workspaceId: string,
  boardId: string,
  userId: string,
  filters: TaskQuery = {},
) => {
  return prisma.$transaction(async tx => {
    await requireBoardRole(tx, workspaceId, boardId, userId, VIEW_ROLES);
    // Fetch one relation here and batch the others sequentially. Prisma can
    // otherwise issue concurrent queries on the same pg transaction client.
    const tasks = await tx.task.findMany({
      where: taskWhere(boardId, filters, new Date()),
      orderBy: [
        { column: { position: "asc" } },
        { columnId: "asc" },
        { position: "asc" },
        { createdAt: "asc" },
        { id: "asc" },
      ],
      include: { column: taskInclude.column },
    });
    if (!tasks.length) return [];
    const userIds = new Set<string>();
    const labelIds = new Set<string>();
    for (const task of tasks) {
      userIds.add(task.createdById);
      if (task.assigneeId) userIds.add(task.assigneeId);
      if (task.labelId) labelIds.add(task.labelId);
    }
    const users = await tx.user.findMany({
      where: { id: { in: [...userIds] } }, select: taskInclude.createdBy.select,
    });
    const labels = labelIds.size ? await tx.label.findMany({
      where: { workspaceId, id: { in: [...labelIds] } }, select: taskInclude.label.select,
    }) : [];
    const people = new Map(users.map(u => [u.id, u]));
    const catalog = new Map(labels.map(label => [label.id, label]));
    return tasks.map(task => taskResponse({
      ...task, createdBy: people.get(task.createdById)!,
      assignee: task.assigneeId ? people.get(task.assigneeId)! : null,
      label: task.labelId ? catalog.get(task.labelId)! : null,
    }));
  }, { isolationLevel: "RepeatableRead" });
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
  return taskResponse(task);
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
    );

    const existingTask = await tx.task.findFirst({
      where: { id: taskId, boardId },
      select: {
        id: true,
        title: true,
        description: true,
        priority: true,
        dueDate: true,
        estimatedMinutes: true,
        label: { select: { id: true, name: true } },
        assigneeId: true,
      },
    });
    if (!existingTask) throw new AppError("Task not found", 404);

    if (input.assigneeId) {
      await verifyAssignableMember(tx, workspaceId, input.assigneeId);
    }

    const data: Prisma.TaskUpdateInput = {};
    const label = await resolveLabel(tx, workspaceId, input.labelId);
    if (input.labelId !== undefined) {
      data.label = label ? { connect: { id: label.id } } : { disconnect: true };
    }
    if (input.estimatedHours !== undefined) data.estimatedMinutes = minutes(input.estimatedHours);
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

    if (input.estimatedHours !== undefined && input.estimatedHours !== hours(existingTask.estimatedMinutes)) {
      changes.estimatedHours = { old: hours(existingTask.estimatedMinutes), new: input.estimatedHours };
    }
    if (input.labelId !== undefined && (existingTask.label?.id ?? null) !== (label?.id ?? null)) {
      changes.labelId = { old: existingTask.label?.id ?? null, new: label?.id ?? null };
      changes.label = { old: existingTask.label?.name ?? null, new: label?.name ?? null };
    }
    if (input.title !== undefined && input.title !== existingTask.title) {
      changes.title = { old: existingTask.title, new: input.title };
    }
    if (input.description !== undefined && input.description !== existingTask.description) {
      changes.description = { old: existingTask.description === null ? null : "present", new: input.description === null ? null : "updated" };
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

    if (Object.keys(changes).length ||
        (input.assigneeId !== undefined && input.assigneeId !== existingTask.assigneeId)) {
      pendingNotifications.push(...await watcherNotifications(
        tx, workspaceId, userId, { id: taskId, title: input.title ?? existingTask.title },
        "updated", pendingNotifications.map(n => n.recipientId),
      ));
    }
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
  return taskResponse(task);
};

export const deleteTask = async (
  workspaceId: string,
  boardId: string,
  taskId: string,
  userId: string,
) => {
  const { deleted, pendingNotifications } = await prisma.$transaction(async (tx) => {
    await requireBoardRole(tx, workspaceId, boardId, userId, TASK_WRITE_ROLES, true);

    const task = await tx.task.findFirst({
      where: { id: taskId, boardId },
      select: { id: true, columnId: true, title: true },
    });
    if (!task) throw new AppError("Task not found", 404);

    await clearTargetNotifications(tx, workspaceId, "TASK", task.id);
    const deletion = await createActivity(tx, {
      workspaceId, boardId, actorId: userId, action: "TASK_DELETED",
      entityType: "TASK", entityId: task.id,
      metadata: { title: task.title, columnId: task.columnId },
    });
    const pendingNotifications = await watcherNotifications(
      tx, workspaceId, userId, task, "deleted", [], deletion.id,
    );
    const deleted = await tx.task.delete({
      where: { id: task.id },
      select: { id: true, title: true, boardId: true, columnId: true },
    });

    await compactColumnPositions(tx, task.columnId);
    return { deleted, pendingNotifications };
  });
  emitNotificationsAfterCommit(pendingNotifications);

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
  const notices: Notification[] = [];
  let moveMetadata: Record<string, unknown> = {};
  let hasChanged = false;

  const movedTaskId = await prisma.$transaction(async (tx) => {
    await requireBoardRole(tx, workspaceId, boardId, userId, TASK_WRITE_ROLES, true);
    const target = await ensureColumnBelongsToBoard(tx, boardId, input.targetColumnId);

    const task = await tx.task.findFirst({
      where: { id: taskId, boardId },
      select: { id: true, columnId: true, position: true, title: true, column: taskInclude.column,
        estimatedMinutes: true, assigneeId: true, taskKey: true },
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
      const workflow = workflowChange(task.column, target);
      moveMetadata = workflow.metadata;
      const transition = workflow.metadata.transition;
      if (transition === "COMPLETED" || transition === "REOPENED") {
        notices.push(...await watcherNotifications(
          tx, workspaceId, userId, task, transition === "COMPLETED" ? "completed" : "reopened",
        ));
      }
      hasChanged = true;
      await tx.task.update({
        where: { id: taskId },
        data: { ...workflow.timestamp, columnId: input.targetColumnId, position: input.position },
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
          ...workflow.metadata,
          ...(transition === "COMPLETED" ? {
            completedByAssignee: task.assigneeId, completedMinutes: task.estimatedMinutes,
            taskKey: task.taskKey, taskTitle: task.title,
          } : {}),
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
      ...moveMetadata,
      previousColumnId: task.columnId,
      newColumnId: input.targetColumnId,
      previousPosition: task.position,
      newPosition: input.position,
    };

    return taskId;
  });

  emitNotificationsAfterCommit(notices);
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
  return taskResponse(task);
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
    return taskResponse(task);
  });

  return reorderedTasks;
};
