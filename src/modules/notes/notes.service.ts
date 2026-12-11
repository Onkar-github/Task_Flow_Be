import { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../config/database.js";
import { AppError } from "../../utils/app-error.js";
import { handlePrismaError } from "../../utils/prisma-error.js";

import { authorizeBoardNoteAccess } from "./notes.authorization.js";
import {
  COLLABORATION_WEBSOCKET_PATH,
  type NotesCollaborationContext,
} from "./notes.types.js";
import { getBoardNoteDocumentName } from "./notes.validation.js";

const noteSelect = {
  id: true,
  workspaceId: true,
  boardId: true,
  createdAt: true,
  updatedAt: true,
  documentState: true,
} as const;

const toNoteResponse = (
  note: {
    id: string;
    workspaceId: string;
    boardId: string;
    createdAt: Date;
    updatedAt: Date;
    documentState: Uint8Array | null;
  },
  access: Awaited<ReturnType<typeof authorizeBoardNoteAccess>>,
) => ({
  note: {
    id: note.id,
    workspaceId: note.workspaceId,
    boardId: note.boardId,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
    hasPersistedState: Boolean(note.documentState && note.documentState.length > 0),
  },
  permissions: {
    canView: access.canView,
    canEdit: access.canEdit,
    role: access.role,
  },
  collaboration: {
    websocketPath: COLLABORATION_WEBSOCKET_PATH,
    documentName: getBoardNoteDocumentName(note.boardId),
  },
});

const storeQueueByBoard = new Map<string, Promise<void>>();
const activeStorePromises = new Set<Promise<void>>();

const isUniqueConstraintError = (error: unknown): boolean =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

const ensureBoardNoteRecord = async (
  workspaceId: string,
  boardId: string,
) => {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await prisma.boardNote.upsert({
        where: { boardId },
        create: {
          workspaceId,
          boardId,
        },
        update: {},
        select: noteSelect,
      });
    } catch (error) {
      if (isUniqueConstraintError(error) && attempt === 0) {
        continue;
      }

      handlePrismaError(error, {
        P2003: { message: "Board not found", statusCode: 404 },
      });
      throw error;
    }
  }

  throw new AppError("Unable to load board note", 500);
};

export const waitForPendingBoardStore = async (boardId: string) => {
  const pending = storeQueueByBoard.get(boardId);
  if (pending) {
    await pending.catch(() => {});
  }
};

export const waitForAllPendingNoteStores = async (timeoutMs = 5_000) => {
  if (activeStorePromises.size === 0) {
    return;
  }

  await Promise.race([
    Promise.allSettled([...activeStorePromises]),
    new Promise<void>((resolve) => {
      setTimeout(resolve, timeoutMs);
    }),
  ]);
};

export const getOrCreateBoardNote = async (
  workspaceId: string,
  boardId: string,
  userId: string,
) => {
  const access = await authorizeBoardNoteAccess(userId, workspaceId, boardId);
  const note = await ensureBoardNoteRecord(workspaceId, boardId);
  return toNoteResponse(note, access);
};

export const getBoardNotePermissions = async (
  workspaceId: string,
  boardId: string,
  userId: string,
) => {
  const access = await authorizeBoardNoteAccess(userId, workspaceId, boardId);

  return {
    workspaceId,
    boardId,
    permissions: {
      canView: access.canView,
      canEdit: access.canEdit,
      role: access.role,
    },
    collaboration: {
      websocketPath: COLLABORATION_WEBSOCKET_PATH,
      documentName: getBoardNoteDocumentName(boardId),
    },
  };
};

export const loadBoardNoteState = async (
  context: NotesCollaborationContext,
) => {
  await waitForPendingBoardStore(context.boardId);
  const note = await ensureBoardNoteRecord(context.workspaceId, context.boardId);

  if (note.workspaceId !== context.workspaceId) {
    throw new AppError("Board not found", 404);
  }

  return note.documentState;
};

export const persistBoardNoteState = async (
  context: NotesCollaborationContext,
  getDocumentState: () => Uint8Array,
) => {
  const previous = storeQueueByBoard.get(context.boardId) ?? Promise.resolve();

  const task = previous
    .catch(() => {})
    .then(async () => {
      try {
        await prisma.$transaction(async (tx) => {
          const boardRows = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT "id"
            FROM "Board"
            WHERE "id" = ${context.boardId}::uuid
              AND "workspaceId" = ${context.workspaceId}::uuid
              AND "archivedAt" IS NULL
            FOR NO KEY UPDATE
          `;

          // If the board was archived or permanently deleted while a store was
          // queued, skip persistence instead of resurrecting or failing teardown.
          if (boardRows.length === 0) {
            return;
          }

          // Encode the live Yjs document state only when this write acquires its
          // turn so an older snapshot can never overwrite newer edits.
          const encodedState = new Uint8Array(getDocumentState());

          await tx.boardNote.upsert({
            where: { boardId: context.boardId },
            create: {
              workspaceId: context.workspaceId,
              boardId: context.boardId,
              documentState: encodedState,
            },
            update: {
              documentState: encodedState,
            },
          });
        });
      } catch (error) {
        console.error(
          `Failed to persist BoardNote for board ${context.boardId}:`,
          error,
        );
        handlePrismaError(error, {
          P2003: { message: "Board not found", statusCode: 404 },
          P2025: { message: "Board note not found", statusCode: 404 },
        });
        throw error;
      }
    });

  storeQueueByBoard.set(context.boardId, task);
  activeStorePromises.add(task);

  try {
    await task;
  } finally {
    activeStorePromises.delete(task);
    if (storeQueueByBoard.get(context.boardId) === task) {
      storeQueueByBoard.delete(context.boardId);
    }
  }
};
