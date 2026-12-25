import { Server, Socket } from "socket.io";
import { z } from "zod";
import {
  AnswerAck,
  CLIENT_EVENTS,
  QUESTION_DURATION_MS,
  Role,
  SERVER_EVENTS,
} from "@blinkmind/shared";
import { hashSecret } from "../auth.js";
import {
  buildSnapshot,
  endGame,
  getRedisTimeMs,
  loadQuestions,
  startQuestion,
} from "../game/engine.js";
import { gameKeys, redis, runSubmitAnswer } from "../redis/index.js";

interface SocketIdentity {
  role: Role;
  gameId: string;
  playerId?: string;
}

const answerSchema = z.object({
  questionIndex: z.number().int().min(0),
  optionId: z.number().int().min(0).max(3),
});

const hostNextSchema = z.object({
  questionIndex: z.number().int().min(0),
});

function callAck<T>(ack: unknown, payload: T): void {
  if (typeof ack === "function") (ack as (res: T) => void)(payload);
}

export function attachSockets(io: Server): void {
  // Resolve role & identity strictly from token hash in handshake
  io.use(async (socket, next) => {
    try {
      const token =
        typeof socket.handshake.auth?.token === "string"
          ? socket.handshake.auth.token
          : null;
      if (!token) {
        next(new Error("Missing auth token"));
        return;
      }

      const raw = await redis.get(gameKeys.token(hashSecret(token)));
      if (!raw) {
        next(new Error("Session expired"));
        return;
      }

      socket.data.identity = JSON.parse(raw) as SocketIdentity;
      next();
    } catch (err) {
      console.error("Socket auth error:", err);
      next(new Error("Authentication failed"));
    }
  });

  io.on("connection", (socket: Socket) => {
    const identity = socket.data.identity as SocketIdentity;
    void socket.join(`game:${identity.gameId}`);
    if (identity.role === "host") {
      void socket.join(`host:${identity.gameId}`);
    } else if (identity.playerId) {
      void socket.join(`player:${identity.gameId}:${identity.playerId}`);
    }

    socket.on(CLIENT_EVENTS.STATE_SYNC, async (ack?: unknown) => {
      try {
        const snapshot = await buildSnapshot(
          identity.gameId,
          identity.role,
          identity.playerId
        );
        callAck(
          ack,
          snapshot ? { ok: true, snapshot } : { ok: false, error: "Game not found" }
        );
      } catch (err) {
        console.error("state:sync error:", err);
        callAck(ack, { ok: false, error: "Server error" });
      }
    });

    socket.on(CLIENT_EVENTS.TIME_PING, async (ack?: unknown) => {
      try {
        const serverTime = await getRedisTimeMs();
        callAck(ack, { serverTime });
      } catch (err) {
        console.error("time:ping error:", err);
        callAck(ack, { serverTime: Date.now() });
      }
    });

    socket.on(CLIENT_EVENTS.HOST_NEXT, async (payload: unknown, ack?: unknown) => {
      try {
        if (identity.role !== "host") {
          callAck(ack, { ok: false, error: "Host only" });
          return;
        }
        const parsed = hostNextSchema.safeParse(payload);
        if (!parsed.success) {
          callAck(ack, { ok: false, error: "Invalid question index" });
          return;
        }
        const started = await startQuestion(
          io,
          identity.gameId,
          parsed.data.questionIndex
        );
        callAck(ack, { ok: started, error: started ? undefined : "Cannot start question" });
      } catch (err) {
        console.error("host:next error:", err);
        callAck(ack, { ok: false, error: "Server error" });
      }
    });

    socket.on(CLIENT_EVENTS.HOST_END, async (ack?: unknown) => {
      try {
        if (identity.role !== "host") {
          callAck(ack, { ok: false, error: "Host only" });
          return;
        }
        const ended = await endGame(io, identity.gameId);
        callAck(ack, { ok: ended });
      } catch (err) {
        console.error("host:end error:", err);
        callAck(ack, { ok: false, error: "Server error" });
      }
    });

    socket.on(
      CLIENT_EVENTS.PLAYER_ANSWER,
      async (payload: unknown, ack?: unknown) => {
        try {
          if (identity.role !== "player" || !identity.playerId) {
            callAck<AnswerAck>(ack, { status: "invalid" });
            return;
          }
          const parsed = answerSchema.safeParse(payload);
          if (!parsed.success) {
            callAck<AnswerAck>(ack, { status: "invalid" });
            return;
          }

          const { questionIndex, optionId } = parsed.data;
          const questions = await loadQuestions(identity.gameId);
          const q = questions[questionIndex];
          if (!q) {
            callAck<AnswerAck>(ack, { status: "invalid" });
            return;
          }

          const [status, extra] = await runSubmitAnswer(
            identity.gameId,
            questionIndex,
            identity.playerId,
            optionId,
            q.correctOption,
            QUESTION_DURATION_MS
          );

          if (status === "accepted") {
            const count = Number(extra);
            io.to(`host:${identity.gameId}`).emit(SERVER_EVENTS.ANSWER_COUNT, {
              count,
            });
            callAck<AnswerAck>(ack, { status: "accepted", chosenOption: optionId });
            return;
          }

          if (status === "duplicate") {
            const savedOpt = extra !== "" ? Number(extra) : undefined;
            callAck<AnswerAck>(ack, { status: "duplicate", chosenOption: savedOpt });
            return;
          }

          if (status === "late") {
            callAck<AnswerAck>(ack, { status: "late" });
            return;
          }

          callAck<AnswerAck>(ack, { status: "invalid" });
        } catch (err) {
          console.error("player:answer error:", err);
          callAck<AnswerAck>(ack, { status: "invalid" });
        }
      }
    );
  });
}
