import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { LeaderboardEntry } from "@blinkmind/shared";
import { BrandHeader } from "../components/BrandHeader";
import { LeaderboardCard } from "../components/LeaderboardCard";

const ADMIN_TOKEN_KEY = "blinkmind:adminToken";

interface AdminGameDetail {
  id?: string;
  gameId?: string;
  status?: string;
  state?: string;
  pin?: string;
  quizTitle?: string;
  title?: string;
  playerCount?: number;
  leaderboard?: LeaderboardEntry[];
}

export function AdminGameDetailPage() {
  const { gameId = "" } = useParams();
  const navigate = useNavigate();
  const [game, setGame] = useState<AdminGameDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ending, setEnding] = useState(false);

  useEffect(() => {
    const token = sessionStorage.getItem(ADMIN_TOKEN_KEY);
    if (!token) {
      navigate("/admin/login", { replace: true });
      return;
    }

    let active = true;
    fetch(`/api/admin/games/${encodeURIComponent(gameId)}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then(async (res) => {
        if (res.status === 401) {
          sessionStorage.removeItem(ADMIN_TOKEN_KEY);
          navigate("/admin/login", { replace: true });
          return;
        }
        const data = await res.json().catch(() => null);
        if (!active) return;
        if (!res.ok || !data) {
          setError(data?.error ?? "Could not load game details.");
          return;
        }
        setGame((data.game ?? data) as AdminGameDetail);
      })
      .catch(() => {
        if (active) setError("Server unreachable. Check your connection and try again.");
      });

    return () => {
      active = false;
    };
  }, [gameId, navigate]);

  async function forceEnd() {
    const token = sessionStorage.getItem(ADMIN_TOKEN_KEY);
    if (!token) {
      navigate("/admin/login", { replace: true });
      return;
    }
    setError(null);
    setEnding(true);
    try {
      const res = await fetch(`/api/admin/games/${encodeURIComponent(gameId)}/end`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 401) {
        sessionStorage.removeItem(ADMIN_TOKEN_KEY);
        navigate("/admin/login", { replace: true });
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Could not end game.");
        return;
      }
      setGame((prev) =>
        prev
          ? {
              ...prev,
              status: "finished",
              state: "finished",
              leaderboard: Array.isArray(data.leaderboard) ? data.leaderboard : prev.leaderboard,
            }
          : prev
      );
    } catch {
      setError("Server unreachable. Check your connection and try again.");
    } finally {
      setEnding(false);
    }
  }

  const status = game?.status ?? game?.state ?? "unknown";
  const isFinished = status === "finished";

  return (
    <main className="page">
      <BrandHeader showSubtitle />
      <section className="card stack">
        <div className="row space-between">
          <h2 style={{ margin: 0 }}>Game detail</h2>
          <Link to="/admin" className="muted">
            ← Back to games
          </Link>
        </div>

        {error && <div className="error-banner">{error}</div>}
        {!error && !game && <p className="muted" style={{ margin: 0 }}>Loading game…</p>}

        {game && (
          <>
            <div className="row space-between">
              <div className="stack" style={{ gap: 4 }}>
                <strong style={{ fontSize: "1.1rem" }}>
                  {game.quizTitle ?? game.title ?? "Untitled quiz"}
                </strong>
                <span className="muted">
                  PIN: <strong>{game.pin ?? "-"}</strong> · Players:{" "}
                  <strong>{game.playerCount ?? 0}</strong>
                </span>
              </div>
              <span className={`badge ${isFinished ? "badge-muted" : "badge-correct"}`}>
                {status}
              </span>
            </div>
            <div>
              <button
                type="button"
                className="btn"
                disabled={isFinished || ending}
                onClick={forceEnd}
              >
                {ending ? "Ending…" : isFinished ? "Game ended" : "Force-end game"}
              </button>
            </div>
          </>
        )}
      </section>

      {game && (
        <LeaderboardCard
          entries={Array.isArray(game.leaderboard) ? game.leaderboard : []}
          title="Leaderboard"
        />
      )}
    </main>
  );
}
