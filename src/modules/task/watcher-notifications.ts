import type { Prisma } from "../../generated/prisma/client.js";

export async function watcherNotifications(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  actorId: string,
  input: { id: string; title: string } | Array<{ id: string; title: string }>,
  action: "updated" | "completed" | "reopened" | "deleted" | "unassigned",
  excluded: string[] = [],
  activityLogId: string | null = null,
) {
  const tasks = Array.isArray(input) ? input : [input];
  const titles = new Map(tasks.map(task => [task.id, task.title]));
  const watchers = await tx.taskWatcher.findMany({
    where: {
      taskId: { in: [...titles.keys()] }, userId: { notIn: [actorId, ...excluded] },
      user: { memberships: { some: { workspaceId } } },
    },
    select: { taskId: true, userId: true },
  });
  if (!watchers.length) return [];
  return tx.notification.createManyAndReturn({
    data: watchers.map(({ userId, taskId }) => ({
      workspaceId, actorId, activityLogId, recipientId: userId, type: "TASK_WATCHED_UPDATE",
      title: "Watched task " + action,
      message: '"' + titles.get(taskId) + '" was ' + action + '.',
      entityType: "TASK", entityId: action === "deleted" ? null : taskId,
    })),
  });
}
