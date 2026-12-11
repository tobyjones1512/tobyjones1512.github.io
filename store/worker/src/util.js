export class HttpError extends Error {
  constructor(status, message, extra = {}) { super(message); this.status = status; this.extra = extra; }
}

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

export async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function randomToken(bytes = 32) {
  const a = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // 31 chars, no 0/O/1/I/L
export function newDownloadCode() {
  let out = '';
  while (out.length < 12) {
    const b = crypto.getRandomValues(new Uint8Array(1))[0];
    if (b < 248) out += ALPHABET[b % 31]; // 248 = 31 * 8, so no modulo bias
  }
  return `${out.slice(0, 4)}-${out.slice(4, 8)}-${out.slice(8)}`;
}

export function normaliseDownloadCode(s) {
  const c = String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return c.length === 12 && [...c].every((ch) => ALPHABET.includes(ch))
    ? `${c.slice(0, 4)}-${c.slice(4, 8)}-${c.slice(8)}` : null;
}

export function sixDigitCode() {
  const limit = Math.floor(0x100000000 / 1e6) * 1e6;
  for (;;) {
    const n = crypto.getRandomValues(new Uint32Array(1))[0];
    if (n < limit) return String(n % 1e6).padStart(6, '0');
  }
}

export function addYear(ms) {
  const d = new Date(ms);
  d.setUTCFullYear(d.getUTCFullYear() + 1);
  return d.getTime();
}

export function addInterval(ms, unit, count) {
  const d = new Date(ms);
  const n = Number(count) || 1;
  if (unit === 'DAY') d.setUTCDate(d.getUTCDate() + n);
  else if (unit === 'WEEK') d.setUTCDate(d.getUTCDate() + 7 * n);
  else if (unit === 'MONTH') d.setUTCMonth(d.getUTCMonth() + n);
  else d.setUTCFullYear(d.getUTCFullYear() + n);
  return d.getTime();
}

const TITLES = new Set(['mr', 'mrs', 'ms', 'miss', 'mx', 'dr', 'prof', 'sir', 'lady', 'lord', 'master', 'mstr']);

export function nameTokens(name) {
  return String(name || '')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/['’`-]/g, '').replace(/[^a-z\s]/g, ' ')
    .split(/\s+/).filter((t) => t && !TITLES.has(t));
}

// Names match when the shorter name (at least two words) is contained in the longer one,
// ignoring order, case, accents, titles and middle names. A single letter counts as an
// initial for any word starting with it ("J Smith" matches "John Smith").
export function namesMatch(a, b) {
  let ta = nameTokens(a), tb = nameTokens(b);
  if (ta.length > tb.length) [ta, tb] = [tb, ta];
  if (ta.length < 2) return false;
  const pool = [...tb];
  for (const t of ta) {
    let i = pool.findIndex((p) => p === t);
    if (i < 0) i = pool.findIndex((p) => (t.length === 1 && p[0] === t) || (p.length === 1 && t[0] === p));
    if (i < 0) return false;
    pool.splice(i, 1);
  }
  return true;
}

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
