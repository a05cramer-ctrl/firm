// pump.fun / PumpSwap account math, memo format and error classification. Pure.
import { PublicKey } from '@solana/web3.js';
import { PUMP_PROGRAM, PUMP_AMM_PROGRAM, WSOL_MINT } from './constants.js';
export { encodeMemo, parseMemo } from './memo.js';

export function bondingCurvePda(mint) {
  return PublicKey.findProgramAddressSync([Buffer.from('bonding-curve'), new PublicKey(mint).toBuffer()], new PublicKey(PUMP_PROGRAM))[0];
}

/** Canonical PumpSwap pool of a graduated pump.fun coin. */
export function canonicalPumpPoolPda(mint) {
  const m = new PublicKey(mint);
  const [authority] = PublicKey.findProgramAddressSync([Buffer.from('pool-authority'), m.toBuffer()], new PublicKey(PUMP_PROGRAM));
  const idx = Buffer.alloc(2); // index 0, u16 LE
  return PublicKey.findProgramAddressSync(
    [Buffer.from('pool'), idx, authority.toBuffer(), m.toBuffer(), new PublicKey(WSOL_MINT).toBuffer()],
    new PublicKey(PUMP_AMM_PROGRAM),
  )[0];
}

const u64n = (b, o) => Number(b.readBigUInt64LE(o));

/** Parse the bonding-curve account (base64 data or Buffer). */
export function parseBondingCurve(data) {
  const b = Buffer.isBuffer(data) ? data : Buffer.from(data, 'base64');
  if (b.length < 49) throw new Error('bonding curve account too short');
  return {
    virtualTokenReserves: u64n(b, 8),
    virtualSolReserves: u64n(b, 16),
    realTokenReserves: u64n(b, 24),
    realSolReserves: u64n(b, 32),
    tokenTotalSupply: u64n(b, 40),
    complete: b[48] === 1,
  };
}

/** SOL per whole token from curve reserves (token decimals 6 on pump.fun). */
export function curvePriceSol(c, decimals = 6) {
  if (!(c.virtualTokenReserves > 0)) return null;
  return (c.virtualSolReserves / 1e9) / (c.virtualTokenReserves / 10 ** decimals);
}

/** PumpSwap pool: vault addresses (base, quote). */
export function parsePumpPool(data) {
  const b = Buffer.isBuffer(data) ? data : Buffer.from(data, 'base64');
  if (b.length < 203) throw new Error('pool account too short');
  return {
    baseMint: new PublicKey(b.subarray(43, 75)).toBase58(),
    quoteMint: new PublicKey(b.subarray(75, 107)).toBase58(),
    poolBaseTokenAccount: new PublicKey(b.subarray(139, 171)).toBase58(),
    poolQuoteTokenAccount: new PublicKey(b.subarray(171, 203)).toBase58(),
  };
}

/** Raw amount of an SPL token account (base64 data). */
export function tokenAccountAmount(data) {
  const b = Buffer.isBuffer(data) ? data : Buffer.from(data, 'base64');
  return u64n(b, 64);
}

export function mintDecimals(data) {
  const b = Buffer.isBuffer(data) ? data : Buffer.from(data, 'base64');
  return b[44];
}

// ---- errors ----
const SLIP_LOG = /(TooMuchSolRequired|TooLittleSolReceived|ExceededSlippage|SlippageToleranceExceeded|slippage)/i;
const SLIP_CODES = {
  [PUMP_PROGRAM]: [6002, 6003],
  [PUMP_AMM_PROGRAM]: [6004, 6040],
  JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4: [6001],
};

/**
 * @param {any} err   tx `err` (from simulateTransaction / getSignatureStatuses / getTransaction)
 * @param {string[]} [logs]
 * @param {string[]} [programByIx] program id per top-level instruction index
 * @returns {'SLIPPAGE'|'OTHER'|null}
 */
export function classifyTxError(err, logs = [], programByIx = []) {
  if (!err) return null;
  if ((logs || []).some((l) => SLIP_LOG.test(l))) return 'SLIPPAGE';
  const ie = err.InstructionError;
  if (Array.isArray(ie) && ie[1] && typeof ie[1] === 'object' && 'Custom' in ie[1]) {
    const pid = programByIx[ie[0]];
    if (pid && (SLIP_CODES[pid] || []).includes(ie[1].Custom)) return 'SLIPPAGE';
  }
  return 'OTHER';
}
