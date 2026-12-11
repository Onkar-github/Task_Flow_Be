import { Router } from "express";

import { requireAuth } from "../auth/auth.middleware.js";
import {
  getBoardNoteController,
  getBoardNotePermissionsController,
} from "./notes.controller.js";

const router = Router();

router.use(requireAuth);

router.get(
  "/workspaces/:workspaceId/boards/:boardId/note",
  getBoardNoteController,
);

router.get(
  "/workspaces/:workspaceId/boards/:boardId/note/permissions",
  getBoardNotePermissionsController,
);

export default router;
