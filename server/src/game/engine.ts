import { Server } from "socket.io";
import {
  GAME_TTL_SECONDS,
  GameState,
  LeaderboardEntry,
  PlayerResultPayload,
  PublicQuestion,
  QUESTION_DURATION_MS,
  QUESTION_LEAD_MS,
  QuestionEndPayload,
  SCORE_MULTIPLIER,
  SCORE_SCALE,
  SERVER_EVENTS,
  StateSnapshot,
  scoreFromRanked,
} from "@blinkmind/shared";
import { pool } from "../db/index.js";
import { gameKeys, redis, runFinaliseQuestion } from "../redis/index.js";

export interface StoredQuestion {
  id: string;
  position: number;
  text: string;
  options: { id: number; text: string }[];
  correctOption: number;
}

const activeTimers = new Map<string, NodeJS.Timeout>();

function clearGameTimer(gameId: string): void {
  const existing = activeTimers.get(gameId);
  if (existing) {
    clearTimeout(existing);
    activeTimers.delete(gameId);
  }
}

export async function getRedisTimeMs(): Promise<number> {
  const [sec, usec] = (await redis.call("TIME")) as [string, string];
  return Number(sec) * 1000 + Math.floor(Number(usec) / 1000);
}

export async function loadQuestions(gameId: string): Promise<StoredQuestion[]> {
  const cached = await redis.get(gameKeys.questions(gameId));
  if (cached) return JSON.parse(cached) as StoredQuestion[];

  const res = await pool.query<{
    id: string;
    position: number;
    text: string;
    options: { id: number; text: string }[];
    correct_option: number;
  }>(
    `SELECT q.id, q.position, q.text, q.options, q.correct_option
     FROM questions q
     JOIN games g ON g.quiz_id = q.quiz_id
     WHERE g.id = $1
     ORDER BY q.position ASC`,
    [gameId]
  );

  const questions: StoredQuestion[] = res.rows.map((r) => ({
    id: r.id,
    position: r.position,
    text: r.text,
    options: r.options,
    correctOption: r.correct_option,
  }));

  await redis.set(
    gameKeys.questions(gameId),
    JSON.stringify(questions),
    "EX",
    GAME_TTL_SECONDS
  );
  return questions;
}

export async function getLeaderboard(
  gameId: string,
  limit = 10
): Promise<LeaderboardEntry[]> {
  const raw = await redis.zrevrange(
    gameKeys.scores(gameId),
    0,
    limit - 1,
    "WITHSCORES"
  );
  if (raw.length === 0) return [];

  const ids: string[] = [];
  for (let i = 0; i < raw.length; i += 2) ids.push(raw[i]);
  const nicknames = await redis.hmget(gameKeys.players(gameId), ...ids);

  const entries: LeaderboardEntry[] = [];
  for (let i = 0; i < raw.length; i += 2) {
    const playerId = raw[i];
    const rankedScore = Number(raw[i + 1]);
    entries.push({
      playerId,
      nickname: nicknames[i / 2] ?? "Player",
      score: scoreFromRanked(rankedScore),
      rank: i / 2 + 1,
    });
  }
  return entries;
}

export async function getPlayerScoreAndRank(
  gameId: string,
  playerId: string
): Promise<{ score: number; rank: number | null }> {
  const [rankedRaw, rankZero] = await Promise.all([
    redis.zscore(gameKeys.scores(gameId), playerId),
    redis.zrevrank(gameKeys.scores(gameId), playerId),
  ]);
  return {
    score: rankedRaw !== null ? scoreFromRanked(Number(rankedRaw)) : 0,
    rank: rankZero !== null ? rankZero + 1 : null,
  };
}

export async function buildDistribution(
  gameId: string,
  qIndex: number
): Promise<Record<number, number>> {
  const dist: Record<number, number> = { 0: 0, 1: 0, 2: 0, 3: 0 };
  const answers = await redis.hgetall(gameKeys.answers(gameId, qIndex));
  for (const val of Object.values(answers)) {
    const opt = Number(val.split(":")[0]);
    if (opt >= 0 && opt <= 3) dist[opt] = (dist[opt] ?? 0) + 1;
  }
  return dist;
}

export async function buildSnapshot(
  gameId: string,
  role: "host" | "player",
  playerId?: string
): Promise<StateSnapshot | null> {
  const game = await redis.hgetall(gameKeys.game(gameId));
  if (!game || !game.state) return null;

  const state = game.state as GameState;
  const questionIndex = Number(game.questionIndex ?? -1);
  const startTime = Number(game.startTime ?? 0);
  const deadline = Number(game.deadline ?? 0);
  const questions = await loadQuestions(gameId);
  const totalQuestions = questions.length;
  const isLastQuestion =
    questionIndex >= 0 && questionIndex >= totalQuestions - 1;

  const [playerCount, leaderboard, serverTime] = await Promise.all([
    redis.hlen(gameKeys.players(gameId)),
    state === "reveal" || state === "finished"
      ? getLeaderboard(gameId, 10)
      : Promise.resolve([]),
    getRedisTimeMs(),
  ]);

  let question: PublicQuestion | null = null;
  let correctOption: number | null = null;
  let distribution: Record<number, number> | null = null;
  let answerCount: number | undefined;

  if (questionIndex >= 0 && questionIndex < totalQuestions) {
    const q = questions[questionIndex];
    if (state === "question" || state === "reveal") {
      question = {
        index: q.position,
        text: q.text,
        options: q.options,
        startTime,
        deadline,
        totalQuestions,
      };
    }
    if (role === "host" && (state === "question" || state === "reveal")) {
      answerCount = await redis.hlen(gameKeys.answers(gameId, questionIndex));
    }
    if (state === "reveal") {
      correctOption = q.correctOption;
      distribution = await buildDistribution(gameId, questionIndex);
    }
  }

  let nickname: string | undefined;
  let lockedOption: number | null = null;
  let score = 0;
  let rank: number | null = null;
  let lastResult: PlayerResultPayload | null = null;

  if (role === "player" && playerId) {
    const [nick, sr, savedRaw] = await Promise.all([
      redis.hget(gameKeys.players(gameId), playerId),
      getPlayerScoreAndRank(gameId, playerId),
      questionIndex >= 0
        ? redis.hget(gameKeys.answers(gameId, questionIndex), playerId)
        : Promise.resolve(null),
    ]);
    nickname = nick ?? undefined;
    score = sr.score;
    rank = sr.rank;

    if (savedRaw) {
      const [optStr, , ptsStr] = savedRaw.split(":");
      lockedOption = Number(optStr);
      if (state === "reveal" && correctOption !== null) {
        lastResult = {
          questionIndex,
          correct: lockedOption === correctOption,
          pointsEarned: Number(ptsStr) / SCORE_SCALE,
          totalScore: score,
          rank: rank ?? 1,
          chosenOption: lockedOption,
        };
      }
    } else if (state === "reveal" && correctOption !== null) {
      lastResult = {
        questionIndex,
        correct: false,
        pointsEarned: 0,
        totalScore: score,
        rank: rank ?? 1,
        chosenOption: null,
      };
    }
  }

  return {
    gameId,
    role,
    state,
    pin: role === "host" ? game.pin : undefined,
    nickname,
    playerCount,
    answerCount,
    questionIndex,
    totalQuestions,
    question,
    lockedOption,
    correctOption,
    distribution,
    score,
    rank,
    lastResult,
    leaderboard,
    isLastQuestion,
    serverTime,
  };
}

const startQuestionLua = `
local state = redis.call('HGET', KEYS[1], 'state')
if state ~= 'lobby' and state ~= 'reveal' then return 0 end
local currentIdx = tonumber(redis.call('HGET', KEYS[1], 'questionIndex') or '-1')
if tonumber(ARGV[1]) ~= currentIdx + 1 then return 0 end
redis.call('HSET', KEYS[1], 'state', 'question', 'questionIndex', ARGV[1], 'startTime', ARGV[2], 'deadline', ARGV[3])
redis.call('EXPIRE', KEYS[1], tonumber(ARGV[4]))
return 1
`;

const endGameLua = `
local state = redis.call('HGET', KEYS[1], 'state')
if not state or state == 'finished' then return 0 end
redis.call('HSET', KEYS[1], 'state', 'finished')
redis.call('EXPIRE', KEYS[1], tonumber(ARGV[1]))
return 1
`;

export async function startQuestion(
  io: Server,
  gameId: string,
  expectedIndex: number
): Promise<boolean> {
  const questions = await loadQuestions(gameId);
  if (expectedIndex < 0 || expectedIndex >= questions.length) return false;

  const q = questions[expectedIndex];
  const nowMs = await getRedisTimeMs();
  const startTime = nowMs + QUESTION_LEAD_MS;
  const deadline = startTime + QUESTION_DURATION_MS;

  const transitioned = Number(
    await redis.eval(
      startQuestionLua,
      1,
      gameKeys.game(gameId),
      String(expectedIndex),
      String(startTime),
      String(deadline),
      String(GAME_TTL_SECONDS)
    )
  );
  if (transitioned === 0) return false;

  if (expectedIndex === 0) {
    await pool
      .query("UPDATE games SET status = 'question' WHERE id = $1", [gameId])
      .catch((err) => console.error(`Failed to update game status ${gameId}:`, err));
  }

  // Never include correctOption in question:start
  const payload: PublicQuestion = {
    index: q.position,
    text: q.text,
    options: q.options,
    startTime,
    deadline,
    totalQuestions: questions.length,
  };

  io.to(`game:${gameId}`).emit(SERVER_EVENTS.QUESTION_START, payload);
  io.to(`host:${gameId}`).emit(SERVER_EVENTS.ANSWER_COUNT, { count: 0 });

  scheduleQuestionEnd(io, gameId, expectedIndex, deadline - nowMs);
  return true;
}

export function scheduleQuestionEnd(
  io: Server,
  gameId: string,
  questionIndex: number,
  delayMs: number
): void {
  clearGameTimer(gameId);
  const safeDelay = Math.max(0, delayMs);
  const timer = setTimeout(() => {
    activeTimers.delete(gameId);
    void finaliseQuestion(io, gameId, questionIndex).catch((err) => {
      console.error(`Failed to finalise game ${gameId} q${questionIndex}:`, err);
    });
  }, safeDelay);
  activeTimers.set(gameId, timer);
}

export async function finaliseQuestion(
  io: Server,
  gameId: string,
  questionIndex: number
): Promise<boolean> {
  clearGameTimer(gameId);
  const transitioned = await runFinaliseQuestion(
    gameId,
    questionIndex,
    SCORE_MULTIPLIER
  );
  if (transitioned === 0) return false;

  const questions = await loadQuestions(gameId);
  const q = questions[questionIndex];
  if (!q) return false;

  const [distribution, leaderboard, rawAnswers, allPlayers] = await Promise.all([
    buildDistribution(gameId, questionIndex),
    getLeaderboard(gameId, 10),
    redis.hgetall(gameKeys.answers(gameId, questionIndex)),
    redis.hkeys(gameKeys.players(gameId)),
  ]);

  await redis.expire(gameKeys.answers(gameId, questionIndex), GAME_TTL_SECONDS);

  const isLastQuestion = questionIndex >= questions.length - 1;
  const endPayload: QuestionEndPayload = {
    questionIndex,
    correctOption: q.correctOption,
    distribution,
    leaderboard,
    isLastQuestion,
  };

  io.to(`game:${gameId}`).emit(SERVER_EVENTS.QUESTION_END, endPayload);
  io.to(`game:${gameId}`).emit(SERVER_EVENTS.LEADERBOARD_UPDATE, {
    leaderboard,
  });

  // Send individual player:result to each player's private room
  const playerResults = await Promise.all(
    allPlayers.map(async (playerId) => {
      const sr = await getPlayerScoreAndRank(gameId, playerId);
      const saved = rawAnswers[playerId];
      let chosenOption: number | null = null;
      let pointsEarned = 0;
      if (saved) {
        const [optStr, , ptsStr] = saved.split(":");
        chosenOption = Number(optStr);
        pointsEarned = Number(ptsStr) / SCORE_SCALE;
      }
      return {
        playerId,
        payload: {
          questionIndex,
          correct: chosenOption === q.correctOption,
          pointsEarned,
          totalScore: sr.score,
          rank: sr.rank ?? allPlayers.length,
          chosenOption,
        } satisfies PlayerResultPayload,
      };
    })
  );

  for (const r of playerResults) {
    io.to(`player:${gameId}:${r.playerId}`).emit(
      SERVER_EVENTS.PLAYER_RESULT,
      r.payload
    );
  }

  // Batch-write answers to PostgreSQL after the 10-second window closes
  const entries = Object.entries(rawAnswers);
  if (entries.length > 0) {
    const values: unknown[] = [];
    const placeholders: string[] = [];
    entries.forEach(([playerId, raw], idx) => {
      const [optStr, respStr, ptsStr] = raw.split(":");
      const base = idx * 6;
      placeholders.push(
        `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6})`
      );
      values.push(
        gameId,
        q.id,
        playerId,
        Number(optStr),
        Number(respStr),
        Number(ptsStr) / SCORE_SCALE
      );
    });
    await pool.query(
      `INSERT INTO answers (game_id, question_id, player_id, option, response_ms, points)
       VALUES ${placeholders.join(", ")}
       ON CONFLICT (game_id, question_id, player_id) DO NOTHING`,
      values
    );
  }

  return true;
}

export async function endGame(io: Server, gameId: string): Promise<boolean> {
  clearGameTimer(gameId);
  const transitioned = Number(
    await redis.eval(
      endGameLua,
      1,
      gameKeys.game(gameId),
      String(GAME_TTL_SECONDS)
    )
  );
  if (transitioned === 0) return false;

  const [leaderboard, totalPlayers, allScores] = await Promise.all([
    getLeaderboard(gameId, 10),
    redis.hlen(gameKeys.players(gameId)),
    redis.zrange(gameKeys.scores(gameId), 0, -1, "WITHSCORES"),
  ]);

  await pool.query(
    "UPDATE games SET status = 'finished', ended_at = NOW() WHERE id = $1",
    [gameId]
  );

  // Persist final scores
  if (allScores.length > 0) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      for (let i = 0; i < allScores.length; i += 2) {
        const playerId = allScores[i];
        const finalScore = scoreFromRanked(Number(allScores[i + 1]));
        await client.query(
          "UPDATE players SET final_score = $1 WHERE id = $2 AND game_id = $3",
          [finalScore, playerId, gameId]
        );
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  io.to(`game:${gameId}`).emit(SERVER_EVENTS.GAME_END, {
    leaderboard,
    totalPlayers,
  });

  return true;
}

// Startup recovery: finalise expired questions and reschedule active timers
export async function recoverTimers(io: Server): Promise<void> {
  const res = await pool.query<{ id: string }>(
    "SELECT id FROM games WHERE status != 'finished'"
  );
  const nowMs = await getRedisTimeMs();

  for (const row of res.rows) {
    try {
      const game = await redis.hgetall(gameKeys.game(row.id));
      if (game.state === "question") {
        const qIndex = Number(game.questionIndex);
        const deadline = Number(game.deadline);
        if (!Number.isFinite(qIndex) || !Number.isFinite(deadline)) continue;
        if (nowMs >= deadline) {
          await finaliseQuestion(io, row.id, qIndex);
        } else {
          scheduleQuestionEnd(io, row.id, qIndex, deadline - nowMs);
        }
      }
    } catch (err) {
      console.error(`Failed to recover timer for game ${row.id}:`, err);
    }
  }
}
