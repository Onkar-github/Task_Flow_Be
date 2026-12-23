import { Router, type Request } from "express";
import { z } from "zod";
import { getAuthenticatedUserId, getRouteParam } from "../../utils/request-helpers.js";
import { requireAuth } from "../auth/auth.middleware.js";
import { boardSummary, draftTask, breakDownTask } from "./suggestions.js";

const router = Router({ mergeParams: true });
router.use(requireAuth);
const scope = (req: Request) => ({
  userId: getAuthenticatedUserId(req.session.userId),
  workspaceId: getRouteParam(req.params.workspaceId, "workspace ID"),
  boardId: getRouteParam(req.params.boardId, "board ID"),
});
const draft = z.strictObject({ prompt: z.string().trim().min(2).max(2000) });
const empty = z.strictObject({}).optional();

router.post("/ai/task-draft", async (req, res) => {
  const { prompt } = draft.parse(req.body);
  res.json({ success: true, data: await draftTask(scope(req), prompt) });
});
router.post("/tasks/:taskId/ai/breakdown", async (req, res) => {
  empty.parse(req.body);
  const taskId = getRouteParam(req.params.taskId, "task ID");
  res.json({ success: true, data: await breakDownTask(scope(req), taskId) });
});
router.post("/ai/summary", async (req, res) => {
  empty.parse(req.body);
  res.json({ success: true, data: await boardSummary(scope(req)) });
});

export default router;
