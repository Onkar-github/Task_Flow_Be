import type { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../utils/app-error.js";
import { z } from "zod";

export const selection = z.object({
  day: z.iso.date(),
  groupId: z.uuid().optional(),
  boardId: z.uuid().optional(),
});
export type Selection = z.infer<typeof selection>;
type SharedItem = { boardId: string; progress: string; plan: string; blocker: string };
export const scopeKey = (s: Selection) => [s.groupId ?? "all", s.boardId ?? "all"].join("/");

export async function report(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  userId: string,
  manager: boolean,
  scope: Selection,
) {
  const now = new Date();
  const meetings = await tx.standupMeeting.findMany({
    where: {
      day: scope.day,
      groupId: scope.groupId,
      group: { workspaceId },
      ...(scope.boardId ? { boards: { has: scope.boardId } } : {}),
    },
    include: { group: true, updates: true },
    orderBy: { cutoff: "asc" },
  });
  const boardIds = [...new Set(meetings.flatMap((m) => m.boards))].filter(
    (id) => !scope.boardId || id === scope.boardId,
  );
  const names = new Map(
    (
      await tx.board.findMany({
        where: { workspaceId, id: { in: boardIds } },
        select: { id: true, name: true },
      })
    ).map((b) => [b.id, b.name]),
  );
  const tasks = await tx.task.findMany({
    where: { board: { workspaceId, archivedAt: null } },
    select: {
      id: true,
      boardId: true,
      taskKey: true,
      title: true,
      assigneeId: true,
      estimatedMinutes: true,
      dueDate: true,
      priority: true,
      column: { select: { category: true } },
    },
    orderBy: { taskKey: "asc" },
  });
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const blockers = await tx.standupBlocker.findMany({
    where: { group: { workspaceId }, resolvedAt: null },
    orderBy: { createdAt: "asc" },
  });
  const handoffs = blockers.flatMap((b) => {
    const task = byId.get(b.taskId);
    const prerequisite = b.prerequisiteId ? byId.get(b.prerequisiteId) : undefined;
    if (
      !boardIds.includes(task?.boardId ?? "") &&
      !boardIds.includes(prerequisite?.boardId ?? "") &&
      !(meetings.some((m) => m.groupId === b.groupId) && !scope.boardId)
    )
      return [];
    return [{ ...b, task, prerequisite, ready: prerequisite?.column.category === "DONE" }];
  });
  const history = await tx.activityLog.findMany({
    where: {
      workspaceId,
      boardId: { in: boardIds },
      action: "TASK_MOVED",
      metadata: { path: ["transition"], equals: "COMPLETED" },
      createdAt: { lte: now },
    },
    select: { boardId: true, entityId: true, createdAt: true, metadata: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const seen = new Set<string>();
  const events = history.map((event) => {
    const meta = event.metadata as Record<string, unknown>;
    const rework = seen.has(event.entityId);
    seen.add(event.entityId);
    return {
      id: event.entityId,
      boardId: event.boardId,
      at: event.createdAt,
      rework,
      title: String(meta.taskTitle ?? byId.get(event.entityId)?.title ?? "Deleted task"),
      taskKey: String(meta.taskKey ?? byId.get(event.entityId)?.taskKey ?? ""),
      assigneeId: typeof meta.completedByAssignee === "string" ? meta.completedByAssignee : null,
      minutes: typeof meta.completedMinutes === "number" ? meta.completedMinutes : null,
    };
  });
  const sessions = meetings.map((m) => {
    const boards = m.boards.filter((id) => boardIds.includes(id));
    const until = new Date(Math.min(+now, +m.cutoff));
    const updates = m.updates.map((u) => ({
      ...u,
      privateNote: manager || u.userId === userId ? u.privateNote : undefined,
      history: (u.history as { revisedAt: string; items: { boardId: string }[] }[]).map((version) => ({
        revisedAt: version.revisedAt,
        items: version.items.filter((i) => boards.includes(i.boardId)),
      })),
      items: (u.items as SharedItem[]).filter((item) => boards.includes(item.boardId)),
    }));
    return {
      id: m.id,
      name: m.group.name,
      groupId: m.groupId,
      day: m.day,
      boards,
      boardNames: Object.fromEntries(boards.map((id) => [id, names.get(id) ?? "Former board"])),
      participants: m.participants,
      start: m.start,
      cutoff: m.cutoff,
      zone: m.group.zone,
      updates,
      completed: events.filter((e) => boards.includes(e.boardId!) && e.at >= m.start && e.at < until),
      later: events.filter(
        (e) => boards.includes(e.boardId!) && e.at >= m.cutoff && +e.at < +m.cutoff + 86400000,
      ),
    };
  });
  const memberNames = Object.fromEntries((await tx.user.findMany({
    where: { id: { in: [...new Set(sessions.flatMap(s => s.participants))] } },
    select: { id: true, name: true },
  })).map(user => [user.id, user.name]));
  const recaps = await tx.standupRecap.findMany({
    where: { workspaceId, day: scope.day, scope: scopeKey(scope) },
    orderBy: { revision: "desc" },
  });
  return { sessions, tasks, handoffs, recaps, boardIds, memberNames, asOf: now };
}

export function aiInput(data: Awaited<ReturnType<typeof report>>) {
  if (!data.sessions.length) throw new AppError("Choose a scheduled standup", 400);
  const done = new Map(
    data.sessions.flatMap((s) => s.completed.filter((e) => !e.rework).map((e) => [e.id, e] as const)),
  );
  const metrics = {
    submitted: data.sessions.reduce((sum,s)=>sum+s.updates.length,0),
    completed: done.size,
    estimatedHours: [...done.values()].reduce((sum, e) => sum + (e.minutes ?? 0), 0) / 60,
  };
  const boardDetails = data.boardIds.map(boardId => {
    const sessions = data.sessions.filter(s => s.boards.includes(boardId));
    const completions = [...new Map(sessions.flatMap(s => s.completed.filter(e => e.boardId === boardId && !e.rework).map(e => [e.id, e] as const))).values()];
    const boardUpdates = sessions.flatMap(s => s.updates.flatMap(u =>
      u.items.filter(i => i.boardId === boardId).map(i => ({
        member: data.memberNames?.[u.userId] ?? "Former member",
        progress: i.progress,
        plan: i.plan,
        blocker: i.blocker,
      }))));
    return {
      board: sessions[0]?.boardNames[boardId] ?? "Former board",
      completed: completions.map(e => ({ task: e.taskKey, title: e.title, estimateHours: e.minutes == null ? null : e.minutes / 60 })),
      rework: [...new Set(sessions.flatMap(s=>s.completed.filter(e=>e.boardId===boardId&&e.rework).map(e=>e.taskKey)))],
      estimatedHours: completions.reduce((sum, e) => sum + (e.minutes ?? 0), 0) / 60,
      updates: boardUpdates,
      blockers: data.handoffs.filter(b => (b.task && data.boardIds.includes(b.task.boardId)
        ? b.task.boardId : b.prerequisite?.boardId) === boardId).map(b => ({
        task: b.task?.taskKey, waitingOn: b.prerequisite?.taskKey, reason: b.reason, ready: b.ready,
      })),
      later: [...new Set(sessions.flatMap(s => s.later.filter(e => e.boardId === boardId).map(e => e.taskKey)))],
    };
  });
  const pending = data.sessions.reduce((sum,s) => sum + s.participants.filter(id => !s.updates.some(u => u.userId === id)).length,0);
  const input = JSON.stringify({
    metrics: { ...metrics, pending },
    boards: boardDetails,
  });
  if (input.length > 16000) throw new AppError("Choose a smaller group or board for this AI draft.", 400);
  const fixture = {
    boards: boardDetails.map(b => ({
      board: b.board,
      progress: b.updates.filter(u => u.progress).map(u => u.member + " · " + u.progress),
      plans: b.updates.flatMap(u => u.plan.split(/\n+/).filter(line => line.trim()).map(line => u.member + " · " + line)),
    })),
    actions: data.handoffs.slice(0, 3).map(b =>
      (b.ready ? "Verify " : "Review the blocker for ") + (b.task?.taskKey ?? "the affected task") +
      (b.prerequisite ? " with " + b.prerequisite.taskKey : "")),
  };
  return { input, metrics, pending, boardDetails, fixture, handoffs: data.handoffs };
}

const points = z.array(z.string().trim().min(1));
export const recapSchema = z.strictObject({
  boards: z.array(z.strictObject({ board: z.string(), progress: points, plans: points })),
  actions: points.max(3),
});

// Build headings, totals and dependencies from the original report for both providers.
export function formatRecap(source: ReturnType<typeof aiInput>, draft: z.infer<typeof recapSchema>) {
  const { metrics, pending, boardDetails, fixture, handoffs } = source;
  const lines = [
    "Executive summary",
    `- The team submitted ${metrics.submitted} of ${metrics.submitted + pending} updates. ` +
      `${metrics.completed} ${metrics.completed === 1 ? "task was" : "tasks were"} completed (${metrics.estimatedHours} estimated hours).`,
  ];
  function section(title: string, items: string[]) {
    const clean = [...new Set(items.map(item => item.replace(/\s+/g, " ").trim()).filter(Boolean))];
    if (clean.length) lines.push(title, ...clean.map(item => "- " + item));
  }
  const blocked: string[] = [];
  const ready: string[] = [];
  for (const handoff of handoffs) {
    const task = handoff.task?.taskKey ?? "Task unavailable";
    const prerequisite = handoff.prerequisite?.taskKey;
    if (handoff.ready && prerequisite) {
      ready.push(`${prerequisite} is complete. Verify that ${task} can resume.`);
    } else {
      blocked.push([task, prerequisite && "Waiting on " + prerequisite, handoff.reason].filter(Boolean).join(" · "));
    }
  }
  boardDetails.forEach((board, index) => {
    const fallback = fixture.boards[index]!;
    const summary = draft.boards.find(item => item.board === board.board);
    const start = lines.length;
    lines.push("", "Board · " + board.board);
    if (fallback.plans.length) section("Today’s focus", summary?.plans.length ? summary.plans : fallback.plans);
    section("Completed", board.completed.map(t => [t.task, t.title].filter(Boolean).join(" · ")));
    section("Rework", board.rework);
    if (fallback.progress.length) section("Progress", summary?.progress.length ? summary.progress : fallback.progress);
    for (const update of board.updates) {
      if (update.blocker) blocked.push([board.board, update.member, update.blocker].join(" · "));
    }
    section("Completed after standup", board.later);
    if (start + 2 === lines.length) lines.splice(start);
  });
  section("Blockers & dependencies", blocked);
  section("Ready to verify", ready);
  section("AI recommendations", draft.actions);
  const summary = lines.join("\n");
  if (summary.length > 5000) throw new AppError("This recap is too long. Select a smaller group or board.", 400);
  return summary;
}
