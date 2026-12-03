// Tiny helpers for Vercel Node functions (req/res are Node's, with Vercel's body parsing).
export function send(res, status, body, cacheSeconds = 0) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', cacheSeconds > 0 ? `public, s-maxage=${cacheSeconds}, stale-while-revalidate=${cacheSeconds}` : 'no-store');
  res.end(JSON.stringify(body));
}

export async function readJson(req, limit = 64 * 1024) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body || '{}');
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > limit) throw Object.assign(new Error('body too large'), { status: 413 }); chunks.push(c); }
  const s = Buffer.concat(chunks).toString('utf8');
  return s ? JSON.parse(s) : {};
}

export function query(req) {
  if (req.query && typeof req.query === 'object') return req.query;
  const u = new URL(req.url, 'http://x');
  return Object.fromEntries(u.searchParams.entries());
}

export function env(name) {
  const v = process.env[name];
  return v && String(v).trim() ? String(v).trim() : '';
}

export const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function fail(res, e) {
  const status = e.status || 500;
  send(res, status, { ok: false, code: e.code || 'ERROR', error: e.message || String(e), ...(e.extra || {}) });
}

export function httpError(status, code, message, extra) {
  return Object.assign(new Error(message), { status, code, extra });
}

export async function fetchJson(url, opts = {}, timeoutMs = 8000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetch(url, { ...opts, signal: ac.signal });
    const text = await r.text();
    let j = null; try { j = text ? JSON.parse(text) : null; } catch { /* not json */ }
    if (!r.ok) throw Object.assign(new Error(`${new URL(url).host} ${r.status}: ${text.slice(0, 200)}`), { httpStatus: r.status, body: j });
    return j;
  } finally { clearTimeout(t); }
}
