import type { WorkspaceRole } from "../workspace/workspace.authorization.js";

export type NotesCollaborationContext = {
  sessionId: string;
  userId: string;
  workspaceId: string;
  boardId: string;
  role: WorkspaceRole;
  canEdit: boolean;
};

export type BoardNoteAccess = {
  workspaceId: string;
  boardId: string;
  role: WorkspaceRole;
  canView: true;
  canEdit: boolean;
};

export const NOTE_VIEW_ROLES = [
  "OWNER",
  "ADMIN",
  "MEMBER",
  "VIEWER",
] as const;

export const NOTE_EDIT_ROLES = ["OWNER", "ADMIN", "MEMBER"] as const;

export const COLLABORATION_WEBSOCKET_PATH = "/collaboration";
