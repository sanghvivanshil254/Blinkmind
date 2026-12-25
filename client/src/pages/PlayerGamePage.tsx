import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Socket } from "socket.io-client";
import {
  AnswerAck,
  CLIENT_EVENTS,
  LeaderboardEntry,
  PlayerResultPayload,
  PublicQuestion,
  QuestionEndPayload,
  SERVER_EVENTS,
  StateSnapshot,
} from "@blinkmind/shared";
import { BackButton } from "../components/BackButton";
import { BrandHeader } from "../components/BrandHeader";
import { LeaderboardCard, formatPoints } from "../components/LeaderboardCard";
import { ReconnectingOverlay } from "../components/ReconnectingOverlay";
import { useCountdown } from "../hooks/useCountdown";
import { createGameSocket, getPlayerToken } from "../socket";

const SOUND_KEY = "blinkmind:sound";

interface MyAnswerItem {
  index?: number;
  questionIndex?: number;
  questionText?: string;
  text?: string;
  options?: Array<{ id: number; text: string } | string>;
  chosenOption: number | null;
  chosenText?: string | null;
  correctOption?: number;
  correctText?: string;
  correct: boolean;
  pointsEarned: number;
}

function playBeep(freq: number, durationMs: number): void {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = freq;
    gain.gain.value = 0.08;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + durationMs / 1000);
    window.setTimeout(() => void ctx.close().catch(() => {}), durationMs + 100);
  } catch {
    // Ignore audio errors in restricted environments.
  }
}

function optionText(
  options: MyAnswerItem["options"],
  index: number | null | undefined,
  fallback?: string | null
): string {
  if (fallback) return fallback;
  if (index == null) return "No answer";
  const opt = options?.find((o) =>
    typeof o === "string" ? false : o.id === index
  ) ?? options?.[index];
  if (typeof opt === "string") return opt;
  if (opt?.text) return opt.text;
  return `Option ${index + 1}`;
}

export function PlayerGamePage() {
  const { gameId = "" } = useParams();
  const playerId = localStorage.getItem(`blinkmind:playerId:${gameId}`) ?? undefined;
  const socketRef = useRef<Socket | null>(null);
  const [snapshot, setSnapshot] = useState<StateSnapshot | null>(null);
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [disconnected, setDisconnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pendingOption, setPendingOption] = useState<number | null>(null);
  const [myAnswers, setMyAnswers] = useState<MyAnswerItem[] | null>(null);
  const [answersError, setAnswersError] = useState<string | null>(null);
  const [soundOn, setSoundOn] = useState(() => localStorage.getItem(SOUND_KEY) !== "0");
  const soundOnRef = useRef(soundOn);

  useEffect(() => {
    soundOnRef.current = soundOn;
  }, [soundOn]);

  function toggleSound() {
    setSoundOn((prev) => {
      const next = !prev;
      localStorage.setItem(SOUND_KEY, next ? "1" : "0");
      if (next) playBeep(580, 90);
      return next;
    });
  }

  const countdown = useCountdown(
    snapshot?.question?.startTime ?? null,
    snapshot?.question?.deadline ?? null,
    clockOffsetMs
  );

  useEffect(() => {
    const token = getPlayerToken(gameId);
    if (!token) {
      setError("Session expired or missing. Rejoin the game with the PIN.");
      return;
    }

    const socket = createGameSocket(token);
    socketRef.current = socket;

    const sync = () => {
      const sentAt = Date.now();
      socket.emit(CLIENT_EVENTS.TIME_PING, (res?: { serverTime?: number }) => {
        if (res?.serverTime) {
          const rtt = Date.now() - sentAt;
          setClockOffsetMs(res.serverTime + rtt / 2 - Date.now());
        }
      });
      socket.emit(
        CLIENT_EVENTS.STATE_SYNC,
        (res?: { ok: boolean; snapshot?: StateSnapshot; error?: string }) => {
          if (res?.ok && res.snapshot) {
            setSnapshot(res.snapshot);
            setPendingOption(null);
            setError(null);
          } else {
            setError(
              res?.error === "Game not found"
                ? "Game not found or expired. Rejoin with a live game PIN."
                : res?.error ?? "Could not sync game state. Refresh or rejoin with the PIN."
            );
          }
        }
      );
    };

    socket.on("connect", () => {
      setDisconnected(false);
      sync();
    });
    socket.on("disconnect", () => setDisconnected(true));
    socket.on("connect_error", (err) => {
      if (err.message === "Session expired") {
        setError("Session expired. Rejoin the game with the PIN.");
      } else if (err.message === "Missing auth token") {
        setError("Session missing. Rejoin the game with the PIN.");
      } else {
        setError("Server unreachable. Check your connection and try again.");
      }
    });

    socket.on(SERVER_EVENTS.QUESTION_START, (q: PublicQuestion) => {
      setNotice(null);
      setPendingOption(null);
      setSnapshot((prev) =>
        prev
          ? {
              ...prev,
              state: "question",
              questionIndex: q.index,
              question: q,
              lockedOption: null,
              correctOption: null,
              lastResult: null,
              isLastQuestion: q.index >= q.totalQuestions - 1,
            }
          : prev
      );
    });

    socket.on(SERVER_EVENTS.QUESTION_END, (payload: QuestionEndPayload) => {
      setSnapshot((prev) =>
        prev
          ? {
              ...prev,
              state: "reveal",
              correctOption: payload.correctOption,
              leaderboard: payload.leaderboard,
              isLastQuestion: payload.isLastQuestion,
            }
          : prev
      );
    });

    socket.on(SERVER_EVENTS.PLAYER_RESULT, (result: PlayerResultPayload) => {
      if (soundOnRef.current) {
        playBeep(result.correct ? 784 : 260, result.correct ? 160 : 180);
      }
      setSnapshot((prev) =>
        prev
          ? {
              ...prev,
              score: result.totalScore,
              rank: result.rank,
              lastResult: result,
            }
          : prev
      );
    });

    socket.on(
      SERVER_EVENTS.GAME_END,
      ({ leaderboard }: { leaderboard: LeaderboardEntry[] }) => {
        if (soundOnRef.current) playBeep(880, 220);
        setSnapshot((prev) =>
          prev ? { ...prev, state: "finished", leaderboard } : prev
        );
      }
    );

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [gameId]);

  useEffect(() => {
    if (snapshot?.state !== "finished") return;
    const token = getPlayerToken(gameId);
    if (!token) return;

    let active = true;
    setAnswersError(null);
    fetch(`/api/games/${encodeURIComponent(gameId)}/my-answers`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then(async (res) => {
        const data = await res.json().catch(() => null);
        if (!active) return;
        if (!res.ok || !data) {
          setAnswersError("Answer breakdown unavailable.");
          return;
        }
        const items = Array.isArray(data)
          ? data
          : Array.isArray(data.questions)
            ? data.questions
            : Array.isArray(data.answers)
              ? data.answers
              : [];
        setMyAnswers(items as MyAnswerItem[]);
      })
      .catch(() => {
        if (active) setAnswersError("Answer breakdown unavailable.");
      });

    return () => {
      active = false;
    };
  }, [gameId, snapshot?.state]);

  function submitAnswer(optionId: number) {
    if (!snapshot?.question || snapshot.lockedOption !== null || pendingOption !== null) {
      return;
    }
    setNotice(null);
    setPendingOption(optionId);
    socketRef.current?.emit(
      CLIENT_EVENTS.PLAYER_ANSWER,
      { questionIndex: snapshot.question.index, optionId },
      (ack?: AnswerAck) => {
        setPendingOption(null);
        if (!ack) return;
        if (ack.status === "accepted" || ack.status === "duplicate") {
          setSnapshot((prev) =>
            prev
              ? { ...prev, lockedOption: ack.chosenOption ?? optionId }
              : prev
          );
        } else if (ack.status === "late") {
          setNotice("Answer too late — the question window closed. Wait for the next question.");
        } else {
          setNotice("That answer could not be recorded. Wait for the next question.");
        }
      }
    );
  }

  return (
    <main className="page">
      <div className="back-bar">
        <BackButton fallbackTo="/" />
      </div>
      <BrandHeader />
      <ReconnectingOverlay visible={disconnected && !error} />

      {error && (
        <div className="card stack">
          <div className="error-banner">{error}</div>
          <Link to="/" className="btn" style={{ textDecoration: "none", textAlign: "center" }}>
            Back to join
          </Link>
        </div>
      )}

      {!error && !snapshot && (
        <div className="card center muted">Joining game…</div>
      )}

      {snapshot && snapshot.state === "lobby" && (
        <section className="card center stack">
          <h2 style={{ margin: 0 }}>You&apos;re in, {snapshot.nickname}!</h2>
          <p className="muted" style={{ margin: 0 }}>
            Waiting for the host to start the quiz…
          </p>
        </section>
      )}

      {snapshot && snapshot.state === "question" && snapshot.question && (
        <section className="card stack">
          <div className="row space-between">
            <span className="muted">
              Q{snapshot.question.index + 1} / {snapshot.totalQuestions}
            </span>
            <div className="row" style={{ gap: 8 }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                aria-pressed={soundOn}
                onClick={toggleSound}
              >
                {soundOn ? "Sound on" : "Sound off"}
              </button>
              <strong>
                {countdown.waiting
                  ? "Get ready…"
                  : `${countdown.secondsLeft}s`}
              </strong>
            </div>
          </div>
          <div className="timer-wrap">
            <div
              className="timer-bar"
              style={{ width: `${countdown.waiting ? 100 : countdown.progressPct}%` }}
            />
          </div>

          {countdown.waiting ? (
            <p className="center" style={{ fontSize: "1.2rem", fontWeight: 700 }}>
              Question starting…
            </p>
          ) : (
            <>
              <h2 style={{ margin: "4px 0" }}>{snapshot.question.text}</h2>
              <div className="options-grid">
                {snapshot.question.options.map((opt) => {
                  const isSelected = snapshot.lockedOption === opt.id;
                  const disabled =
                    snapshot.lockedOption !== null ||
                    pendingOption !== null ||
                    countdown.remainingMs <= 0;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      className={`option-btn ${isSelected ? "selected" : ""}`}
                      disabled={disabled}
                      onClick={() => submitAnswer(opt.id)}
                    >
                      <span>{opt.text}</span>
                      {isSelected && <span className="badge badge-locked">Locked</span>}
                    </button>
                  );
                })}
              </div>
              {snapshot.lockedOption !== null && (
                <p className="center muted" style={{ margin: "8px 0 0", fontWeight: 600 }}>
                  Answer locked — waiting for results…
                </p>
              )}
              {notice && <div className="error-banner">{notice}</div>}
            </>
          )}
        </section>
      )}

      {snapshot && snapshot.state === "reveal" && (
        <>
          <section className="card center stack">
            {!snapshot.lastResult ? (
              <p className="muted" style={{ margin: 0 }}>
                Tallying your result…
              </p>
            ) : snapshot.lastResult.correct ? (
              <>
                <span className="badge badge-correct" style={{ fontSize: "1rem", alignSelf: "center" }}>
                  ✓ Correct
                </span>
                <h2 style={{ margin: 0 }}>+{formatPoints(snapshot.lastResult.pointsEarned)} pts</h2>
              </>
            ) : (
              <>
                <span className="badge badge-wrong" style={{ fontSize: "1rem", alignSelf: "center" }}>
                  ✗ Wrong
                </span>
                <h2 style={{ margin: 0 }}>+0 pts</h2>
              </>
            )}
            <p style={{ margin: 0, fontWeight: 700 }}>
              Total: {formatPoints(snapshot.score)} pts · Rank #{snapshot.rank ?? "-"}
            </p>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              style={{ alignSelf: "center" }}
              aria-pressed={soundOn}
              onClick={toggleSound}
            >
              {soundOn ? "Sound on" : "Sound off"}
            </button>
          </section>
          <LeaderboardCard
            entries={snapshot.leaderboard}
            highlightPlayerId={playerId}
            ownRank={snapshot.rank}
            ownScore={snapshot.score}
            ownNickname={snapshot.nickname}
          />
        </>
      )}

      {snapshot && snapshot.state === "finished" && (
        <>
          <section className="card center stack">
            <h2 style={{ margin: 0 }}>Game finished</h2>
            <p style={{ fontSize: "1.3rem", fontWeight: 800, margin: 0 }}>
              Rank #{snapshot.rank ?? "-"} · {formatPoints(snapshot.score)} pts
            </p>
            <div className="row" style={{ justifyContent: "center" }}>
              <Link to="/" className="btn" style={{ textDecoration: "none" }}>
                Join another game
              </Link>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                aria-pressed={soundOn}
                onClick={toggleSound}
              >
                {soundOn ? "Sound on" : "Sound off"}
              </button>
            </div>
          </section>
          <section className="card">
            <h3 style={{ marginTop: 0 }}>Your answers</h3>
            {answersError && <p className="muted" style={{ margin: 0 }}>{answersError}</p>}
            {!answersError && myAnswers === null && (
              <p className="muted" style={{ margin: 0 }}>Loading your answers…</p>
            )}
            {myAnswers && myAnswers.length === 0 && (
              <p className="muted" style={{ margin: 0 }}>No answer history recorded.</p>
            )}
            {myAnswers && myAnswers.length > 0 && (
              <div>
                {myAnswers.map((item, idx) => {
                  const qIdx = item.index ?? item.questionIndex ?? idx;
                  return (
                  <div key={qIdx} className="answer-item stack" style={{ gap: 6 }}>
                    <div className="row space-between">
                      <strong>
                        Q{qIdx + 1}: {item.questionText ?? item.text ?? "Question"}
                      </strong>
                      <span className={`badge ${item.correct ? "badge-correct" : "badge-wrong"}`}>
                        {item.correct ? "✓ Correct" : "✗ Wrong"}
                      </span>
                    </div>
                    <div className="row space-between muted">
                      <span>
                        Your choice:{" "}
                        <strong>{optionText(item.options, item.chosenOption, item.chosenText)}</strong>
                      </span>
                      <span>+{formatPoints(item.pointsEarned ?? 0)} pts</span>
                    </div>
                    <div className="muted">
                      Correct answer:{" "}
                      <strong>{optionText(item.options, item.correctOption, item.correctText)}</strong>
                    </div>
                  </div>
                  );
                })}
              </div>
            )}
          </section>
          <LeaderboardCard
            entries={snapshot.leaderboard}
            title="Final Top 10"
            highlightPlayerId={playerId}
            ownRank={snapshot.rank}
            ownScore={snapshot.score}
            ownNickname={snapshot.nickname}
          />
        </>
      )}
    </main>
  );
}
