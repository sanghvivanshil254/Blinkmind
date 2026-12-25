import { FormEvent, useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { AppTour } from "../components/AppTour";
import { BackButton } from "../components/BackButton";
import { BrandHeader } from "../components/BrandHeader";
import { setHostToken } from "../socket";

interface DraftQuestion {
  text: string;
  options: [string, string, string, string];
  correctOption: number;
}

const emptyQuestion = (): DraftQuestion => ({
  text: "",
  options: ["", "", "", ""],
  correctOption: 0,
});

export function QuizBuilderPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const editQuizId = params.get("edit");
  const [title, setTitle] = useState("");
  const [questions, setQuestions] = useState<DraftQuestion[]>([emptyQuestion()]);
  const [loading, setLoading] = useState(Boolean(editQuizId));
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);

  useEffect(() => {
    if (!editQuizId) {
      setLoading(false);
      return;
    }

    const hostKey = localStorage.getItem(`blinkmind:hostKey:${editQuizId}`);
    if (!hostKey) {
      setError("Host key missing for this quiz. Create a new quiz instead.");
      setLoading(false);
      return;
    }

    let active = true;
    setLoading(true);
    setError(null);
    setSavedNotice(null);

    fetch(`/api/quizzes/${encodeURIComponent(editQuizId)}`, {
      headers: { "x-host-key": hostKey },
    })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!active) return;
        if (!res.ok) {
          setError(data.error ?? "Could not load quiz for editing.");
          return;
        }
        setTitle(typeof data.title === "string" ? data.title : "");
        if (Array.isArray(data.questions) && data.questions.length > 0) {
          setQuestions(
            data.questions.map(
              (q: {
                text?: string;
                options?: Array<{ id?: number; text?: string } | string>;
                correctOption?: number;
              }) => {
                const rawOpts = Array.isArray(q.options) ? q.options : [];
                const optTexts = [0, 1, 2, 3].map((idx) => {
                  const found = rawOpts.find(
                    (opt) => typeof opt === "object" && opt !== null && opt.id === idx
                  );
                  const entry = found ?? rawOpts[idx];
                  if (typeof entry === "string") return entry;
                  return typeof entry?.text === "string" ? entry.text : "";
                }) as [string, string, string, string];
                return {
                  text: typeof q.text === "string" ? q.text : "",
                  options: optTexts,
                  correctOption:
                    typeof q.correctOption === "number" ? q.correctOption : 0,
                };
              }
            )
          );
        }
      })
      .catch(() => {
        if (active) {
          setError("Server unreachable. Check your connection and try again.");
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [editQuizId]);

  function updateQuestion(idx: number, patch: Partial<DraftQuestion>) {
    setQuestions((prev) =>
      prev.map((q, i) => (i === idx ? { ...q, ...patch } : q))
    );
  }

  function updateOption(qIdx: number, optIdx: number, value: string) {
    setQuestions((prev) =>
      prev.map((q, i) => {
        if (i !== qIdx) return q;
        const next = [...q.options] as [string, string, string, string];
        next[optIdx] = value;
        return { ...q, options: next };
      })
    );
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSavedNotice(null);
    setSaving(true);
    try {
      if (editQuizId) {
        const hostKey = localStorage.getItem(`blinkmind:hostKey:${editQuizId}`);
        if (!hostKey) {
          setError("Host key missing for this quiz. Create a new quiz instead.");
          return;
        }
        const updateRes = await fetch(`/api/quizzes/${encodeURIComponent(editQuizId)}`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            "x-host-key": hostKey,
          },
          body: JSON.stringify({ title, questions }),
        });
        const updateData = await updateRes.json().catch(() => ({}));
        if (!updateRes.ok) {
          setError(
            updateData.error ??
              "Could not save changes. Live games block quiz editing."
          );
          return;
        }
        setSavedNotice("Quiz updated.");
        return;
      }

      const quizRes = await fetch("/api/quizzes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, questions }),
      });
      const quizData = await quizRes.json();
      if (!quizRes.ok) {
        setError(quizData.error ?? "Failed to save quiz.");
        return;
      }

      const gameRes = await fetch("/api/games", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-host-key": quizData.hostKey,
        },
        body: JSON.stringify({ quizId: quizData.quizId }),
      });
      const gameData = await gameRes.json();
      if (!gameRes.ok) {
        setError(gameData.error ?? "Quiz saved, but failed to create game.");
        return;
      }

      localStorage.setItem(`blinkmind:hostKey:${quizData.quizId}`, quizData.hostKey);
      localStorage.setItem(`blinkmind:quizId:${gameData.gameId}`, quizData.quizId);
      setHostToken(gameData.gameId, gameData.hostToken);
      navigate(`/host/${gameData.gameId}`);
    } catch {
      setError("Server unreachable. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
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
      <BrandHeader />
      <AppTour role="host" open={tourOpen} onClose={() => setTourOpen(false)} />
      {loading ? (
        <div className="card center muted">Loading quiz…</div>
      ) : (
        <form className="stack" onSubmit={onSubmit}>
          <section className="card stack">
            <h2 style={{ margin: 0 }}>{editQuizId ? "Edit quiz" : "Create quiz"}</h2>
            <label htmlFor="quiz-title">
              Quiz title
              <input
                id="quiz-title"
                name="title"
                type="text"
                placeholder="e.g. Friday Tech Trivia"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                required
              />
            </label>
          </section>

          {questions.map((q, qIdx) => (
            <section key={qIdx} className="card stack">
              <div className="row space-between">
                <h3 style={{ margin: 0 }}>Question {qIdx + 1}</h3>
                {questions.length > 1 && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() =>
                      setQuestions((prev) => prev.filter((_, i) => i !== qIdx))
                    }
                  >
                    Remove
                  </button>
                )}
              </div>
              <label htmlFor={`question-${qIdx}-text`}>
                Question text
                <input
                  id={`question-${qIdx}-text`}
                  name={`question-${qIdx}-text`}
                  type="text"
                  value={q.text}
                  onChange={(e) => updateQuestion(qIdx, { text: e.target.value })}
                  required
                />
              </label>
              <div className="options-grid">
                {q.options.map((opt, optIdx) => (
                  <label key={optIdx} htmlFor={`question-${qIdx}-option-${optIdx}`}>
                    Option {optIdx + 1}
                    <input
                      id={`question-${qIdx}-option-${optIdx}`}
                      name={`question-${qIdx}-option-${optIdx}`}
                      type="text"
                      value={opt}
                      onChange={(e) => updateOption(qIdx, optIdx, e.target.value)}
                      required
                    />
                  </label>
                ))}
              </div>
              <label htmlFor={`question-${qIdx}-correct`}>
                Correct option
                <select
                  id={`question-${qIdx}-correct`}
                  name={`question-${qIdx}-correct`}
                  value={q.correctOption}
                  onChange={(e) =>
                    updateQuestion(qIdx, { correctOption: Number(e.target.value) })
                  }
                >
                  <option value={0}>Option 1</option>
                  <option value={1}>Option 2</option>
                  <option value={2}>Option 3</option>
                  <option value={3}>Option 4</option>
                </select>
              </label>
            </section>
          ))}

          {error && <div className="error-banner">{error}</div>}
          {savedNotice && <div className="success-banner">{savedNotice}</div>}

          <div className="row space-between">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setQuestions((prev) => [...prev, emptyQuestion()])}
            >
              + Add question
            </button>
            <button className="btn" type="submit" disabled={saving}>
              {editQuizId
                ? saving
                  ? "Saving…"
                  : "Save changes"
                : saving
                  ? "Creating…"
                  : "Save and create game"}
            </button>
          </div>
        </form>
      )}
    </main>
  );
}
