import type { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../utils/app-error.js";

export type WorkspaceRole = "OWNER" | "ADMIN" | "MEMBER" | "VIEWER";

/**
 * Serializes exclusive workspace/membership mutations. Every workspace/member
 * mutation must acquire this lock before reading membership or workspace state.
 */
export const lockWorkspace = async (
  tx: Prisma.TransactionClient,
  workspaceId: string,
) => {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id"
    FROM "Workspace"
    WHERE "id" = ${workspaceId}::uuid
    FOR NO KEY UPDATE
  `;

  if (rows.length === 0) {
    throw new AppError("Workspace not found", 404);
  }
};

/**
 * Acquires a shared row lock on the workspace so concurrent board, column,
 * task, and collaboration operations can run in parallel across boards while
 * still serializing against workspace deletion and membership/role changes.
 */
export const lockWorkspaceShared = async (
  tx: Prisma.TransactionClient,
  workspaceId: string,
) => {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id"
    FROM "Workspace"
    WHERE "id" = ${workspaceId}::uuid
    FOR SHARE
  `;

  if (rows.length === 0) {
    throw new AppError("Workspace not found", 404);
  }
};

export const requireWorkspaceRole = async (
  tx: Prisma.TransactionClient,
  userId: string,
  workspaceId: string,
  allowedRoles: readonly WorkspaceRole[],
) => {
  const membership = await tx.workspaceMember.findUnique({
    where: {
      userId_workspaceId: {
        userId,
        workspaceId,
      },
    },
    select: {
      id: true,
      role: true,
    },
  });

  if (!membership) {
    throw new AppError("Workspace not found", 404);
  }

  if (!allowedRoles.includes(membership.role)) {
    throw new AppError(
      "You do not have permission to perform this action",
      403,
    );
  }

  return membership;
};
