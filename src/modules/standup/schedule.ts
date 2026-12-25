import { prisma } from "../../config/database.js";
import type { Prisma, StandupGroup } from "../../generated/prisma/client.js";
import { emitNotificationsAfterCommit } from "../notification/notification.service.js";
import { lockWorkspace } from "../workspace/workspace.authorization.js";

const dayMs = 86400000;

// PostgreSQL converts each local clock time independently across DST changes.
export async function schedule(tx: Prisma.TransactionClient, group: StandupGroup, since: Date, includeToday = true) {
  const slots = await tx.$queryRaw<{ day: string; start: Date; cutoff: Date }[]>`
    WITH slots AS (
      SELECT local_day::date::text AS day,
        (local_day::date + ${group.time}::time) AT TIME ZONE ${group.zone} AS cutoff
      FROM generate_series(
        (${since}::timestamptz AT TIME ZONE ${group.zone})::date - 8,
        (now() AT TIME ZONE ${group.zone})::date + 7, '1 day'::interval) local_day
      WHERE extract(dow FROM local_day)::int = ANY(${group.days}::int[])
    )
    SELECT * FROM (SELECT day, cutoff, lag(cutoff) OVER (ORDER BY cutoff) AS start FROM slots) s
    WHERE cutoff >= ${since}::timestamptz OR (${includeToday}::boolean AND day = (now() AT TIME ZONE ${group.zone})::date::text)`;
  await tx.standupMeeting.createMany({
    data: slots.map((slot) => ({
      ...slot,
      groupId: group.id,
      boards: group.boards,
      participants: group.participants,
      reminded: slot.cutoff < group.createdAt,
    })),
    skipDuplicates: true,
  });
}

export async function tick(now = new Date()) {
  const expiry = new Date(+now - 90 * dayMs);
  await prisma.standupMeeting.deleteMany({ where: { cutoff: { lt: expiry } } });
  await prisma.standupRecap.deleteMany({ where: { day: { lt: expiry.toISOString().slice(0, 10) } } });
  await prisma.standupBlocker.deleteMany({ where: { resolvedAt: { lt: expiry } } });
  await prisma.notification.deleteMany({ where: { type: "STANDUP_REMINDER", createdAt: { lt: expiry } } });
  const groups = await prisma.standupGroup.findMany({
    where: { active: true },
    include: { meetings: { orderBy: { cutoff: "desc" }, take: 1, select: { cutoff: true } } },
  });
  for (const group of groups) {
    const latest = group.meetings[0]?.cutoff;
    if (!latest || +latest < +now + dayMs) {
      await prisma.$transaction(async (tx) => {
        await lockWorkspace(tx, group.workspaceId);
        const current = await tx.standupGroup.findFirst({ where: { id: group.id, active: true } });
        if (current) await schedule(tx, current, new Date(Math.max(+(latest ?? group.createdAt), +expiry)), false);
      });
    }
  }
  const due = await prisma.standupMeeting.findMany({
    where: { reminded: false, cutoff: { lte: now }, group: { active: true } },
    include: { group: true },
  });
  for (const meeting of due) {
    const { workspaceId, name } = meeting.group;
    const notices = await prisma.$transaction(async (tx) => {
      await lockWorkspace(tx, workspaceId);
      const claimed = await tx.standupMeeting.updateMany({
        where: { id: meeting.id, reminded: false, group: { active: true } },
        data: { reminded: true },
      });
      if (!claimed.count || +now - +meeting.cutoff >= dayMs) return [];
      const current = await tx.standupGroup.findUnique({ where: { id: meeting.groupId } });
      if (!current?.reminders) return [];
      const sent = await tx.standupUpdate.findMany({
        where: { meetingId: meeting.id },
        select: { userId: true },
      });
      const users = await tx.workspaceMember.findMany({
        where: {
          workspaceId,
          role: { not: "VIEWER" },
          userId: { in: meeting.participants, notIn: sent.map((u) => u.userId) },
        },
      });
      if (!users.length) return [];
      return tx.notification.createManyAndReturn({
        data: users.map((user) => ({
          workspaceId,
          recipientId: user.userId,
          type: "STANDUP_REMINDER" as const,
          title: "Share your standup update",
          message: name + " · " + meeting.day + " · Open Standups to submit.",
        })),
      });
    });
    emitNotificationsAfterCommit(notices);
  }
}

export function startStandups() {
  let running: Promise<void> | undefined;
  let ready = false;
  let warned = false;
  async function checkAndRun() {
    if (!ready) {
      const [status] = await prisma.$queryRaw<
        { ok: boolean }[]
      >`SELECT to_regclass('"StandupGroup"') IS NOT NULL AS ok`;
      ready = status?.ok ?? false;
      if (!ready) {
        if (!warned) console.warn("Standups disabled until Prisma migrations are deployed.");
        warned = true;
        return;
      }
    }
    await tick();
  }
  function run() {
    if (!running)
      running = checkAndRun()
        .catch(() => console.error("Standup scheduling failed. Check migrations and database access."))
        .finally(() => {
          running = undefined;
        });
  }
  run();
  const timer = setInterval(run, 30000);
  return async () => {
    clearInterval(timer);
    await running;
  };
}
