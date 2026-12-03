// Fee + slippage math. Integers in lamports / bps. Pure, no I/O.
import {
  FEE_BPS, HOLDER_FEE_BPS, HOLDER_MIN_FIRM, DEFAULT_SLIPPAGE_BPS, MIN_SLIPPAGE_BPS, MAX_SLIPPAGE_BPS,
  LAMPORTS_PER_SOL,
} from './constants.js';

/** Fee rate for a wallet given its $FIRM UI balance (null/undefined = unknown → full rate). */
export function feeBpsFor(firmUiBalance) {
  return Number(firmUiBalance) >= HOLDER_MIN_FIRM ? HOLDER_FEE_BPS : FEE_BPS;
}

/** floor(valueLamports * bps / 10000), exact for any safe-integer lamport value. */
export function feeLamports(valueLamports, bps) {
  if (!Number.isSafeInteger(valueLamports) || valueLamports < 0) throw new Error('trade value must be a non-negative integer of lamports');
  if (!Number.isInteger(bps) || bps < 0 || bps > 10000) throw new Error('bad fee bps');
  // Split to keep the product inside 2^53 for any realistic value.
  const whole = Math.floor(valueLamports / 10000) * bps;
  const rest = Math.floor(((valueLamports % 10000) * bps) / 10000);
  return whole + rest;
}

/** Clamp a requested slippage to the allowed range. Never above MAX_SLIPPAGE_BPS. */
export function clampSlippageBps(bps) {
  const n = Math.round(Number(bps));
  if (!Number.isFinite(n)) return DEFAULT_SLIPPAGE_BPS;
  return Math.min(MAX_SLIPPAGE_BPS, Math.max(MIN_SLIPPAGE_BPS, n));
}

export const solToLamports = (sol) => Math.round(Number(sol) * LAMPORTS_PER_SOL);
export const lamportsToSol = (l) => Number(l) / LAMPORTS_PER_SOL;

/**
 * What a slippage setting puts at risk on a quote. With slippage s the swap accepts any fill
 * down to quote*(1-s), so the worst fill it would accept is worth s*value less than the quote.
 * This is a maximum-loss bound, not a claim about what a bot would take.
 */
export function maxLossBound(valueLamports, bps) {
  return feeLamports(valueLamports, bps);
}

/** Realized slippage in bps: positive = worse than quoted. For buys compare tokens out; for sells SOL out. */
export function realizedSlippageBps(quotedOut, filledOut) {
  const q = Number(quotedOut), f = Number(filledOut);
  if (!(q > 0) || !(f >= 0)) return null;
  return Math.round(((q - f) / q) * 10000 * 100) / 100;
}

/** Percent move between two quotes of the same trade, in % (positive = worse for the user). */
export function priceMovePct(prevOut, nextOut) {
  const a = Number(prevOut), b = Number(nextOut);
  if (!(a > 0) || !(b >= 0)) return null;
  return Math.round(((a - b) / a) * 1000) / 10;
}
