import { FormEvent, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { AppTour } from "../components/AppTour";
import { BackButton } from "../components/BackButton";
import { BrandHeader } from "../components/BrandHeader";
import { setPlayerToken } from "../socket";

export function JoinPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [pin, setPin] = useState(params.get("pin") ?? "");
  const [nickname, setNickname] = useState(
    () => localStorage.getItem("blinkmind:lastNickname") ?? ""
  );
  const [signedInUser, setSignedInUser] = useState<{
    name: string;
    role: string;
  } | null>(() => {
    try {
      const raw = sessionStorage.getItem("blinkmind:user");
      return raw ? (JSON.parse(raw) as { name: string; role: string }) : null;
    } catch {
      return null;
    }
  });
  const [tourOpen, setTourOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch("/api/games/join", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin: pin.trim(), nickname: nickname.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Could not join game. Check the PIN and try again.");
        return;
      }
      setPlayerToken(data.gameId, data.playerToken);
      localStorage.setItem(`blinkmind:playerId:${data.gameId}`, data.playerId);
      navigate(`/play/${data.gameId}`);
    } catch {
      setError("Server unreachable. Check your connection and try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="page">
      <div className="back-bar">
        <BackButton fallbackTo="/auth" label="Account" />
        {signedInUser?.role === "player" && (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setTourOpen(true)}
          >
            Take tour
          </button>
        )}
      </div>
      <BrandHeader showSubtitle />
      {signedInUser?.role === "player" && (
        <AppTour
          role="player"
          open={tourOpen}
          onClose={() => setTourOpen(false)}
        />
      )}
      <section className="card">
        <form className="stack" onSubmit={onSubmit}>
          <label htmlFor="join-pin">
            Game PIN
            <input
              id="join-pin"
              name="pin"
              type="text"
              inputMode="numeric"
              placeholder="6-digit PIN"
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 6))}
              required
            />
          </label>
          <label htmlFor="join-nickname">
            Nickname
            <input
              id="join-nickname"
              name="nickname"
              type="text"
              minLength={2}
              maxLength={20}
              placeholder="2–20 characters"
              value={nickname}
              onChange={(e) => setNickname(e.target.value)}
              required
            />
          </label>
          {error && <div className="error-banner">{error}</div>}
          <button className="btn" type="submit" disabled={submitting}>
            {submitting ? "Joining…" : "Join game"}
          </button>
        </form>
      </section>
      <p className="center">
        <Link to="/host/new" style={{ color: "var(--color-primary)", fontWeight: 700 }}>
          Host a quiz →
        </Link>
        {" · "}
        {signedInUser ? (
          <>
            <span className="muted">
              {signedInUser.name} ({signedInUser.role})
            </span>{" "}
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              style={{ marginLeft: 4 }}
              onClick={() => {
                const token = sessionStorage.getItem("blinkmind:authToken");
                if (token) {
                  void fetch("/api/auth/logout", {
                    method: "POST",
                    headers: { Authorization: `Bearer ${token}` },
                  }).catch(() => {});
                }
                sessionStorage.removeItem("blinkmind:authToken");
                sessionStorage.removeItem("blinkmind:user");
                sessionStorage.removeItem("blinkmind:adminToken");
                setSignedInUser(null);
              }}
            >
              Sign out
            </button>
          </>
        ) : (
          <Link to="/auth" className="link-primary">
            Sign in / Register
          </Link>
        )}
      </p>
    </main>
  );
}
