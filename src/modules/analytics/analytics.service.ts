import { prisma } from "../../config/database.js";
import { AppError } from "../../utils/app-error.js";
import { requireWorkspaceRole } from "../workspace/workspace.authorization.js";
import { dueWhere, taskWhere, type TaskQuery } from "../task/task-query.js";

const workload = () => ({
  totalTasks: 0, openTasks: 0, completedTasks: 0, overdueTasks: 0,
  remainingEstimatedHours: 0, unestimatedTasks: 0,
});

export async function getBoardAnalytics(
  workspaceId: string,
  boardId: string,
  userId: string,
  filters: TaskQuery = {},
) {
  return prisma.$transaction(async tx => {
    await requireWorkspaceRole(tx, userId, workspaceId, ["OWNER", "ADMIN", "MEMBER", "VIEWER"]);
    const board = await tx.board.findFirst({
      where: { id: boardId, workspaceId, archivedAt: null },
      select: {
        id: true, name: true,
        columns: {
          select: { id: true, name: true, category: true },
          orderBy: [{ position: "asc" }, { id: "asc" }],
        },
      },
    });
    if (!board) throw new AppError("Board not found", 404);

    const asOf = new Date();
    const where = taskWhere(boardId, filters, asOf);
    // PostgreSQL aggregates matching tasks. No task bodies or per-user queries.
    const groups = await tx.task.groupBy({
      by: ["columnId", "priority", "assigneeId"],
      where,
      _count: { _all: true, estimatedMinutes: true },
      _sum: { estimatedMinutes: true },
    });
    const overdue = await tx.task.groupBy({
      by: ["assigneeId"],
      where: { AND: [where, dueWhere("OVERDUE", asOf)] },
      _count: { _all: true },
    });
    const upcomingTasks = await tx.task.count({
      where: { AND: [where, dueWhere("UPCOMING", asOf)] },
    });

    const ids = new Set(groups.flatMap(g => g.assigneeId ? [g.assigneeId] : []));
    const people = ids.size ? await tx.user.findMany({
      where: { id: { in: [...ids] } },
      select: { id: true, name: true },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    }) : [];
    const assignments = new Map(people.map(person => [
      person.id, { userId: person.id, name: person.name, ...workload() },
    ]));
    const unassignedWorkload = workload();
    const forUser = (id: string | null) => id ? assignments.get(id)! : unassignedWorkload;

    const columns = board.columns.map(({ id, name, category }) =>
      ({ columnId: id, name, category, taskCount: 0 }));
    const byColumn = new Map(columns.map(c => [c.columnId, c]));
    const workflow = { TODO: 0, IN_PROGRESS: 0, DONE: 0 };
    const priority = { LOW: 0, MEDIUM: 0, HIGH: 0, URGENT: 0 };
    let totalMinutes = 0;
    let completedMinutes = 0;
    let unestimatedTasks = 0;
    let overdueTasks = 0;
    for (const group of groups) {
      const column = byColumn.get(group.columnId)!;
      const bucket = forUser(group.assigneeId);
      const count = group._count._all;
      const unknown = count - group._count.estimatedMinutes;
      const minutes = group._sum.estimatedMinutes ?? 0;
      column.taskCount += count;
      workflow[column.category] += count;
      priority[group.priority] += count;
      bucket.totalTasks += count;
      bucket.unestimatedTasks += unknown;
      unestimatedTasks += unknown;
      totalMinutes += minutes;
      if (column.category === "DONE") {
        bucket.completedTasks += count;
        completedMinutes += minutes;
      } else {
        bucket.openTasks += count;
        bucket.remainingEstimatedHours += minutes / 60;
      }
    }
    for (const group of overdue) {
      forUser(group.assigneeId).overdueTasks = group._count._all;
      overdueTasks += group._count._all;
    }
    const openTasks = workflow.TODO + workflow.IN_PROGRESS;
    const totalTasks = openTasks + workflow.DONE;
    return {
      boardId: board.id, boardName: board.name, isArchived: false, asOf,
      summary: {
        totalTasks, openTasks, completedTasks: workflow.DONE,
        completionPercentage: totalTasks ? Math.round(10000 * workflow.DONE / totalTasks) / 100 : 0,
        unassignedTasks: unassignedWorkload.totalTasks, overdueTasks, upcomingTasks,
      },
      workflow, columns, priority,
      assigneeWorkload: [...assignments.values()],
      unassignedWorkload,
      estimation: {
        totalEstimatedHours: totalMinutes / 60,
        completedEstimatedHours: completedMinutes / 60,
        remainingEstimatedHours: (totalMinutes - completedMinutes) / 60,
        unestimatedTasks,
      },
    };
  }, { isolationLevel: "RepeatableRead" });
}
