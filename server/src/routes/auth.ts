import crypto from "node:crypto";
import { NextFunction, Request, RequestHandler, Response, Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import {
  extractBearer,
  generateToken,
  hashPassword,
  hashSecret,
  verifyPassword,
} from "../auth.js";
import { pool } from "../db/index.js";
import { redis } from "../redis/index.js";

const USER_TOKEN_TTL_SECONDS = 86_400; // 24 hours
const ADMIN_TOKEN_TTL_SECONDS = 7_200; // 2 hours

export const DEMO_USERS = [
  {
    name: "Demo Player",
    email: "player@blinkmind.demo",
    password: "PlayerDemo123!",
    role: "player" as const,
  },
  {
    name: "Demo Host",
    email: "host@blinkmind.demo",
    password: "HostDemo123!",
    role: "host" as const,
  },
  {
    name: "Demo Admin",
    email: "admin@blinkmind.demo",
    password: "AdminDemo123!",
    role: "admin" as const,
  },
];

// shortcut: demo accounts default on for local assessment; set ALLOW_DEMO_LOGIN=false in production
const demoLoginEnabled = process.env.ALLOW_DEMO_LOGIN !== "false";

export async function seedDemoUsers(): Promise<void> {
  if (!demoLoginEnabled) return;
  for (const user of DEMO_USERS) {
    const hash = hashPassword(user.password);
    await pool.query(
      `INSERT INTO users (id, name, email, password_hash, role)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (email) DO NOTHING`,
      [crypto.randomUUID(), user.name, user.email, hash, user.role]
    );
  }
}

const registerSchema = z.object({
  name: z.string().trim().min(2, "Name must be 2–40 characters").max(40),
  email: z.string().trim().email("Enter a valid email address").max(160),
  password: z.string().min(8, "Password must be at least 8 characters").max(128),
  role: z.enum(["player", "host"]), // Public sign-up can never create admin
});

const loginSchema = z.object({
  email: z.string().trim().email("Enter a valid email address"),
  password: z.string().min(1, "Password is required"),
});

const authLimiter = rateLimit({
  windowMs: 60_000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many auth attempts. Please wait a minute." },
});

const asyncRoute =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<void>): RequestHandler =>
  (req, res, next) => {
    void fn(req, res, next).catch(next);
  };

function userTokenKey(hash: string): string {
  return `user_token:${hash}`;
}

function adminTokenKey(hash: string): string {
  return `admin_token:${hash}`;
}

async function issueSession(user: {
  id: string;
  name: string;
  email: string;
  role: "player" | "host" | "admin";
}): Promise<string> {
  const token = generateToken();
  const hash = hashSecret(token);
  const multi = redis
    .multi()
    .set(userTokenKey(hash), JSON.stringify(user), "EX", USER_TOKEN_TTL_SECONDS);

  if (user.role === "admin") {
    multi.set(
      adminTokenKey(hash),
      JSON.stringify({ role: "admin", email: user.email }),
      "EX",
      ADMIN_TOKEN_TTL_SECONDS
    );
  }
  await multi.exec();
  return token;
}

export function createAuthRouter(): Router {
  const router = Router();

  router.post(
    "/api/auth/register",
    authLimiter,
    asyncRoute(async (req, res) => {
      const parsed = registerSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid input" });
        return;
      }

      const email = parsed.data.email.toLowerCase();
      const id = crypto.randomUUID();
      const passwordHash = hashPassword(parsed.data.password);

      try {
        await pool.query(
          `INSERT INTO users (id, name, email, password_hash, role)
           VALUES ($1, $2, $3, $4, $5)`,
          [id, parsed.data.name, email, passwordHash, parsed.data.role]
        );
      } catch (err) {
        const code = (err as { code?: string }).code;
        if (code === "23505") {
          res.status(409).json({ error: "An account with this email already exists. Sign in instead." });
          return;
        }
        throw err;
      }

      const user = { id, name: parsed.data.name, email, role: parsed.data.role };
      const token = await issueSession(user);
      res.status(201).json({ token, user });
    })
  );

  router.post(
    "/api/auth/login",
    authLimiter,
    asyncRoute(async (req, res) => {
      const parsed = loginSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid credentials" });
        return;
      }

      const email = parsed.data.email.toLowerCase();
      const result = await pool.query<{
        id: string;
        name: string;
        email: string;
        password_hash: string;
        role: "player" | "host" | "admin";
      }>("SELECT id, name, email, password_hash, role FROM users WHERE email = $1", [
        email,
      ]);
      const row = result.rows[0];
      if (!row || !verifyPassword(parsed.data.password, row.password_hash)) {
        res.status(401).json({ error: "Invalid email or password. Check your credentials and try again." });
        return;
      }

      const user = { id: row.id, name: row.name, email: row.email, role: row.role };
      const token = await issueSession(user);
      res.json({ token, user });
    })
  );

  router.get(
    "/api/auth/me",
    asyncRoute(async (req, res) => {
      const token = extractBearer(req.headers.authorization);
      if (!token) {
        res.status(401).json({ error: "Not signed in" });
        return;
      }
      const raw = await redis.get(userTokenKey(hashSecret(token)));
      if (!raw) {
        res.status(401).json({ error: "Session expired. Please sign in again." });
        return;
      }
      res.json({ user: JSON.parse(raw) });
    })
  );

  router.post(
    "/api/auth/logout",
    asyncRoute(async (req, res) => {
      const token = extractBearer(req.headers.authorization);
      if (token) {
        const hash = hashSecret(token);
        await redis.del(userTokenKey(hash), adminTokenKey(hash));
      }
      res.json({ ok: true });
    })
  );

  return router;
}
