import crypto from "node:crypto";

export function generateToken(): string {
  return crypto.randomBytes(32).toString("hex");
}

export function hashSecret(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

export function generatePin(): string {
  return crypto.randomInt(100000, 1000000).toString();
}

export function extractBearer(authHeader?: string): string | null {
  if (!authHeader) return null;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

export function safeEqualHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(":");
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !/^[0-9a-f]+$/i.test(keyHex) || keyHex.length % 2 !== 0) {
    return false;
  }
  const storedKey = Buffer.from(keyHex, "hex");
  if (storedKey.length === 0 || storedKey.length > 256) return false;
  const derivedKey = crypto.scryptSync(password, salt, storedKey.length);
  return crypto.timingSafeEqual(derivedKey, storedKey);
}
