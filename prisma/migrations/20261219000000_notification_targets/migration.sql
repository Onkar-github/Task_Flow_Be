BEGIN;
CREATE INDEX "Notification_workspaceId_entityType_entityId_idx"
    ON "Notification" ("workspaceId", "entityType", "entityId");

-- Clean up legacy links only when the operational target no longer exists.
-- Leave unlinked notices, member events and retained activity untouched.
DELETE FROM "Notification" n
WHERE n."entityId" IS NOT NULL AND (
  (n."entityType" = 'TASK' AND NOT EXISTS (SELECT FROM "Task" t WHERE t.id = n."entityId"))
  OR (n."entityType" = 'COLUMN' AND NOT EXISTS (SELECT FROM "BoardColumn" c WHERE c.id = n."entityId"))
  OR (n."entityType" = 'BOARD' AND NOT EXISTS (SELECT FROM "Board" b WHERE b.id = n."entityId"))
);
COMMIT;
