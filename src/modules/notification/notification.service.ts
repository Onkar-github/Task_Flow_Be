import type {
  ActivityEntityType,
  Notification,
  NotificationType,
  Prisma,
} from "../../generated/prisma/client.js";
import { prisma } from "../../config/database.js";
import { AppError } from "../../utils/app-error.js";
import { emitNotificationToUser } from "../realtime/realtime.service.js";
import type { NotificationListQuery } from "./notification.validation.js";

type CreateNotificationInput = {
  workspaceId: string;
  recipientId: string;
  actorId?: string | null;
  activityLogId?: string | null;
  type: NotificationType;
  title: string;
  message: string;
  entityType?: ActivityEntityType | null;
  entityId?: string | null;
};

/**
 * Creates a notification inside the caller's transaction.
 * Use this from business services so notification creation commits or rolls
 * back together with the operation that caused it.
 */
export const createNotification = async (
  tx: Prisma.TransactionClient,
  data: CreateNotificationInput,
) => {
  return tx.notification.create({
    data: {
      workspaceId: data.workspaceId,
      recipientId: data.recipientId,
      actorId: data.actorId ?? null,
      activityLogId: data.activityLogId ?? null,
      type: data.type,
      title: data.title,
      message: data.message,
      entityType: data.entityType ?? null,
      entityId: data.entityId ?? null,
    },
  });
};

export const emitNotificationsAfterCommit = (
  notifications: readonly Notification[],
) => {
  for (const notification of notifications) {
    emitNotificationToUser(notification.recipientId, {
      id: notification.id,
      workspaceId: notification.workspaceId,
      recipientId: notification.recipientId,
      actorId: notification.actorId,
      activityLogId: notification.activityLogId,
      type: notification.type,
      title: notification.title,
      message: notification.message,
      entityType: notification.entityType,
      entityId: notification.entityId,
      isRead: notification.isRead,
      readAt: notification.readAt ? notification.readAt.toISOString() : null,
      createdAt: notification.createdAt.toISOString(),
    });
  }
};

type NotificationCursor = {
  createdAt: string;
  id: string;
};

const encodeCursor = (cursor: NotificationCursor): string =>
  Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");

const decodeCursor = (value: string): NotificationCursor => {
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
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        decoded.id,
      )
    ) {
      throw new Error("Invalid cursor payload");
    }

    return {
      createdAt: new Date(decoded.createdAt).toISOString(),
      id: decoded.id,
    };
  } catch {
    throw new AppError("Invalid notification cursor", 400);
  }
};

const notificationInclude = {
  actor: {
    select: {
      id: true,
      name: true,
      email: true,
    },
  },
  workspace: {
    select: {
      id: true,
      name: true,
      slug: true,
    },
  },
} satisfies Prisma.NotificationInclude;

export const getNotifications = async (
  recipientId: string,
  query: NotificationListQuery,
) => {
  const cursor = query.cursor ? decodeCursor(query.cursor) : undefined;

  const where: Prisma.NotificationWhereInput = {
    recipientId,
    ...(query.isRead !== undefined ? { isRead: query.isRead } : {}),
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

  const records = await prisma.notification.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: query.limit + 1,
    include: notificationInclude,
  });

  const hasMore = records.length > query.limit;
  const items = hasMore ? records.slice(0, query.limit) : records;
  const lastItem = items.at(-1);

  // Resolve all targets in one query, without exposing tasks after membership loss.
  const ids = items.flatMap(n => n.entityType === "TASK" && n.entityId ? [n.entityId] : []);
  const targets = ids.length ? await prisma.task.findMany({
    where: {
      id: { in: ids },
      board: { archivedAt: null, workspace: { members: { some: { userId: recipientId } } } },
    },
    select: { id: true, taskKey: true, title: true, boardId: true, board: { select: { workspaceId: true } } },
  }) : [];
  const byId = new Map(targets.map(t => [t.id, t]));

  return {
    ...(!cursor && { totalCount: await prisma.notification.count({ where: { recipientId } }) }),
    items: items.map(n => {
      const target = n.entityType === "TASK" && n.entityId ? byId.get(n.entityId) : null;
      return { ...n, task: target && target.board.workspaceId === n.workspaceId
        ? { id: target.id, taskKey: target.taskKey, title: target.title, boardId: target.boardId }
        : null };
    }),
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

export const getUnreadNotificationCount = async (recipientId: string) => {
  return prisma.notification.count({
    where: {
      recipientId,
      isRead: false,
    },
  });
};

export const markNotificationAsRead = async (
  recipientId: string,
  notificationId: string,
) => {
  const updated = await prisma.notification.updateMany({
    where: {
      id: notificationId,
      recipientId,
      isRead: false,
    },
    data: {
      isRead: true,
      readAt: new Date(),
    },
  });

  const notification = await prisma.notification.findFirst({
    where: {
      id: notificationId,
      recipientId,
    },
    include: notificationInclude,
  });

  if (!notification) {
    throw new AppError("Notification not found", 404);
  }

  return {
    notification,
    alreadyRead: updated.count === 0,
  };
};

export const markAllNotificationsAsRead = async (recipientId: string) => {
  const result = await prisma.notification.updateMany({
    where: {
      recipientId,
      isRead: false,
    },
    data: {
      isRead: true,
      readAt: new Date(),
    },
  });

  return { updatedCount: result.count };
};

export const deleteNotification = async (
  recipientId: string,
  notificationId: string,
) => {
  const result = await prisma.notification.deleteMany({
    where: {
      id: notificationId,
      recipientId,
    },
  });

  if (result.count === 0) {
    throw new AppError("Notification not found", 404);
  }

  return { deleted: true };
};
