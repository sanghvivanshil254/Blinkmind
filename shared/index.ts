export const QUESTION_DURATION_MS = 10_000;
export const QUESTION_LEAD_MS = 1_500;
export const GAME_TTL_SECONDS = 86_400; // 24 hours
export const SCORE_BASE_OFFSET = 999_999;
export const SCORE_MULTIPLIER = 1_000_000;
export const SCORE_SCALE = 100;
export const POINTS_CORRECT = 7;
export const POINTS_TIME_MAX = 2;
export const POINTS_STREAK_MAX = 1;
export const POINTS_MAX_PER_QUESTION = 10;

export type GameState = "lobby" | "question" | "reveal" | "finished";
export type Role = "host" | "player";

export const CLIENT_EVENTS = {
  STATE_SYNC: "state:sync",
  TIME_PING: "time:ping",
  HOST_NEXT: "host:next",
  HOST_END: "host:end",
  PLAYER_ANSWER: "player:answer",
} as const;

export const SERVER_EVENTS = {
  LOBBY_UPDATE: "lobby:update",
  QUESTION_START: "question:start",
  ANSWER_COUNT: "answer:count",
  QUESTION_END: "question:end",
  PLAYER_RESULT: "player:result",
  LEADERBOARD_UPDATE: "leaderboard:update",
  GAME_END: "game:end",
} as const;

export interface QuizOption {
  id: number;
  text: string;
}

export interface QuizQuestionInput {
  text: string;
  options: [string, string, string, string];
  correctOption: number;
}

export interface PublicQuestion {
  index: number;
  text: string;
  options: QuizOption[];
  startTime: number;
  deadline: number;
  totalQuestions: number;
}

export interface LeaderboardEntry {
  playerId: string;
  nickname: string;
  score: number;
  rank: number;
}

export interface PlayerResultPayload {
  questionIndex: number;
  correct: boolean;
  pointsEarned: number;
  totalScore: number;
  rank: number;
  chosenOption: number | null;
}

export interface QuestionEndPayload {
  questionIndex: number;
  correctOption: number;
  distribution: Record<number, number>;
  leaderboard: LeaderboardEntry[];
  isLastQuestion: boolean;
}

export interface AnswerAck {
  status: "accepted" | "duplicate" | "late" | "invalid";
  chosenOption?: number;
}

export interface StateSnapshot {
  gameId: string;
  role: Role;
  state: GameState;
  pin?: string;
  nickname?: string;
  playerCount: number;
  answerCount?: number;
  questionIndex: number;
  totalQuestions: number;
  question: PublicQuestion | null;
  lockedOption: number | null;
  correctOption: number | null;
  distribution: Record<number, number> | null;
  score: number;
  rank: number | null;
  lastResult: PlayerResultPayload | null;
  leaderboard: LeaderboardEntry[];
  isLastQuestion: boolean;
  serverTime: number;
}

export function calcPoints(
  correct: boolean,
  timeLeftMs: number,
  prevStreak = 0
): number {
  if (!correct) return 0;
  const clamped = Math.min(QUESTION_DURATION_MS, Math.max(0, timeLeftMs));
  const timeBonus = POINTS_TIME_MAX * (clamped / QUESTION_DURATION_MS);
  const streakBonus = prevStreak >= 1 ? POINTS_STREAK_MAX : 0;
  return (
    Math.floor((POINTS_CORRECT + timeBonus + streakBonus) * SCORE_SCALE + 0.5) /
    SCORE_SCALE
  );
}

export function scoreFromRanked(rankedScore: number): number {
  return Math.max(0, Math.floor(rankedScore / SCORE_MULTIPLIER) / SCORE_SCALE);
}
