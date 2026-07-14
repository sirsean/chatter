#!/usr/bin/env node
/**
 * Hash a password for manual admin inserts / verification.
 * Usage: node scripts/bootstrap-admin.mjs "your-password"
 */
import { webcrypto } from "node:crypto";

const password = process.argv[2];
if (!password || password.length < 8) {
  console.error("Usage: node scripts/bootstrap-admin.mjs <password>");
  process.exit(1);
}

const iterations = 100_000;
const salt = webcrypto.getRandomValues(new Uint8Array(16));
const keyMaterial = await webcrypto.subtle.importKey(
  "raw",
  new TextEncoder().encode(password),
  "PBKDF2",
  false,
  ["deriveBits"],
);
const bits = await webcrypto.subtle.deriveBits(
  { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
  keyMaterial,
  256,
);

function b64(bytes) {
  return Buffer.from(bytes).toString("base64");
}

const hash = `pbkdf2$${iterations}$${b64(salt)}$${b64(new Uint8Array(bits))}`;
console.log("Password hash:");
console.log(hash);
console.log("\nExample (local):");
console.log(
  `npx wrangler d1 execute chatter --local --command "INSERT INTO users (id, username, password_hash, display_name, role, status, created_at) VALUES ('${crypto.randomUUID()}', 'admin', '${hash}', 'Admin', 'admin', 'approved', datetime('now'));"`,
);
