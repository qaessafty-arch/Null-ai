import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import path from "node:path";
import { NullError } from "@null/shared";
import type { SqliteStore } from "@null/memory/sqlite";

/** Read a secret file, or create it with 0600 permissions. */
export function ensureSecretFile(file: string, bytes = 32): string {
  if (existsSync(file)) return readFileSync(file, "utf8").trim();
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const value = randomBytes(bytes).toString("base64url");
  writeFileSync(file, value, { mode: 0o600, flag: "wx" });
  try {
    chmodSync(file, 0o600);
  } catch {
    /* Windows: ACLs inherit from the user profile directory */
  }
  return value;
}

/**
 * Credential vault: AES-256-GCM, key derived from a master key that lives
 * outside the database (env var or a 0600 key file). The database alone is
 * useless to an attacker. On desktop the master key comes from the OS keychain.
 */
export class Vault {
  private key: Buffer;

  constructor(
    private store: SqliteStore,
    masterKey: string,
  ) {
    this.key = createHash("sha256").update(`null-vault-v1:${masterKey}`).digest();
  }

  set(name: string, plaintext: string) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    cipher.setAAD(Buffer.from(name));
    const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    this.store.setSecret(name, ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), ct.toString("base64")].join("."));
  }

  get(name: string): string | undefined {
    const raw = this.store.getSecret(name);
    if (!raw) return undefined;
    const [v, iv, tag, ct] = raw.split(".");
    if (v !== "v1" || !iv || !tag || !ct) throw new NullError("vault_corrupt", "Stored credential has an unknown format.", 500);
    try {
      const d = createDecipheriv("aes-256-gcm", this.key, Buffer.from(iv, "base64"));
      d.setAAD(Buffer.from(name));
      d.setAuthTag(Buffer.from(tag, "base64"));
      return Buffer.concat([d.update(Buffer.from(ct, "base64")), d.final()]).toString("utf8");
    } catch {
      throw new NullError("vault_locked", "Stored credential cannot be decrypted with the current master key.", 500);
    }
  }

  has(name: string): boolean {
    return this.store.getSecret(name) !== undefined;
  }

  delete(name: string) {
    this.store.deleteSecret(name);
  }
}

export function safeEqual(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}
