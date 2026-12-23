import "dotenv/config";
import { z } from "zod";

const parseAllowedOrigins = (
  raw: string | undefined,
  nodeEnv: "development" | "production" | "test",
): string[] => {
  const source =
    raw?.trim() || (nodeEnv === "production" ? "" : "http://localhost:5173");

  if (!source) {
    throw new Error(
      "CLIENT_ORIGIN must be configured with one or more explicit origins in production",
    );
  }

  const origins = source
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);

  if (origins.length === 0) {
    throw new Error("CLIENT_ORIGIN must contain at least one valid origin");
  }

  return origins.map((entry) => {
    if (entry === "*") {
      throw new Error(
        "CLIENT_ORIGIN cannot use wildcard '*' with credentialed requests",
      );
    }

    let parsed: URL;
    try {
      parsed = new URL(entry);
    } catch {
      throw new Error(`Invalid CLIENT_ORIGIN URL: ${entry}`);
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error(`Unsupported CLIENT_ORIGIN protocol: ${entry}`);
    }

    return parsed.origin;
  });
};

const parseTrustProxy = (raw: string | undefined): boolean | number | string => {
  if (!raw || raw.trim() === "" || raw.trim().toLowerCase() === "false") {
    return false;
  }

  const trimmed = raw.trim();
  if (trimmed.toLowerCase() === "true") {
    return true;
  }

  if (/^\d+$/.test(trimmed)) {
    return Number.parseInt(trimmed, 10);
  }

  return trimmed;
};

const envSchema = z.object({
  NODE_ENV: z
    .enum(["development", "production", "test"])
    .default("development"),

  PORT: z.coerce.number().int().positive().default(5000),

  DATABASE_URL: z.url(),
  AI_PROVIDER: z.enum(["disabled", "stub", "gemini"]).default("disabled"),
  GEMINI_API_KEY: z.string().trim().optional(),
  GEMINI_MODEL: z.string().trim().optional(),
  AI_TIMEOUT_MS: z.coerce.number().int().positive().max(120000).default(15000),
  AI_USER_LIMIT: z.coerce.number().int().positive().default(10),
  AI_WORKSPACE_LIMIT: z.coerce.number().int().positive().default(50),
  AI_WINDOW_MS: z.coerce.number().int().positive().max(86400000).default(3600000),

  SESSION_SECRET: z.string().min(32),

  CLIENT_ORIGIN: z.string().optional(),

  TRUST_PROXY: z.string().optional(),

  COOKIE_SECURE: z.enum(["auto", "true", "false"]).default("auto"),

  COOKIE_SAMESITE: z.enum(["lax", "strict", "none"]).default("lax"),

  COOKIE_PATH: z.string().trim().min(1).default("/"),

  COOKIE_MAX_AGE_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(1000 * 60 * 60 * 24),

  RATE_LIMIT_WINDOW_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(15 * 60 * 1000),

  LOGIN_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(10),

  REGISTER_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(10),
});

const parsedEnv = envSchema.safeParse(process.env);

if (!parsedEnv.success) {
  console.error("Invalid environment configuration:");
  console.error(z.treeifyError(parsedEnv.error));
  process.exit(1);
}

let allowedOrigins: string[];
try {
  allowedOrigins = parseAllowedOrigins(
    parsedEnv.data.CLIENT_ORIGIN,
    parsedEnv.data.NODE_ENV,
  );
} catch (error) {
  console.error(
    "Invalid CLIENT_ORIGIN configuration:",
    error instanceof Error ? error.message : error,
  );
  process.exit(1);
}

const cookieSecureResolved =
  parsedEnv.data.COOKIE_SECURE === "auto"
    ? parsedEnv.data.NODE_ENV === "production"
    : parsedEnv.data.COOKIE_SECURE === "true";

if (parsedEnv.data.COOKIE_SAMESITE === "none" && !cookieSecureResolved) {
  console.error(
    "Invalid cookie configuration: COOKIE_SAMESITE=none requires COOKIE_SECURE=true",
  );
  process.exit(1);
}

export const env = {
  ...parsedEnv.data,
  ALLOWED_ORIGINS: allowedOrigins,
  TRUST_PROXY_VALUE: parseTrustProxy(parsedEnv.data.TRUST_PROXY),
  COOKIE_SECURE_RESOLVED: cookieSecureResolved,
};
