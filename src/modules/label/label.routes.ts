import { Router, type Request } from "express";
import { z } from "zod";
import { requireAuth } from "../auth/auth.middleware.js";
import { getAuthenticatedUserId, getRouteParam } from "../../utils/request-helpers.js";
import { changeLabel, listLabels } from "./label.service.js";

const create = z.strictObject({
  name: z.string().trim().min(1).max(50),
  color: z.string().regex(/^#[0-9a-f]{6}$/i),
});
const update = create.partial().refine(value => Object.keys(value).length > 0);
const scope = (req: Request) => [
  getRouteParam(req.params.workspaceId, "workspace ID"),
  getAuthenticatedUserId(req.session.userId),
] as const;
const router = Router({ mergeParams: true });
router.use(requireAuth);
router.get("/", async (req, res) => {
  res.json({ success: true, data: await listLabels(...scope(req)) });
});
router.post("/", async (req, res) => {
  const data = await changeLabel(...scope(req), { kind: "create", input: create.parse(req.body) });
  res.status(201).json({ success: true, data });
});
router.patch("/:labelId", async (req, res) => {
  const id = getRouteParam(req.params.labelId, "label ID");
  const data = await changeLabel(...scope(req), { kind: "update", id, input: update.parse(req.body) });
  res.json({ success: true, data });
});
router.delete("/:labelId", async (req, res) => {
  const id = getRouteParam(req.params.labelId, "label ID");
  const data = await changeLabel(...scope(req), { kind: "delete", id });
  res.json({ success: true, data });
});
export default router;
