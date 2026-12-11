-- AlterTable
ALTER TABLE "BoardNote" ADD COLUMN "workspaceId" UUID;

UPDATE "BoardNote" AS note
SET "workspaceId" = board."workspaceId"
FROM "Board" AS board
WHERE note."boardId" = board."id";

DELETE FROM "BoardNote" WHERE "workspaceId" IS NULL;

ALTER TABLE "BoardNote" ALTER COLUMN "workspaceId" SET NOT NULL;

-- CreateIndex
CREATE INDEX "BoardNote_workspaceId_idx" ON "BoardNote"("workspaceId");

-- AddForeignKey
ALTER TABLE "BoardNote" ADD CONSTRAINT "BoardNote_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
