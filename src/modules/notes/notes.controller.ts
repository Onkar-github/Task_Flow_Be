import type { RequestHandler } from "express";

import {
  getAuthenticatedUserId,
  getRouteParam,
} from "../../utils/request-helpers.js";
import {
  getBoardNotePermissions,
  getOrCreateBoardNote,
} from "./notes.service.js";

export const getBoardNoteController: RequestHandler = async (req, res) => {
  const workspaceId = getRouteParam(req.params.workspaceId, "workspace ID");
  const boardId = getRouteParam(req.params.boardId, "board ID");
  const userId = getAuthenticatedUserId(req.session.userId);

  const result = await getOrCreateBoardNote(workspaceId, boardId, userId);

  res.status(200).json({
    success: true,
    data: result,
  });
};

export const getBoardNotePermissionsController: RequestHandler = async (
  req,
  res,
) => {
  const workspaceId = getRouteParam(req.params.workspaceId, "workspace ID");
  const boardId = getRouteParam(req.params.boardId, "board ID");
  const userId = getAuthenticatedUserId(req.session.userId);

  const result = await getBoardNotePermissions(workspaceId, boardId, userId);

  res.status(200).json({
    success: true,
    data: result,
  });
};
