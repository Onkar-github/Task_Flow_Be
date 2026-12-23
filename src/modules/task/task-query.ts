import { z } from "zod";
import { ColumnCategory, TaskPriority, type Prisma } from "../../generated/prisma/client.js";

const values = <T extends z.ZodType<string>>(item: T) =>
  z.preprocess(raw => {
    const parts = Array.isArray(raw) ? raw : [raw];
    return parts.flatMap(part => typeof part === "string"
      ? part.split(",").map(value => value.trim())
      : [part]);
  }, z.array(item).min(1).max(100))
    .transform(list => [...new Set(list)])
    .optional();

const instant = z.iso.datetime({ offset: true }).pipe(z.coerce.date()).optional();
const idList = values(z.uuid());
const due = z.enum(["OVERDUE", "TODAY", "UPCOMING", "NO_DUE_DATE"]);
export const taskQuerySchema = z.strictObject({
  columnId: idList,
  assigneeId: idList,
  unassigned: z.enum(["true", "false"]).transform(value => value === "true").optional(),
  priority: values(z.enum(TaskPriority)),
  category: values(z.enum(ColumnCategory)),
  labelId: idList,
  labelIds: idList,
  estimate: z.enum(["SET", "MISSING"]).optional(),
  due: values(due),
  dueFrom: instant,
  dueTo: instant,
  search: z.string().trim().min(1).max(150).optional(),
}).refine(q => !q.dueFrom || !q.dueTo || q.dueFrom <= q.dueTo, {
  message: "dueTo must be at or after dueFrom", path: ["dueTo"],
}).refine(q => !(q.assigneeId && q.unassigned), {
  message: "Choose assigneeId or unassigned=true", path: ["assigneeId"],
}).refine(q => !(q.labelId && q.labelIds), {
  message: "Use either labelId or labelIds", path: ["labelId"],
});

export type TaskQuery = z.infer<typeof taskQuerySchema>;

const day = 86_400_000;
export function dueWhere(kind: z.infer<typeof due>, now: Date): Prisma.TaskWhereInput {
  const open = { category: { not: ColumnCategory.DONE } };
  switch (kind) {
    case "OVERDUE":
      return { column: open, dueDate: { lt: now } };
    case "UPCOMING":
      return { column: open, dueDate: { gte: now, lte: new Date(now.getTime() + 7 * day) } };
    case "TODAY": {
      const start = new Date(now);
      start.setUTCHours(0, 0, 0, 0);
      return { dueDate: { gte: start, lt: new Date(start.getTime() + day) } };
    }
    case "NO_DUE_DATE":
      return { dueDate: null };
  }
}

// Combine distinct predicates with AND so text search and multiple due
// choices retain independent OR groups. Scope cannot be supplied by the query.
export function taskWhere(boardId: string, q: TaskQuery, now: Date): Prisma.TaskWhereInput {
  const and: Prisma.TaskWhereInput[] = [];
  const labels = q.labelId ?? q.labelIds;
  if (q.columnId) and.push({ columnId: { in: q.columnId } });
  if (q.category) and.push({ column: { category: { in: q.category } } });
  if (q.priority) and.push({ priority: { in: q.priority } });
  if (q.assigneeId) and.push({ assigneeId: { in: q.assigneeId } });
  if (q.unassigned !== undefined) and.push({ assigneeId: q.unassigned ? null : { not: null } });
  if (labels) and.push({ labelId: { in: labels } });
  if (q.estimate) and.push({ estimatedMinutes: q.estimate === "SET" ? { not: null } : null });
  if (q.due) and.push({ OR: q.due.map(kind => dueWhere(kind, now)) });
  if (q.dueFrom || q.dueTo) and.push({ dueDate: { gte: q.dueFrom, lte: q.dueTo } });
  if (q.search) {
    // Prisma uses ILIKE on PostgreSQL. Treat user-supplied wildcards literally.
    const contains = q.search.replace(/[\\%_]/g, ch => "\\" + ch);
    const text = { contains, mode: "insensitive" as const };
    and.push({ OR: [{ title: text }, { description: text }, { taskKey: q.search.toUpperCase() }] });
  }
  return { boardId, AND: and };
}
