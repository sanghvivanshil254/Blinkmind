import dotenv from "dotenv";
import { hashPassword } from "./auth.js";

dotenv.config({ path: "../.env" });
dotenv.config();

const rawAdminPasswordHash = (process.env.ADMIN_PASSWORD_HASH ?? "").trim();
const rawAdminPassword = process.env.ADMIN_PASSWORD ?? "";

export const config = {
  port: Number(process.env.PORT ?? 4000),
  clientOrigin: process.env.CLIENT_ORIGIN ?? "http://localhost:5173",
  databaseUrl:
    process.env.DATABASE_URL ??
    "postgres://blinkmind:blinkmind@localhost:5432/blinkmind",
  redisUrl: process.env.REDIS_URL ?? "redis://localhost:6379",
  adminEmail: (process.env.ADMIN_EMAIL ?? "").trim().toLowerCase(),
  adminPassword: rawAdminPassword,
  // Dev convenience: hash plaintext ADMIN_PASSWORD at startup when no hash is configured
  adminPasswordHash:
    rawAdminPasswordHash || (rawAdminPassword ? hashPassword(rawAdminPassword) : ""),
};
