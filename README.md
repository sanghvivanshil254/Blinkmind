# Blinkmind — Live Quiz Game

Real-time multiplayer live quiz application built with **React**, **Vite**, **TypeScript**, **Node.js**, **Express**, **Socket.IO**, **Redis** (atomic Lua scripts + AOF), and **PostgreSQL**, styled with the light-mode-only **Sunset Pop** design system (`#FFF8F2` background, `#C2410C` primary, `#7C3AED` accent, `Inter` font).

> **Tagline:** Think fast. Climb faster.  
> Blinkmind is a project name only, not a commercial product.

---

## Table of Contents
1. [Complete Setup & Installation Instructions](#complete-setup--installation-instructions)
2. [Demo Credentials](#demo-credentials)
3. [Game Rules & Scoring System](#game-rules--scoring-system)
4. [Feature Map](#feature-map)
5. [Architecture](#architecture)
6. [Design Note for 100,000 Simultaneous Players](#design-note-for-100000-simultaneous-players)
7. [Running Tests & Load Test Results](#running-tests--load-test-results)
8. [HTTP API & Socket.IO Reference](#http-api--socketio-reference)
9. [Project Structure](#project-structure)
10. [Known Limitations & Trade-offs](#known-limitations--trade-offs)

---

## Complete Setup & Installation Instructions

### Prerequisites
- **Node.js 20+** (tested on `v24.22.3` with `npm 12.2.3`)
- **PostgreSQL 16+** (running on `localhost:5432`)
- **Redis 7+** with AOF enabled (running on `localhost:6379`)
- Optional: **Docker Compose** (for PostgreSQL + Redis in one command)

### 1. Clone the Repository

```powershell
git clone https://github.com/sanghvivanshil254/Blinkmind.git
cd Blinkmind
```

### 2. Start PostgreSQL & Redis

**Option A — Docker Compose (recommended):**
```powershell
docker compose up -d
```

**Option B — Portable Windows binaries via Scoop:**
```powershell
scoop install redis postgresql
redis-server --appendonly yes --port 6379
# Start PostgreSQL and create the blinkmind role & database
```

### 3. Environment Configuration

```powershell
Copy-Item .env.example .env
```

Review `.env`:

```env
PORT=4000
CLIENT_ORIGIN=http://localhost:5173
DATABASE_URL=postgres://blinkmind:blinkmind@localhost:5432/blinkmind
REDIS_URL=redis://localhost:6379
ADMIN_EMAIL=admin@blinkmind.demo
ADMIN_PASSWORD=AdminDemo123!
ADMIN_PASSWORD_HASH=
# Set to false in production to disable seeded demo login accounts
ALLOW_DEMO_LOGIN=true
```

### 4. Install, Build & Run

```powershell
npm install
npm run build
```

Start the **backend server** (Terminal 1):
```powershell
npm run dev:server
```

Start the **frontend client** (Terminal 2):
```powershell
npm run dev:client
```

Verify both services:
- Frontend: `http://localhost:5173`
- Health check: `http://localhost:4000/health` → `{"status":"ok","server":true,"postgres":true,"redis":true}`

---

## Demo Credentials

Demo accounts are auto-seeded on server startup when `ALLOW_DEMO_LOGIN=true` (also available as one-click buttons on `/auth`):

- **Player:** `player@blinkmind.demo` / `PlayerDemo123!` — Join games with PIN, live play, answer breakdown, player app tour
- **Host:** `host@blinkmind.demo` / `HostDemo123!` — Create/edit quizzes, QR lobby, live answer count, reveal chart, CSV export, host app tour
- **Admin:** `admin@blinkmind.demo` / `AdminDemo123!` — Games dashboard, live force-end, quiz soft-delete, admin app tour

> **Security note:** Set `ALLOW_DEMO_LOGIN=false` and configure a strong `ADMIN_PASSWORD_HASH` before any public deployment.

---

## Game Rules & Scoring System

- **Deadline:** An answer counts only if it reaches the server inside the 10-second question window. There is no grace period.
- **First answer is final:** Players cannot change a locked answer.
- **10-Point Scoring Formula (per question):**
  - Wrong or missing answer = **`0` pts** (resets streak to `0`)
  - Correct answer = **up to `10` pts**:
    - **Accuracy base:** `7` pts
    - **Time bonus:** up to `2` pts (`2 × (timeLeftMs ÷ 10000)`)
    - **Streak bonus:** up to `1` pt (`+1` starting on the 2nd consecutive correct answer)
  - Rounded to 2 decimal places (`round((7 + timeBonus + streakBonus) × 100) ÷ 100`).
- **Tie-breaker:** Equal points are ranked by lower total response time on correct answers. Redis stores scaled integer points (`points × 100`) inside the sorted set using offset `999999` and `scaledPoints × 1000000 − responseMs`, supporting up to 99 questions cleanly.
- **Late join:** Allowed during live games, starting from `0` pts.
- **Nickname:** 2–20 characters, unique inside one game.

---

## Feature Map

1. **Zero-Friction & Role-Based Entry:** Join instantly with a 6-digit PIN + nickname (`/`), or use the unified role-based Sign in / Register page (`/auth`, `/login`, `/register`) with one-click demo logins.
2. **Role-Based App Tour:** Interactive step-by-step modal tour triggers automatically once per role after login (`player`, `host`, `admin`), with a `"Take tour"` replay button on main screens.
3. **Quiz Builder & Editor:** Create multi-question quizzes (`/host/new`), edit quizzes when no live game exists (`/host/new?edit=<quizId>`), and share via 6-digit PIN, join link, or offline scannable QR code.
4. **Live Synchronized Gameplay:** Server broadcasts questions with a ~1.5s lead window; clients sync clocks with `time:ping`, display a Sunset Pop countdown, and lock choices with a `"Locked"` badge.
5. **Atomic Lua Scoring & Reconnection:** Single Redis Lua script validates time, question index, and `HSETNX` uniqueness; second idempotent Lua script updates streaks, scores, and moves state to `reveal`. Reconnecting clients rebuild strictly from `state:sync`.
6. **Leaderboards & Breakdowns:** Top 10 leaderboard keeps rank numbers next to medals (`#1 🥇`, `#2 🥈`, `#3 🥉`), marks `"You"`, and pins your row outside Top 10. Reveal shows an answer distribution chart; Final screen shows `"Your answers"` breakdown (player) and formula-safe `"Export CSV"` (host).
7. **Admin Console & Safety:** Protected `/admin` routes for viewing games/quizzes, force-ending live games, and soft-deleting (`hidden = true`) quizzes with no live games.
8. **Consistent Navigation & Audio:** Back buttons wired on every screen (with safe fallback routes) and a Web Audio sound toggle persisted in `localStorage`.

---

## Architecture

```mermaid
flowchart LR
  subgraph Client ["React + Vite Client (client/src/)"]
    UI["Pages & Sunset Pop UI"] --> Tour["AppTour & BackButton"]
    UI --> Sock["Socket.IO Client (time:ping, state:sync)"]
    UI --> Http["REST Fetch (JWT / hostKey / Token)"]
  end

  Http -- "REST JSON (Zod + Rate Limit)" --> Express["Express API (server/src/routes/)"]
  Sock -- "WebSocket (Token Handshake)" --> IO["Socket.IO Server (server/src/sockets/)"]

  subgraph Server ["Game Engine & Storage (server/src/)"]
    Express --> Engine["Authoritative Game Engine"]
    IO --> Engine
    Engine --> Redis[("Redis: Lua Scripts, Sorted Sets, Streaks, AOF")]
    Engine --> PG[("PostgreSQL: quizzes, questions, games, players, answers, users")]
  end
```

---

## Design Note for 100,000 Simultaneous Players

This is the planned scaling design (not something single-node v1 proves):

- **Connections:** Multiple stateless Socket.IO servers behind a load balancer, sticky sessions if HTTP long polling is enabled, and a Redis adapter for broadcasts.
- **Write spike:** 100,000 answers in 10 seconds averages 10,000/sec with higher bursts. Shard players and answers across a Redis Cluster so no single node absorbs all writes.
- **Leaderboard:** One sorted set per shard; merge each shard's top 10. Compute individual ranks in batches across shards.
- **Broadcasts:** Send the shared top 10 once; throttle player and answer counts.
- **Database:** Push finished answers to Redis Streams and batch-write to PostgreSQL.
- **Failures:** Reconnect clients with jittered exponential backoff to avoid a reconnect storm. Add Redis replicas and load-test to measure safe capacity per server.
- **Hardest trade-off:** Single-node Lua scripts must be redesigned per shard, requiring every shard to close before publishing the leaderboard.

---

## Running Tests & Load Test Results

### Unit Tests (`tests/unit/scoring.test.ts`)
```powershell
npx tsx --test tests/unit/scoring.test.ts
```

### Integration Tests (`tests/integration/core.test.ts`)
Requires PostgreSQL, Redis, and the running server (`npm run dev:server`):
```powershell
npx tsx --test tests/integration/core.test.ts
```

Covers: no `correctOption` leak in `question:start`, 100 simultaneous answers (1 accepted / 99 duplicate), late rejection, old-question rejection, disconnect/reconnect state preservation, idempotent double finalisation, and player refusal on `host:next`.

### Load Test (`tests/load/load-test.ts`)
```powershell
npx tsx tests/load/load-test.ts --players=1000
```

Previous measured run (local Windows, Node v24, Redis 8.12.2 AOF, PostgreSQL 19.0-4 — **prior to the 7+2+1 scoring update**):

| Metric | Value |
| --- | --- |
| HTTP join sanity check (1 player) | 7.3 ms |
| Connected sockets | 1000 / 1000 (832 ms) |
| Concurrent answer wave duration | 148.6 ms |
| Ack latency avg / p50 | 75.6 ms / 60.5 ms |
| Ack latency p95 / p99 / max | 108.3 ms / 109.7 ms / 109.8 ms |
| Accepted / Duplicate / Late / Invalid | 1000 / 0 / 0 / 0 |
| Errors (connect / sync / answer) | 0 / 0 / 0 (total: 0) |
| Redis saved answers / Reveal leaderboard | 1000 / 10 entries |

> Note: 1 player joined via `POST /api/games/join` (sanity check); the remaining 999 players were seeded directly into PostgreSQL + Redis to avoid the per-IP HTTP join limiter (30/min/IP) from localhost. Re-run `tests/unit/scoring.test.ts` and `tests/integration/core.test.ts` after updating to the 10-point (7+2+1) formula.

---

## HTTP API & Socket.IO Reference

### HTTP Routes
| Method & Route | Purpose | Access |
| --- | --- | --- |
| `GET /health` | Server, Redis & PostgreSQL status | Public |
| `POST /api/auth/register` | Register `player` or `host` account | Public, rate limited |
| `POST /api/auth/login` | Sign in & return expiring session token | Public, rate limited |
| `GET /api/auth/me` | Current signed-in user | Bearer token |
| `POST /api/auth/logout` | Revoke session token | Bearer token |
| `POST /api/quizzes` | Save quiz, return `quizId` + `hostKey` | Public, rate limited |
| `GET /api/quizzes/:quizId` | Read quiz with correct answers | `hostKey` |
| `PUT /api/quizzes/:quizId` | Edit quiz (no live game / past answers) | `hostKey` |
| `POST /api/games` | Create game, return 6-digit PIN + `hostToken` | `hostKey` |
| `POST /api/games/join` | Join game by PIN + nickname | PIN, rate limited |
| `GET /api/games/:gameId/results` | Final leaderboard | Host or player token |
| `GET /api/games/:gameId/my-answers` | Player's own final answer breakdown | Player token (finished) |
| `POST /api/admin/login` | Admin sign-in (2h token) | Public, rate limited |
| `GET /api/admin/games` | List all games with status & player count | Admin token |
| `GET /api/admin/games/:gameId` | Game detail & leaderboard | Admin token |
| `POST /api/admin/games/:gameId/end` | Force-end live game | Admin token |
| `GET /api/admin/quizzes` | List non-hidden quizzes | Admin token |
| `DELETE /api/admin/quizzes/:quizId` | Soft-delete quiz (no live game) | Admin token |

### Socket.IO Events
- **Client → Server:** `state:sync`, `time:ping`, `host:next`, `host:end`, `player:answer`
- **Server → Client:** `lobby:update`, `question:start` (never includes `correctOption`), `answer:count` (host only), `question:end`, `player:result`, `leaderboard:update`, `game:end`

---

## Project Structure

```text
Blinkmind/
├─ client/
│  ├─ index.html
│  ├─ vite.config.ts
│  └─ src/
│     ├─ components/    # BrandHeader, BackButton, AppTour, LeaderboardCard, QrCode, ReconnectingOverlay
│     ├─ hooks/         # useCountdown
│     ├─ pages/         # Join, Auth, QuizBuilder, HostGame, PlayerGame, Admin*, NotFound
│     ├─ socket/        # Socket.IO client & token storage helpers
│     ├─ App.tsx        # React Router routes
│     └─ styles.css     # Sunset Pop light-mode design tokens
├─ server/
│  └─ src/
│     ├─ db/            # index.ts (pg pool + migrations), schema.sql
│     ├─ game/          # engine.ts (authoritative state machine, timers, recovery)
│     ├─ redis/         # index.ts + lua/ (submit_answer.lua, finalise_question.lua)
│     ├─ routes/        # api.ts, auth.ts, admin.ts
│     ├─ sockets/       # index.ts (token handshake + event handlers)
│     ├─ auth.ts        # SHA-256 token hashing, scrypt passwords, timingSafeEqual
│     ├─ config.ts      # Environment configuration
│     └─ index.ts       # Express + Socket.IO server entrypoint
├─ shared/
│  └─ index.ts          # Event constants, types, 10-pt (7+2+1) scoring helpers
├─ tests/
│  ├─ unit/             # scoring.test.ts
│  ├─ integration/      # core.test.ts
│  └─ load/             # load-test.ts
├─ docker-compose.yml   # PostgreSQL 16 + Redis 7 (AOF)
├─ .env.example
└─ README.md
```

---

## Known Limitations & Trade-offs

- **Arrival-time scoring** penalises slow networks. Trusting client timestamps would be worse because they can be faked.
- **Pre-send window:** Questions are broadcast ~1.5s before `startTime` so clients display them together. Late-receiving clients get slightly less time, and modified clients can read the question text up to 1.5s early (never the correct answer).
- **Name collision:** Other BlinkMind apps already exist publicly; choose a different name before any commercial launch.
- **Redis failure:** AOF persistence is enabled, though very recent writes can still be lost in a hard crash; replicas are recommended for production.
- **Quiz editing with past answers:** `PUT /api/quizzes/:quizId` returns `409` if recorded answers from past games already reference that quiz's question IDs.
- **Demo accounts:** Enabled by default (`ALLOW_DEMO_LOGIN=true`) for local assessment; disable in production.
- **Screenshots:** Intentionally omitted for now.
