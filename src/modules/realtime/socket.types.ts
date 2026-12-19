import type { Server, Socket } from "socket.io";

export type SocketAck =
  | {
      success: true;
      data: {
        workspaceId: string;
        boardId?: string;
      };
    }
  | {
      success: false;
      message: string;
    };

export interface RealtimeEventPayload {
  workspaceId: string;
  boardId: string;
  actorId: string;
  entityId: string;
  occurredAt: string;
  metadata?: Record<string, unknown>;
}

export interface NotificationRealtimePayload {
  id: string;
  workspaceId: string;
  recipientId: string;
  actorId: string | null;
  activityLogId: string | null;
  type: string;
  title: string;
  message: string;
  entityType: string | null;
  entityId: string | null;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
}

export interface ClientToServerEvents {
  "workspace:join": (
    payload: unknown,
    acknowledge: (response: SocketAck) => void,
  ) => void;
  "workspace:leave": (
    payload: unknown,
    acknowledge: (response: SocketAck) => void,
  ) => void;
  "board:join": (
    payload: unknown,
    acknowledge: (response: SocketAck) => void,
  ) => void;
  "board:leave": (
    payload: unknown,
    acknowledge: (response: SocketAck) => void,
  ) => void;
}

export interface ServerToClientEvents {
  "board:created": (payload: RealtimeEventPayload) => void;
  "board:updated": (payload: RealtimeEventPayload) => void;
  "board:archived": (payload: RealtimeEventPayload) => void;
  "board:restored": (payload: RealtimeEventPayload) => void;
  "board:deleted": (payload: RealtimeEventPayload) => void;
  "column:created": (payload: RealtimeEventPayload) => void;
  "column:updated": (payload: RealtimeEventPayload) => void;
  "column:deleted": (payload: RealtimeEventPayload) => void;
  "column:reordered": (payload: RealtimeEventPayload) => void;
  "task:created": (payload: RealtimeEventPayload) => void;
  "labels:changed": (payload: { workspaceId: string; labelId: string }) => void;
  "task:updated": (payload: RealtimeEventPayload) => void;
  "task:deleted": (payload: RealtimeEventPayload) => void;
  "task:moved": (payload: RealtimeEventPayload) => void;
  "task:reordered": (payload: RealtimeEventPayload) => void;
  "notification:new": (payload: NotificationRealtimePayload) => void;
  "board:subscription-error": (payload: {
    event: "workspace:join" | "workspace:leave" | "board:join" | "board:leave";
    message: string;
  }) => void;
}

export interface InterServerEvents {}

export interface SocketData {
  userId: string;
  sessionId: string;
}

export type TaskFlowSocket = Socket<
  ClientToServerEvents,
  ServerToClientEvents,
  InterServerEvents,
  SocketData
>;

export type TaskFlowSocketServer = Server<
  ClientToServerEvents,
  ServerToClientEvents,
  InterServerEvents,
  SocketData
>;
