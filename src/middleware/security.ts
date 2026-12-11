import { timingSafeEqual } from "node:crypto";
import type { Request, RequestHandler } from "express";
import cors from "cors";
import helmet from "helmet";

import { env } from "../config/env.js";
import { AppError } from "../utils/app-error.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export const isAllowedOrigin = (origin: string | undefined): boolean => {
  if (!origin || origin === "null") {
    return false;
  }

  return env.ALLOWED_ORIGINS.includes(origin);
};

export const helmetMiddleware: RequestHandler = helmet({
  crossOriginResourcePolicy: { policy: "cross-origin" },
});

export const corsMiddleware: RequestHandler = cors({
  origin: (origin, callback) => {
    if (!origin) {
      callback(null, true);
      return;
    }

    if (isAllowedOrigin(origin)) {
      callback(null, true);
      return;
    }

    callback(new AppError("Origin not allowed by CORS", 403));
  },
  credentials: true,
  methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "X-CSRF-Token"],
});

const validateOriginOrReferer = (req: Request) => {
  const secFetchSite = req.get("sec-fetch-site");
  if (secFetchSite && secFetchSite.toLowerCase() === "cross-site") {
    throw new AppError("Cross-site request rejected", 403);
  }

  const originHeader = req.get("origin");
  if (originHeader !== undefined) {
    if (!isAllowedOrigin(originHeader)) {
      throw new AppError("Origin not allowed", 403);
    }
    return;
  }

  const refererHeader = req.get("referer");
  if (refererHeader !== undefined) {
    let refererOrigin: string;
    try {
      refererOrigin = new URL(refererHeader).origin;
    } catch {
      throw new AppError("Invalid Referer header", 403);
    }

    if (!isAllowedOrigin(refererOrigin)) {
      throw new AppError("Referer origin not allowed", 403);
    }
  }
};

const tokensMatch = (provided: string, expected: string): boolean => {
  const providedBuf = Buffer.from(provided, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");

  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }

  return timingSafeEqual(providedBuf, expectedBuf);
};

/**
 * Enforces Origin/Referer checks on all state-changing HTTP requests and
 * session-bound CSRF token verification whenever an authenticated session exists.
 */
export const csrfProtectionMiddleware: RequestHandler = (req, _res, next) => {
  if (SAFE_METHODS.has(req.method.toUpperCase())) {
    next();
    return;
  }

  try {
    validateOriginOrReferer(req);

    const sessionUserId = req.session?.userId;
    if (!sessionUserId) {
      // Unauthenticated requests to protected routes will be rejected with 401
      // by requireAuth; login and register validate Origin/Referer above.
      next();
      return;
    }

    const expectedToken = req.session.csrfToken;
    const providedToken = req.get("x-csrf-token");

    if (
      !expectedToken ||
      !providedToken ||
      !tokensMatch(providedToken, expectedToken)
    ) {
      throw new AppError("Invalid or missing CSRF token", 403);
    }

    next();
  } catch (error) {
    next(error);
  }
};
