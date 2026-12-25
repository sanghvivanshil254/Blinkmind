import { useEffect, useState } from "react";

export type TourRole = "player" | "host" | "admin";

interface TourStep {
  title: string;
  body: string;
}

const TOUR_STEPS: Record<TourRole, TourStep[]> = {
  player: [
    {
      title: "Welcome to Blinkmind",
      body: "Enter a 6-digit game PIN and nickname to jump right in, or play using your signed-in player account.",
    },
    {
      title: "Synchronized 10-second timer",
      body: "Every question runs on a server-owned deadline synced to your clock. When the timer hits 0, the window closes with no grace period.",
    },
    {
      title: "New 10-point scoring formula",
      body: "Earn 7 pts for a correct answer, up to 2 pts as a speed bonus, plus up to 1 pt streak bonus when you answer 2+ correctly in a row.",
    },
    {
      title: "First answer is final",
      body: "Once you tap an option it shows the Locked badge. The server enforces one answer per question and blocks duplicate or late submissions.",
    },
    {
      title: "Instant reveal & safe reconnect",
      body: "See your result, Top 10 medals, and your pinned rank even outside the Top 10. If your connection drops, reconnecting syncs you back in.",
    },
    {
      title: "Review & audio controls",
      body: "After the game finishes, review every question in \"Your answers\" and toggle sound effects on or off anytime.",
    },
  ],
  host: [
    {
      title: "Create & edit quizzes",
      body: "Build your quiz on /host/new. You can revisit and edit it with ?edit=<id> whenever there is no live game running.",
    },
    {
      title: "Fill the lobby fast",
      body: "Share the 6-digit PIN, direct join link, or scannable QR code so players can join from any device.",
    },
    {
      title: "Live question control",
      body: "Track the synchronized 10-second countdown and the live answer counter while players submit.",
    },
    {
      title: "Reveal screen insights",
      body: "After each question closes, share the answer distribution chart and updated Top 10 leaderboard.",
    },
    {
      title: "Fair 10-point scoring",
      body: "Scores combine 7 accuracy pts + up to 2 speed pts + up to 1 streak bonus. Ties break automatically by faster response time.",
    },
    {
      title: "Wrap up cleanly",
      body: "Finish with \"Show final results\" and download the full standings using \"Export CSV\".",
    },
  ],
  admin: [
    {
      title: "Welcome to Admin Console",
      body: "Admin access is protected with scrypt password hashing, rate-limited login, and a 2-hour Redis session.",
    },
    {
      title: "Games dashboard (/admin)",
      body: "Monitor every game's status, 6-digit PIN, quiz title, and live player count from one view.",
    },
    {
      title: "Game detail (/admin/games/:id)",
      body: "Open any game to inspect its leaderboard and force-end a stuck or active session if needed.",
    },
    {
      title: "Quizzes (/admin/quizzes)",
      body: "Check question counts and safely soft-delete (hide) quizzes that have no live games.",
    },
    {
      title: "Switch roles cleanly",
      body: "Use Log out to end your admin session cleanly before signing in as a host or player.",
    },
  ],
};

const ROLE_LABELS: Record<TourRole, string> = {
  player: "Player tour",
  host: "Host tour",
  admin: "Admin tour",
};

export const TOUR_TRIGGER_KEY = "blinkmind:triggerTour";

function seenKey(role: TourRole): string {
  return `blinkmind:tourSeen:${role}`;
}

export function AppTour({
  role,
  open,
  onClose,
  autoStart = true,
}: {
  role: TourRole;
  open?: boolean;
  onClose?: () => void;
  autoStart?: boolean;
}) {
  const [internalOpen, setInternalOpen] = useState(false);
  const [step, setStep] = useState(0);
  const visible = Boolean(open) || internalOpen;
  const steps = TOUR_STEPS[role];
  const current = steps[step] ?? steps[0];
  const isLast = step === steps.length - 1;
  const progressPct = ((step + 1) / steps.length) * 100;

  useEffect(() => {
    if (!autoStart) return;
    const triggered = sessionStorage.getItem(TOUR_TRIGGER_KEY) === role;
    if (triggered) {
      sessionStorage.removeItem(TOUR_TRIGGER_KEY);
    }
    const alreadySeen = localStorage.getItem(seenKey(role)) === "1";
    if (!alreadySeen) {
      setStep(0);
      setInternalOpen(true);
    }
  }, [autoStart, role]);

  useEffect(() => {
    if (open) {
      setStep(0);
    }
  }, [open]);

  function finish() {
    localStorage.setItem(seenKey(role), "1");
    if (sessionStorage.getItem(TOUR_TRIGGER_KEY) === role) {
      sessionStorage.removeItem(TOUR_TRIGGER_KEY);
    }
    setInternalOpen(false);
    setStep(0);
    onClose?.();
  }

  useEffect(() => {
    if (!visible) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        finish();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  if (!visible) return null;

  return (
    <div className="tour-backdrop" role="presentation">
      <div
        className="tour-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="tour-title"
      >
        <div className="row space-between">
          <span className="badge badge-you">{ROLE_LABELS[role]}</span>
          <span className="muted" style={{ fontSize: "0.85rem", fontWeight: 700 }}>
            Step {step + 1} of {steps.length}
          </span>
        </div>

        <div className="tour-progress" aria-hidden="true">
          <div className="tour-progress-fill" style={{ width: `${progressPct}%` }} />
        </div>

        <h2 id="tour-title" style={{ margin: "4px 0 0" }}>
          {current.title}
        </h2>
        <p className="muted" style={{ margin: 0, lineHeight: 1.55 }}>
          {current.body}
        </p>

        <div className="row space-between" style={{ marginTop: 8 }}>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={finish}
          >
            Skip tour
          </button>
          <div className="row" style={{ gap: 8 }}>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={step === 0}
              onClick={() => setStep((s) => Math.max(0, s - 1))}
            >
              Back
            </button>
            {isLast ? (
              <button type="button" className="btn btn-sm" onClick={finish}>
                Got it!
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setStep((s) => Math.min(steps.length - 1, s + 1))}
              >
                Next
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
