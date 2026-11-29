import type { RequestHandler } from "express";
import {
  getAuthenticatedUserId,
  getRouteParam,
} from "../../utils/request-helpers.js";
import { notificationListQuerySchema } from "./notification.validation.js";
import {
  deleteNotification,
  getNotifications,
  getUnreadNotificationCount,
  markAllNotificationsAsRead,
  markNotificationAsRead,
} from "./notification.service.js";

export const getNotificationsController: RequestHandler = async (
  req,
  res,
) => {
  const userId = getAuthenticatedUserId(req.session.userId);
  const query = notificationListQuerySchema.parse(req.query);

  const result = await getNotifications(userId, query);
  res.status(200).json({ success: true, data: result });
};

export const getUnreadNotificationCountController: RequestHandler = async (
  req,
  res,
) => {
  const userId = getAuthenticatedUserId(req.session.userId);
  const count = await getUnreadNotificationCount(userId);

  res.status(200).json({
    success: true,
    data: { unreadCount: count },
  });
};

export const markNotificationAsReadController: RequestHandler = async (
  req,
  res,
) => {
  const userId = getAuthenticatedUserId(req.session.userId);
  const notificationId = getRouteParam(
    req.params.notificationId,
    "notification ID",
  );

  const result = await markNotificationAsRead(userId, notificationId);
  res.status(200).json({ success: true, data: result });
};

export const markAllNotificationsAsReadController: RequestHandler = async (
  req,
  res,
) => {
  const userId = getAuthenticatedUserId(req.session.userId);
  const result = await markAllNotificationsAsRead(userId);

  res.status(200).json({ success: true, data: result });
};

export const deleteNotificationController: RequestHandler = async (
  req,
  res,
) => {
  const userId = getAuthenticatedUserId(req.session.userId);
  const notificationId = getRouteParam(
    req.params.notificationId,
    "notification ID",
  );

  const result = await deleteNotification(userId, notificationId);
  res.status(200).json({ success: true, data: result });
};
