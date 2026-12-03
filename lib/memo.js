// FIRM memo: what a trade declared before it was signed (read back by /api/stats). Pure, no deps.
import { MEMO_TAG } from './constants.js';

export function encodeMemo({ side, valueLamports, quoteOut, attempt, bps, feeBps }) {
  return `${MEMO_TAG} ${side === 'buy' ? 'b' : 's'} v=${valueLamports} q=${quoteOut} a=${attempt} s=${bps} f=${feeBps}`;
}

export function parseMemo(text) {
  if (typeof text !== 'string') return null;
  const i = text.indexOf(MEMO_TAG + ' ');
  if (i < 0) return null;
  const parts = text.slice(i).trim().split(/\s+/);
  const side = parts[1] === 'b' ? 'buy' : parts[1] === 's' ? 'sell' : null;
  if (!side) return null;
  const kv = {};
  for (const p of parts.slice(2)) { const [k, v] = p.split('='); if (k && v != null && /^\d+$/.test(v)) kv[k] = Number(v); }
  if (!(kv.v >= 0) || !(kv.q >= 0)) return null;
  return { side, valueLamports: kv.v, quoteOut: kv.q, attempt: kv.a || 1, bps: kv.s ?? null, feeBps: kv.f ?? null };
}

