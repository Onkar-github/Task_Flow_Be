import type { RequestHandler } from "express";

import {
  SESSION_COOKIE_NAME,
  SESSION_COOKIE_OPTIONS,
} from "../../config/session.js";
import { revokeSessionNoteConnections } from "../notes/notes.hooks.js";
import { revokeSessionSockets } from "../realtime/realtime.service.js";

export const logout: RequestHandler = (req, res, next) => {
  const sessionId = req.sessionID;

  req.session.destroy((error) => {
    if (error) {
      next(error);
      return;
    }

    revokeSessionNoteConnections(sessionId);
    void revokeSessionSockets(sessionId);

    // Remove the session cookie from the browser using matching attributes.
    res.clearCookie(SESSION_COOKIE_NAME, SESSION_COOKIE_OPTIONS);

    res.status(200).json({
      success: true,
      message: "Logout successful",
    });
  });
};