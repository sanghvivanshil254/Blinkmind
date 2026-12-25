import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { AppTour } from "../components/AppTour";
import { BackButton } from "../components/BackButton";
import { BrandHeader } from "../components/BrandHeader";

const ADMIN_TOKEN_KEY = "blinkmind:adminToken";

interface AdminGameSummary {
  id?: string;
  gameId?: string;
  status?: string;
  state?: string;
  pin: string;
  quizTitle?: string;
  title?: string;
  playerCount?: number;
}

export function AdminDashboardPage() {
  const navigate = useNavigate();
  const [games, setGames] = useState<AdminGameSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tourOpen, setTourOpen] = useState(false);

  useEffect(() => {
    const token = sessionStorage.getItem(ADMIN_TOKEN_KEY);
    if (!token) {
      navigate("/admin/login", { replace: true });
      return;
    }

    let active = true;
    fetch("/api/admin/games", {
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
          setError(data?.error ?? "Could not load games.");
          return;
        }
        const list = Array.isArray(data) ? data : Array.isArray(data.games) ? data.games : [];
        setGames(list as AdminGameSummary[]);
      })
      .catch(() => {
        if (active) setError("Server unreachable. Check your connection and try again.");
      });

    return () => {
      active = false;
    };
  }, [navigate]);

  function logout() {
    sessionStorage.removeItem(ADMIN_TOKEN_KEY);
    navigate("/admin/login", { replace: true });
  }

  return (
    <main className="page">
      <div className="back-bar">
        <BackButton fallbackTo="/" />
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => setTourOpen(true)}
        >
          Take tour
        </button>
      </div>
      <BrandHeader showSubtitle />
      <AppTour role="admin" open={tourOpen} onClose={() => setTourOpen(false)} />
      <section className="card stack">
        <div className="row space-between">
          <h2 style={{ margin: 0 }}>Admin · Games</h2>
          <div className="row" style={{ gap: 8 }}>
            <Link to="/admin/quizzes" className="btn btn-secondary btn-sm" style={{ textDecoration: "none" }}>
              Quizzes
            </Link>
            <button type="button" className="btn btn-secondary btn-sm" onClick={logout}>
              Log out
            </button>
          </div>
        </div>

        {error && <div className="error-banner">{error}</div>}
        {!error && games === null && <p className="muted" style={{ margin: 0 }}>Loading games…</p>}
        {games && games.length === 0 && <p className="muted" style={{ margin: 0 }}>No games yet.</p>}

        {games && games.length > 0 && (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Status</th>
                  <th>PIN</th>
                  <th>Quiz</th>
                  <th>Players</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {games.map((g, idx) => {
                  const id = g.id ?? g.gameId ?? String(idx);
                  const status = g.status ?? g.state ?? "unknown";
                  const badgeClass =
                    status === "finished"
                      ? "badge-muted"
                      : status === "lobby"
                        ? "badge-you"
                        : "badge-correct";
                  return (
                    <tr key={id}>
                      <td>
                        <span className={`badge ${badgeClass}`}>{status}</span>
                      </td>
                      <td>
                        <strong>{g.pin}</strong>
                      </td>
                      <td>{g.quizTitle ?? g.title ?? "Untitled quiz"}</td>
                      <td>{g.playerCount ?? 0}</td>
                      <td>
                        <Link to={`/admin/games/${encodeURIComponent(id)}`} className="link-primary">
                          View →
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}
