import { z } from "zod";
import { AppError } from "./app-error.js";

export const getRouteParam = (
  value: string | string[] | undefined,
  name: string,
): string => {
  const result = z.uuid().safeParse(value);

  if (!result.success) {
    throw new AppError(`Invalid ${name}`, 400);
  }

  return result.data;
};

export const getAuthenticatedUserId = (userId: string | undefined): string => {
  if (!userId) {
    throw new AppError("Authentication required", 401);
  }

  return userId;
};