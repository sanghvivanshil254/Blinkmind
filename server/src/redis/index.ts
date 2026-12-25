import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Redis } from "ioredis";
import { config } from "../config.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const redis = new Redis(config.redisUrl, {
  maxRetriesPerRequest: 3,
  lazyConnect: true,
});

const submitAnswerLua = fs.readFileSync(
  path.join(__dirname, "lua", "submit_answer.lua"),
  "utf8"
);
const finaliseQuestionLua = fs.readFileSync(
  path.join(__dirname, "lua", "finalise_question.lua"),
  "utf8"
);

export const gameKeys = {
  game: (id: string) => `game:${id}`,
  players: (id: string) => `game:${id}:players`,
  nicknames: (id: string) => `game:${id}:nicknames`,
  answers: (id: string, q: number) => `game:${id}:answers:${q}`,
  scores: (id: string) => `game:${id}:scores`,
  streaks: (id: string) => `game:${id}:streaks`,
  token: (hash: string) => `token:${hash}`,
  pin: (pin: string) => `pin:${pin}`,
  questions: (id: string) => `game:${id}:questions`,
};

export async function runSubmitAnswer(
  gameId: string,
  questionIndex: number,
  playerId: string,
  chosenOption: number,
  correctOption: number,
  durationMs: number
): Promise<[string, string]> {
  const result = await redis.eval(
    submitAnswerLua,
    3,
    gameKeys.game(gameId),
    gameKeys.answers(gameId, questionIndex),
    gameKeys.streaks(gameId),
    playerId,
    String(questionIndex),
    String(chosenOption),
    String(correctOption),
    String(durationMs)
  );
  return result as [string, string];
}

export async function runFinaliseQuestion(
  gameId: string,
  questionIndex: number,
  multiplier: number
): Promise<number> {
  const result = await redis.eval(
    finaliseQuestionLua,
    5,
    gameKeys.game(gameId),
    gameKeys.answers(gameId, questionIndex),
    gameKeys.scores(gameId),
    gameKeys.streaks(gameId),
    gameKeys.players(gameId),
    String(questionIndex),
    String(multiplier)
  );
  return Number(result);
}
