import type {
  NotificationRealtimePayload,
  RealtimeEventPayload,
  ServerToClientEvents,
  TaskFlowSocketServer,
} from "./socket.types.js";

type RealtimeEventName = keyof Pick<
  ServerToClientEvents,
  | "board:created"
  | "board:updated"
  | "board:archived"
  | "board:restored"
  | "board:deleted"
  | "column:created"
  | "column:updated"
  | "column:deleted"
  | "column:reordered"
  | "task:created"
  | "task:updated"
  | "task:deleted"
  | "task:moved"
  | "task:reordered"
>;

let io: TaskFlowSocketServer | null = null;

export const setRealtimeServer = (server: TaskFlowSocketServer) => {
  io = server;
};

export const getWorkspaceRoomName = (workspaceId: string) =>
  `workspace:${workspaceId}`;

export const getBoardRoomName = (
  workspaceId: string,
  boardId: string,
) => `${getWorkspaceRoomName(workspaceId)}:board:${boardId}`;

export const getUserRoomName = (userId: string) => `user:${userId}`;

export const getSessionRoomName = (sessionId: string) =>
  `session:${sessionId}`;

const createEventPayload = (
  payload: Omit<RealtimeEventPayload, "occurredAt"> &
    Partial<Pick<RealtimeEventPayload, "occurredAt">>,
): RealtimeEventPayload => ({
  ...payload,
  occurredAt: payload.occurredAt ?? new Date().toISOString(),
});

export const emitWorkspaceEvent = (
  event: RealtimeEventName,
  payload: Omit<RealtimeEventPayload, "occurredAt"> &
    Partial<Pick<RealtimeEventPayload, "occurredAt">>,
) => {
  if (!io) return;
  io.to(getWorkspaceRoomName(payload.workspaceId)).emit(
    event,
    createEventPayload(payload),
  );
};

export const emitBoardEvent = (
  event: RealtimeEventName,
  payload: Omit<RealtimeEventPayload, "occurredAt"> &
    Partial<Pick<RealtimeEventPayload, "occurredAt">>,
) => {
  if (!io) return;
  io.to(getBoardRoomName(payload.workspaceId, payload.boardId)).emit(
    event,
    createEventPayload(payload),
  );
};

/**
 * Board lifecycle events are sent to both the workspace room and board room.
 * Socket.IO broadcasts to the union of rooms, so clients subscribed to both
 * receive the event only once.
 */
export const emitBoardAndWorkspaceEvent = (
  event: RealtimeEventName,
  payload: Omit<RealtimeEventPayload, "occurredAt"> &
    Partial<Pick<RealtimeEventPayload, "occurredAt">>,
) => {
  if (!io) return;
  io
    .to(getWorkspaceRoomName(payload.workspaceId))
    .to(getBoardRoomName(payload.workspaceId, payload.boardId))
    .emit(event, createEventPayload(payload));
};

/**
 * Remove every active socket for a user from the workspace room and all of
 * its board rooms. The per-user room is joined when the socket connects.
 */
export const removeUserFromWorkspaceRooms = async (
  userId: string,
  workspaceId: string,
) => {
  if (!io) return;

  const userRoom = getUserRoomName(userId);
  const workspaceRoom = getWorkspaceRoomName(workspaceId);
  const boardRoomPrefix = `${workspaceRoom}:board:`;

  try {
    const userSockets = await io.in(userRoom).fetchSockets();

    await Promise.all(
      userSockets.map(async (socket) => {
        const roomsToLeave = [...socket.rooms].filter(
          (room) => room === workspaceRoom || room.startsWith(boardRoomPrefix),
        );

        await Promise.all(roomsToLeave.map((room) => socket.leave(room)));
      }),
    );
  } catch (error) {
    // The membership change is already committed. If targeted room eviction
    // fails, disconnect the user's sockets as a secure fallback.
    console.error("Failed to revoke workspace socket rooms:", error);
    io.in(userRoom).disconnectSockets(true);
  }
};

/**
 * Archived or deleted boards are no longer valid real-time subscriptions.
 * The workspace subscription remains, allowing clients to receive a later
 * board:restored event.
 */
export const removeBoardRoomSubscribers = async (
  workspaceId: string,
  boardId: string,
) => {
  if (!io) return;
  const room = getBoardRoomName(workspaceId, boardId);

  try {
    await io.in(room).socketsLeave(room);
  } catch (error) {
    // Do not make an already-committed archive/delete request appear to fail.
    // Disconnecting room subscribers is the safe fallback.
    console.error("Failed to revoke archived/deleted board subscriptions:", error);
    io.in(room).disconnectSockets(true);
  }
};

export const removeWorkspaceRoomSubscribers = async (
  workspaceId: string,
  boardIds: string[],
) => {
  if (!io) return;
  const workspaceRoom = getWorkspaceRoomName(workspaceId);
  const rooms = [
    workspaceRoom,
    ...boardIds.map((boardId) => getBoardRoomName(workspaceId, boardId)),
  ];

  try {
    await Promise.all(rooms.map((room) => io!.in(room).socketsLeave(room)));
  } catch (error) {
    console.error("Failed to revoke deleted workspace subscriptions:", error);
    for (const room of rooms) {
      io.in(room).disconnectSockets(true);
    }
  }
};

export const emitNotificationToUser = (
  recipientId: string,
  payload: NotificationRealtimePayload,
) => {
  if (!io) return;
  io.to(getUserRoomName(recipientId)).emit("notification:new", payload);
};

export const revokeSessionSockets = async (sessionId: string) => {
  if (!io || !sessionId) return;
  const sessionRoom = getSessionRoomName(sessionId);

  try {
    io.in(sessionRoom).disconnectSockets(true);
  } catch (error) {
    console.error("Failed to disconnect sockets for logged-out session:", error);
  }
};

export function emitLabelsChanged(workspaceId: string, labelId: string) {
  io?.to(getWorkspaceRoomName(workspaceId)).emit("labels:changed", { workspaceId, labelId });
}
