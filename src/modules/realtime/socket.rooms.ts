import { z } from "zod";

import { prisma } from "../../config/database.js";
import { AppError } from "../../utils/app-error.js";
import {
  lockWorkspace,
  requireWorkspaceRole,
} from "../workspace/workspace.authorization.js";
import {
  getBoardRoomName,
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

const authorizeAndJoinWorkspaceRoom = async (
  socket: TaskFlowSocket,
  workspaceId: string,
) => {
  await prisma.$transaction(async (tx) => {
    // Keep the workspace lock until the socket has actually joined. This
    // closes the gap where removal could evict the socket just before join.
    await lockWorkspace(tx, workspaceId);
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
    // Keep the workspace lock until the socket has actually joined. This
    // closes the gap where removal could evict the socket just before join.
    await lockWorkspace(tx, workspaceId);
    await requireWorkspaceRole(
      tx,
      socket.data.userId,
      workspaceId,
      BOARD_VIEW_ROLES,
    );

    // Lock the board row until the socket has joined. This serializes the
    // subscription with archive and permanent-delete operations, which use
    // the same parent Board row lock.
    const boardRows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id"
      FROM "Board"
      WHERE "id" = ${boardId}::uuid
        AND "workspaceId" = ${workspaceId}::uuid
        AND "archivedAt" IS NULL
      FOR UPDATE
    `;

    if (boardRows.length === 0) throw new AppError("Board not found", 404);

    await socket.join(getBoardRoomName(workspaceId, boardId));
  });
};

export const registerBoardRoomHandlers = (socket: TaskFlowSocket) => {
  // A private room lets the server revoke all tabs/devices for a user.
  void socket.join(getUserRoomName(socket.data.userId));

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
