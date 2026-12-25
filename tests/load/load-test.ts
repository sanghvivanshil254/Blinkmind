import crypto from "node:crypto";
import { performance } from "node:perf_hooks";
import { io, type Socket } from "socket.io-client";
import { Redis } from "ioredis";
import pg from "pg";
import {
  CLIENT_EVENTS,
  GAME_TTL_SECONDS,
  SCORE_BASE_OFFSET,
  SERVER_EVENTS,
  type AnswerAck,
  type PublicQuestion,
  type QuestionEndPayload,
  type StateSnapshot,
} from "../../shared/index.js";

function parsePlayerCount(): number {
  const flag = process.argv.find((a) => a.startsWith("--players="));
  const raw = flag ? flag.split("=")[1] : process.env.PLAYER_COUNT;
  const n = Number(raw ?? 1000);
  if (!Number.isInteger(n) || n < 1) {
    throw new Error(`Invalid player count: ${String(raw)}`);
  }
  return n;
}

const PLAYER_COUNT = parsePlayerCount();
const SERVER_URL = process.env.TEST_SERVER_URL ?? "http://localhost:4000";
const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6379";
const DATABASE_URL =
  process.env.DATABASE_URL ??
  "postgres://blinkmind:blinkmind@localhost:5432/blinkmind";

const CONNECT_BATCH = 100;
const DB_BATCH = 200;

interface SeededPlayer {
  playerId: string;
  playerToken: string;
  nickname: string;
}

function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.ceil((p / 100) * sorted.length) - 1
  );
  return sorted[Math.max(0, idx)];
}

async function postJson<T>(
  path: string,
  body: unknown,
  headers: Record<string, string> = {}
): Promise<T> {
  const res = await fetch(`${SERVER_URL}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) {
    throw new Error(`${path} failed (${res.status}): ${JSON.stringify(data)}`);
  }
  return data;
}

function connectSocket(token: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = io(SERVER_URL, {
      auth: { token },
      transports: ["websocket"],
      reconnection: false,
      timeout: 15_000,
    });
    socket.once("connect", () => resolve(socket));
    socket.once("connect_error", (err) => {
      socket.disconnect();
      reject(err);
    });
  });
}

function emitAck<T>(
  socket: Socket,
  event: string,
  payload?: unknown,
  timeoutMs = 15_000
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Timeout waiting for ${event} ack`)),
      timeoutMs
    );
    const done = (res: T) => {
      clearTimeout(timer);
      resolve(res);
    };
    if (payload === undefined) {
      socket.emit(event, done);
    } else {
      socket.emit(event, payload, done);
    }
  });
}

async function seedPlayers(
  gameId: string,
  count: number,
  redis: Redis,
  pool: pg.Pool
): Promise<SeededPlayer[]> {
  // Seeded directly into Postgres + Redis to bypass the 30/min/IP HTTP join limiter on localhost
  const players: SeededPlayer[] = Array.from({ length: count }, (_, i) => ({
    playerId: crypto.randomUUID(),
    playerToken: crypto.randomBytes(32).toString("hex"),
    nickname: `load_${String(i + 1).padStart(4, "0")}`,
  }));

  for (let i = 0; i < players.length; i += DB_BATCH) {
    const chunk = players.slice(i, i + DB_BATCH);
    const values: unknown[] = [];
    const placeholders = chunk.map((p, idx) => {
      const base = idx * 3;
      values.push(p.playerId, gameId, p.nickname);
      return `($${base + 1}, $${base + 2}, $${base + 3}, 0)`;
    });
    await pool.query(
      `INSERT INTO players (id, game_id, nickname, final_score)
       VALUES ${placeholders.join(", ")}`,
      values
    );
  }

  for (let i = 0; i < players.length; i += DB_BATCH) {
    const chunk = players.slice(i, i + DB_BATCH);
    const pipe = redis.pipeline();
    for (const p of chunk) {
      pipe.hset(`game:${gameId}:players`, p.playerId, p.nickname);
      pipe.sadd(`game:${gameId}:nicknames`, p.nickname.toLowerCase());
      pipe.zadd(`game:${gameId}:scores`, SCORE_BASE_OFFSET, p.playerId);
      pipe.set(
        `token:${hashToken(p.playerToken)}`,
        JSON.stringify({ role: "player", gameId, playerId: p.playerId }),
        "EX",
        GAME_TTL_SECONDS
      );
    }
    pipe.expire(`game:${gameId}:players`, GAME_TTL_SECONDS);
    pipe.expire(`game:${gameId}:nicknames`, GAME_TTL_SECONDS);
    pipe.expire(`game:${gameId}:scores`, GAME_TTL_SECONDS);
    await pipe.exec();
  }

  return players;
}

async function main(): Promise<void> {
  const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: 3 });
  const pool = new pg.Pool({ connectionString: DATABASE_URL });
  const sockets: Socket[] = [];

  try {
    const health = await fetch(`${SERVER_URL}/health`);
    if (!health.ok) {
      throw new Error(`Server health check failed (${health.status})`);
    }

    const { quizId, hostKey } = await postJson<{
      quizId: string;
      hostKey: string;
    }>("/api/quizzes", {
      title: `Load Test (${PLAYER_COUNT} players)`,
      questions: [
        {
          text: "Load test question 1",
          options: ["A", "B", "C", "D"],
          correctOption: 1,
        },
      ],
    });

    const { gameId, pin, hostToken } = await postJson<{
      gameId: string;
      pin: string;
      hostToken: string;
    }>("/api/games", { quizId }, { "x-host-key": hostKey });

    // Sanity check one real HTTP /api/games/join before seeding the rest
    const tJoinStart = performance.now();
    const firstPlayer = await postJson<SeededPlayer>("/api/games/join", {
      pin,
      nickname: "load_0000",
    });
    const httpJoinMs = performance.now() - tJoinStart;

    const seeded = await seedPlayers(gameId, PLAYER_COUNT - 1, redis, pool);
    const players = [firstPlayer, ...seeded];

    const hostSocket = await connectSocket(hostToken);
    sockets.push(hostSocket);

    const tConnStart = performance.now();
    let connectErrors = 0;
    const playerSockets: Socket[] = [];
    for (let i = 0; i < players.length; i += CONNECT_BATCH) {
      const batch = players.slice(i, i + CONNECT_BATCH);
      const results = await Promise.allSettled(
        batch.map((p) => connectSocket(p.playerToken))
      );
      for (const r of results) {
        if (r.status === "fulfilled") {
          playerSockets.push(r.value);
          sockets.push(r.value);
        } else {
          connectErrors++;
        }
      }
    }
    const connectMs = performance.now() - tConnStart;

    // Verify state:sync under load in batches
    let syncErrors = 0;
    for (let i = 0; i < playerSockets.length; i += CONNECT_BATCH) {
      const batch = playerSockets.slice(i, i + CONNECT_BATCH);
      const results = await Promise.allSettled(
        batch.map((s) =>
          emitAck<{ ok: boolean; snapshot?: StateSnapshot }>(
            s,
            CLIENT_EVENTS.STATE_SYNC
          )
        )
      );
      for (const r of results) {
        if (r.status !== "fulfilled" || !r.value.ok) syncErrors++;
      }
    }

    // Start question and wait for question:start payload
    const qStartPromise = new Promise<PublicQuestion>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Timeout waiting for question:start")),
        10_000
      );
      hostSocket.once(SERVER_EVENTS.QUESTION_START, (q: PublicQuestion) => {
        clearTimeout(timer);
        resolve(q);
      });
    });

    const qEndPromise = new Promise<QuestionEndPayload>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Timeout waiting for question:end")),
        25_000
      );
      hostSocket.once(SERVER_EVENTS.QUESTION_END, (payload: QuestionEndPayload) => {
        clearTimeout(timer);
        resolve(payload);
      });
    });

    const hostStartAck = await emitAck<{ ok: boolean }>(
      hostSocket,
      CLIENT_EVENTS.HOST_NEXT,
      { questionIndex: 0 }
    );
    if (!hostStartAck.ok) throw new Error("Host failed to start question 0");

    const question = await qStartPromise;
    const [sec, usec] = (await redis.call("TIME")) as [string, string];
    const nowMs = Number(sec) * 1000 + Math.floor(Number(usec) / 1000);
    const waitMs = Math.max(0, question.startTime - nowMs + 50);
    if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));

    // Fire all player:answer events simultaneously
    const latencies: number[] = [];
    const statusCounts = { accepted: 0, duplicate: 0, late: 0, invalid: 0 };
    let answerErrors = 0;

    const tWaveStart = performance.now();
    await Promise.all(
      playerSockets.map(async (socket, idx) => {
        const t0 = performance.now();
        try {
          const ack = await emitAck<AnswerAck>(
            socket,
            CLIENT_EVENTS.PLAYER_ANSWER,
            { questionIndex: 0, optionId: idx % 4 }
          );
          latencies.push(performance.now() - t0);
          statusCounts[ack.status] = (statusCounts[ack.status] ?? 0) + 1;
        } catch {
          answerErrors++;
        }
      })
    );
    const waveMs = performance.now() - tWaveStart;

    const endPayload = await qEndPromise;
    const redisAnswerCount = await redis.hlen(`game:${gameId}:answers:0`);
    await emitAck<{ ok: boolean }>(hostSocket, CLIENT_EVENTS.HOST_END);

    latencies.sort((a, b) => a - b);
    const avg =
      latencies.length > 0
        ? latencies.reduce((sum, x) => sum + x, 0) / latencies.length
        : 0;
    const totalErrors = connectErrors + syncErrors + answerErrors;

    console.log(
      [
        `### Load Test Results (${PLAYER_COUNT} players)`,
        "",
        "| Metric | Value |",
        "| --- | --- |",
        `| HTTP join sanity check (1 player) | ${httpJoinMs.toFixed(1)} ms |`,
        `| Connected sockets | ${playerSockets.length} / ${PLAYER_COUNT} (${connectMs.toFixed(0)} ms) |`,
        `| Concurrent answer wave duration | ${waveMs.toFixed(1)} ms |`,
        `| Ack latency avg / p50 | ${avg.toFixed(1)} ms / ${percentile(latencies, 50).toFixed(1)} ms |`,
        `| Ack latency p95 / p99 / max | ${percentile(latencies, 95).toFixed(1)} ms / ${percentile(latencies, 99).toFixed(1)} ms / ${(latencies[latencies.length - 1] ?? 0).toFixed(1)} ms |`,
        `| Accepted / Duplicate / Late / Invalid | ${statusCounts.accepted} / ${statusCounts.duplicate} / ${statusCounts.late} / ${statusCounts.invalid} |`,
        `| Errors (connect / sync / answer) | ${connectErrors} / ${syncErrors} / ${answerErrors} (total: ${totalErrors}) |`,
        `| Redis saved answers / Reveal leaderboard | ${redisAnswerCount} / ${endPayload.leaderboard.length} entries |`,
        "",
        "> Note: 1 player joined via `POST /api/games/join` (sanity check); the remaining players were seeded directly into PostgreSQL + Redis to avoid the per-IP HTTP join limiter (30/min/IP) from localhost.",
      ].join("\n")
    );

    if (totalErrors > 0 || statusCounts.accepted !== PLAYER_COUNT) {
      process.exitCode = 1;
    }
  } finally {
    for (const s of sockets) {
      if (s.connected) s.disconnect();
    }
    await redis.quit();
    await pool.end();
  }
}

main().catch((err) => {
  console.error("Load test failed:", err);
  process.exit(1);
});
