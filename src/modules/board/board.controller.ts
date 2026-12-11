
import type { RequestHandler } from "express";
import { getAuthenticatedUserId, getRouteParam } from "../../utils/request-helpers.js";

import {
  createBoardSchema,
  updateBoardSchema,
} from "./board.validation.js";

import {
  createBoard,
  getWorkspaceBoards,
  getBoardById,
  updateBoard,
  archiveBoard,
  restoreBoard,
  deleteBoard,
} from "./board.service.js";

// POST /workspaces/:workspaceId/boards
export const createBoardController: RequestHandler =
  async (req, res, next) => {
    try {
      const userId = getAuthenticatedUserId(req.session.userId);

      const workspaceId = getRouteParam(
        req.params.workspaceId,
        "workspace ID",
      );

      const input = createBoardSchema.parse(req.body);

      const board = await createBoard(
        workspaceId,
        userId,
        input,
      );

      res.status(201).json({
        success: true,
        message: "Board created successfully",
        data: { board },
      });
    } catch (error) {
      next(error);
    }
  };

// GET /workspaces/:workspaceId/boards
export const getWorkspaceBoardsController: RequestHandler =
  async (req, res, next) => {
    try {
      const userId = getAuthenticatedUserId(req.session.userId);

      const workspaceId = getRouteParam(
        req.params.workspaceId,
        "workspace ID",
      );

      const result = await getWorkspaceBoards(
        workspaceId,
        userId,
      );

      res.status(200).json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

// GET /workspaces/:workspaceId/boards/:boardId
export const getBoardByIdController: RequestHandler =
  async (req, res, next) => {
    try {
      const userId = getAuthenticatedUserId(req.session.userId);

      const workspaceId = getRouteParam(
        req.params.workspaceId,
        "workspace ID",
      );

      const boardId = getRouteParam(
        req.params.boardId,
        "board ID",
      );

      const board = await getBoardById(
        workspaceId,
        boardId,
        userId,
      );

      res.status(200).json({
        success: true,
        data: { board },
      });
    } catch (error) {
      next(error);
    }
  };

// PATCH /workspaces/:workspaceId/boards/:boardId
export const updateBoardController: RequestHandler =
  async (req, res, next) => {
    try {
      const userId = getAuthenticatedUserId(req.session.userId);

      const workspaceId = getRouteParam(
        req.params.workspaceId,
        "workspace ID",
      );

      const boardId = getRouteParam(
        req.params.boardId,
        "board ID",
      );

      const input = updateBoardSchema.parse(req.body);

      const board = await updateBoard(
        workspaceId,
        boardId,
        userId,
        input,
      );

      res.status(200).json({
        success: true,
        message: "Board updated successfully",
        data: { board },
      });
    } catch (error) {
      next(error);
    }
  };

// PATCH /workspaces/:workspaceId/boards/:boardId/archive
export const archiveBoardController: RequestHandler =
  async (req, res, next) => {
    try {
      const userId = getAuthenticatedUserId(req.session.userId);

      const workspaceId = getRouteParam(
        req.params.workspaceId,
        "workspace ID",
      );

      const boardId = getRouteParam(
        req.params.boardId,
        "board ID",
      );

      const board = await archiveBoard(
        workspaceId,
        boardId,
        userId,
      );

      res.status(200).json({
        success: true,
        message: "Board archived successfully",
        data: { board },
      });
    } catch (error) {
      next(error);
    }
  };

// PATCH /workspaces/:workspaceId/boards/:boardId/restore
export const restoreBoardController: RequestHandler =
  async (req, res, next) => {
    try {
      const userId = getAuthenticatedUserId(req.session.userId);

      const workspaceId = getRouteParam(
        req.params.workspaceId,
        "workspace ID",
      );

      const boardId = getRouteParam(
        req.params.boardId,
        "board ID",
      );

      const board = await restoreBoard(
        workspaceId,
        boardId,
        userId,
      );

      res.status(200).json({
        success: true,
        message: "Board restored successfully",
        data: { board },
      });
    } catch (error) {
      next(error);
    }
  };

// DELETE /workspaces/:workspaceId/boards/:boardId
export const deleteBoardController: RequestHandler =
  async (req, res, next) => {
    try {
      const userId = getAuthenticatedUserId(req.session.userId);

      const workspaceId = getRouteParam(
        req.params.workspaceId,
        "workspace ID",
      );

      const boardId = getRouteParam(
        req.params.boardId,
        "board ID",
      );

      const board = await deleteBoard(
        workspaceId,
        boardId,
        userId,
      );

      res.status(200).json({
        success: true,
        message: "Board permanently deleted",
        data: { board },
      });
    } catch (error) {
      next(error);
    }
  };
