import { z } from "zod";
import { ColumnCategory } from "../../generated/prisma/client.js";

const column = z.object({
  id: z.uuid(),
  category: z.enum(ColumnCategory),
  name: z.string(),
});

type Column = z.infer<typeof column>;

// Only persisted columns read under the board lock can drive a transition.
export function workflowChange(source: Column | null, destination: Column) {
  const from = source && column.parse(source);
  const to = column.parse(destination);
  const completed = from?.category !== "DONE" && to.category === "DONE";
  const reopened = from?.category === "DONE" && to.category !== "DONE";
  const transition = !from ? "CREATED" : completed ? "COMPLETED" : reopened ? "REOPENED" : "MOVED";
  return {
    timestamp: completed ? { completedAt: new Date() } : reopened ? { completedAt: null } : {},
    metadata: {
      workflowVersion: 1,
      transition,
      completionEvent: completed,
      previousColumnId: from?.id ?? null,
      previousColumnName: from?.name ?? null,
      previousCategory: from?.category ?? null,
      newColumnId: to.id,
      newColumnName: to.name,
      newCategory: to.category,
    },
  };
}
