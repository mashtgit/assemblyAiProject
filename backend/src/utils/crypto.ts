import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

// ponytail: AES-256-GCM with key = sha256(SESSION_SECRET), iv 12 bytes, authTag 16 bytes
// Encrypted format: iv:ciphertext:tag (all base64url)

function deriveKey(secret: string): Buffer {
  return createHash("sha256").update(secret).digest(); // 32 bytes
}

export function encrypt(plain: string, secret: string): string {
  const key = deriveKey(secret);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("base64url")}:${enc.toString("base64url")}:${tag.toString("base64url")}`;
}

export function decrypt(ciphertext: string, secret: string): string {
  const [ivB64, encB64, tagB64] = ciphertext.split(":");
  if (!ivB64 || !encB64 || !tagB64) throw new Error("invalid ciphertext");
  const key = deriveKey(secret);
  const iv = Buffer.from(ivB64, "base64url");
  const enc = Buffer.from(encB64, "base64url");
  const tag = Buffer.from(tagB64, "base64url");
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  const dec = Buffer.concat([decipher.update(enc), decipher.final()]);
  return dec.toString("utf8");
}

export function last4(value: string): string {
  if (!value) return "";
  const v = value.trim();
  if (v.length <= 4) return v;
  return v.slice(-4);
}
