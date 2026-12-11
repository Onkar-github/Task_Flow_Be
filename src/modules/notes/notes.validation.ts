import { z } from "zod";

export const boardNoteDocumentNameSchema = z
  .string()
  .regex(
    /^board:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    "Invalid collaboration document name",
  );

export const parseBoardNoteDocumentName = (documentName: string) => {
  const parsed = boardNoteDocumentNameSchema.safeParse(documentName);

  if (!parsed.success) {
    return null;
  }

  const parts = parsed.data.split(":");
  const boardId = parts[1];

  if (!boardId) {
    return null;
  }

  return { boardId };
};

export const getBoardNoteDocumentName = (boardId: string) =>
  `board:${boardId}`;
