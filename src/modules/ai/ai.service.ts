import { z } from "zod";
import { prisma } from "../../config/database.js";
import { env } from "../../config/env.js";
import { AppError } from "../../utils/app-error.js";
import { requireBoardRole } from "../task/task.service.js";
import { configuredProvider, ProviderFailure, type AiProvider } from "./ai.provider.js";

const scopeSchema = z.strictObject({
  workspaceId: z.uuid(), boardId: z.uuid(), userId: z.uuid(),
  operation: z.enum(["TASK_DRAFT", "TASK_BREAKDOWN", "BOARD_SUMMARY", "STANDUP"]),
});
type Scope = z.infer<typeof scopeSchema>;

// Only server-owned use cases supply instructions, schemas and offline fixtures.
type Spec<T> = { instructions: string; output: z.ZodType<T>; fixture: T };

export async function runAi<T>(
  scope: Scope, spec: Spec<T>, input: string,
  provider: AiProvider | null = configuredProvider(),
) {
  const { workspaceId, boardId, userId, operation } = scopeSchema.parse(scope);
  const text = z.string().trim().min(1).max(16000).parse(input);
  const roles = operation === "BOARD_SUMMARY"
    ? ["OWNER", "ADMIN", "MEMBER", "VIEWER"] as const
    : operation === "STANDUP" ? ["OWNER", "ADMIN"] as const : ["OWNER", "ADMIN", "MEMBER"] as const;
  const authorize = () => prisma.$transaction(tx =>
    requireBoardRole(tx, workspaceId, boardId, userId, roles));
  const unavailable = () => new AppError("AI is currently unavailable", 503);
  if (!provider) {
    await authorize();
    throw unavailable();
  }

  // Serialize quota reservations user first, workspace second, across processes.
  // Never hold locks during provider I/O. Outstanding and failed calls count.
  const entry = await prisma.$transaction(async tx => {
    await requireBoardRole(tx, workspaceId, boardId, userId, roles);
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId}::uuid FOR NO KEY UPDATE`;
    await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id = ${workspaceId}::uuid FOR NO KEY UPDATE`;
    await requireBoardRole(tx, workspaceId, boardId, userId, roles);
    const now = new Date();
    const createdAt = { gte: new Date(+now - env.AI_WINDOW_MS) };
    if (await tx.aiUsageLog.count({ where: { userId, createdAt } }) >= env.AI_USER_LIMIT ||
        await tx.aiUsageLog.count({ where: { workspaceId, createdAt } }) >= env.AI_WORKSPACE_LIMIT) {
      throw new AppError("AI request limit reached", 429);
    }
    return tx.aiUsageLog.create({ data: {
      workspaceId, boardId, userId, operation, createdAt: now,
      provider: provider.name, model: provider.model,
    } });
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), env.AI_TIMEOUT_MS);
  let status = "UNAVAILABLE";
  let tokens = {};
  try {
    const result = await provider.generate({
      instructions: spec.instructions, input: text, fixture: spec.fixture,
      schema: z.toJSONSchema(spec.output, { target: "draft-7" }),
    }, controller.signal);
    controller.signal.throwIfAborted();
    const { value, inputTokens, outputTokens, totalTokens } = result;
    tokens = { inputTokens, outputTokens, totalTokens };
    const parsed = spec.output.safeParse(value);
    if (!parsed.success) throw new ProviderFailure("INVALID_OUTPUT");
    status = "SUCCESS";
    return { provider: provider.name, data: parsed.data };
  } catch (error) {
    status = controller.signal.aborted ? "TIMEOUT" :
      error instanceof ProviderFailure ? error.reason : "UNAVAILABLE";
    if (status === "TIMEOUT") throw new AppError("AI request timed out", 504);
    if (status === "INVALID_OUTPUT") throw new AppError("Invalid AI response", 502);
    throw unavailable();
  } finally {
    clearTimeout(timer);
    await prisma.aiUsageLog.updateMany({
      where: { id: entry.id }, data: { status, finishedAt: new Date(), ...tokens },
    });
    if (status === "SUCCESS") await authorize();
  }
}
