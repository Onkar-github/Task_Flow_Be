import { createServer } from "node:http";

import app from "./app.js";
import { env } from "./config/env.js";
import { initializeSocket } from "./config/socket.js";

const httpServer = createServer(app);
const io = initializeSocket(httpServer);

httpServer.listen(env.PORT, () => {
  console.log(
    `AI Task Flow API running on http://localhost:${env.PORT}`,
  );

  console.log(`Environment: ${env.NODE_ENV}`);
  console.log("Socket.IO server initialized.");
});

// Graceful shutdown closes active Socket.IO connections and the HTTP server.
const shutdown = (signal: string) => {
  console.log(`${signal} received. Shutting down server...`);

  io.close(() => {
    console.log("Socket.IO and HTTP server closed successfully.");
    process.exit(0);
  });
};

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
