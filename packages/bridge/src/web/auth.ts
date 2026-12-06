import { timingSafeEqual } from "node:crypto";

export interface WebToken {
  name: string;
  token: string;
}

/** "gamertag:token,other:token2" -> list. The gamertag may contain spaces; the token is after the LAST colon. */
export function parseWebTokens(raw: string): WebToken[] {
  const out: WebToken[] = [];
  for (const part of raw.split(",")) {
    const entry = part.trim();
    if (!entry) continue;
    const i = entry.lastIndexOf(":");
    const name = i > 0 ? entry.slice(0, i).trim() : "";
    const token = i > 0 ? entry.slice(i + 1).trim() : "";
    if (!name || token.length < 16) throw new Error(`WEB_TOKENS entry "${name || entry.slice(0, 12)}": need "gamertag:token" with a token of 16+ chars`);
    out.push({ name, token });
  }
  return out;
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** Constant-time check against every configured token (no early exit on the first match). */
export function authenticate(tokens: WebToken[], presented: string | undefined): { name: string } | null {
  if (!presented) return null;
  let found: WebToken | null = null;
  for (const t of tokens) if (safeEqual(t.token, presented)) found = t;
  return found ? { name: found.name } : null;
}

export function bearer(header: string | string[] | undefined): string | undefined {
  const h = Array.isArray(header) ? header[0] : header;
  return h?.startsWith("Bearer ") ? h.slice(7) : undefined;
}
