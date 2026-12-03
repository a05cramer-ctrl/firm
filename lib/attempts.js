// Retry loop. Slippage is fixed for the whole trade: a failed fill is re-quoted at the
// current price with the SAME tolerance — never widened. Max 3 attempts. Every attempt is a
// new transaction (new price, new blockhash), so every attempt needs a fresh wallet signature.
import { MAX_ATTEMPTS, MAX_SLIPPAGE_BPS } from './constants.js';
import { priceMovePct } from './fee.js';

export class TradeError extends Error {
  constructor(code, msg, extra = {}) { super(msg); this.code = code; Object.assign(this, extra); }
}

/** Errors we retry: the price moved past the tolerance (sim or on chain), or the tx did not land. */
export const isRetryable = (e) => e && (e.code === 'SLIPPAGE' || e.code === 'NOT_LANDED');

export function attemptLabel(n, max, movePct, phase) {
  const parts = [`Attempt ${n}/${max}`];
  if (movePct != null) parts.push(`price moved ${Math.abs(movePct).toFixed(1)}%`);
  if (phase) parts.push(phase);
  return parts.join(' · ');
}

/**
 * @param {object} p
 * @param {number} p.bps                 slippage tolerance (fixed for every attempt)
 * @param {(attempt:number, bps:number) => Promise<{quoteOut:number}>} p.build   throws TradeError SLIPPAGE if sim says it would fail
 * @param {(built) => Promise<any>} p.sign
 * @param {(signed, built) => Promise<string>} p.send   returns signature
 * @param {(sig, built) => Promise<{ok:boolean, error?:TradeError, fill?:object}>} p.confirm
 * @param {(ev) => void} [p.onEvent]
 */
export async function runTrade(p) {
  const max = Math.min(p.maxAttempts || MAX_ATTEMPTS, MAX_ATTEMPTS);
  const bps = p.bps;
  if (!Number.isInteger(bps) || bps <= 0 || bps > MAX_SLIPPAGE_BPS) throw new TradeError('BAD_SLIPPAGE', `slippage must be 1..${MAX_SLIPPAGE_BPS} bps`);
  const emit = (ev) => p.onEvent?.(ev);
  const history = [];
  let firstQuote = null, prevQuote = null, lastErr = null;

  for (let n = 1; n <= max; n++) {
    let move = null;
    emit({ attempt: n, max, phase: n === 1 ? 'quoting' : 're-quoting', label: attemptLabel(n, max, null, n === 1 ? 'quoting' : 're-quoting') });
    let built;
    try {
      built = await p.build(n, bps); // same bps every time
    } catch (e) {
      if (!isRetryable(e)) throw e;
      lastErr = e; history.push({ attempt: n, bps, stage: 'simulate', error: e.code, detail: e.message });
      emit({ attempt: n, max, phase: 'sim-failed', label: attemptLabel(n, max, e.movePct ?? null, n < max ? 'would miss slippage, re-quoting' : 'would miss slippage'), error: e.message });
      continue;
    }
    if (firstQuote == null) firstQuote = built.quoteOut;
    if (prevQuote != null) move = priceMovePct(prevQuote, built.quoteOut);
    prevQuote = built.quoteOut;
    emit({ attempt: n, max, phase: 'sign', movePct: move, label: attemptLabel(n, max, move, 'waiting for your signature') });
    const signed = await p.sign(built);
    const sig = await p.send(signed, built);
    emit({ attempt: n, max, phase: 'sent', sig, movePct: move, label: attemptLabel(n, max, move, 'sent via Jito') });
    const r = await p.confirm(sig, built);
    history.push({ attempt: n, bps, sig, quoteOut: built.quoteOut, ok: r.ok, error: r.error?.code });
    if (r.ok) {
      emit({ attempt: n, max, phase: 'filled', sig, label: attemptLabel(n, max, move, 'filled') });
      return { ok: true, attempts: n, sig, built, fill: r.fill, history, firstQuote };
    }
    lastErr = r.error || new TradeError('FAILED', 'transaction failed');
    if (!isRetryable(lastErr)) { lastErr.history = history; throw lastErr; }
    emit({ attempt: n, max, phase: 'missed', sig, label: attemptLabel(n, max, move, n < max ? `${lastErr.code === 'NOT_LANDED' ? 'did not land' : 'missed slippage'}, re-quoting` : 'missed') });
  }
  throw new TradeError('GAVE_UP', `no fill within ${(bps / 100).toFixed(2)}% after ${max} attempts — slippage was not widened`, { history, cause: lastErr });
}
