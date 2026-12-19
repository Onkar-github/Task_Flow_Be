import { prisma } from "../../config/database.js";
import { AppError } from "../../utils/app-error.js";
import { handlePrismaError } from "../../utils/prisma-error.js";
import { lockWorkspace, requireWorkspaceRole } from "../workspace/workspace.authorization.js";
import { emitLabelsChanged } from "../realtime/realtime.service.js";

type Input = { name: string; color: string };
type Mutation = { kind: "create"; input: Input }
  | { kind: "update"; id: string; input: Partial<Input> }
  | { kind: "delete"; id: string };

export const listLabels = (workspaceId: string, actorId: string) =>
  prisma.$transaction(async tx => {
    await requireWorkspaceRole(tx, actorId, workspaceId, ["OWNER", "ADMIN", "MEMBER", "VIEWER"]);
    return tx.label.findMany({ where: { workspaceId }, orderBy: { name: "asc" } });
  });

export async function changeLabel(workspaceId: string, actorId: string, op: Mutation) {
  const result = await prisma.$transaction(async tx => {
    await lockWorkspace(tx, workspaceId);
    await requireWorkspaceRole(tx, actorId, workspaceId, ["OWNER", "ADMIN"]);
    if (op.kind === "create") return tx.label.create({ data: { ...op.input, workspaceId } });

    const where = { id: op.id, workspaceId };
    const label = await tx.label.findFirst({ where });
    if (!label) throw new AppError("Label not found", 404);
    if (op.kind === "update") return tx.label.update({ where, data: op.input });

    // Preserve the name in task history before ON DELETE SET NULL clears references.
    const tasks = await tx.task.findMany({
      where: { labelId: label.id, board: { workspaceId } },
      select: { id: true, boardId: true },
    });
    if (tasks.length) {
      const actor = await tx.user.findUniqueOrThrow({ where: { id: actorId }, select: { name: true } });
      await tx.activityLog.createMany({ data: tasks.map(task => ({
        workspaceId, boardId: task.boardId, actorId, entityId: task.id,
        entityType: "TASK", action: "TASK_UPDATED",
        metadata: { actorName: actor.name, changes: {
          labelId: { old: label.id, new: null }, label: { old: label.name, new: null },
        } },
      })) });
    }
    return tx.label.delete({ where });
  }).catch(error => handlePrismaError(error, {
    P2002: { statusCode: 409, message: "Label name already exists in this workspace" },
  }));
  emitLabelsChanged(workspaceId, result.id);
  return result;
}
