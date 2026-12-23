import { z } from "zod";
import type {
  Prisma,
  ActivityAction,
  ActivityEntityType,
} from "../../generated/prisma/client.js";
import { prisma } from "../../config/database.js";
import { AppError } from "../../utils/app-error.js";
import { requireWorkspaceRole } from "../workspace/workspace.authorization.js";
import type { ActivityFeedQuery } from "./activity.validation.js";


const VIEW_ROLES = ["OWNER", "ADMIN", "MEMBER", "VIEWER"] as const;

type FeedScope =
  | { kind: "workspace"; workspaceId: string }
  | { kind: "board"; workspaceId: string; boardId: string }
  | { kind: "task"; workspaceId: string; boardId: string; taskId: string };

type ActivityCursor = {
  createdAt: string;
  id: string;
};

const encodeCursor = (cursor: ActivityCursor): string =>
  Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");

const decodeCursor = (value: string): ActivityCursor => {
  try {
    const decoded: unknown = JSON.parse(
      Buffer.from(value, "base64url").toString("utf8"),
    );

    if (
      typeof decoded !== "object" ||
      decoded === null ||
      !("createdAt" in decoded) ||
      !("id" in decoded) ||
      typeof decoded.createdAt !== "string" ||
      typeof decoded.id !== "string" ||
      Number.isNaN(Date.parse(decoded.createdAt)) ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(decoded.id)
    ) {
      throw new Error("Invalid cursor payload");
    }

    return {
      createdAt: new Date(decoded.createdAt).toISOString(),
      id: decoded.id,
    };
  } catch {
    throw new AppError("Invalid activity cursor", 400);
  }
};

const authorizeFeed = async (scope: FeedScope, userId: string) => {
  await prisma.$transaction(async (tx) => {
    await requireWorkspaceRole(
      tx,
      userId,
      scope.workspaceId,
      VIEW_ROLES,
    );

    if (scope.kind === "workspace") return;

    const board = await tx.board.findFirst({
      where: {
        id: scope.boardId,
        workspaceId: scope.workspaceId,
      },
      select: { id: true },
    });

    if (!board) {
      throw new AppError("Board not found", 404);
    }

    if (scope.kind === "task") {
      const task = await tx.task.findFirst({
        where: {
          id: scope.taskId,
          boardId: scope.boardId,
        },
        select: { id: true },
      });

      if (!task) {
        throw new AppError("Task not found", 404);
      }
    }
  });
};

const getActivityFeed = async (
  scope: FeedScope,
  userId: string,
  query: ActivityFeedQuery,
) => {
  await authorizeFeed(scope, userId);

  const cursor = query.cursor ? decodeCursor(query.cursor) : undefined;

  const where: Prisma.ActivityLogWhereInput = {
    workspaceId: scope.workspaceId,
    ...(scope.kind === "workspace"
      ? { entityType: { in: ["WORKSPACE", "MEMBER", "BOARD"] } }
      : scope.kind === "board"
        ? {
            boardId: scope.boardId,
            entityType: { in: ["BOARD", "COLUMN", "TASK"] },
          }
        : {
            boardId: scope.boardId,
            entityType: "TASK",
            entityId: scope.taskId,
          }),
    ...(cursor
      ? { 
          OR: [
            { createdAt: { lt: new Date(cursor.createdAt) } },
            {
              createdAt: new Date(cursor.createdAt),
              id: { lt: cursor.id },
            },
          ],
        }
      : {}),
  };

  const records = await prisma.activityLog.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: query.limit + 1,
    include: {
      actor: {
        select: {
          id: true,
          name: true,
          email: true,
        },
      },
    },
  });

  const hasMore = records.length > query.limit;
  const items = hasMore ? records.slice(0, query.limit) : records;
  // Fill gaps in pre-key events in batches, within the authorized board.
  // Prefer the original snapshot even if a task has since been renamed.
  if (scope.kind !== "workspace") {
    const events = items.filter(item => item.entityType === "TASK");
    const ids = [...new Set(events.flatMap(item => {
      const m = item.metadata;
      return m && typeof m === "object" && !Array.isArray(m) && m.taskKey && m.taskTitle ? [] : [item.entityId];
    }))];
    if (ids.length) {
      const tasks = await prisma.task.findMany({
        where: { boardId: scope.boardId, id: { in: ids } },
        select: { id: true, taskKey: true, title: true },
      });
      const identities = new Map<string, { taskKey?: string; title: string }>(tasks.map(t => [t.id,t]));
      const missing = ids.filter(id => !identities.has(id));
      if (missing.length) {
        const deleted = await prisma.activityLog.findMany({
          where: { workspaceId: scope.workspaceId, boardId: scope.boardId, entityType: "TASK",
            entityId: { in: missing }, action: "TASK_DELETED" },
          select: { entityId: true, metadata: true },
        });
        for (const {entityId, metadata: m} of deleted) {
          if (m && typeof m === "object" && !Array.isArray(m) && typeof m.title === "string") {
            identities.set(entityId, { title: m.title, ...(typeof m.taskKey === "string" ? { taskKey:m.taskKey } : {}) });
          }
        }
      }
      for (const item of events) {
        const identity = identities.get(item.entityId);
        if (!identity) continue;
        const m = item.metadata && typeof item.metadata === "object" && !Array.isArray(item.metadata) ? item.metadata : {};
        item.metadata = { ...m, taskKey: m.taskKey ?? identity.taskKey ?? null,
          taskTitle: m.taskTitle ?? m.title ?? identity.title };
      }
    }
  }
  // Resolve older assignment events in one query. Only use current workspace
  // members for fallback names, and never overwrite an event-time snapshot.
  const legacyIds = new Set<string>();
  const assignments = items.filter(item => item.entityType === "TASK");
  const fields = ["previousAssignee", "newAssignee", "watcher"] as const;
  for (const { metadata } of assignments) {
    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) continue;
    for (const field of fields) {
      const id = metadata[field + "Id"];
      if (typeof id === "string" && !metadata[field + "Name"] && z.uuid().safeParse(id).success) {
        legacyIds.add(id);
      }
    }
  }
  if (legacyIds.size) {
    const users = await prisma.user.findMany({
      where: { id: { in: [...legacyIds] }, memberships: { some: { workspaceId: scope.workspaceId } } },
      select: { id: true, name: true },
    });
    const names = new Map(users.map(user => [user.id, user.name]));
    for (const { metadata } of assignments) {
      if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) continue;
      for (const field of fields) {
        const id = metadata[field + "Id"];
        if (typeof id === "string") metadata[field + "Name"] ??= names.get(id) ?? null;
      }
    }
  }
  const lastItem = items.at(-1);

  return {
    items,
    pageInfo: {
      hasMore,
      nextCursor:
        hasMore && lastItem
          ? encodeCursor({
              createdAt: lastItem.createdAt.toISOString(),
              id: lastItem.id,
            })
          : null,
    },
  };
};

type CreateActivityInput = {
  workspaceId: string;
  boardId?: string | null;
  actorId?: string | null;
  action: ActivityAction;
  entityType: ActivityEntityType;
  entityId: string;
  metadata?: Prisma.InputJsonValue;
};
 
export const createActivity = async (
  tx: Prisma.TransactionClient,
  data: CreateActivityInput,
) => {
  let metadata = data.metadata;
  if (data.entityType === "TASK" && data.boardId) {
    const task = await tx.task.findFirstOrThrow({
      where: { id: data.entityId, boardId: data.boardId },
      select: { taskKey: true, title: true },
    });
    metadata = { ...(metadata && typeof metadata === "object" ? metadata : {}),
      taskKey: task.taskKey, taskTitle: task.title };
  }
  if (data.entityType === "TASK" && data.actorId && metadata &&
      typeof metadata === "object" && !Array.isArray(metadata)) {
    const actor = await tx.user.findUniqueOrThrow({
      where: { id: data.actorId }, select: { name: true },
    });
    metadata = { ...metadata, actorName: actor.name };
  }
  return tx.activityLog.create({
    data: {
      workspaceId: data.workspaceId,
      boardId: data.boardId ?? null,
      actorId: data.actorId ?? null,
      action: data.action,
      entityType: data.entityType,
      entityId: data.entityId,
      ...(metadata !== undefined ? { metadata } : {}),
    },
  });
};


export const getWorkspaceActivity = (
  workspaceId: string,
  userId: string,
  query: ActivityFeedQuery,
) =>
  getActivityFeed(
    { kind: "workspace", workspaceId },
    userId,
    query,
  );

export const getBoardActivity = (
  workspaceId: string,
  boardId: string,
  userId: string,
  query: ActivityFeedQuery,
) =>
  getActivityFeed(
    { kind: "board", workspaceId, boardId },
    userId,
    query,
  );

export const getTaskActivity = (
  workspaceId: string,
  boardId: string,
  taskId: string,
  userId: string,
  query: ActivityFeedQuery,
) =>
  getActivityFeed(
    { kind: "task", workspaceId, boardId, taskId },
    userId,
    query,
  );
