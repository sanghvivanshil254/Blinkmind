import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { io, type Socket } from "socket.io-client";
import { Redis } from "ioredis";
import {
  CLIENT_EVENTS,
  SCORE_MULTIPLIER,
  SERVER_EVENTS,
  scoreFromRanked,
  type AnswerAck,
  type PublicQuestion,
  type StateSnapshot,
} from "../../shared/index.js";
import {
  gameKeys,
  redis as serverRedis,
  runFinaliseQuestion,
} from "../../server/src/redis/index.js";

const SERVER_URL = process.env.TEST_SERVER_URL ?? "http://localhost:4000";
const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6379";

const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: 3 });
const openSockets: Socket[] = [];

interface GameFixture {
  quizId: string;
  hostKey: string;
  gameId: string;
  pin: string;
  hostToken: string;
}

interface JoinedPlayer {
  gameId: string;
  playerId: string;
  playerToken: string;
  nickname: string;
}

const SAMPLE_QUESTIONS = [
  {
    text: "What is 2 + 2?",
    options: ["3", "4", "5", "6"] as [string, string, string, string],
    correctOption: 1,
  },
  {
    text: "Capital of France?",
    options: ["Berlin", "Madrid", "Paris", "Rome"] as [string, string, string, string],
    correctOption: 2,
  },
];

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
  assert.ok(res.ok, `${path} failed (${res.status}): ${JSON.stringify(data)}`);
  return data;
}

async function createQuizAndGame(): Promise<GameFixture> {
  const { quizId, hostKey } = await postJson<{ quizId: string; hostKey: string }>(
    "/api/quizzes",
    { title: "Core Integration Quiz", questions: SAMPLE_QUESTIONS }
  );
  const { gameId, pin, hostToken } = await postJson<{
    gameId: string;
    pin: string;
    hostToken: string;
  }>("/api/games", { quizId }, { "x-host-key": hostKey });
  return { quizId, hostKey, gameId, pin, hostToken };
}

async function joinPlayer(pin: string, nickname: string): Promise<JoinedPlayer> {
  return postJson<JoinedPlayer>("/api/games/join", { pin, nickname });
}

function connectSocket(token: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = io(SERVER_URL, {
      auth: { token },
      transports: ["websocket"],
      reconnection: false,
      timeout: 5_000,
    });
    openSockets.push(socket);
    socket.once("connect", () => resolve(socket));
    socket.once("connect_error", reject);
  });
}

function emitAck<T>(socket: Socket, event: string, payload?: unknown): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Ack timeout for ${event}`)),
      5_000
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

function waitForEvent<T>(socket: Socket, event: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Event timeout for ${event}`)),
      5_000
    );
    socket.once(event, (data: T) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

async function getRedisNowMs(): Promise<number> {
  const [sec, usec] = (await redis.call("TIME")) as [string, string];
  return Number(sec) * 1000 + Math.floor(Number(usec) / 1000);
}

// Shift Redis window so tests run immediately without sleeping QUESTION_LEAD_MS (1.5s)
async function setQuestionWindow(
  gameId: string,
  startOffsetMs: number,
  deadlineOffsetMs: number
): Promise<void> {
  const nowMs = await getRedisNowMs();
  await redis.hset(gameKeys.game(gameId), {
    startTime: String(nowMs + startOffsetMs),
    deadline: String(nowMs + deadlineOffsetMs),
  });
}

before(async () => {
  const res = await fetch(`${SERVER_URL}/health`);
  assert.ok(
    res.ok,
    `Server not healthy at ${SERVER_URL}/health (status ${res.status})`
  );
  assert.equal(await redis.ping(), "PONG");
});

after(async () => {
  for (const s of openSockets) {
    if (s.connected) s.disconnect();
  }
  await redis.quit();
  if (serverRedis.status !== "end" && serverRedis.status !== "wait") {
    await serverRedis.quit();
  }
});

test("question:start never exposes correctOption", async () => {
  const game = await createQuizAndGame();
  const player = await joinPlayer(game.pin, "LeakCheck");
  const hostSocket = await connectSocket(game.hostToken);
  const playerSocket = await connectSocket(player.playerToken);

  const qPromise = waitForEvent<PublicQuestion & Record<string, unknown>>(
    playerSocket,
    SERVER_EVENTS.QUESTION_START
  );
  const ack = await emitAck<{ ok: boolean }>(hostSocket, CLIENT_EVENTS.HOST_NEXT, {
    questionIndex: 0,
  });
  assert.equal(ack.ok, true);

  const q = await qPromise;
  assert.equal("correctOption" in q, false);
  assert.equal(q.options.length, 4);
  assert.equal(q.index, 0);
});

test("1. 100 simultaneous answers from one player accept exactly 1 and mark 99 duplicate", async () => {
  const game = await createQuizAndGame();
  const player = await joinPlayer(game.pin, "Spammer");
  const hostSocket = await connectSocket(game.hostToken);
  const playerSocket = await connectSocket(player.playerToken);

  const startAck = await emitAck<{ ok: boolean }>(
    hostSocket,
    CLIENT_EVENTS.HOST_NEXT,
    { questionIndex: 0 }
  );
  assert.equal(startAck.ok, true);
  await setQuestionWindow(game.gameId, -2_000, 8_000);

  const acks = await Promise.all(
    Array.from({ length: 100 }, (_, i) =>
      emitAck<AnswerAck>(playerSocket, CLIENT_EVENTS.PLAYER_ANSWER, {
        questionIndex: 0,
        optionId: i % 4,
      })
    )
  );

  const accepted = acks.filter((a) => a.status === "accepted");
  const duplicates = acks.filter((a) => a.status === "duplicate");

  assert.equal(accepted.length, 1);
  assert.equal(duplicates.length, 99);
  for (const dup of duplicates) {
    assert.equal(dup.chosenOption, accepted[0].chosenOption);
  }
});

test("2. answer sent after the deadline returns late", async () => {
  const game = await createQuizAndGame();
  const player = await joinPlayer(game.pin, "LatePlayer");
  const hostSocket = await connectSocket(game.hostToken);
  const playerSocket = await connectSocket(player.playerToken);

  const startAck = await emitAck<{ ok: boolean }>(
    hostSocket,
    CLIENT_EVENTS.HOST_NEXT,
    { questionIndex: 0 }
  );
  assert.equal(startAck.ok, true);
  await setQuestionWindow(game.gameId, -11_000, -1_000);

  const ack = await emitAck<AnswerAck>(
    playerSocket,
    CLIENT_EVENTS.PLAYER_ANSWER,
    { questionIndex: 0, optionId: 1 }
  );
  assert.equal(ack.status, "late");
});

test("3. answer for an old question returns invalid", async () => {
  const game = await createQuizAndGame();
  const player = await joinPlayer(game.pin, "StaleQ");
  const hostSocket = await connectSocket(game.hostToken);
  const playerSocket = await connectSocket(player.playerToken);

  assert.equal(
    (
      await emitAck<{ ok: boolean }>(hostSocket, CLIENT_EVENTS.HOST_NEXT, {
        questionIndex: 0,
      })
    ).ok,
    true
  );
  assert.equal(
    await runFinaliseQuestion(game.gameId, 0, SCORE_MULTIPLIER),
    1
  );
  assert.equal(
    (
      await emitAck<{ ok: boolean }>(hostSocket, CLIENT_EVENTS.HOST_NEXT, {
        questionIndex: 1,
      })
    ).ok,
    true
  );
  await setQuestionWindow(game.gameId, -2_000, 8_000);

  const ack = await emitAck<AnswerAck>(
    playerSocket,
    CLIENT_EVENTS.PLAYER_ANSWER,
    { questionIndex: 0, optionId: 1 }
  );
  assert.equal(ack.status, "invalid");
});

test("4. disconnect and reconnect (state:sync) preserves locked answer and score", async () => {
  const game = await createQuizAndGame();
  const player = await joinPlayer(game.pin, "Reconnect");
  const hostSocket = await connectSocket(game.hostToken);
  const socket1 = await connectSocket(player.playerToken);

  assert.equal(
    (
      await emitAck<{ ok: boolean }>(hostSocket, CLIENT_EVENTS.HOST_NEXT, {
        questionIndex: 0,
      })
    ).ok,
    true
  );
  await setQuestionWindow(game.gameId, -2_000, 8_000);

  const ansAck = await emitAck<AnswerAck>(socket1, CLIENT_EVENTS.PLAYER_ANSWER, {
    questionIndex: 0,
    optionId: 1, // correct
  });
  assert.equal(ansAck.status, "accepted");

  socket1.disconnect();
  const socket2 = await connectSocket(player.playerToken);

  const syncDuring = await emitAck<{ ok: boolean; snapshot: StateSnapshot }>(
    socket2,
    CLIENT_EVENTS.STATE_SYNC
  );
  assert.equal(syncDuring.ok, true);
  assert.equal(syncDuring.snapshot.lockedOption, 1);

  assert.equal(
    await runFinaliseQuestion(game.gameId, 0, SCORE_MULTIPLIER),
    1
  );
  socket2.disconnect();

  const socket3 = await connectSocket(player.playerToken);
  const syncAfter = await emitAck<{ ok: boolean; snapshot: StateSnapshot }>(
    socket3,
    CLIENT_EVENTS.STATE_SYNC
  );
  assert.equal(syncAfter.ok, true);
  assert.equal(syncAfter.snapshot.lockedOption, 1);
  assert.ok(syncAfter.snapshot.score > 0);
  assert.equal(syncAfter.snapshot.lastResult?.pointsEarned, syncAfter.snapshot.score);
});

test("5. runFinaliseQuestion is idempotent (returns 1 then 0, points added once)", async () => {
  const game = await createQuizAndGame();
  const player = await joinPlayer(game.pin, "Idempotent");
  const hostSocket = await connectSocket(game.hostToken);
  const playerSocket = await connectSocket(player.playerToken);

  assert.equal(
    (
      await emitAck<{ ok: boolean }>(hostSocket, CLIENT_EVENTS.HOST_NEXT, {
        questionIndex: 0,
      })
    ).ok,
    true
  );
  await setQuestionWindow(game.gameId, -2_000, 8_000);

  const ansAck = await emitAck<AnswerAck>(
    playerSocket,
    CLIENT_EVENTS.PLAYER_ANSWER,
    { questionIndex: 0, optionId: 1 } // correct
  );
  assert.equal(ansAck.status, "accepted");

  const first = await runFinaliseQuestion(game.gameId, 0, SCORE_MULTIPLIER);
  const rankedAfterFirst = Number(
    await redis.zscore(gameKeys.scores(game.gameId), player.playerId)
  );
  const second = await runFinaliseQuestion(game.gameId, 0, SCORE_MULTIPLIER);
  const rankedAfterSecond = Number(
    await redis.zscore(gameKeys.scores(game.gameId), player.playerId)
  );

  assert.equal(first, 1);
  assert.equal(second, 0);
  assert.ok(scoreFromRanked(rankedAfterFirst) > 0);
  assert.equal(rankedAfterSecond, rankedAfterFirst);
});

test("6. player attempting host:next is refused", async () => {
  const game = await createQuizAndGame();
  const player = await joinPlayer(game.pin, "Cheater");
  const playerSocket = await connectSocket(player.playerToken);

  const ack = await emitAck<{ ok: boolean; error?: string }>(
    playerSocket,
    CLIENT_EVENTS.HOST_NEXT,
    { questionIndex: 0 }
  );
  assert.equal(ack.ok, false);
  assert.equal(await redis.hget(gameKeys.game(game.gameId), "state"), "lobby");
});
