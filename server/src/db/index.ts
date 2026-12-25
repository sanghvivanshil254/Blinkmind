import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { config } from "../config.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
});

export async function initDb(): Promise<void> {
  const schemaPath = path.join(__dirname, "schema.sql");
  const sql = fs.readFileSync(schemaPath, "utf8");
  await pool.query(sql);
  // Migrate existing INT score columns to NUMERIC(10,2) idempotently
  await pool.query(
    `ALTER TABLE players ALTER COLUMN final_score TYPE NUMERIC(10,2)`
  );
  await pool.query(
    `ALTER TABLE answers ALTER COLUMN points TYPE NUMERIC(10,2)`
  );
}
