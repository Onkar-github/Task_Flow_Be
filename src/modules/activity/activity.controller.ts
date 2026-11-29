import type { RequestHandler } from "express";
import {
  getAuthenticatedUserId,
  getRouteParam,
} from "../../utils/request-helpers.js";
import { activityFeedQuerySchema } from "./activity.validation.js";
import {
  getBoardActivity,
  getTaskActivity,
  getWorkspaceActivity,
} from "./activity.service.js";

export const getWorkspaceActivityController: RequestHandler = async (
  req,
  res,
) => {
  const workspaceId = getRouteParam(req.params.workspaceId, "workspace ID");
  const userId = getAuthenticatedUserId(req.session.userId);
  const query = activityFeedQuerySchema.parse(req.query);

  const result = await getWorkspaceActivity(workspaceId, userId, query);
  res.status(200).json({ success: true, data: result });
};

export const getBoardActivityController: RequestHandler = async (
  req,
  res,
) => {
  const workspaceId = getRouteParam(req.params.workspaceId, "workspace ID");
  const boardId = getRouteParam(req.params.boardId, "board ID");
  const userId = getAuthenticatedUserId(req.session.userId);
  const query = activityFeedQuerySchema.parse(req.query);

  const result = await getBoardActivity(
    workspaceId,
    boardId,
    userId,
    query,
  );
  res.status(200).json({ success: true, data: result });
};

export const getTaskActivityController: RequestHandler = async (
  req,
  res,
) => {
  const workspaceId = getRouteParam(req.params.workspaceId, "workspace ID");
  const boardId = getRouteParam(req.params.boardId, "board ID");
  const taskId = getRouteParam(req.params.taskId, "task ID");
  const userId = getAuthenticatedUserId(req.session.userId);
  const query = activityFeedQuerySchema.parse(req.query);

  const result = await getTaskActivity(
    workspaceId,
    boardId,
    taskId,
    userId,
    query,
  );
  res.status(200).json({ success: true, data: result });
};
