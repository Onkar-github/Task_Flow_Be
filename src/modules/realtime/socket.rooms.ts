import { z } from "zod";

import type { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../config/database.js";
import { AppError } from "../../utils/app-error.js";
import {
  lockWorkspaceShared,
  requireWorkspaceRole,
} from "../workspace/workspace.authorization.js";
import {
  getBoardRoomName,
  getSessionRoomName,
  getUserRoomName,
  getWorkspaceRoomName,
} from "./realtime.service.js";
import type { SocketAck, TaskFlowSocket } from "./socket.types.js";

const BOARD_VIEW_ROLES = ["OWNER", "ADMIN", "MEMBER", "VIEWER"] as const;

const workspacePayloadSchema = z
  .object({ workspaceId: z.uuid() })
  .strict();

const boardPayloadSchema = z
  .object({
    workspaceId: z.uuid(),
    boardId: z.uuid(),
  })
  .strict();

const acknowledge = (
  callback: ((response: SocketAck) => void) | undefined,
  response: SocketAck,
) => {
  if (callback) callback(response);
};

const getSafeErrorMessage = (error: unknown, fallback: string) => {
  if (error instanceof AppError) return error.message;
  console.error("Socket.IO room authorization error:", error);
  return fallback;
};

const ensureActiveSession = async (
  tx: Prisma.TransactionClient,
  sessionId: string,
) => {
  if (!sessionId) {
    throw new AppError("Authentication required", 401);
  }

  const activeSession = await tx.session.findFirst({
    where: {
      sid: sessionId,
      expire: { gt: new Date() },
    },
    select: { sid: true },
  });

  if (!activeSession) {
    throw new AppError("Session expired or invalid", 401);
  }
};

const authorizeAndJoinWorkspaceRoom = async (
  socket: TaskFlowSocket,
  workspaceId: string,
) => {
  await prisma.$transaction(async (tx) => {
    await ensureActiveSession(tx, socket.data.sessionId);
    // Hold a shared workspace lock until the socket has actually joined. This
    // allows concurrent joins while closing the gap with membership removal.
    await lockWorkspaceShared(tx, workspaceId);
    await requireWorkspaceRole(
      tx,
      socket.data.userId,
      workspaceId,
      BOARD_VIEW_ROLES,
    );
    await socket.join(getWorkspaceRoomName(workspaceId));
  });
};

const authorizeAndJoinBoardRoom = async (
  socket: TaskFlowSocket,
  workspaceId: string,
  boardId: string,
) => {
  await prisma.$transaction(async (tx) => {
    await ensureActiveSession(tx, socket.data.sessionId);
    // Hold shared Workspace -> Board locks until the socket has actually joined.
    // Concurrent joins run in parallel while serializing with removal/archive/delete.
    await lockWorkspaceShared(tx, workspaceId);
    await requireWorkspaceRole(
      tx,
      socket.data.userId,
      workspaceId,
      BOARD_VIEW_ROLES,
    );

    const boardRows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id"
      FROM "Board"
      WHERE "id" = ${boardId}::uuid
        AND "workspaceId" = ${workspaceId}::uuid
        AND "archivedAt" IS NULL
      FOR SHARE
    `;

    if (boardRows.length === 0) throw new AppError("Board not found", 404);

    await socket.join(getBoardRoomName(workspaceId, boardId));
  });
};

export const registerBoardRoomHandlers = (socket: TaskFlowSocket) => {
  // Private rooms let the server push user notifications and revoke a
  // specific logged-out session or all tabs/devices for a user.
  void socket.join(getUserRoomName(socket.data.userId));
  if (socket.data.sessionId) {
    void socket.join(getSessionRoomName(socket.data.sessionId));
  }

  socket.on("workspace:join", (payload, callback) => {
    void (async () => {
      const parsed = workspacePayloadSchema.safeParse(payload);

      if (!parsed.success) {
        acknowledge(callback, {
          success: false,
          message: "Invalid workspaceId",
        });
        return;
      }

      const { workspaceId } = parsed.data;

      try {
        await authorizeAndJoinWorkspaceRoom(socket, workspaceId);

        acknowledge(callback, {
          success: true,
          data: { workspaceId },
        });
      } catch (error) {
        await socket.leave(getWorkspaceRoomName(workspaceId));
        acknowledge(callback, {
          success: false,
          message: getSafeErrorMessage(error, "Unable to join workspace"),
        });
      }
    })();
  });

  socket.on("workspace:leave", (payload, callback) => {
    const parsed = workspacePayloadSchema.safeParse(payload);

    if (!parsed.success) {
      acknowledge(callback, {
        success: false,
        message: "Invalid workspaceId",
      });
      return;
    }

    const { workspaceId } = parsed.data;
    void socket.leave(getWorkspaceRoomName(workspaceId));

    acknowledge(callback, {
      success: true,
      data: { workspaceId },
    });
  });

  socket.on("board:join", (payload, callback) => {
    void (async () => {
      const parsed = boardPayloadSchema.safeParse(payload);

      if (!parsed.success) {
        acknowledge(callback, {
          success: false,
          message: "Invalid workspaceId or boardId",
        });
        return;
      }

      const { workspaceId, boardId } = parsed.data;

      try {
        await authorizeAndJoinBoardRoom(socket, workspaceId, boardId);

        acknowledge(callback, {
          success: true,
          data: { workspaceId, boardId },
        });
      } catch (error) {
        await socket.leave(getBoardRoomName(workspaceId, boardId));
        acknowledge(callback, {
          success: false,
          message: getSafeErrorMessage(error, "Unable to join board"),
        });
      }
    })();
  });

  socket.on("board:leave", (payload, callback) => {
    const parsed = boardPayloadSchema.safeParse(payload);

    if (!parsed.success) {
      acknowledge(callback, {
        success: false,
        message: "Invalid workspaceId or boardId",
      });
      return;
    }

    const { workspaceId, boardId } = parsed.data;
    void socket.leave(getBoardRoomName(workspaceId, boardId));

    acknowledge(callback, {
      success: true,
      data: { workspaceId, boardId },
    });
  });
};
