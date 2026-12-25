# Blinkmind (Live Quiz)

Think fast. Climb faster.

Blinkmind is a project name only, not a commercial product.

## Quick start

1. Copy `.env.example` to `.env` (adjust URLs if needed).
2. Start PostgreSQL and Redis (with AOF enabled):
   ```bash
   docker compose up -d
   ```
3. Install dependencies and build:
   ```bash
   npm install
   npm run build
   ```
4. Run the server and client in two terminals:
   ```bash
   npm run dev:server
   npm run dev:client
   ```
5. Open `http://localhost:5173`. Health check: `http://localhost:4000/health`.

## Game rules

- **Deadline:** An answer counts only if it reaches the server inside the 10-second question window. There is no grace period.
- **First answer is final:** Players cannot change a locked answer.
- **Scoring:** Wrong or missing = `0`. Correct = `round(500 + 500 × (timeLeftMs ÷ 10000))`.
- **Example:** Correct at 3 seconds leaves 7000 ms, so the score is `850`.
- **Tie-breaker:** Equal points are ranked by lower total response time on correct answers (stored in Redis sorted set using `999999` base offset and `points × 1000000 − responseMs`).
- **Late join:** Allowed during live questions, starting from `0` points.
- **Nickname:** 2–20 characters, unique inside one game.

## Known trade-offs & limits

- **Arrival-time scoring** penalises slow networks. Trusting client timestamps would be worse because they can be faked.
- **Pre-send window:** Questions are broadcast ~1.5 seconds before `startTime` so clients display them together after estimating clock offset with `time:ping`. A phone that receives the message late gets less time, and a modified client can read the question 1.5 seconds early. The correct option is never included in `question:start`.
- **Redis failure:** AOF persistence is enabled, though recent writes can still be lost in a crash. Replicas are recommended for production.

## Design note for 100,000 players

This is the planned scaling design, not something v1 proves:

- **Connections:** Multiple stateless Socket.IO servers behind a load balancer, sticky sessions if HTTP long polling is enabled, and a Redis adapter for broadcasts.
- **Write spike:** 100,000 answers in 10 seconds averages 10,000/sec with higher bursts. Shard players and answers across a Redis Cluster so no single node takes all writes.
- **Leaderboard:** One sorted set per shard; merge each shard's top 10. Compute individual ranks in batches across shards.
- **Broadcasts:** Send the shared top 10 once; throttle player and answer counts.
- **Database:** Push finished answers to Redis Streams and batch-write to PostgreSQL.
- **Failures:** Reconnect clients with jittered exponential backoff to avoid a reconnect storm. Add Redis replicas and load-test to measure safe capacity per server.
- **Hardest trade-off:** Single-node Lua scripts must be redesigned per shard, requiring every shard to close before publishing the leaderboard.

## Verification & tests

- **Unit tests (scoring & tie-break math):**
  ```bash
  npx tsx --test tests/unit/scoring.test.ts
  ```
- **Integration tests (all 6 core concurrency, deadline, reconnect & auth tests):**
  Requires PostgreSQL, Redis, and the server running (`npm run dev:server`).
  ```bash
  npx tsx --test tests/integration/core.test.ts
  ```
- **Load test (1,000 simulated players):**
  Requires PostgreSQL, Redis, and the server running.
  ```bash
  npx tsx tests/load/load-test.ts --players=1000
  ```

## Load test results (1,000 simulated players)

Measured locally on Windows (Node v24, Redis 8.12.2 with AOF, PostgreSQL 19.0-4) using `npx tsx tests/load/load-test.ts --players=1000`:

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

> Note: 1 player joined via `POST /api/games/join` (sanity check); the remaining 999 players were seeded directly into PostgreSQL + Redis to avoid the per-IP HTTP join limiter (30/min/IP) from localhost.
