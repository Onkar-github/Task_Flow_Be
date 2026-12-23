import { clearTargetNotifications } from "../notification/cleanup.js";

import { Prisma, type ColumnCategory } from "../../generated/prisma/client.js";
import { prisma } from "../../config/database.js";
import { AppError } from "../../utils/app-error.js";
import { handlePrismaError } from "../../utils/prisma-error.js";
import { requireWorkspaceRole } from "../workspace/workspace.authorization.js";
import { createActivity } from "../activity/activity.service.js";
import { emitBoardEvent } from "../realtime/realtime.service.js";

import type {
    CreateColumnInput,
    UpdateColumnInput,
    ReorderColumnsInput,
} from "./column.validation.js";

const VIEW_ROLES = ["OWNER", "ADMIN", "MEMBER", "VIEWER"] as const;
const MANAGE_ROLES = ["OWNER", "ADMIN"] as const;

// Verify workspace permission and board ownership.
const requireBoardAccess = async (
    tx: Parameters<typeof requireWorkspaceRole>[0],
    userId: string,
    workspaceId: string,
    boardId: string,
    allowedRoles: readonly ("OWNER" | "ADMIN" | "MEMBER" | "VIEWER")[],
) => {
    await requireWorkspaceRole(
        tx,
        userId,
        workspaceId,
        allowedRoles,
    );

    const board = await tx.board.findFirst({
        where: {
            id: boardId,
            workspaceId,
            archivedAt: null,
        },
        select: {
            id: true,
        },
    });

    if (!board) {
        throw new AppError("Board not found", 404);
    }

    return board;
};

// Acquire the parent Board row lock before any column mutation without forcing
// an unnecessary Workspace lock on single-board column operations.
const lockActiveBoard = async (
    tx: Prisma.TransactionClient,
    userId: string,
    workspaceId: string,
    boardId: string,
    allowedRoles: readonly ("OWNER" | "ADMIN" | "MEMBER" | "VIEWER")[],
) => {
    await requireWorkspaceRole(tx, userId, workspaceId, allowedRoles);

    const rows = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id"
        FROM "Board"
        WHERE "id" = ${boardId}::uuid
          AND "workspaceId" = ${workspaceId}::uuid
          AND "archivedAt" IS NULL
        FOR NO KEY UPDATE
    `;

    if (rows.length === 0) {
        throw new AppError("Board not found", 404);
    }
};

const batchUpdateColumnPositions = async (
    tx: Prisma.TransactionClient,
    updates: Array<{ id: string; position: number }>,
) => {
    if (updates.length === 0) {
        return;
    }

    if (updates.length === 1) {
        const only = updates[0]!;
        await tx.boardColumn.update({
            where: { id: only.id },
            data: { position: only.position },
        });
        return;
    }

    const values = updates.map(
        (item) => Prisma.sql`(${item.id}::uuid, ${item.position}::integer)`,
    );

    await tx.$executeRaw`
        UPDATE "BoardColumn" AS c
        SET "position" = v."position",
            "updatedAt" = NOW()
        FROM (VALUES ${Prisma.join(values)}) AS v("id", "position")
        WHERE c."id" = v."id"
    `;
};

// Create a column.
export const createColumn = async (
    workspaceId: string,
    boardId: string,
    userId: string,
    input: CreateColumnInput,
) => {
    const createdColumn = await prisma.$transaction(async (tx) => {
        await lockActiveBoard(tx, userId, workspaceId, boardId, MANAGE_ROLES);

        const lastColumn = await tx.boardColumn.aggregate({
            where: { boardId },
            _max: { position: true },
        });
        const position = (lastColumn._max.position ?? -1) + 1;

        try {
            const createdColumn = await tx.boardColumn.create({
                data: { name: input.name, category: input.category, boardId, position },
                select: {
                    id: true,
                    name: true,
                    category: true,
                    boardId: true,
                    position: true,
                    createdAt: true,
                    updatedAt: true,
                },
            });

            await createActivity(tx, {
                workspaceId,
                boardId,
                actorId: userId,
                action: "COLUMN_CREATED",
                entityType: "COLUMN",
                entityId: createdColumn.id,
                metadata: {
                    name: createdColumn.name, category: createdColumn.category,
                    position: createdColumn.position,
                },
            });

            return createdColumn;
        } catch (error) {
            handlePrismaError(error, {
                P2002: {
                    message: "A column with this name already exists in this board",
                    statusCode: 409,
                },
            });
            throw error;
        }
    });

    emitBoardEvent("column:created", {
        workspaceId,
        boardId,
        actorId: userId,
        entityId: createdColumn.id,
        metadata: {
            name: createdColumn.name, category: createdColumn.category,
            position: createdColumn.position,
        },
    });

    return createdColumn;
};


export const getBoardColumns = async (
    workspaceId: string,
    boardId: string,
    userId: string,
) => {
    return prisma.$transaction(async (tx) => {
        await requireBoardAccess(
            tx,
            userId,
            workspaceId,
            boardId,
            VIEW_ROLES,
        );

        return tx.boardColumn.findMany({
            where: { boardId },
            orderBy: [
                { position: "asc" },
                { createdAt: "asc" },
                { id: "asc" },
            ],
            select: {
                id: true,
                name: true,
                category: true,
                boardId: true,
                position: true,
                createdAt: true,
                updatedAt: true,
            },
        });
    });
};

// Called only while holding the parent board lock.
const checkCategoryRemoval = async (
    tx: Prisma.TransactionClient,
    boardId: string,
    column: { id: string; category: ColumnCategory },
) => {
    if (await tx.task.findFirst({ where: { columnId: column.id }, select: { id: true } })) {
        throw new AppError("Move all tasks before deleting or reclassifying this column", 409);
    }
    const sibling = await tx.boardColumn.findFirst({
        where: { boardId, category: column.category, id: { not: column.id } },
        select: { id: true },
    });
    if (!sibling) throw new AppError("Board must retain a column in each category", 409);
};

export const updateColumn = async (
    workspaceId: string,
    boardId: string,
    columnId: string,
    userId: string,
    input: UpdateColumnInput,
) => {
    const changes: Record<string, { old: string; new: string }> = {};

    const updatedColumn = await prisma.$transaction(async (tx) => {
        await lockActiveBoard(tx, userId, workspaceId, boardId, MANAGE_ROLES);

        const column = await tx.boardColumn.findFirst({
            where: { id: columnId, boardId },
            select: { id: true, name: true, category: true },
        });

        if (!column) throw new AppError("Column not found", 404);

        if (input.category && input.category !== column.category) {
            await checkCategoryRemoval(tx, boardId, column);
            changes.category = { old: column.category, new: input.category };
        }
        if (input.name && input.name !== column.name) {
            changes.name = { old: column.name, new: input.name };
        }

        try {
            const updatedColumn = await tx.boardColumn.update({
                where: { id: columnId },
                data: { name: input.name, category: input.category },
                select: {
                    id: true,
                    name: true,
                    category: true,
                    boardId: true,
                    position: true,
                    createdAt: true,
                    updatedAt: true,
                },
            });

            if (Object.keys(changes).length) {
                await createActivity(tx, {
                    workspaceId,
                    boardId,
                    actorId: userId,
                    action: "COLUMN_UPDATED",
                    entityType: "COLUMN",
                    entityId: columnId,
                    metadata: { name: updatedColumn.name, changes },
                });
            }

            return updatedColumn;
        } catch (error) {
            handlePrismaError(error, {
                P2002: {
                    message: "A column with this name already exists in this board",
                    statusCode: 409,
                },
            });
            throw error;
        }
    });

    if (Object.keys(changes).length) {
        emitBoardEvent("column:updated", {
            workspaceId,
            boardId,
            actorId: userId,
            entityId: columnId,
            metadata: {
                changes,
            },
        });
    }

    return updatedColumn;
};


export const deleteColumn = async (
  workspaceId: string,
  boardId: string,
  columnId: string,
  userId: string,
) => {
  const deletedColumn = await prisma.$transaction(async (tx) => {
    await lockActiveBoard(tx, userId, workspaceId, boardId, MANAGE_ROLES);

    const column = await tx.boardColumn.findFirst({
      where: { id: columnId, boardId },
      select: { id: true, name: true, category: true, boardId: true },
    });
    if (!column) throw new AppError("Column not found", 404);

    await checkCategoryRemoval(tx, boardId, column);

    await clearTargetNotifications(tx, workspaceId, "COLUMN", columnId);
    const deletedColumn = await tx.boardColumn.delete({
      where: { id: columnId },
      select: { id: true, name: true, category: true, boardId: true },
    });

    await createActivity(tx, {
      workspaceId,
      boardId,
      actorId: userId,
      action: "COLUMN_DELETED",
      entityType: "COLUMN",
      entityId: deletedColumn.id,
      metadata: { name: deletedColumn.name },
    });

    const remainingColumns = await tx.boardColumn.findMany({
      where: { boardId },
      orderBy: [
        { position: "asc" },
        { createdAt: "asc" },
        { id: "asc" },
      ],
      select: { id: true, position: true },
    });

    const positionUpdates = remainingColumns
      .map((remainingColumn, position) => ({
        id: remainingColumn.id,
        position,
        changed: remainingColumn.position !== position,
      }))
      .filter((item) => item.changed);

    await batchUpdateColumnPositions(tx, positionUpdates);

    return deletedColumn;
  });

  emitBoardEvent("column:deleted", {
    workspaceId,
    boardId,
    actorId: userId,
    entityId: deletedColumn.id,
    metadata: { name: deletedColumn.name },
  });

  return deletedColumn;
};


export const reorderColumns = async (
    workspaceId: string,
    boardId: string,
    userId: string,
    input: ReorderColumnsInput,
) => {
    let hasChanges = false;

    const reorderedColumns = await prisma.$transaction(async (tx) => {
        await lockActiveBoard(tx, userId, workspaceId, boardId, MANAGE_ROLES);

        const existingColumns = await tx.boardColumn.findMany({
            where: { boardId },
            select: { id: true, position: true },
        });
        const positionById = new Map(
            existingColumns.map((column) => [column.id, column.position]),
        );
        const requestedIds = new Set(input.columnIds);

        if (
            positionById.size !== requestedIds.size ||
            !input.columnIds.every((id) => positionById.has(id))
        ) {
            throw new AppError(
                "Please provide all column IDs belonging to this board exactly once",
                400,
            );
        }

        const positionUpdates = input.columnIds
            .map((columnId, position) => ({
                id: columnId,
                position,
                changed: positionById.get(columnId) !== position,
            }))
            .filter((item) => item.changed);

        hasChanges = positionUpdates.length > 0;
        await batchUpdateColumnPositions(tx, positionUpdates);

        return tx.boardColumn.findMany({
            where: { boardId },
            orderBy: { position: "asc" },
            select: {
                id: true,
                name: true,
                category: true,
                boardId: true,
                position: true,
                createdAt: true,
                updatedAt: true,
            },
        });
    });

    if (hasChanges) {
        emitBoardEvent("column:reordered", {
            workspaceId,
            boardId,
            actorId: userId,
            entityId: boardId,
            metadata: { columnIds: reorderedColumns.map((column) => column.id) },
        });
    }

    return reorderedColumns;
};

