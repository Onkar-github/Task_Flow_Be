CREATE TABLE "AiUsageLog" (
  id UUID PRIMARY KEY,
  "workspaceId" UUID NOT NULL REFERENCES "Workspace"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  "userId" UUID NOT NULL,
  "boardId" UUID NOT NULL,
  operation TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING',
  "inputTokens" INTEGER,
  "outputTokens" INTEGER,
  "totalTokens" INTEGER,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finishedAt" TIMESTAMP(3)
);
CREATE INDEX "AiUsageLog_workspaceId_createdAt_idx" ON "AiUsageLog" ("workspaceId","createdAt");
CREATE INDEX "AiUsageLog_userId_createdAt_idx" ON "AiUsageLog" ("userId","createdAt");
