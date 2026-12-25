import { FormEvent, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { TOUR_TRIGGER_KEY } from "../components/AppTour";
import { BackButton } from "../components/BackButton";
import { BrandHeader } from "../components/BrandHeader";

type AuthMode = "login" | "register";
type UserRole = "player" | "host" | "admin";

interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
}

const DEMO_ACCOUNTS = [
  {
    role: "player" as const,
    label: "Demo Player",
    email: "player@blinkmind.demo",
    password: "PlayerDemo123!",
  },
  {
    role: "host" as const,
    label: "Demo Host",
    email: "host@blinkmind.demo",
    password: "HostDemo123!",
  },
  {
    role: "admin" as const,
    label: "Demo Admin",
    email: "admin@blinkmind.demo",
    password: "AdminDemo123!",
  },
];

function routeForRole(role: UserRole): string {
  if (role === "admin") return "/admin";
  if (role === "host") return "/host/new";
  return "/";
}

function saveSession(token: string, user: AuthUser): void {
  sessionStorage.setItem("blinkmind:authToken", token);
  sessionStorage.setItem("blinkmind:user", JSON.stringify(user));
  sessionStorage.setItem(TOUR_TRIGGER_KEY, user.role);
  if (user.role === "admin") {
    sessionStorage.setItem("blinkmind:adminToken", token);
  }
  if (user.role === "player") {
    localStorage.setItem("blinkmind:lastNickname", user.name.slice(0, 20));
  }
}

export function AuthPage({ defaultMode = "login" }: { defaultMode?: AuthMode }) {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const initialMode: AuthMode =
    params.get("mode") === "register" ? "register" : defaultMode;

  const [mode, setMode] = useState<AuthMode>(initialMode);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<"player" | "host">("player");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function submitLogin(loginEmail: string, loginPassword: string) {
    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: loginEmail, password: loginPassword }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.token || !data?.user) {
        setError(data?.error ?? "Server unreachable. Start Redis & PostgreSQL and try again.");
        return;
      }
      saveSession(data.token, data.user as AuthUser);
      navigate(routeForRole((data.user as AuthUser).role));
    } catch {
      setError("Server unreachable. Check your connection and try again.");
    } finally {
      setLoading(false);
    }
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (mode === "login") {
      await submitLogin(email.trim(), password);
      return;
    }

    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          email: email.trim(),
          password,
          role,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.token || !data?.user) {
        setError(data?.error ?? "Server unreachable. Start Redis & PostgreSQL and try again.");
        return;
      }
      saveSession(data.token, data.user as AuthUser);
      navigate(routeForRole((data.user as AuthUser).role));
    } catch {
      setError("Server unreachable. Check your connection and try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="page">
      <div className="back-bar">
        <BackButton fallbackTo="/" />
      </div>
      <BrandHeader showSubtitle />

      <section className="card stack">
        <div className="row" role="tablist" aria-label="Authentication mode" style={{ gap: 8 }}>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "login"}
            className={`btn ${mode === "login" ? "" : "btn-secondary"}`}
            style={{ flex: 1 }}
            onClick={() => {
              setMode("login");
              setError(null);
            }}
          >
            Sign in
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "register"}
            className={`btn ${mode === "register" ? "" : "btn-secondary"}`}
            style={{ flex: 1 }}
            onClick={() => {
              setMode("register");
              setError(null);
            }}
          >
            Register
          </button>
        </div>

        <form className="stack" onSubmit={onSubmit}>
          {mode === "register" && (
            <>
              <label htmlFor="auth-name">
                Display name
                <input
                  id="auth-name"
                  name="name"
                  type="text"
                  minLength={2}
                  maxLength={40}
                  autoComplete="name"
                  placeholder="Your name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                />
              </label>

              <label htmlFor="auth-role">
                Account role
                <select
                  id="auth-role"
                  name="role"
                  value={role}
                  onChange={(e) => setRole(e.target.value as "player" | "host")}
                >
                  <option value="player">Player (join & play quizzes)</option>
                  <option value="host">Host (create & run quizzes)</option>
                </select>
              </label>
              <p className="muted" style={{ margin: "-6px 0 0", fontSize: "0.82rem" }}>
                Admin accounts cannot be self-registered.
              </p>
            </>
          )}

          <label htmlFor="auth-email">
            Email
            <input
              id="auth-email"
              name="email"
              type="email"
              autoComplete="email"
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </label>

          <label htmlFor="auth-password">
            Password
            <input
              id="auth-password"
              name="password"
              type="password"
              minLength={mode === "register" ? 8 : 1}
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              placeholder={mode === "register" ? "At least 8 characters" : "Password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </label>

          {error && <div className="error-banner">{error}</div>}

          <button className="btn" type="submit" disabled={loading}>
            {loading
              ? mode === "login"
                ? "Signing in…"
                : "Creating account…"
              : mode === "login"
                ? "Sign in"
                : "Create account"}
          </button>
        </form>
      </section>

      <section className="card stack">
        <h3 style={{ margin: 0 }}>Demo logins</h3>
        <p className="muted" style={{ margin: 0 }}>
          One-click role login (credentials shown for testing).
        </p>
        <div className="stack" style={{ gap: 10 }}>
          {DEMO_ACCOUNTS.map((acct) => (
            <div
              key={acct.role}
              className="row space-between"
              style={{
                border: "1px solid var(--color-border)",
                borderRadius: 10,
                padding: "10px 12px",
              }}
            >
              <div>
                <strong>{acct.label}</strong>
                <div className="muted" style={{ fontSize: "0.82rem", wordBreak: "break-all" }}>
                  {acct.email} / {acct.password}
                </div>
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={loading}
                onClick={() => {
                  setMode("login");
                  setEmail(acct.email);
                  setPassword(acct.password);
                  void submitLogin(acct.email, acct.password);
                }}
              >
                Use {acct.role}
              </button>
            </div>
          ))}
        </div>
      </section>

      <p className="center">
        <Link to="/" className="link-primary">
          ← Join with PIN (no account needed)
        </Link>
      </p>
    </main>
  );
}
