import type { IncomingMessage, Server as HttpServer } from "node:http";
import type { Duplex } from "node:stream";

import { Hocuspocus } from "@hocuspocus/server";
import crossws from "crossws/adapters/node";

import { isAllowedOrigin } from "../middleware/security.js";
import {
  bindCollaborationServer,
  createNotesHooks,
} from "../modules/notes/notes.hooks.js";
import { waitForAllPendingNoteStores } from "../modules/notes/notes.service.js";
import { COLLABORATION_WEBSOCKET_PATH } from "../modules/notes/notes.types.js";
import type { NotesCollaborationContext } from "../modules/notes/notes.types.js";

let collaboration: Hocuspocus<NotesCollaborationContext> | null = null;
let boundHttpServer: HttpServer | null = null;
let boundUpgradeListener:
  | ((request: IncomingMessage, socket: Duplex, head: Buffer) => void)
  | null = null;
const unloadListeners = new Set<() => void>();

const isCollaborationUpgrade = (request: IncomingMessage) => {
  if (request.method !== "GET") {
    return false;
  }

  const upgradeHeader = request.headers.upgrade;
  if (
    typeof upgradeHeader !== "string" ||
    upgradeHeader.toLowerCase() !== "websocket"
  ) {
    return false;
  }

  const pathname = request.url?.split("?")[0] ?? "";
  return (
    pathname === COLLABORATION_WEBSOCKET_PATH ||
    pathname.startsWith(`${COLLABORATION_WEBSOCKET_PATH}/`)
  );
};

export const getCollaborationServer = () => collaboration;

export const initializeHocuspocus = (httpServer: HttpServer) => {
  if (collaboration) {
    return collaboration;
  }

  const instance = new Hocuspocus<NotesCollaborationContext>(
    createNotesHooks({
      onAfterUnloadDocument: () => {
        for (const listener of unloadListeners) {
          listener();
        }
      },
    }),
  );

  bindCollaborationServer(instance);
  collaboration = instance;

  const ws = crossws({
    hooks: {
      open: (peer) => {
        const clientConnection = instance.handleConnection(
          peer.websocket as unknown as WebSocket,
          peer.request as Request,
        );
        (peer as { _hocuspocus?: typeof clientConnection })._hocuspocus =
          clientConnection;

        (
          peer.websocket as unknown as {
            on?: (event: string, listener: () => void) => void;
          }
        ).on?.("pong", () => {
          clientConnection.touch();
        });
      },
      message: (peer, message) => {
        (
          peer as {
            _hocuspocus?: { handleMessage: (data: Uint8Array) => void };
          }
        )._hocuspocus?.handleMessage(message.uint8Array());
      },
      close: (peer, event) => {
        (
          peer as {
            _hocuspocus?: {
              handleClose: (event: { code: number; reason: string }) => void;
            };
          }
        )._hocuspocus?.handleClose({
          code: event.code ?? 1000,
          reason: event.reason ?? "",
        });
      },
      error: (peer, error) => {
        console.error(
          `Collaboration WebSocket error for peer ${peer.id}:`,
          error,
        );
      },
    },
  });

  const upgradeListener = (
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ) => {
    if (!isCollaborationUpgrade(request)) {
      return;
    }

    const originHeader = request.headers.origin;
    if (originHeader !== undefined && !isAllowedOrigin(originHeader)) {
      if (!socket.destroyed) {
        socket.write(
          "HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
        );
        socket.destroy();
      }
      return;
    }

    socket.on("error", (error) => {
      console.error("Collaboration WebSocket socket error:", error);
    });

    void Promise.resolve(ws.handleUpgrade(request, socket, head)).catch(
      (error) => {
        console.error("Collaboration WebSocket upgrade failed:", error);
        if (!socket.destroyed) {
          socket.destroy();
        }
      },
    );
  };

  boundHttpServer = httpServer;
  boundUpgradeListener = upgradeListener;
  httpServer.on("upgrade", upgradeListener);

  return instance;
};

export const shutdownHocuspocus = async (timeoutMs = 5_000): Promise<void> => {
  const instance = collaboration;

  if (instance) {
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        unloadListeners.delete(checkDocuments);
        resolve();
      };

      const checkDocuments = () => {
        if (instance.getDocumentsCount() === 0) {
          finish();
        }
      };

      const timer = setTimeout(finish, timeoutMs);
      unloadListeners.add(checkDocuments);

      if (instance.getDocumentsCount() === 0) {
        finish();
        return;
      }

      instance.closeConnections();
      instance.flushPendingStores();
    });
  }

  await waitForAllPendingNoteStores(timeoutMs);

  if (boundHttpServer && boundUpgradeListener) {
    boundHttpServer.off("upgrade", boundUpgradeListener);
  }

  boundHttpServer = null;
  boundUpgradeListener = null;
  collaboration = null;
  bindCollaborationServer(null);
};
