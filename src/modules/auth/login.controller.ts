import type { RequestHandler } from "express";

import { generateCsrfToken } from "../../config/session.js";
import { authenticateUser } from "./auth.service.js";
import { loginSchema } from "./login.validation.js";

export const login: RequestHandler = async (req, res, next) => {
  try {
    const input = loginSchema.parse(req.body);

    const user = await authenticateUser(input);

    // Regenerate session ID after successful authentication.
    await new Promise<void>((resolve, reject) => {
      req.session.regenerate((error) => {
        if (error) {
          reject(error);
          return;
        }

        resolve();
      });
    });

    // Store the authenticated user's ID and a fresh session-bound CSRF token.
    req.session.userId = user.id;
    const csrfToken = generateCsrfToken();
    req.session.csrfToken = csrfToken;

    // Ensure the session is persisted before responding.
    await new Promise<void>((resolve, reject) => {
      req.session.save((error) => {
        if (error) {
          reject(error);
          return;
        }

        resolve();
      });
    });

    res.status(200).json({
      success: true,
      message: "Login successful",
      data: {
        user,
        csrfToken,
      },
    });
  } catch (error) {
    next(error);
  }
};