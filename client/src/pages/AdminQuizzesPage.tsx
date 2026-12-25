import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { BrandHeader } from "../components/BrandHeader";

const ADMIN_TOKEN_KEY = "blinkmind:adminToken";

interface AdminQuizSummary {
  id?: string;
  quizId?: string;
  title: string;
  questionCount?: number;
  liveGames?: number;
  hidden?: boolean;
}

export function AdminQuizzesPage() {
  const navigate = useNavigate();
  const [quizzes, setQuizzes] = useState<AdminQuizSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hidingId, setHidingId] = useState<string | null>(null);

  useEffect(() => {
    const token = sessionStorage.getItem(ADMIN_TOKEN_KEY);
    if (!token) {
      navigate("/admin/login", { replace: true });
      return;
    }

    let active = true;
    fetch("/api/admin/quizzes", {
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
          setError(data?.error ?? "Could not load quizzes.");
          return;
        }
        const list = Array.isArray(data) ? data : Array.isArray(data.quizzes) ? data.quizzes : [];
        setQuizzes(list as AdminQuizSummary[]);
      })
      .catch(() => {
        if (active) setError("Server unreachable. Check your connection and try again.");
      });

    return () => {
      active = false;
    };
  }, [navigate]);

  async function hideQuiz(quizId: string) {
    const token = sessionStorage.getItem(ADMIN_TOKEN_KEY);
    if (!token) {
      navigate("/admin/login", { replace: true });
      return;
    }
    setError(null);
    setHidingId(quizId);
    try {
      const res = await fetch(`/api/admin/quizzes/${encodeURIComponent(quizId)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 401) {
        sessionStorage.removeItem(ADMIN_TOKEN_KEY);
        navigate("/admin/login", { replace: true });
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Could not hide quiz.");
        return;
      }
      setQuizzes((prev) =>
        prev
          ? prev.map((q) =>
              (q.id ?? q.quizId) === quizId ? { ...q, hidden: true } : q
            )
          : prev
      );
    } catch {
      setError("Server unreachable. Check your connection and try again.");
    } finally {
      setHidingId(null);
    }
  }

  return (
    <main className="page">
      <BrandHeader showSubtitle />
      <section className="card stack">
        <div className="row space-between">
          <h2 style={{ margin: 0 }}>Admin · Quizzes</h2>
          <Link to="/admin" className="muted">
            ← Back to games
          </Link>
        </div>

        {error && <div className="error-banner">{error}</div>}
        {!error && quizzes === null && <p className="muted" style={{ margin: 0 }}>Loading quizzes…</p>}
        {quizzes && quizzes.length === 0 && <p className="muted" style={{ margin: 0 }}>No quizzes yet.</p>}

        {quizzes && quizzes.length > 0 && (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Title</th>
                  <th>Questions</th>
                  <th>Live games</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {quizzes.map((q, idx) => {
                  const id = q.id ?? q.quizId ?? String(idx);
                  const liveGames = q.liveGames ?? 0;
                  const disabled = liveGames > 0 || Boolean(q.hidden) || hidingId === id;
                  return (
                    <tr key={id}>
                      <td>
                        <strong>{q.title}</strong>{" "}
                        {q.hidden && <span className="badge badge-muted">Hidden</span>}
                      </td>
                      <td>{q.questionCount ?? 0}</td>
                      <td>{liveGames}</td>
                      <td>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={disabled}
                          title={liveGames > 0 ? "Cannot hide a quiz with live games" : undefined}
                          onClick={() => hideQuiz(id)}
                        >
                          {hidingId === id
                            ? "Hiding…"
                            : q.hidden
                              ? "Hidden"
                              : "Hide quiz"}
                        </button>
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
