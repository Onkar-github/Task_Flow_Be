import type { IncomingMessage, ServerResponse } from "node:http";
import type { NextFunction, Request, Response } from "express";
import { Server } from "socket.io";

import { sessionMiddleware } from "./session.js";
import { authenticateSocket } from "../modules/realtime/socket.middleware.js";
import { registerBoardRoomHandlers } from "../modules/realtime/socket.rooms.js";
import { setRealtimeServer } from "../modules/realtime/realtime.service.js";
import type { TaskFlowSocketServer } from "../modules/realtime/socket.types.js";

export const initializeSocket = (
  httpServer: import("node:http").Server,
) => {
  const io: TaskFlowSocketServer = new Server(httpServer, {
    // Configure the exact frontend origin when the frontend is introduced.
    // Do not use a wildcard origin with credentialed session authentication.
  });

  // Reuse the same PostgreSQL-backed session middleware as Express routes.
  io.engine.use((
    request: IncomingMessage,
    response: ServerResponse,
    next: NextFunction,
  ) => {
    sessionMiddleware(
      request as unknown as Request,
      response as unknown as Response,
      next,
    );
  });

  io.use(authenticateSocket);

  io.on("connection", (socket) => {
    registerBoardRoomHandlers(socket);
  });

  setRealtimeServer(io);
  return io;
};
