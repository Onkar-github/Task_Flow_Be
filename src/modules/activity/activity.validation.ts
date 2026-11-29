import { z } from "zod";

export const activityFeedQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().trim().min(1).max(512).optional(),
});

export type ActivityFeedQuery = z.infer<typeof activityFeedQuerySchema>;
