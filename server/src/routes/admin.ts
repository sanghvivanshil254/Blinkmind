import { NextFunction, Request, RequestHandler, Response, Router } from "express";
import rateLimit from "express-rate-limit";
import { Server } from "socket.io";
import { z } from "zod";
import { LeaderboardEntry } from "@blinkmind/shared";
import {
  extractBearer,
  generateToken,
  hashSecret,
  safeEqualHex,
  verifyPassword,
} from "../auth.js";
import { config } from "../config.js";
import { pool } from "../db/index.js";
import { endGame, getLeaderboard } from "../game/engine.js";
import { gameKeys, redis } from "../redis/index.js";

const ADMIN_TOKEN_TTL_SECONDS = 7200;

const adminTokenKey = (hash: string): string => `admin_token:${hash}`;

const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
});

const adminLoginLimiter = rateLimit({
  windowMs: 60_000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many login attempts. Please wait a minute." },
});

const asyncRoute =
  (
    fn: (req: Request, res: Response, next: NextFunction) => Promise<void>
  ): RequestHandler =>
  (req, res, next) => {
    void fn(req, res, next).catch(next);
  };

const requireAdmin: RequestHandler = asyncRoute(async (req, res, next) => {
  const token = extractBearer(req.headers.authorization);
  if (!token) {
    res.status(401).json({ error: "Admin token required" });
    return;
  }

  const raw = await redis.get(adminTokenKey(hashSecret(token)));
  if (!raw) {
    res.status(401).json({ error: "Admin session expired or invalid" });
    return;
  }

  let payload: { role?: string; email?: string };
  try {
    payload = JSON.parse(raw) as { role?: string; email?: string };
  } catch {
    res.status(401).json({ error: "Admin session invalid" });
    return;
  }

  if (payload.role !== "admin") {
    res.status(401).json({ error: "Admin access required" });
    return;
  }

  next();
});

export function createAdminRouter(io: Server): Router {
  const router = Router();

  router.post(
    "/api/admin/login",
    adminLoginLimiter,
    asyncRoute(async (req, res) => {
      if (!config.adminEmail || !config.adminPasswordHash) {
        res.status(503).json({ error: "Admin account is not configured" });
        return;
      }

      const parsed = loginSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "Valid email and password are required" });
        return;
      }

      const emailMatch = safeEqualHex(
        hashSecret(parsed.data.email.toLowerCase()),
        hashSecret(config.adminEmail)
      );
      const passwordMatch = verifyPassword(
        parsed.data.password,
        config.adminPasswordHash
      );

      if (!emailMatch || !passwordMatch) {
        res.status(401).json({ error: "Invalid email or password" });
        return;
      }

      const token = generateToken();
      await redis.set(
        adminTokenKey(hashSecret(token)),
        JSON.stringify({ role: "admin", email: config.adminEmail }),
        "EX",
        ADMIN_TOKEN_TTL_SECONDS
      );

      res.json({
        token,
        email: config.adminEmail,
        expiresInSeconds: ADMIN_TOKEN_TTL_SECONDS,
      });
    })
  );

  router.get(
    "/api/admin/games",
    requireAdmin,
    asyncRoute(async (_req, res) => {
      const dbRes = await pool.query<{
        id: string;
        quiz_id: string;
        quiz_title: string;
        pin: string;
        status: string;
        created_at: string;
        ended_at: string | null;
        db_player_count: number;
      }>(
        `SELECT g.id, g.quiz_id, q.title AS quiz_title, g.pin, g.status,
                g.created_at, g.ended_at, COUNT(p.id)::int AS db_player_count
         FROM games g
         JOIN quizzes q ON q.id = g.quiz_id
         LEFT JOIN players p ON p.game_id = g.id
         GROUP BY g.id, q.title
         ORDER BY g.created_at DESC`
      );

      const pipeline = redis.pipeline();
      for (const row of dbRes.rows) {
        pipeline.hget(gameKeys.game(row.id), "state");
        pipeline.hlen(gameKeys.players(row.id));
      }
      const redisResults = dbRes.rows.length > 0 ? await pipeline.exec() : [];

      const games = dbRes.rows.map((row, idx) => {
        const stateTuple = redisResults?.[idx * 2];
        const countTuple = redisResults?.[idx * 2 + 1];
        const liveState =
          stateTuple && !stateTuple[0] && typeof stateTuple[1] === "string"
            ? stateTuple[1]
            : null;
        const liveCount =
          countTuple && !countTuple[0] && typeof countTuple[1] === "number"
            ? countTuple[1]
            : null;

        const hasLiveState = liveState !== null;
        return {
          id: row.id,
          quizId: row.quiz_id,
          quizTitle: row.quiz_title,
          pin: row.pin,
          status: hasLiveState ? liveState : row.status,
          playerCount: hasLiveState && liveCount !== null ? liveCount : row.db_player_count,
          live: hasLiveState && liveState !== "finished",
          createdAt: row.created_at,
          endedAt: row.ended_at,
        };
      });

      res.json({ games });
    })
  );

  router.get(
    "/api/admin/games/:gameId",
    requireAdmin,
    asyncRoute(async (req, res) => {
      const { gameId } = req.params;
      if (!z.string().uuid().safeParse(gameId).success) {
        res.status(400).json({ error: "Invalid game ID" });
        return;
      }

      const dbRes = await pool.query<{
        id: string;
        quiz_id: string;
        quiz_title: string;
        pin: string;
        status: string;
        created_at: string;
        ended_at: string | null;
      }>(
        `SELECT g.id, g.quiz_id, q.title AS quiz_title, g.pin, g.status,
                g.created_at, g.ended_at
         FROM games g
         JOIN quizzes q ON q.id = g.quiz_id
         WHERE g.id = $1`,
        [gameId]
      );

      const row = dbRes.rows[0];
      if (!row) {
        res.status(404).json({ error: "Game not found" });
        return;
      }

      const liveGame = await redis.hgetall(gameKeys.game(gameId));
      const isInRedis = Boolean(liveGame.state);

      let status = row.status;
      let playerCount = 0;
      let questionIndex: number | null = null;
      let leaderboard: LeaderboardEntry[] = [];

      if (isInRedis) {
        status = liveGame.state;
        questionIndex = Number(liveGame.questionIndex ?? -1);
        playerCount = await redis.hlen(gameKeys.players(gameId));
        leaderboard =
          playerCount > 0 ? await getLeaderboard(gameId, playerCount) : [];
      } else {
        const playersRes = await pool.query<{
          id: string;
          nickname: string;
          final_score: number;
        }>(
          `SELECT id, nickname, final_score
           FROM players
           WHERE game_id = $1
           ORDER BY final_score DESC, nickname ASC`,
          [gameId]
        );
        leaderboard = playersRes.rows.map((p, idx) => ({
          playerId: p.id,
          nickname: p.nickname,
          score: Number(p.final_score),
          rank: idx + 1,
        }));
        playerCount = leaderboard.length;
      }

      res.json({
        game: {
          id: row.id,
          quizId: row.quiz_id,
          quizTitle: row.quiz_title,
          pin: row.pin,
          status,
          playerCount,
          questionIndex,
          createdAt: row.created_at,
          endedAt: row.ended_at,
        },
        leaderboard,
      });
    })
  );

  router.post(
    "/api/admin/games/:gameId/end",
    requireAdmin,
    asyncRoute(async (req, res) => {
      const { gameId } = req.params;
      if (!z.string().uuid().safeParse(gameId).success) {
        res.status(400).json({ error: "Invalid game ID" });
        return;
      }

      const dbRes = await pool.query<{ status: string }>(
        "SELECT status FROM games WHERE id = $1",
        [gameId]
      );
      const row = dbRes.rows[0];
      if (!row) {
        res.status(404).json({ error: "Game not found" });
        return;
      }

      const ended = await endGame(io, gameId);
      if (!ended) {
        const redisState = await redis.hget(gameKeys.game(gameId), "state");
        if (!redisState && row.status !== "finished") {
          await pool.query(
            "UPDATE games SET status = 'finished', ended_at = COALESCE(ended_at, NOW()) WHERE id = $1",
            [gameId]
          );
          res.json({ ok: true, gameId, ended: true });
          return;
        }
        res.status(409).json({ error: "Game is already finished" });
        return;
      }

      res.json({ ok: true, gameId, ended: true });
    })
  );

  router.get(
    "/api/admin/quizzes",
    requireAdmin,
    asyncRoute(async (_req, res) => {
      const dbRes = await pool.query<{
        id: string;
        title: string;
        created_at: string;
        question_count: number;
        live_games: number;
        total_games: number;
      }>(
        `SELECT q.id, q.title, q.created_at,
                (SELECT COUNT(*)::int FROM questions qs WHERE qs.quiz_id = q.id) AS question_count,
                (SELECT COUNT(*)::int FROM games g WHERE g.quiz_id = q.id AND g.status != 'finished') AS live_games,
                (SELECT COUNT(*)::int FROM games g WHERE g.quiz_id = q.id) AS total_games
         FROM quizzes q
         WHERE q.hidden = FALSE
         ORDER BY q.created_at DESC`
      );

      res.json({
        quizzes: dbRes.rows.map((q) => ({
          id: q.id,
          title: q.title,
          createdAt: q.created_at,
          questionCount: q.question_count,
          liveGames: q.live_games,
          totalGames: q.total_games,
        })),
      });
    })
  );

  router.delete(
    "/api/admin/quizzes/:quizId",
    requireAdmin,
    asyncRoute(async (req, res) => {
      const { quizId } = req.params;
      if (!z.string().uuid().safeParse(quizId).success) {
        res.status(400).json({ error: "Invalid quiz ID" });
        return;
      }

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const quizRes = await client.query<{ id: string; hidden: boolean }>(
          "SELECT id, hidden FROM quizzes WHERE id = $1 FOR UPDATE",
          [quizId]
        );
        const quiz = quizRes.rows[0];
        if (!quiz || quiz.hidden) {
          await client.query("ROLLBACK");
          res.status(404).json({ error: "Quiz not found" });
          return;
        }

        const liveRes = await client.query(
          "SELECT 1 FROM games WHERE quiz_id = $1 AND status != 'finished' LIMIT 1",
          [quizId]
        );
        if (liveRes.rows.length > 0) {
          await client.query("ROLLBACK");
          res.status(409).json({
            error: "Cannot delete a quiz while it has live games",
          });
          return;
        }

        await client.query("UPDATE quizzes SET hidden = TRUE WHERE id = $1", [
          quizId,
        ]);
        await client.query("COMMIT");
        res.json({ ok: true, quizId });
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    })
  );

  return router;
}
