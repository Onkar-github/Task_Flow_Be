import { watchers } from "./watcher.service.js";
import type { RequestHandler } from "express";
import { taskQuerySchema } from "./task-query.js";
import { getRouteParam, getAuthenticatedUserId } from "../../utils/request-helpers.js";

import {
  createTaskSchema,
  moveTaskSchema,
  reorderTasksSchema,
  updateTaskSchema,
} from "./task.validation.js";
import {
  createTask,
  deleteTask,
  getBoardTasks,
  getTaskById,
  moveTask,
  reorderTasks,
  updateTask,
} from "./task.service.js";

export const createTaskController: RequestHandler = async (req, res) => {
  const workspaceId = getRouteParam(req.params.workspaceId, "workspace ID");
  const boardId = getRouteParam(req.params.boardId, "board ID");
  const userId = getAuthenticatedUserId(req.session.userId);
  const input = createTaskSchema.parse(req.body);

  const task = await createTask(workspaceId, boardId, userId, input);
  res.status(201).json({
    success: true,
    message: "Task created successfully",
    data: task,
  });
};

export const getBoardTasksController: RequestHandler = async (req, res) => {
  const workspaceId = getRouteParam(req.params.workspaceId, "workspace ID");
  const boardId = getRouteParam(req.params.boardId, "board ID");
  const userId = getAuthenticatedUserId(req.session.userId);
  const query = taskQuerySchema.parse(req.query);

  const tasks = await getBoardTasks(workspaceId, boardId, userId, query);
  res.status(200).json({ success: true, data: tasks });
};

export const getTaskByIdController: RequestHandler = async (req, res) => {
  const workspaceId = getRouteParam(req.params.workspaceId, "workspace ID");
  const boardId = getRouteParam(req.params.boardId, "board ID");
  const taskId = getRouteParam(req.params.taskId, "task ID");
  const userId = getAuthenticatedUserId(req.session.userId);

  const task = await getTaskById(workspaceId, boardId, taskId, userId);
  res.status(200).json({ success: true, data: task });
};

export const updateTaskController: RequestHandler = async (req, res) => {
  const workspaceId = getRouteParam(req.params.workspaceId, "workspace ID");
  const boardId = getRouteParam(req.params.boardId, "board ID");
  const taskId = getRouteParam(req.params.taskId, "task ID");
  const userId = getAuthenticatedUserId(req.session.userId);
  const input = updateTaskSchema.parse(req.body);

  const task = await updateTask(workspaceId, boardId, taskId, userId, input);
  res.status(200).json({
    success: true,
    message: "Task updated successfully",
    data: task,
  });
};

export const deleteTaskController: RequestHandler = async (req, res) => {
  const workspaceId = getRouteParam(req.params.workspaceId, "workspace ID");
  const boardId = getRouteParam(req.params.boardId, "board ID");
  const taskId = getRouteParam(req.params.taskId, "task ID");
  const userId = getAuthenticatedUserId(req.session.userId);

  const task = await deleteTask(workspaceId, boardId, taskId, userId);
  res.status(200).json({
    success: true,
    message: "Task deleted successfully",
    data: task,
  });
};

export const moveTaskController: RequestHandler = async (req, res) => {
  const workspaceId = getRouteParam(req.params.workspaceId, "workspace ID");
  const boardId = getRouteParam(req.params.boardId, "board ID");
  const taskId = getRouteParam(req.params.taskId, "task ID");
  const userId = getAuthenticatedUserId(req.session.userId);
  const input = moveTaskSchema.parse(req.body);

  const task = await moveTask(workspaceId, boardId, taskId, userId, input);
  res.status(200).json({
    success: true,
    message: "Task moved successfully",
    data: task,
  });
};

export const reorderTasksController: RequestHandler = async (req, res) => {
  const workspaceId = getRouteParam(req.params.workspaceId, "workspace ID");
  const boardId = getRouteParam(req.params.boardId, "board ID");
  const columnId = getRouteParam(req.params.columnId, "column ID");
  const userId = getAuthenticatedUserId(req.session.userId);
  const input = reorderTasksSchema.parse(req.body);

  const tasks = await reorderTasks(
    workspaceId,
    boardId,
    columnId,
    userId,
    input,
  );
  res.status(200).json({
    success: true,
    message: "Tasks reordered successfully",
    data: tasks,
  });
};

export const watchersController: RequestHandler = async (req, res) => {
  const data = await watchers({
    workspaceId: getRouteParam(req.params.workspaceId, "workspace ID"),
    boardId: getRouteParam(req.params.boardId, "board ID"),
    taskId: getRouteParam(req.params.taskId, "task ID"),
    actorId: getAuthenticatedUserId(req.session.userId),
  }, req.method === "GET" ? undefined : {
    userId: getRouteParam(req.params.userId, "user ID"),
    subscribe: req.method === "PUT",
  });
  res.json({ success: true, data });
};
