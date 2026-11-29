import { Router } from "express";
import { requireAuth } from "../auth/auth.middleware.js";
import {
  deleteNotificationController,
  getNotificationsController,
  getUnreadNotificationCountController,
  markAllNotificationsAsReadController,
  markNotificationAsReadController,
} from "./notification.controller.js";

const router = Router();

router.use(requireAuth);

router.get("/notifications", getNotificationsController);
router.get(
  "/notifications/unread-count",
  getUnreadNotificationCountController,
);
router.patch(
  "/notifications/read-all",
  markAllNotificationsAsReadController,
);
router.patch(
  "/notifications/:notificationId/read",
  markNotificationAsReadController,
);
router.delete(
  "/notifications/:notificationId",
  deleteNotificationController,
);

export default router;
