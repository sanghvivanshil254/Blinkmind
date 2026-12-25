import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Socket } from "socket.io-client";
import {
  CLIENT_EVENTS,
  LeaderboardEntry,
  PublicQuestion,
  QuestionEndPayload,
  SERVER_EVENTS,
  StateSnapshot,
} from "@blinkmind/shared";
import { AppTour } from "../components/AppTour";
import { BackButton } from "../components/BackButton";
import { BrandHeader } from "../components/BrandHeader";
import { LeaderboardCard, formatPoints } from "../components/LeaderboardCard";
import { QrCode } from "../components/QrCode";
import { ReconnectingOverlay } from "../components/ReconnectingOverlay";
import { useCountdown } from "../hooks/useCountdown";
import { createGameSocket, getHostToken } from "../socket";

const SOUND_KEY = "blinkmind:sound";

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

function csvCell(value: string | number): string {
  const raw = String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function HostGamePage() {
  const { gameId = "" } = useParams();
  const socketRef = useRef<Socket | null>(null);
  const [snapshot, setSnapshot] = useState<StateSnapshot | null>(null);
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [disconnected, setDisconnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [soundOn, setSoundOn] = useState(() => localStorage.getItem(SOUND_KEY) !== "0");
  const [tourOpen, setTourOpen] = useState(false);
  const soundOnRef = useRef(soundOn);
  const editQuizId = localStorage.getItem(`blinkmind:quizId:${gameId}`);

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

  function exportCsv() {
    if (!snapshot) return;
    const header = "Rank,Nickname,Score";
    const rows = snapshot.leaderboard.map((e) =>
      [csvCell(e.rank), csvCell(e.nickname), csvCell(formatPoints(e.score))].join(",")
    );
    const blob = new Blob([[header, ...rows].join("\n")], {
      type: "text/csv;charset=utf-8;",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "blinkmind-results.csv";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  const countdown = useCountdown(
    snapshot?.question?.startTime ?? null,
    snapshot?.question?.deadline ?? null,
    clockOffsetMs
  );

  useEffect(() => {
    const token = getHostToken(gameId);
    if (!token) {
      setError("Host session expired or missing. Create a new game to host.");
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
            setError(null);
          } else {
            setError(
              res?.error === "Game not found"
                ? "Game not found or expired. Create a new game to host."
                : res?.error ?? "Could not load game state. Refresh or create a new game."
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
        setError("Host session expired. Create a new game to host.");
      } else if (err.message === "Missing auth token") {
        setError("Host session missing. Create a new game to host.");
      } else {
        setError("Server unreachable. Check your connection and try again.");
      }
    });

    socket.on(SERVER_EVENTS.LOBBY_UPDATE, ({ playerCount }: { playerCount: number }) => {
      setSnapshot((prev) => (prev ? { ...prev, playerCount } : prev));
    });

    socket.on(SERVER_EVENTS.ANSWER_COUNT, ({ count }: { count: number }) => {
      setSnapshot((prev) => (prev ? { ...prev, answerCount: count } : prev));
    });

    socket.on(SERVER_EVENTS.QUESTION_START, (q: PublicQuestion) => {
      if (soundOnRef.current) playBeep(520, 120);
      setSnapshot((prev) =>
        prev
          ? {
              ...prev,
              state: "question",
              questionIndex: q.index,
              question: q,
              answerCount: 0,
              correctOption: null,
              distribution: null,
              isLastQuestion: q.index >= q.totalQuestions - 1,
            }
          : prev
      );
    });

    socket.on(SERVER_EVENTS.QUESTION_END, (payload: QuestionEndPayload) => {
      if (soundOnRef.current) playBeep(660, 150);
      setSnapshot((prev) =>
        prev
          ? {
              ...prev,
              state: "reveal",
              correctOption: payload.correctOption,
              distribution: payload.distribution,
              leaderboard: payload.leaderboard,
              isLastQuestion: payload.isLastQuestion,
            }
          : prev
      );
    });

    socket.on(
      SERVER_EVENTS.GAME_END,
      ({
        leaderboard,
        totalPlayers,
      }: {
        leaderboard: LeaderboardEntry[];
        totalPlayers?: number;
      }) => {
        if (soundOnRef.current) playBeep(880, 220);
        setSnapshot((prev) =>
          prev
            ? {
                ...prev,
                state: "finished",
                leaderboard,
                playerCount: totalPlayers ?? prev.playerCount,
              }
            : prev
        );
      }
    );

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [gameId]);

  function startOrNext() {
    if (!snapshot || !socketRef.current) return;
    const nextIndex = snapshot.questionIndex + 1;
    socketRef.current.emit(CLIENT_EVENTS.HOST_NEXT, { questionIndex: nextIndex });
  }

  function endGame() {
    socketRef.current?.emit(CLIENT_EVENTS.HOST_END);
  }

  const joinLink = snapshot?.pin
    ? `${window.location.origin}/?pin=${snapshot.pin}`
    : "";

  const totalAnswers = snapshot?.distribution
    ? Object.values(snapshot.distribution).reduce((a, b) => a + b, 0)
    : 0;

  return (
    <main className="page">
      <div className="back-bar">
        <BackButton fallbackTo="/host/new" />
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => setTourOpen(true)}
        >
          Take tour
        </button>
      </div>
      <BrandHeader />
      <AppTour
        role="host"
        autoStart={false}
        open={tourOpen}
        onClose={() => setTourOpen(false)}
      />
      <ReconnectingOverlay visible={disconnected && !error} />

      {error && (
        <div className="card stack">
          <div className="error-banner">{error}</div>
          <Link to="/" className="btn" style={{ textDecoration: "none", textAlign: "center" }}>
            Go home
          </Link>
        </div>
      )}

      {!error && !snapshot && (
        <div className="card center muted">Loading host console…</div>
      )}

      {snapshot && snapshot.state === "lobby" && (
        <section className="card stack center">
          <p className="muted" style={{ margin: 0 }}>
            Join with PIN
          </p>
          <div className="pin-display">{snapshot.pin}</div>
          {joinLink && <QrCode value={joinLink} />}
          <p className="muted" style={{ margin: 0, wordBreak: "break-all" }}>
            Join link: <a href={joinLink}>{joinLink}</a>
          </p>
          <p style={{ fontSize: "1.2rem", fontWeight: 700, margin: "8px 0" }}>
            {snapshot.playerCount} {snapshot.playerCount === 1 ? "player" : "players"} joined
          </p>
          <button
            className="btn"
            disabled={snapshot.playerCount === 0}
            onClick={startOrNext}
          >
            Start quiz
          </button>
          {snapshot.playerCount === 0 && (
            <p className="muted" style={{ margin: 0 }}>
              Waiting for at least 1 player to join…
            </p>
          )}
          {editQuizId && (
            <Link to={`/host/new?edit=${encodeURIComponent(editQuizId)}`} className="link-primary">
              Edit quiz
            </Link>
          )}
        </section>
      )}

      {snapshot && snapshot.state === "question" && snapshot.question && (
        <section className="card stack">
          <div className="row space-between">
            <span className="muted">
              Question {snapshot.question.index + 1} of {snapshot.totalQuestions}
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
                  ? "Starting…"
                  : `${countdown.secondsLeft}s left`}
              </strong>
            </div>
          </div>
          <div className="timer-wrap">
            <div
              className="timer-bar"
              style={{ width: `${countdown.waiting ? 100 : countdown.progressPct}%` }}
            />
          </div>
          <h2 style={{ margin: "4px 0" }}>{snapshot.question.text}</h2>
          <p style={{ fontSize: "1.1rem", fontWeight: 700, margin: 0 }}>
            Answers received: {snapshot.answerCount ?? 0} / {snapshot.playerCount}
          </p>
        </section>
      )}

      {snapshot && snapshot.state === "reveal" && snapshot.question && (
        <>
          <section className="card stack">
            <div className="row space-between">
              <span className="muted">
                Reveal · Question {snapshot.question.index + 1} of{" "}
                {snapshot.totalQuestions}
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
                <span className="badge badge-correct">✓ Reveal</span>
              </div>
            </div>
            <h2 style={{ margin: "4px 0" }}>{snapshot.question.text}</h2>
            <div className="stack" style={{ gap: 10 }}>
              {snapshot.question.options.map((opt) => {
                const count = snapshot.distribution?.[opt.id] ?? 0;
                const pct = totalAnswers > 0 ? (count / totalAnswers) * 100 : 0;
                const isCorrect = opt.id === snapshot.correctOption;
                return (
                  <div key={opt.id} className="stack" style={{ gap: 4 }}>
                    <div className="row space-between">
                      <span style={{ fontWeight: isCorrect ? 800 : 600 }}>
                        {isCorrect ? "✓ " : ""}
                        {opt.text}
                      </span>
                      <span className="muted">{count}</span>
                    </div>
                    <div className="dist-bar-bg">
                      <div
                        className={`dist-bar-fill ${isCorrect ? "correct" : ""}`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="row space-between" style={{ marginTop: 8 }}>
              {snapshot.isLastQuestion ? (
                <>
                  <span className="muted">Last question complete.</span>
                  <button className="btn" onClick={endGame}>
                    Show final results
                  </button>
                </>
              ) : (
                <>
                  <button className="btn btn-secondary" onClick={endGame}>
                    End game
                  </button>
                  <button className="btn" onClick={startOrNext}>
                    Next question →
                  </button>
                </>
              )}
            </div>
          </section>
          <LeaderboardCard entries={snapshot.leaderboard} />
        </>
      )}

      {snapshot && snapshot.state === "finished" && (
        <>
          <section className="card center stack">
            <h2 style={{ margin: 0 }}>Final results</h2>
            <p className="muted" style={{ margin: 0 }}>
              Total players: {snapshot.playerCount}
            </p>
            <div className="row" style={{ justifyContent: "center" }}>
              <Link to="/host/new" className="btn" style={{ textDecoration: "none" }}>
                Host another quiz
              </Link>
              <button type="button" className="btn btn-secondary" onClick={exportCsv}>
                Export CSV
              </button>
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
          <LeaderboardCard entries={snapshot.leaderboard} title="Final Top 10" />
        </>
      )}
    </main>
  );
}
