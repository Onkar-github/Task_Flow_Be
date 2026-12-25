import { createServer } from "node:http";
import { startStandups } from "./modules/standup/schedule.js";

import app from "./app.js";
import { prisma } from "./config/database.js";
import { env } from "./config/env.js";
import {
  initializeHocuspocus,
  shutdownHocuspocus,
} from "./config/hocuspocus.js";
import { closeSessionPool } from "./config/session.js";
import { initializeSocket } from "./config/socket.js";

const httpServer = createServer(app);
const io = initializeSocket(httpServer);
initializeHocuspocus(httpServer);
const stopStandups = startStandups();

httpServer.listen(env.PORT, () => {
  console.log(
    `AI Task Flow API running on http://localhost:${env.PORT}`,
  );

  console.log(`Environment: ${env.NODE_ENV}`);
  console.log("Socket.IO server initialized.");
  console.log("Hocuspocus collaboration server initialized.");
});

let isShuttingDown = false;

// Graceful shutdown flushes pending note stores, closes collaboration,
// Socket.IO, HTTP server, Prisma client, and the session connection pool.
const shutdown = async (signal: string) => {
  if (isShuttingDown) {
    return;
  }
  isShuttingDown = true;

  console.log(`${signal} received. Shutting down server...`);

  try {
    await stopStandups();
    await shutdownHocuspocus();

    await new Promise<void>((resolve) => {
      io.close(() => {
        resolve();
      });
    });

    if (httpServer.listening) {
      await new Promise<void>((resolve) => {
        httpServer.close(() => resolve());
      });
    }

    await prisma.$disconnect();
    await closeSessionPool();

    console.log("Server shut down cleanly.");
    process.exit(0);
  } catch (error) {
    console.error("Error during graceful shutdown:", error);
    process.exit(1);
  }
};

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
