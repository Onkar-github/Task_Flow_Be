import { prisma } from "../../config/database.js";
import { getSessionAuthFromCookieHeader } from "../../config/session.js";
import { AppError } from "../../utils/app-error.js";
import {
  lockWorkspaceShared,
  requireWorkspaceRole,
} from "../workspace/workspace.authorization.js";

import {
  NOTE_EDIT_ROLES,
  NOTE_VIEW_ROLES,
  type BoardNoteAccess,
  type NotesCollaborationContext,
} from "./notes.types.js";
import { parseBoardNoteDocumentName } from "./notes.validation.js";

export class CollaborationAccessError extends Error {
  public readonly reason: string;

  constructor(reason: string) {
    super(reason);
    this.name = "CollaborationAccessError";
    this.reason = reason;
  }
}

const isEditRole = (
  role: BoardNoteAccess["role"],
): boolean => NOTE_EDIT_ROLES.some((editRole) => editRole === role);

const authorizeBoardNoteInWorkspace = async (
  userId: string,
  workspaceId: string,
  boardId: string,
  requireEdit = false,
): Promise<BoardNoteAccess> => {
  const allowedRoles = requireEdit ? NOTE_EDIT_ROLES : NOTE_VIEW_ROLES;

  const membership = await prisma.$transaction(async (tx) => {
    // Follow the shared Workspace -> Board lock hierarchy using shared locks so
    // concurrent reads/joins run in parallel while serializing with membership
    // removal/demotion and board archive/delete operations.
    await lockWorkspaceShared(tx, workspaceId);

    const member = await requireWorkspaceRole(
      tx,
      userId,
      workspaceId,
      allowedRoles,
    );

    const boardRows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id"
      FROM "Board"
      WHERE "id" = ${boardId}::uuid
        AND "workspaceId" = ${workspaceId}::uuid
        AND "archivedAt" IS NULL
      FOR SHARE
    `;

    if (boardRows.length === 0) {
      throw new AppError("Board not found", 404);
    }

    return member;
  });

  return {
    workspaceId,
    boardId,
    role: membership.role,
    canView: true,
    canEdit: isEditRole(membership.role),
  };
};

export const authorizeBoardNoteAccess = async (
  userId: string,
  workspaceId: string,
  boardId: string,
  requireEdit = false,
): Promise<BoardNoteAccess> =>
  authorizeBoardNoteInWorkspace(userId, workspaceId, boardId, requireEdit);

export const authorizeBoardNoteByBoardId = async (
  userId: string,
  boardId: string,
  requireEdit = false,
): Promise<BoardNoteAccess> => {
  const boardMeta = await prisma.board.findUnique({
    where: { id: boardId },
    select: { workspaceId: true },
  });

  if (!boardMeta) {
    throw new AppError("Board not found", 404);
  }

  return authorizeBoardNoteInWorkspace(
    userId,
    boardMeta.workspaceId,
    boardId,
    requireEdit,
  );
};

export const authorizeCollaborationDocument = async (
  cookieHeader: string | null,
  documentName: string,
): Promise<NotesCollaborationContext> => {
  const sessionAuth = await getSessionAuthFromCookieHeader(cookieHeader);

  if (!sessionAuth) {
    throw new CollaborationAccessError("Authentication required");
  }

  const parsedName = parseBoardNoteDocumentName(documentName);

  if (!parsedName) {
    throw new CollaborationAccessError("Invalid document");
  }

  try {
    const access = await authorizeBoardNoteByBoardId(
      sessionAuth.userId,
      parsedName.boardId,
    );

    return {
      sessionId: sessionAuth.sessionId,
      userId: sessionAuth.userId,
      workspaceId: access.workspaceId,
      boardId: access.boardId,
      role: access.role,
      canEdit: access.canEdit,
    };
  } catch (error) {
    if (error instanceof AppError) {
      throw new CollaborationAccessError(error.message);
    }

    throw error;
  }
};

/**
 * Lightweight per-message re-authorization for already-established Hocuspocus
 * connections. Uses a single non-locking read to verify the session, active
 * board, and current role without acquiring row locks on every Yjs frame.
 */
export const authorizeActiveCollaborationMessage = async (
  cookieHeader: string | null,
  documentName: string,
): Promise<NotesCollaborationContext> => {
  const sessionAuth = await getSessionAuthFromCookieHeader(cookieHeader);

  if (!sessionAuth) {
    throw new CollaborationAccessError("Authentication required");
  }

  const parsedName = parseBoardNoteDocumentName(documentName);

  if (!parsedName) {
    throw new CollaborationAccessError("Invalid document");
  }

  const board = await prisma.board.findFirst({
    where: {
      id: parsedName.boardId,
      archivedAt: null,
    },
    select: {
      id: true,
      workspaceId: true,
      workspace: {
        select: {
          members: {
            where: { userId: sessionAuth.userId },
            select: { role: true },
          },
        },
      },
    },
  });

  if (!board) {
    throw new CollaborationAccessError("Board not found");
  }

  const member = board.workspace.members[0];
  if (!member) {
    throw new CollaborationAccessError("Workspace not found");
  }

  return {
    sessionId: sessionAuth.sessionId,
    userId: sessionAuth.userId,
    workspaceId: board.workspaceId,
    boardId: board.id,
    role: member.role,
    canEdit: isEditRole(member.role),
  };
};
