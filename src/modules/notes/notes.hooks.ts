import { applyUpdate, encodeStateAsUpdate } from "yjs";
import type {
  beforeHandleMessagePayload,
  Configuration,
  connectedPayload,
  onAuthenticatePayload,
  onLoadDocumentPayload,
  onStoreDocumentPayload,
} from "@hocuspocus/server";

import type { Hocuspocus } from "@hocuspocus/server";

import type { WorkspaceRole } from "../workspace/workspace.authorization.js";
import {
  authorizeActiveCollaborationMessage,
  authorizeCollaborationDocument,
  CollaborationAccessError,
} from "./notes.authorization.js";
import {
  loadBoardNoteState,
  persistBoardNoteState,
} from "./notes.service.js";
import type { NotesCollaborationContext } from "./notes.types.js";
import { getBoardNoteDocumentName } from "./notes.validation.js";

let collaborationServer: Hocuspocus<NotesCollaborationContext> | null = null;

export const bindCollaborationServer = (
  instance: Hocuspocus<NotesCollaborationContext> | null,
) => {
  collaborationServer = instance;
};

const getCookieHeader = (headers: Headers) =>
  headers.get("cookie") ?? headers.get("Cookie");

const applyAccessToConnection = (
  payload: Pick<onAuthenticatePayload<NotesCollaborationContext>, "connectionConfig">,
  context: NotesCollaborationContext,
) => {
  payload.connectionConfig.readOnly = !context.canEdit;
};

export const onAuthenticateBoardNote = async (
  data: onAuthenticatePayload<NotesCollaborationContext>,
) => {
  const context = await authorizeCollaborationDocument(
    getCookieHeader(data.requestHeaders),
    data.documentName,
  );

  applyAccessToConnection(data, context);
  Object.assign(data.context, context);
  return context;
};

export const onLoadBoardNote = async (
  data: onLoadDocumentPayload<NotesCollaborationContext>,
) => {
  const storedState = await loadBoardNoteState(data.context);

  if (storedState && storedState.length > 0) {
    applyUpdate(data.document, new Uint8Array(storedState));
  }
};

export const onStoreBoardNote = async (
  data: onStoreDocumentPayload<NotesCollaborationContext>,
) => {
  const context = data.lastContext;

  if (!context?.boardId || !context.workspaceId) {
    throw new CollaborationAccessError("Missing collaboration context");
  }

  await persistBoardNoteState(
    context,
    () => encodeStateAsUpdate(data.document),
  );
};

export const beforeHandleBoardNoteMessage = async (
  data: beforeHandleMessagePayload<NotesCollaborationContext>,
) => {
  const context = await authorizeActiveCollaborationMessage(
    getCookieHeader(data.requestHeaders),
    data.documentName,
  );

  data.connection.context = context;
  Object.assign(data.context, context);
  data.connection.readOnly = !context.canEdit;
};

const closeConnectionSafely = (
  connection: {
    close: (event?: { code: number; reason: string }) => void;
    webSocket?: { close: (code?: number, reason?: string) => void };
  },
  reason: string,
) => {
  try {
    connection.close({ code: 4403, reason });
  } catch {
    // Ignore close errors during teardown/revocation.
  }

  try {
    connection.webSocket?.close(4403, reason);
  } catch {
    // Ignore socket close errors if already closing/closed.
  }
};

export const closeBoardNoteConnections = (
  _workspaceId: string,
  boardId: string,
) => {
  if (!collaborationServer) {
    return;
  }

  const documentName = getBoardNoteDocumentName(boardId);
  const document = collaborationServer.documents.get(documentName);

  if (document) {
    for (const connection of document.getConnections()) {
      closeConnectionSafely(connection, "Board unavailable");
    }
  }

  collaborationServer.closeConnections(documentName);
};

export const revokeUserNoteConnections = (
  userId: string,
  workspaceId: string,
) => {
  if (!collaborationServer) {
    return;
  }

  for (const document of collaborationServer.documents.values()) {
    for (const connection of document.getConnections()) {
      if (
        connection.context.userId === userId &&
        connection.context.workspaceId === workspaceId
      ) {
        closeConnectionSafely(connection, "Workspace access revoked");
      }
    }
  }
};

export const revokeSessionNoteConnections = (sessionId: string) => {
  if (!collaborationServer || !sessionId) {
    return;
  }

  for (const document of collaborationServer.documents.values()) {
    for (const connection of document.getConnections()) {
      if (connection.context.sessionId === sessionId) {
        closeConnectionSafely(connection, "Session ended");
      }
    }
  }
};

export const syncUserNoteConnectionAccess = (
  userId: string,
  workspaceId: string,
  role: WorkspaceRole,
) => {
  if (!collaborationServer) {
    return;
  }

  const canEdit = role !== "VIEWER";

  for (const document of collaborationServer.documents.values()) {
    for (const connection of document.getConnections()) {
      if (
        connection.context.userId !== userId ||
        connection.context.workspaceId !== workspaceId
      ) {
        continue;
      }

      connection.context.role = role;
      connection.context.canEdit = canEdit;
      connection.readOnly = !canEdit;
    }
  }
};

export const onConnectedBoardNote = async (
  data: connectedPayload<NotesCollaborationContext>,
) => {
  try {
    // Re-verify access after the connection is registered on the document so
    // a concurrent membership removal or board archive cannot slip through.
    const context = await authorizeCollaborationDocument(
      getCookieHeader(data.requestHeaders),
      data.documentName,
    );

    data.connection.context = context;
    Object.assign(data.context, context);
    data.connection.readOnly = !context.canEdit;
  } catch (error) {
    closeConnectionSafely(
      data.connection,
      error instanceof CollaborationAccessError
        ? error.reason
        : "Authorization failed",
    );
    throw error;
  }
};

export const createNotesHooks = (options?: {
  onAfterUnloadDocument?: () => void;
}): Partial<Configuration<NotesCollaborationContext>> => ({
  debounce: 2_000,
  maxDebounce: 10_000,
  unloadImmediately: true,
  quiet: true,
  onAuthenticate: onAuthenticateBoardNote,
  connected: onConnectedBoardNote,
  onLoadDocument: onLoadBoardNote,
  onStoreDocument: onStoreBoardNote,
  beforeHandleMessage: beforeHandleBoardNoteMessage,
  ...(options?.onAfterUnloadDocument
    ? {
        afterUnloadDocument: async () => {
          options.onAfterUnloadDocument?.();
        },
      }
    : {}),
});
