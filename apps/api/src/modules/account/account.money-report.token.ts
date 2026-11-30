// The signed link of the financial record (D34 extension): a stateless token `userId.exp.lang.sig`.
// The signature is an HMAC-SHA256 of the member id, the expiry and the language under a key derived
// from the server's own secret, so nothing is stored anywhere (Vercel keeps no memory between calls)
// and a token of one member cannot be turned into another's. Checks are constant-time and answer
// only yes or no: expired, tampered and foreign tokens are indistinguishable to the caller.
import { LANGS, type Lang } from '@njangi/shared';
import { hmacSha256Hex, safeEqual } from '../../lib/crypto';

/** The link works for five minutes, like the signed URL of a statement (spec 2.14). */
export const MONEY_REPORT_TOKEN_TTL_SECONDS = 300;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SIGNATURE = /^[0-9a-f]{64}$/;

export interface MoneyReportClaims {
  userId: string;
  lang: Lang;
}

/** A key for this one purpose, so the secret that signs it signs nothing else. */
function signingKey(secret: string): string {
  return hmacSha256Hex(secret, 'njangitrust:money-report');
}

function signature(secret: string, userId: string, exp: number, lang: Lang): string {
  return hmacSha256Hex(signingKey(secret), ['money-report', userId, exp, lang].join('\n'));
}

export function signMoneyReportToken(
  secret: string,
  claims: MoneyReportClaims,
  nowMs: number,
): { token: string; expiresAt: Date } {
  const exp = Math.floor(nowMs / 1000) + MONEY_REPORT_TOKEN_TTL_SECONDS;
  const sig = signature(secret, claims.userId, exp, claims.lang);
  return {
    token: [claims.userId, exp, claims.lang, sig].join('.'),
    expiresAt: new Date(exp * 1000),
  };
}

/** The claims of a valid, unexpired token, or null for anything else. */
export function verifyMoneyReportToken(
  secret: string,
  token: string,
  nowMs: number,
): MoneyReportClaims | null {
  if (token.length > 200) return null;
  const parts = token.split('.');
  if (parts.length !== 4) return null;
  const [userId, expText, lang, sig] = parts as [string, string, string, string];
  if (!UUID.test(userId) || !/^\d{1,12}$/.test(expText) || !SIGNATURE.test(sig)) return null;
  if (!(LANGS as readonly string[]).includes(lang)) return null;
  const exp = Number(expText);
  // The signature is checked before the expiry, in constant time, whatever the expiry says.
  const valid = safeEqual(signature(secret, userId, exp, lang as Lang), sig);
  if (!valid || exp * 1000 <= nowMs) return null;
  return { userId, lang: lang as Lang };
}
