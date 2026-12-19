import { prisma } from "../../config/database.js";
import { AppError } from "../../utils/app-error.js";
import { createActivity } from "../activity/activity.service.js";
import { emitBoardEvent } from "../realtime/realtime.service.js";
import { requireWorkspaceRole } from "../workspace/workspace.authorization.js";
import { requireBoardRole } from "./task.service.js";

type Scope = { workspaceId: string; boardId: string; taskId: string; actorId: string };
const all = ["OWNER", "ADMIN", "MEMBER", "VIEWER"] as const;

export async function watchers(
  { workspaceId, boardId, taskId, actorId }: Scope,
  op?: { userId: string; subscribe: boolean },
) {
  const { users, changed } = await prisma.$transaction(async tx => {
    const other = op && op.userId !== actorId;
    await requireBoardRole(tx, workspaceId, boardId, actorId,
      !other ? all : op.subscribe ? ["OWNER", "ADMIN", "MEMBER"] : ["OWNER", "ADMIN"],
      !!op);
    const task = await tx.task.findFirst({ where: { id: taskId, boardId }, select: { id: true } });
    if (!task) throw new AppError("Task not found", 404);

    let changed = false;
    if (op) {
      const { userId, subscribe } = op;
      await requireWorkspaceRole(tx, userId, workspaceId, all);
      const key = { taskId, userId };
      const result = subscribe
        ? await tx.taskWatcher.createMany({ data: [key], skipDuplicates: true })
        : await tx.taskWatcher.deleteMany({ where: key });
      changed = result.count > 0;
      if (changed && other) {
        const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { name: true } });
        await createActivity(tx, {
          workspaceId, boardId, actorId, entityId: taskId, entityType: "TASK",
          action: subscribe ? "WATCHER_ADDED" : "WATCHER_REMOVED",
          metadata: { watcherId: userId, watcherName: user.name },
        });
      }
    }
    const users = await tx.user.findMany({
      where: { watchedTasks: { some: { taskId } }, memberships: { some: { workspaceId } } },
      select: { id: true, name: true }, orderBy: [{ name: "asc" }, { id: "asc" }],
    });
    return { users, changed };
  });
  if (changed) emitBoardEvent("task:updated", {
    workspaceId, boardId, actorId, entityId: taskId, metadata: { changedFields: ["watchers"] },
  });
  return users;
}
