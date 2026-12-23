import { prisma } from "../../config/database.js";
import { AppError } from "../../utils/app-error.js";
import { requireWorkspaceRole } from "../workspace/workspace.authorization.js";

const readers = ["OWNER", "ADMIN", "MEMBER", "VIEWER"] as const;
const day = 86400000;

export function completionTrends(workspaceId: string, boardId: string, userId: string) {
  return prisma.$transaction(async tx => {
    await requireWorkspaceRole(tx, userId, workspaceId, readers);
    const board = await tx.board.findFirst({
      where: { workspaceId, id: boardId, archivedAt: null }, select: { createdAt: true },
    });
    if (!board) throw new AppError("Board not found", 404);
    const asOf = new Date();
    const start = new Date(asOf);
    start.setUTCHours(0, 0, 0, 0);
    start.setUTCDate(start.getUTCDate() - 6);
    // A legacy move has no reliable category. Never infer completion from a column name.
    const rows = await tx.$queryRaw<{date: string; events: number; legacy: boolean}[]>`
      SELECT to_char("createdAt", 'YYYY-MM-DD') AS date,
        count(*) FILTER (WHERE metadata @> '{"workflowVersion":1,"completionEvent":true}')::int AS events,
        bool_or(metadata->>'workflowVersion' IS DISTINCT FROM '1') AS legacy
      FROM "ActivityLog"
      WHERE "workspaceId" = ${workspaceId}::uuid AND "boardId" = ${boardId}::uuid
        AND action IN ('TASK_CREATED','TASK_MOVED')
        AND "createdAt" >= ${start} AND "createdAt" <= ${asOf}
      GROUP BY 1
    `;
    const days = Array.from({ length: 7 }, (_, i) => {
      const date = new Date(+start + i * day).toISOString().slice(0, 10);
      const row = rows.find(r => r.date === date);
      return { date, completionEvents: row?.events ?? 0, incompleteHistory: row?.legacy ?? false };
    });
    return { boardId, asOf, timezone: "UTC", days,
      totalCompletionEvents: days.reduce((total, d) => total + d.completionEvents, 0) };
  }, { isolationLevel: "RepeatableRead" });
}

function totals() {
  return { totalTasks: 0, openTasks: 0, completedTasks: 0, overdueTasks: 0, upcomingTasks: 0,
    unassignedTasks: 0, unestimatedTasks: 0, totalEstimatedHours: 0, remainingEstimatedHours: 0 };
}

function progress(t: ReturnType<typeof totals>) {
  return { ...t, completionPercentage: t.totalTasks ? Math.round(10000 * t.completedTasks / t.totalTasks) / 100 : 0 };
}

type Group = {
  boardId: string; userId: string | null; name: string | null;
  count: number; completed: number; overdue: number; upcoming: number;
  unknown: number; minutes: number; remaining: number;
};

export function workspaceAnalytics(workspaceId: string, userId: string) {
  return prisma.$transaction(async tx => {
    await requireWorkspaceRole(tx, userId, workspaceId, readers);
    const asOf = new Date();
    const until = new Date(+asOf + 7 * day);
    const boards = await tx.board.findMany({
      where: { workspaceId, archivedAt: null }, select: { id: true, name: true },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    });
    const byBoard = new Map(boards.map(b => [b.id, totals()]));
    const groups = await tx.$queryRaw<Group[]>`
      SELECT t."boardId", t."assigneeId" AS "userId", u.name,
        count(*)::int AS count,
        count(*) FILTER (WHERE c.category = 'DONE')::int AS completed,
        count(*) FILTER (WHERE c.category <> 'DONE' AND t."dueDate" < ${asOf})::int AS overdue,
        count(*) FILTER (WHERE c.category <> 'DONE' AND t."dueDate" BETWEEN ${asOf} AND ${until})::int AS upcoming,
        count(*) FILTER (WHERE t."estimatedMinutes" IS NULL)::int AS unknown,
        coalesce(sum(t."estimatedMinutes"),0)::float8 AS minutes,
        coalesce(sum(t."estimatedMinutes") FILTER (WHERE c.category <> 'DONE'),0)::float8 AS remaining
      FROM "Task" t JOIN "Board" b ON b.id = t."boardId"
      JOIN "BoardColumn" c ON c.id = t."columnId" AND c."boardId" = b.id
      LEFT JOIN "User" u ON u.id = t."assigneeId"
      WHERE b."workspaceId" = ${workspaceId}::uuid AND b."archivedAt" IS NULL
      GROUP BY t."boardId", t."assigneeId", u.name
      ORDER BY u.name, t."assigneeId"
    `;
    const summary = totals();
    const unassignedWorkload = totals();
    const people = new Map<string, {userId: string; name: string} & ReturnType<typeof totals>>();
    for (const g of groups) {
      if (g.userId && !people.has(g.userId)) {
        people.set(g.userId, { userId: g.userId, name: g.name!, ...totals() });
      }
      const workload = g.userId ? people.get(g.userId)! : unassignedWorkload;
      for (const bucket of [summary, byBoard.get(g.boardId)!, workload]) {
        bucket.totalTasks += g.count;
        bucket.completedTasks += g.completed;
        bucket.openTasks += g.count - g.completed;
        bucket.overdueTasks += g.overdue;
        bucket.upcomingTasks += g.upcoming;
        bucket.unassignedTasks += g.userId ? 0 : g.count;
        bucket.unestimatedTasks += g.unknown;
        bucket.totalEstimatedHours += g.minutes / 60;
        bucket.remainingEstimatedHours += g.remaining / 60;
      }
    }
    return { workspaceId, asOf, activeBoardCount: boards.length, summary: progress(summary),
      boards: boards.map(b => ({ boardId: b.id, boardName: b.name, ...progress(byBoard.get(b.id)!) })),
      assigneeWorkload: [...people.values()], unassignedWorkload };
  }, { isolationLevel: "RepeatableRead" });
}
