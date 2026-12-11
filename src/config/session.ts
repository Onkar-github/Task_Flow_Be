import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";

import session, { type Session, type SessionData } from "express-session";
import connectPgSimple from "connect-pg-simple";
import pg from "pg";

import { prisma } from "./database.js";
import { env } from "./env.js";

const require = createRequire(import.meta.url);
const cookie = require("cookie") as typeof import("cookie");
const cookieSignature = require("cookie-signature") as typeof import("cookie-signature");

export const SESSION_COOKIE_NAME = "ai_task_flow.sid";

export const SESSION_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: env.COOKIE_SECURE_RESOLVED,
  sameSite: env.COOKIE_SAMESITE,
  path: env.COOKIE_PATH,
} as const;

export const generateCsrfToken = (): string => randomBytes(32).toString("hex");

export const ensureSessionCsrfToken = (
  sess: Session & Partial<SessionData>,
): string => {
  if (!sess.csrfToken) {
    sess.csrfToken = generateCsrfToken();
  }
  return sess.csrfToken;
};

const PgSession = connectPgSimple(session);

const sessionPool = new pg.Pool({
  connectionString: env.DATABASE_URL,
});

export const sessionMiddleware = session({
  store: new PgSession({
    pool: sessionPool,
    tableName: "user_sessions",
    createTableIfMissing: false,
  }),

  name: SESSION_COOKIE_NAME,
  secret: env.SESSION_SECRET,

  resave: false,
  saveUninitialized: false,

  cookie: {
    ...SESSION_COOKIE_OPTIONS,
    maxAge: env.COOKIE_MAX_AGE_MS,
  },
});

const readSessionUserId = (sess: unknown): string | null => {
  if (
    sess === null ||
    typeof sess !== "object" ||
    Array.isArray(sess) ||
    !("userId" in sess)
  ) {
    return null;
  }

  const userId = sess.userId;
  return typeof userId === "string" ? userId : null;
};

export const getSessionIdFromCookieHeader = (
  cookieHeader: string | null | undefined,
): string | null => {
  if (!cookieHeader) {
    return null;
  }

  const cookies = cookie.parse(cookieHeader);
  const raw = cookies[SESSION_COOKIE_NAME];

  if (!raw || !raw.startsWith("s:")) {
    return null;
  }

  const unsigned = cookieSignature.unsign(raw.slice(2), env.SESSION_SECRET);
  return unsigned === false ? null : unsigned;
};

export type SessionAuth = {
  sessionId: string;
  userId: string;
};

export const getSessionAuthFromCookieHeader = async (
  cookieHeader: string | null | undefined,
): Promise<SessionAuth | null> => {
  const sessionId = getSessionIdFromCookieHeader(cookieHeader);

  if (!sessionId) {
    return null;
  }

  const sessionRow = await prisma.session.findFirst({
    where: {
      sid: sessionId,
      expire: { gt: new Date() },
    },
    select: { sess: true },
  });

  if (!sessionRow) {
    return null;
  }

  const userId = readSessionUserId(sessionRow.sess);
  if (!userId) {
    return null;
  }

  return { sessionId, userId };
};

export const getUserIdFromCookieHeader = async (
  cookieHeader: string | null | undefined,
): Promise<string | null> => {
  const auth = await getSessionAuthFromCookieHeader(cookieHeader);
  return auth?.userId ?? null;
};

export const closeSessionPool = async (): Promise<void> => {
  await sessionPool.end();
};