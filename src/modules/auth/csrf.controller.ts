import type { RequestHandler } from "express";

import { ensureSessionCsrfToken } from "../../config/session.js";

export const getCsrfToken: RequestHandler = async (req, res, next) => {
  try {
    const hadToken = Boolean(req.session.csrfToken);
    const csrfToken = ensureSessionCsrfToken(req.session);

    if (!hadToken) {
      await new Promise<void>((resolve, reject) => {
        req.session.save((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      });
    }

    res.status(200).json({
      success: true,
      data: { csrfToken },
    });
  } catch (error) {
    next(error);
  }
};
