-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'STANDUP_REMINDER';

-- CreateTable
CREATE TABLE "StandupGroup" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "zone" TEXT NOT NULL,
    "time" TEXT NOT NULL,
    "days" INTEGER[],
    "boards" UUID[],
    "participants" UUID[],
    "active" BOOLEAN NOT NULL DEFAULT true,
    "reminders" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StandupGroup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StandupMeeting" (
    "id" UUID NOT NULL,
    "groupId" UUID NOT NULL,
    "day" TEXT NOT NULL,
    "start" TIMESTAMP(3) NOT NULL,
    "cutoff" TIMESTAMP(3) NOT NULL,
    "boards" UUID[],
    "participants" UUID[],
    "reminded" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "StandupMeeting_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StandupUpdate" (
    "meetingId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "items" JSONB NOT NULL,
    "history" JSONB NOT NULL DEFAULT '[]',
    "privateNote" TEXT NOT NULL,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revisedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StandupUpdate_pkey" PRIMARY KEY ("meetingId","userId")
);

-- CreateTable
CREATE TABLE "StandupBlocker" (
    "id" UUID NOT NULL,
    "groupId" UUID NOT NULL,
    "authorId" UUID NOT NULL,
    "taskId" UUID NOT NULL,
    "prerequisiteId" UUID,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "resolvedBy" UUID,

    CONSTRAINT "StandupBlocker_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StandupRecap" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "scope" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "summary" TEXT NOT NULL,
    "notes" TEXT NOT NULL,
    "authorId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StandupRecap_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "StandupGroup_workspaceId_name_key" ON "StandupGroup"("workspaceId", "name");

-- CreateIndex
CREATE INDEX "StandupMeeting_cutoff_idx" ON "StandupMeeting"("cutoff");

-- CreateIndex
CREATE UNIQUE INDEX "StandupMeeting_groupId_day_key" ON "StandupMeeting"("groupId", "day");

-- CreateIndex
CREATE INDEX "StandupBlocker_groupId_resolvedAt_idx" ON "StandupBlocker"("groupId", "resolvedAt");

-- CreateIndex
CREATE UNIQUE INDEX "StandupRecap_workspaceId_day_scope_revision_key" ON "StandupRecap"("workspaceId", "day", "scope", "revision");

-- AddForeignKey
ALTER TABLE "StandupGroup" ADD CONSTRAINT "StandupGroup_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StandupMeeting" ADD CONSTRAINT "StandupMeeting_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "StandupGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StandupUpdate" ADD CONSTRAINT "StandupUpdate_meetingId_fkey" FOREIGN KEY ("meetingId") REFERENCES "StandupMeeting"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StandupBlocker" ADD CONSTRAINT "StandupBlocker_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "StandupGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StandupRecap" ADD CONSTRAINT "StandupRecap_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
