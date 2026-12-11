import { Router } from "express";

import {
  loginRateLimiter,
  registerRateLimiter,
} from "../../middleware/rate-limit.js";
import { register } from "./auth.controller.js";
import { getCsrfToken } from "./csrf.controller.js";
import { login } from "./login.controller.js";
import { getCurrentUser } from "./me.controller.js";
import { logout } from "./logout.controller.js";
import { requireAuth } from "./auth.middleware.js";

const router = Router();

router.get("/csrf-token", getCsrfToken);
router.post("/register", registerRateLimiter, register);
router.post("/login", loginRateLimiter, login);

// Protected route.
router.get("/me", requireAuth, getCurrentUser);
router.post("/logout", requireAuth, logout);

export default router;