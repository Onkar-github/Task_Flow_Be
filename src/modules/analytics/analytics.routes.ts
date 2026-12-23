import { completionTrends, workspaceAnalytics } from "./extended.service.js";
import { Router } from "express";
import { requireAuth } from "../auth/auth.middleware.js";
import { getAuthenticatedUserId, getRouteParam } from "../../utils/request-helpers.js";
import { taskQuerySchema } from "../task/task-query.js";
import { getBoardAnalytics } from "./analytics.service.js";

const router = Router();
router.get("/workspaces/:workspaceId/boards/:boardId/analytics", requireAuth, async (req, res) => {
  const data = await getBoardAnalytics(
    getRouteParam(req.params.workspaceId, "workspace ID"),
    getRouteParam(req.params.boardId, "board ID"),
    getAuthenticatedUserId(req.session.userId),
    taskQuerySchema.parse(req.query),
  );
  res.json({ success: true, data });
});

router.get("/workspaces/:workspaceId/boards/:boardId/analytics/completion-trends", requireAuth, async (req, res) => {
  const data = await completionTrends(
    getRouteParam(req.params.workspaceId, "workspace ID"),
    getRouteParam(req.params.boardId, "board ID"),
    getAuthenticatedUserId(req.session.userId),
  );
  res.json({ success: true, data });
});

router.get("/workspaces/:workspaceId/analytics", requireAuth, async (req, res) => {
  const data = await workspaceAnalytics(
    getRouteParam(req.params.workspaceId, "workspace ID"),
    getAuthenticatedUserId(req.session.userId),
  );
  res.json({ success: true, data });
});

export default router;
