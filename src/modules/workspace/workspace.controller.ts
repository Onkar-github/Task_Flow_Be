import type { RequestHandler } from "express";
import { AppError } from "../../utils/app-error.js";
import { getRouteParam } from "../../utils/request-helpers.js";
import {
  addWorkspaceMemberSchema,
  createWorkspaceSchema,
  transferWorkspaceOwnershipSchema,
  updateWorkspaceMemberRoleSchema,
  updateWorkspaceSchema,
} from "./workspace.validation.js";
import {
  addWorkspaceMember,
  createWorkspace,
  deleteWorkspace,
  getUserWorkspaces,
  getWorkspaceById,
  getWorkspaceMembers,
  removeWorkspaceMember,
  transferWorkspaceOwnership,
  updateWorkspace,
  updateWorkspaceMemberRole,
} from "./workspace.service.js";

const getAuthenticatedUserId = (userId: string | undefined): string => {
  if (!userId) throw new AppError("Authentication required", 401);
  return userId;
};

export const createWorkspaceController: RequestHandler = async (req, res, next) => {
  try {
    const validation = createWorkspaceSchema.safeParse(req.body);
    if (!validation.success) throw new AppError("Validation failed", 400);

    const workspace = await createWorkspace(
      validation.data,
      getAuthenticatedUserId(req.session.userId),
    );

    res.status(201).json({
      success: true,
      message: "Workspace created successfully",
      data: { workspace },
    });
  } catch (error) {
    next(error);
  }
};

export const getUserWorkspacesController: RequestHandler = async (req, res, next) => {
  try {
    const workspaces = await getUserWorkspaces(
      getAuthenticatedUserId(req.session.userId),
    );
    res.status(200).json({
      success: true,
      message: "Workspaces retrieved successfully",
      data: { workspaces, count: workspaces.length },
    });
  } catch (error) {
    next(error);
  }
};

export const getWorkspaceByIdController: RequestHandler = async (req, res, next) => {
  try {
    const workspaceId = getRouteParam(req.params.workspaceId, "workspace ID");
    const workspace = await getWorkspaceById(
      workspaceId,
      getAuthenticatedUserId(req.session.userId),
    );
    res.status(200).json({
      success: true,
      message: "Workspace retrieved successfully",
      data: { workspace },
    });
  } catch (error) {
    next(error);
  }
};

export const updateWorkspaceController: RequestHandler = async (req, res, next) => {
  try {
    const workspaceId = getRouteParam(req.params.workspaceId, "workspace ID");
    const validation = updateWorkspaceSchema.safeParse(req.body);
    if (!validation.success) throw new AppError("Validation failed", 400);

    const workspace = await updateWorkspace(
      workspaceId,
      getAuthenticatedUserId(req.session.userId),
      validation.data,
    );
    res.status(200).json({
      success: true,
      message: "Workspace updated successfully",
      data: { workspace },
    });
  } catch (error) {
    next(error);
  }
};

export const getWorkspaceMembersController: RequestHandler = async (req, res, next) => {
  try {
    const workspaceId = getRouteParam(req.params.workspaceId, "workspace ID");
    const result = await getWorkspaceMembers(
      workspaceId,
      getAuthenticatedUserId(req.session.userId),
    );
    res.status(200).json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
};

export const addWorkspaceMemberController: RequestHandler = async (req, res, next) => {
  try {
    const workspaceId = getRouteParam(req.params.workspaceId, "workspace ID");
    const validation = addWorkspaceMemberSchema.safeParse(req.body);
    if (!validation.success) throw new AppError("Validation failed", 400);

    const member = await addWorkspaceMember(
      workspaceId,
      getAuthenticatedUserId(req.session.userId),
      validation.data,
    );
    res.status(201).json({
      success: true,
      message: "Member added successfully",
      data: { member },
    });
  } catch (error) {
    next(error);
  }
};

export const updateWorkspaceMemberRoleController: RequestHandler = async (req, res, next) => {
  try {
    const workspaceId = getRouteParam(req.params.workspaceId, "workspace ID");
    const memberId = getRouteParam(req.params.memberId, "member ID");
    const validation = updateWorkspaceMemberRoleSchema.safeParse(req.body);
    if (!validation.success) throw new AppError("Validation failed", 400);

    const member = await updateWorkspaceMemberRole(
      workspaceId,
      getAuthenticatedUserId(req.session.userId),
      memberId,
      validation.data,
    );
    res.status(200).json({
      success: true,
      message: "Member role updated successfully",
      data: { member },
    });
  } catch (error) {
    next(error);
  }
};

export const removeWorkspaceMemberController: RequestHandler = async (req, res, next) => {
  try {
    const workspaceId = getRouteParam(req.params.workspaceId, "workspace ID");
    const memberId = getRouteParam(req.params.memberId, "member ID");
    const result = await removeWorkspaceMember(
      workspaceId,
      getAuthenticatedUserId(req.session.userId),
      memberId,
    );
    res.status(200).json({
      success: true,
      message: "Member removed successfully",
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

export const transferWorkspaceOwnershipController: RequestHandler = async (req, res, next) => {
  try {
    const workspaceId = getRouteParam(req.params.workspaceId, "workspace ID");
    const validation = transferWorkspaceOwnershipSchema.safeParse(req.body);
    if (!validation.success) throw new AppError("Validation failed", 400);

    const result = await transferWorkspaceOwnership(
      workspaceId,
      getAuthenticatedUserId(req.session.userId),
      validation.data,
    );
    res.status(200).json({
      success: true,
      message: "Workspace ownership transferred successfully",
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

export const deleteWorkspaceController: RequestHandler = async (req, res, next) => {
  try {
    const workspaceId = getRouteParam(req.params.workspaceId, "workspace ID");
    const result = await deleteWorkspace(
      workspaceId,
      getAuthenticatedUserId(req.session.userId),
    );
    res.status(200).json({
      success: true,
      message: "Workspace deleted successfully",
      data: result,
    });
  } catch (error) {
    next(error);
  }
};
