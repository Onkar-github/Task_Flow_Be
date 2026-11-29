import { z } from "zod";

export const notificationListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().trim().min(1).max(512).optional(),
  isRead: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional(),
});

export type NotificationListQuery = z.infer<
  typeof notificationListQuerySchema
>;
