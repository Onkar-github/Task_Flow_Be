import type { Prisma } from "../../generated/prisma/client.js";

// Notifications have polymorphic targets. Remove links while their owning
// board is still known, leaving activity IDs and snapshots intact.
export function clearTargetNotifications(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  entityType: "TASK" | "COLUMN",
  entityId: string,
) {
  return tx.notification.deleteMany({
    where: {
      workspaceId,
      OR: [{ entityType, entityId }, { activity: { workspaceId, entityType, entityId } }],
    },
  });
}

export function clearBoardNotifications(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  boardId: string,
) {
  // A single statement also handles boards too large for an IN parameter list.
  return tx.$executeRaw`
    DELETE FROM "Notification" n
    WHERE n."workspaceId" = ${workspaceId}::uuid AND (
      (n."entityType" = 'BOARD' AND n."entityId" = ${boardId}::uuid)
      OR (n."entityType" = 'TASK' AND n."entityId" IN
        (SELECT id FROM "Task" WHERE "boardId" = ${boardId}::uuid))
      OR (n."entityType" = 'COLUMN' AND n."entityId" IN
        (SELECT id FROM "BoardColumn" WHERE "boardId" = ${boardId}::uuid))
      OR n."activityLogId" IN (
        SELECT id FROM "ActivityLog"
        WHERE "workspaceId" = ${workspaceId}::uuid AND "boardId" = ${boardId}::uuid
      )
    )
  `;
}
