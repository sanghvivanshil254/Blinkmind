import { hashSecret } from "../auth.js";
import { pool } from "./index.js";

const DEMO_QUIZ_ID = "00000000-0000-4000-8000-000000000101";
const DEMO_GAME_ID = "00000000-0000-4000-8000-000000000201";
const DEMO_PIN = "990001";

const DEMO_QUESTIONS = [
  {
    id: "00000000-0000-4000-8000-000000000301",
    position: 0,
    text: "Which HTTP status code indicates a conflict (like a duplicate nickname)?",
    options: [
      { id: 0, text: "400 Bad Request" },
      { id: 1, text: "401 Unauthorized" },
      { id: 2, text: "404 Not Found" },
      { id: 3, text: "409 Conflict" },
    ],
    correctOption: 3,
  },
  {
    id: "00000000-0000-4000-8000-000000000302",
    position: 1,
    text: "Which Redis command inserts a hash field only if it does not already exist?",
    options: [
      { id: 0, text: "HSET" },
      { id: 1, text: "HSETNX" },
      { id: 2, text: "HINCRBY" },
      { id: 3, text: "HEXISTS" },
    ],
    correctOption: 1,
  },
  {
    id: "00000000-0000-4000-8000-000000000303",
    position: 2,
    text: "In Blinkmind's 10-point scoring system, what is the maximum streak bonus per question?",
    options: [
      { id: 0, text: "0.5 pts" },
      { id: 1, text: "1 pt" },
      { id: 2, text: "2 pts" },
      { id: 3, text: "3 pts" },
    ],
    correctOption: 1,
  },
];

// Realistic 3-question 7+2+1 scores (max 9 + 10 + 10 = 29.00 pts)
const DEMO_PLAYERS = [
  { id: "00000000-0000-4000-8000-000000000401", nickname: "Aarav", scores: [8.72, 9.64, 9.81], resp: [1400, 1800, 950], opts: [3, 1, 1] },
  { id: "00000000-0000-4000-8000-000000000402", nickname: "Maya", scores: [8.48, 9.42, 9.54], resp: [2600, 2900, 2300], opts: [3, 1, 1] },
  { id: "00000000-0000-4000-8000-000000000403", nickname: "Rohan", scores: [8.20, 9.10, 9.36], resp: [4000, 4500, 3200], opts: [3, 1, 1] },
  { id: "00000000-0000-4000-8000-000000000404", nickname: "Priya", scores: [8.60, 0, 8.84], resp: [2000, 5100, 800], opts: [3, 0, 1] },
  { id: "00000000-0000-4000-8000-000000000405", nickname: "Kabir", scores: [7.90, 9.04, 0], resp: [5500, 4800, 6200], opts: [3, 1, 2] },
  { id: "00000000-0000-4000-8000-000000000406", nickname: "Ananya", scores: [0, 8.56, 9.20], resp: [4200, 2200, 4000], opts: [2, 1, 1] },
  { id: "00000000-0000-4000-8000-000000000407", nickname: "Dev", scores: [7.54, 8.68, 0], resp: [7300, 6600, 3100], opts: [3, 1, 0] },
  { id: "00000000-0000-4000-8000-000000000408", nickname: "Sana", scores: [8.12, 0, 7.62], resp: [4400, 2800, 6900], opts: [3, 3, 1] },
  { id: "00000000-0000-4000-8000-000000000409", nickname: "Vikram", scores: [7.24, 0, 7.46], resp: [8800, 5000, 7700], opts: [3, 2, 1] },
  { id: "00000000-0000-4000-8000-000000000410", nickname: "Neha", scores: [8.34, 0, 0], resp: [3300, 4900, 8100], opts: [3, 0, 3] },
  { id: "00000000-0000-4000-8000-000000000411", nickname: "Arjun", scores: [0, 7.72, 0], resp: [6000, 6400, 7500], opts: [1, 1, 0] },
  { id: "00000000-0000-4000-8000-000000000412", nickname: "Zoya", scores: [0, 0, 0], resp: [7000, 8200, 9100], opts: [0, 2, 3] },
];

export async function seedDemoGame(): Promise<void> {
  if (process.env.ALLOW_DEMO_LOGIN === "false") return;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    await client.query(
      `INSERT INTO quizzes (id, title, host_key_hash)
       VALUES ($1, $2, $3)
       ON CONFLICT (id) DO NOTHING`,
      [DEMO_QUIZ_ID, "Blinkmind Showcase (Seeded)", hashSecret("demo-showcase-host-key")]
    );

    for (const q of DEMO_QUESTIONS) {
      await client.query(
        `INSERT INTO questions (id, quiz_id, position, text, options, correct_option)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6)
         ON CONFLICT (id) DO NOTHING`,
        [q.id, DEMO_QUIZ_ID, q.position, q.text, JSON.stringify(q.options), q.correctOption]
      );
    }

    await client.query(
      `INSERT INTO games (id, quiz_id, pin, status, ended_at)
       VALUES ($1, $2, $3, 'finished', NOW())
       ON CONFLICT (id) DO NOTHING`,
      [DEMO_GAME_ID, DEMO_QUIZ_ID, DEMO_PIN]
    );

    for (const p of DEMO_PLAYERS) {
      const total = Math.round((p.scores[0] + p.scores[1] + p.scores[2]) * 100) / 100;
      await client.query(
        `INSERT INTO players (id, game_id, nickname, final_score)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (id) DO NOTHING`,
        [p.id, DEMO_GAME_ID, p.nickname, total]
      );

      for (let i = 0; i < DEMO_QUESTIONS.length; i++) {
        await client.query(
          `INSERT INTO answers (game_id, question_id, player_id, option, response_ms, points)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (game_id, question_id, player_id) DO NOTHING`,
          [DEMO_GAME_ID, DEMO_QUESTIONS[i].id, p.id, p.opts[i], p.resp[i], p.scores[i]]
        );
      }
    }

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
