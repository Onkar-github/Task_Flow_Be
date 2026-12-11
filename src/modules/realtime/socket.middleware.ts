import type { IncomingMessage } from "node:http";
import type { Session, SessionData } from "express-session";
import type { TaskFlowSocket } from "./socket.types.js";

type SessionAwareRequest = IncomingMessage & {
  session?: Session & Partial<SessionData>;
  sessionID?: string;
};

/**
 * Socket.IO authentication using the existing Express session.
 * The Express session middleware must run at the Engine.IO layer first.
 */
export const authenticateSocket = (
  socket: TaskFlowSocket,
  next: (error?: Error) => void,
) => {
  const request = socket.request as SessionAwareRequest;
  const userId = request.session?.userId;
  const sessionId = request.sessionID;

  if (!userId || !sessionId) {
    next(new Error("Authentication required"));
    return;
  }

  socket.data.userId = userId;
  socket.data.sessionId = sessionId;
  next();
};
