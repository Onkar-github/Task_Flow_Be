BEGIN;
ALTER TYPE "ActivityAction" ADD VALUE 'WATCHER_ADDED';
ALTER TYPE "ActivityAction" ADD VALUE 'WATCHER_REMOVED';
ALTER TYPE "NotificationType" ADD VALUE 'TASK_WATCHED_UPDATE';

CREATE TABLE "Label" (
  id UUID PRIMARY KEY,
  "workspaceId" UUID NOT NULL REFERENCES "Workspace"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  name TEXT NOT NULL,
  color TEXT NOT NULL
);
CREATE UNIQUE INDEX "Label_workspaceId_name_lower_key" ON "Label" ("workspaceId", lower(name));

ALTER TABLE "Task"
  ADD COLUMN "estimatedMinutes" INTEGER CHECK ("estimatedMinutes" > 0 AND "estimatedMinutes" % 15 = 0),
  ADD COLUMN "labelId" UUID REFERENCES "Label"(id) ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "Task_labelId_idx" ON "Task" ("labelId");

CREATE TABLE "TaskWatcher" (
  "taskId" UUID NOT NULL REFERENCES "Task"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  "userId" UUID NOT NULL REFERENCES "User"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("taskId", "userId")
);
CREATE INDEX "TaskWatcher_userId_idx" ON "TaskWatcher" ("userId");

-- Existing tasks get the same defaults as new tasks, only for current members.
INSERT INTO "TaskWatcher" ("taskId", "userId")
SELECT t.id, m."userId" FROM "Task" t
JOIN "Board" b ON b.id = t."boardId"
JOIN "WorkspaceMember" m ON m."workspaceId" = b."workspaceId"
  AND m."userId" IN (t."createdById", t."assigneeId");
COMMIT;
