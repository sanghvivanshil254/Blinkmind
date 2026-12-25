import crypto from "node:crypto";
import { NextFunction, Request, RequestHandler, Response, Router } from "express";
import rateLimit from "express-rate-limit";
import { Server } from "socket.io";
import { z } from "zod";
import {
  GAME_TTL_SECONDS,
  SCORE_BASE_OFFSET,
  SERVER_EVENTS,
} from "@blinkmind/shared";
import {
  extractBearer,
  generatePin,
  generateToken,
  hashSecret,
  safeEqualHex,
} from "../auth.js";
import { pool } from "../db/index.js";
import { getLeaderboard } from "../game/engine.js";
import { gameKeys, redis } from "../redis/index.js";

const quizQuestionSchema = z.object({
  text: z.string().trim().min(1).max(300),
  options: z.tuple([
    z.string().trim().min(1).max(120),
    z.string().trim().min(1).max(120),
    z.string().trim().min(1).max(120),
    z.string().trim().min(1).max(120),
  ]),
  correctOption: z.number().int().min(0).max(3),
});

const createQuizSchema = z.object({
  title: z.string().trim().min(1).max(120),
  questions: z.array(quizQuestionSchema).min(1).max(50),
});

const createGameSchema = z.object({
  quizId: z.string().uuid(),
});

const joinGameSchema = z.object({
  pin: z.string().trim().regex(/^\d{6}$/, "PIN must be 6 digits"),
  nickname: z.string().trim().min(2, "Nickname must be 2–20 characters").max(20),
});

const createQuizLimiter = rateLimit({
  windowMs: 60_000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many quizzes created. Please wait a minute." },
});

const joinLimiter = rateLimit({
  windowMs: 60_000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many join attempts. Please wait a minute." },
});

const asyncRoute =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<void>): RequestHandler =>
  (req, res, next) => {
    void fn(req, res, next).catch(next);
  };

export function createApiRouter(io: Server): Router {
  const router = Router();

  router.get("/health", async (_req, res) => {
    let dbOk = false;
    let redisOk = false;
    try {
      await pool.query("SELECT 1");
      dbOk = true;
    } catch {
      dbOk = false;
    }
    try {
      const pong = await redis.ping();
      redisOk = pong === "PONG";
    } catch {
      redisOk = false;
    }
    const ok = dbOk && redisOk;
    res.status(ok ? 200 : 503).json({
      status: ok ? "ok" : "degraded",
      server: true,
      postgres: dbOk,
      redis: redisOk,
    });
  });

  router.post("/api/quizzes", createQuizLimiter, async (req, res) => {
    const parsed = createQuizSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid quiz" });
      return;
    }

    const quizId = crypto.randomUUID();
    const hostKey = generateToken();
    const hostKeyHash = hashSecret(hostKey);

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "INSERT INTO quizzes (id, title, host_key_hash) VALUES ($1, $2, $3)",
        [quizId, parsed.data.title, hostKeyHash]
      );
      for (let i = 0; i < parsed.data.questions.length; i++) {
        const q = parsed.data.questions[i];
        const optionsJson = q.options.map((text, idx) => ({ id: idx, text }));
        await client.query(
          `INSERT INTO questions (id, quiz_id, position, text, options, correct_option)
           VALUES ($1, $2, $3, $4, $5::jsonb, $6)`,
          [
            crypto.randomUUID(),
            quizId,
            i,
            q.text,
            JSON.stringify(optionsJson),
            q.correctOption,
          ]
        );
      }
      await client.query("COMMIT");
      res.status(201).json({ quizId, hostKey });
    } catch (err) {
      await client.query("ROLLBACK");
      console.error("Create quiz failed:", err);
      res.status(500).json({ error: "Failed to save quiz" });
    } finally {
      client.release();
    }
  });

  router.get("/api/quizzes/:quizId", asyncRoute(async (req, res) => {
    const hostKey =
      (req.headers["x-host-key"] as string | undefined) ??
      extractBearer(req.headers.authorization);
    if (!hostKey) {
      res.status(401).json({ error: "Host key required" });
      return;
    }

    const { quizId } = req.params;
    if (!z.string().uuid().safeParse(quizId).success) {
      res.status(400).json({ error: "Invalid quiz ID" });
      return;
    }

    const quizRes = await pool.query<{
      id: string;
      title: string;
      host_key_hash: string;
      hidden: boolean;
      created_at: string;
    }>("SELECT id, title, host_key_hash, hidden, created_at FROM quizzes WHERE id = $1", [
      quizId,
    ]);

    const quiz = quizRes.rows[0];
    if (!quiz || quiz.hidden) {
      res.status(404).json({ error: "Quiz not found" });
      return;
    }

    if (!safeEqualHex(hashSecret(hostKey), quiz.host_key_hash)) {
      res.status(403).json({ error: "Invalid host key" });
      return;
    }

    const qRes = await pool.query<{
      id: string;
      position: number;
      text: string;
      options: { id: number; text: string }[];
      correct_option: number;
    }>(
      "SELECT id, position, text, options, correct_option FROM questions WHERE quiz_id = $1 ORDER BY position ASC",
      [quizId]
    );

    res.json({
      id: quiz.id,
      title: quiz.title,
      createdAt: quiz.created_at,
      questions: qRes.rows.map((q) => ({
        id: q.id,
        position: q.position,
        text: q.text,
        options: q.options,
        correctOption: q.correct_option,
      })),
    });
  }));

  router.put("/api/quizzes/:quizId", asyncRoute(async (req, res) => {
    const hostKey =
      (req.headers["x-host-key"] as string | undefined) ??
      extractBearer(req.headers.authorization);
    if (!hostKey) {
      res.status(401).json({ error: "Host key required" });
      return;
    }

    const { quizId } = req.params;
    if (!z.string().uuid().safeParse(quizId).success) {
      res.status(400).json({ error: "Invalid quiz ID" });
      return;
    }

    const parsed = createQuizSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid quiz" });
      return;
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const quizRes = await client.query<{
        id: string;
        host_key_hash: string;
        hidden: boolean;
        created_at: string;
      }>(
        "SELECT id, host_key_hash, hidden, created_at FROM quizzes WHERE id = $1 FOR UPDATE",
        [quizId]
      );

      const quiz = quizRes.rows[0];
      if (!quiz || quiz.hidden) {
        await client.query("ROLLBACK");
        res.status(404).json({ error: "Quiz not found" });
        return;
      }

      if (!safeEqualHex(hashSecret(hostKey), quiz.host_key_hash)) {
        await client.query("ROLLBACK");
        res.status(403).json({ error: "Invalid host key" });
        return;
      }

      const activeGameRes = await client.query(
        "SELECT 1 FROM games WHERE quiz_id = $1 AND status != 'finished' LIMIT 1",
        [quizId]
      );
      if (activeGameRes.rows.length > 0) {
        await client.query("ROLLBACK");
        res.status(409).json({ error: "Cannot edit a quiz while a game is in progress" });
        return;
      }

      await client.query("UPDATE quizzes SET title = $1 WHERE id = $2", [
        parsed.data.title,
        quizId,
      ]);
      await client.query("DELETE FROM questions WHERE quiz_id = $1", [quizId]);

      const savedQuestions: {
        id: string;
        position: number;
        text: string;
        options: { id: number; text: string }[];
        correctOption: number;
      }[] = [];

      for (let i = 0; i < parsed.data.questions.length; i++) {
        const q = parsed.data.questions[i];
        const questionId = crypto.randomUUID();
        const optionsJson = q.options.map((text, idx) => ({ id: idx, text }));
        await client.query(
          `INSERT INTO questions (id, quiz_id, position, text, options, correct_option)
           VALUES ($1, $2, $3, $4, $5::jsonb, $6)`,
          [
            questionId,
            quizId,
            i,
            q.text,
            JSON.stringify(optionsJson),
            q.correctOption,
          ]
        );
        savedQuestions.push({
          id: questionId,
          position: i,
          text: q.text,
          options: optionsJson,
          correctOption: q.correctOption,
        });
      }

      await client.query("COMMIT");
      res.json({
        id: quiz.id,
        title: parsed.data.title,
        createdAt: quiz.created_at,
        questions: savedQuestions,
      });
    } catch (err) {
      await client.query("ROLLBACK");
      if ((err as { code?: string })?.code === "23503") {
        res.status(409).json({
          error: "Cannot replace questions for a quiz with past game answers",
        });
        return;
      }
      throw err;
    } finally {
      client.release();
    }
  }));

  router.post("/api/games", asyncRoute(async (req, res) => {
    const hostKey =
      (req.headers["x-host-key"] as string | undefined) ??
      extractBearer(req.headers.authorization);
    if (!hostKey) {
      res.status(401).json({ error: "Host key required" });
      return;
    }

    const parsed = createGameSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid quizId" });
      return;
    }

    const quizRes = await pool.query<{
      id: string;
      host_key_hash: string;
      hidden: boolean;
    }>("SELECT id, host_key_hash, hidden FROM quizzes WHERE id = $1", [
      parsed.data.quizId,
    ]);
    const quiz = quizRes.rows[0];
    if (!quiz || quiz.hidden) {
      res.status(404).json({ error: "Quiz not found" });
      return;
    }
    if (!safeEqualHex(hashSecret(hostKey), quiz.host_key_hash)) {
      res.status(403).json({ error: "Invalid host key" });
      return;
    }

    const gameId = crypto.randomUUID();
    let pin = "";
    for (let attempt = 0; attempt < 10; attempt++) {
      const candidate = generatePin();
      const set = await redis.set(
        gameKeys.pin(candidate),
        gameId,
        "EX",
        GAME_TTL_SECONDS,
        "NX"
      );
      if (set === "OK") {
        pin = candidate;
        break;
      }
    }
    if (!pin) {
      res.status(503).json({ error: "Could not allocate PIN. Try again." });
      return;
    }

    const hostToken = generateToken();
    const hostTokenHash = hashSecret(hostToken);

    try {
      await pool.query(
        "INSERT INTO games (id, quiz_id, pin, status) VALUES ($1, $2, $3, 'lobby')",
        [gameId, quiz.id, pin]
      );

      await redis
        .multi()
        .hset(gameKeys.game(gameId), {
          state: "lobby",
          pin,
          questionIndex: "-1",
          startTime: "0",
          deadline: "0",
        })
        .expire(gameKeys.game(gameId), GAME_TTL_SECONDS)
        .set(
          gameKeys.token(hostTokenHash),
          JSON.stringify({ role: "host", gameId }),
          "EX",
          GAME_TTL_SECONDS
        )
        .exec();
    } catch (err) {
      await redis.del(gameKeys.pin(pin)).catch(() => {});
      throw err;
    }

    res.status(201).json({ gameId, pin, hostToken });
  }));

  router.post("/api/games/join", joinLimiter, asyncRoute(async (req, res) => {
    const parsed = joinGameSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid input" });
      return;
    }

    const { pin, nickname } = parsed.data;
    const gameId = await redis.get(gameKeys.pin(pin));
    if (!gameId) {
      res.status(404).json({ error: "Wrong PIN — no live game found. Check the 6-digit PIN and try again." });
      return;
    }

    const state = await redis.hget(gameKeys.game(gameId), "state");
    if (!state) {
      res.status(404).json({ error: "Game not found or expired." });
      return;
    }
    if (state === "finished") {
      res.status(409).json({ error: "This game has already finished. Ask the host for a new game PIN." });
      return;
    }

    const normalizedNick = nickname.toLowerCase();
    const added = await redis.sadd(gameKeys.nicknames(gameId), normalizedNick);
    if (added === 0) {
      res.status(409).json({ error: "That nickname is already taken in this game. Choose a different nickname." });
      return;
    }

    const playerId = crypto.randomUUID();
    const playerToken = generateToken();
    const tokenHash = hashSecret(playerToken);

    try {
      await pool.query(
        "INSERT INTO players (id, game_id, nickname, final_score) VALUES ($1, $2, $3, 0)",
        [playerId, gameId, nickname]
      );
    } catch (err) {
      await redis.srem(gameKeys.nicknames(gameId), normalizedNick);
      console.error("Failed to insert player:", err);
      res.status(500).json({ error: "Could not join game" });
      return;
    }

    try {
      await redis
        .multi()
        .hset(gameKeys.players(gameId), playerId, nickname)
        .expire(gameKeys.players(gameId), GAME_TTL_SECONDS)
        .expire(gameKeys.nicknames(gameId), GAME_TTL_SECONDS)
        .zadd(gameKeys.scores(gameId), SCORE_BASE_OFFSET, playerId)
        .expire(gameKeys.scores(gameId), GAME_TTL_SECONDS)
        .set(
          gameKeys.token(tokenHash),
          JSON.stringify({ role: "player", gameId, playerId }),
          "EX",
          GAME_TTL_SECONDS
        )
        .exec();
    } catch (err) {
      await pool.query("DELETE FROM players WHERE id = $1", [playerId]).catch(() => {});
      await redis.srem(gameKeys.nicknames(gameId), normalizedNick).catch(() => {});
      throw err;
    }

    const latestState = await redis.hget(gameKeys.game(gameId), "state");
    if (latestState === "finished") {
      await pool.query("DELETE FROM players WHERE id = $1", [playerId]).catch(() => {});
      await redis
        .multi()
        .hdel(gameKeys.players(gameId), playerId)
        .srem(gameKeys.nicknames(gameId), normalizedNick)
        .zrem(gameKeys.scores(gameId), playerId)
        .del(gameKeys.token(tokenHash))
        .exec()
        .catch(() => {});
      res.status(409).json({ error: "This game has already finished." });
      return;
    }

    const playerCount = await redis.hlen(gameKeys.players(gameId));
    io.to(`game:${gameId}`).emit(SERVER_EVENTS.LOBBY_UPDATE, { playerCount });

    res.status(201).json({ gameId, playerId, playerToken, nickname });
  }));

  router.get("/api/games/:gameId/results", asyncRoute(async (req, res) => {
    const token = extractBearer(req.headers.authorization);
    if (!token) {
      res.status(401).json({ error: "Token required" });
      return;
    }

    const identityRaw = await redis.get(gameKeys.token(hashSecret(token)));
    if (!identityRaw) {
      res.status(401).json({ error: "Session expired" });
      return;
    }

    const identity = JSON.parse(identityRaw) as {
      role: "host" | "player";
      gameId: string;
    };
    if (identity.gameId !== req.params.gameId) {
      res.status(403).json({ error: "Token does not match this game" });
      return;
    }

    const [leaderboard, totalPlayers] = await Promise.all([
      getLeaderboard(identity.gameId, 10),
      redis.hlen(gameKeys.players(identity.gameId)),
    ]);

    res.json({ gameId: identity.gameId, leaderboard, totalPlayers });
  }));

  router.get("/api/games/:gameId/my-answers", asyncRoute(async (req, res) => {
    const token = extractBearer(req.headers.authorization);
    if (!token) {
      res.status(401).json({ error: "Token required" });
      return;
    }

    const { gameId } = req.params;
    if (!z.string().uuid().safeParse(gameId).success) {
      res.status(400).json({ error: "Invalid game ID" });
      return;
    }

    const identityRaw = await redis.get(gameKeys.token(hashSecret(token)));
    if (!identityRaw) {
      res.status(401).json({ error: "Session expired" });
      return;
    }

    const identity = JSON.parse(identityRaw) as {
      role: "host" | "player";
      gameId: string;
      playerId?: string;
    };
    if (identity.gameId !== gameId) {
      res.status(403).json({ error: "Token does not match this game" });
      return;
    }
    if (identity.role !== "player" || !identity.playerId) {
      res.status(403).json({ error: "Player token required" });
      return;
    }

    const redisState = await redis.hget(gameKeys.game(gameId), "state");
    let state = redisState;
    if (!state) {
      const gameRes = await pool.query<{ status: string }>(
        "SELECT status FROM games WHERE id = $1",
        [gameId]
      );
      state = gameRes.rows[0]?.status ?? null;
    }

    if (!state) {
      res.status(404).json({ error: "Game not found" });
      return;
    }
    if (state !== "finished") {
      res.status(409).json({ error: "Answers are only available after the game ends" });
      return;
    }

    const qRes = await pool.query<{
      position: number;
      text: string;
      options: { id: number; text: string }[];
      correct_option: number;
      chosen_option: number | null;
      points_earned: number | null;
    }>(
      `SELECT q.position, q.text, q.options, q.correct_option,
              a.option AS chosen_option, a.points AS points_earned
       FROM games g
       JOIN questions q ON q.quiz_id = g.quiz_id
       LEFT JOIN answers a
         ON a.game_id = g.id AND a.question_id = q.id AND a.player_id = $2
       WHERE g.id = $1
       ORDER BY q.position ASC`,
      [gameId, identity.playerId]
    );

    res.json({
      questions: qRes.rows.map((q) => ({
        index: q.position,
        text: q.text,
        options: q.options,
        correctOption: q.correct_option,
        chosenOption: q.chosen_option,
        pointsEarned: Number(q.points_earned ?? 0),
        correct: q.chosen_option !== null && q.chosen_option === q.correct_option,
      })),
    });
  }));

  return router;
}
