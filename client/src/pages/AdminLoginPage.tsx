import { FormEvent, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { BrandHeader } from "../components/BrandHeader";

const ADMIN_TOKEN_KEY = "blinkmind:adminToken";

export function AdminLoginPage() {
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch("/api/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.token) {
        setError(data.error ?? "Invalid email or password.");
        return;
      }
      sessionStorage.setItem(ADMIN_TOKEN_KEY, data.token);
      navigate("/admin");
    } catch {
      setError("Server unreachable. Check your connection and try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="page">
      <BrandHeader showSubtitle />
      <section className="card stack">
        <div className="row space-between">
          <h2 style={{ margin: 0 }}>Admin sign in</h2>
          <Link to="/" className="muted">
            ← Back to join
          </Link>
        </div>
        <form className="stack" onSubmit={onSubmit}>
          <label htmlFor="admin-email">
            Email
            <input
              id="admin-email"
              name="email"
              type="email"
              autoComplete="email"
              placeholder="admin@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </label>
          <label htmlFor="admin-password">
            Password
            <input
              id="admin-password"
              name="password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </label>
          {error && <div className="error-banner">{error}</div>}
          <button className="btn" type="submit" disabled={submitting}>
            {submitting ? "Signing in…" : "Sign in"}
          </button>
        </form>
      </section>
    </main>
  );
}
