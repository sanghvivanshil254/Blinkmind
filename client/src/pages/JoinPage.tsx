import { FormEvent, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { BrandHeader } from "../components/BrandHeader";
import { setPlayerToken } from "../socket";

export function JoinPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [pin, setPin] = useState(params.get("pin") ?? "");
  const [nickname, setNickname] = useState("");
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
      <BrandHeader showSubtitle />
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
      </p>
    </main>
  );
}
