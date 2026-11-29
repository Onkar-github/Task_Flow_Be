import { Router } from "express";
import { requireAuth } from "../auth/auth.middleware.js";
import {
  getBoardActivityController,
  getTaskActivityController,
  getWorkspaceActivityController,
} from "./activity.controller.js";

const router = Router();
router.use(requireAuth);

router.get(
  "/workspaces/:workspaceId/activity-logs",
  getWorkspaceActivityController,
);

router.get(
  "/workspaces/:workspaceId/boards/:boardId/activity-logs",
  getBoardActivityController,
);

router.get(
  "/workspaces/:workspaceId/boards/:boardId/tasks/:taskId/activity-logs",
  getTaskActivityController,
);

export default router;
