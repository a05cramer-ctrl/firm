// Checks run on the exact unsigned tx before anyone signs it (browser) and on the
// signed tx before it is relayed (server). Pure, no network.
import { PublicKey } from '@solana/web3.js';
import {
  SYSTEM_PROGRAM, TOKEN_PROGRAM, TOKEN_2022_PROGRAM, ATA_PROGRAM, COMPUTE_BUDGET_PROGRAM, MEMO_PROGRAM,
  PUMP_PROGRAM, PUMP_AMM_PROGRAM, JUPITER_V6_PROGRAM, JITO_TIP_ACCOUNTS, MAX_TIP_LAMPORTS, DONT_FRONT_PREFIX,
  MAX_SLIPPAGE_BPS,
} from './constants.js';

export const ALLOWED_PROGRAMS = {
  [COMPUTE_BUDGET_PROGRAM]: 'Compute budget',
  [SYSTEM_PROGRAM]: 'System',
  [ATA_PROGRAM]: 'Associated token',
  [TOKEN_PROGRAM]: 'SPL Token',
  [TOKEN_2022_PROGRAM]: 'Token-2022',
  [PUMP_PROGRAM]: 'pump.fun',
  [PUMP_AMM_PROGRAM]: 'PumpSwap',
  [JUPITER_V6_PROGRAM]: 'Jupiter',
  [MEMO_PROGRAM]: 'Memo',
};

// Anchor discriminators (sha256("global:<name>")[0..8]).
const D = {
  buy: '66063d1201daebea',
  sell: '33e685a4017f83ad',
  buyExactSolIn: '38fc74089edfcd5f',
  route: 'e517cb977ae3ad2a',
  sharedRoute: 'c1209b3341d69c81',
};

// Room left for protocol fees that a builder may fold into max-cost / min-out on top of
// the user's slippage (pump.fun + creator fees are charged on top of the curve price).
export const FEE_HEADROOM_BPS = 150;

const u64 = (buf, off) => Number(buf.readBigUInt64LE(off)); // amounts < 2^53 in practice; guarded below

/**
 * Check the on-chain tolerance encoded in the swap ix is no wider than `bps` (+ fee headroom).
 * @returns {{ok:boolean, checked:boolean, detail:string}}
 */
export function checkSwapSlippage(ix, { side, bps, solInLamports, simOut }) {
  const pid = ix.programId.toBase58();
  const data = Buffer.from(ix.data);
  const disc = data.subarray(0, 8).toString('hex');
  const lim = (bps + FEE_HEADROOM_BPS) / 10000;
  if (bps > MAX_SLIPPAGE_BPS) return { ok: false, checked: true, detail: `slippage ${bps} bps above the ${MAX_SLIPPAGE_BPS} bps cap` };
  if ((pid === PUMP_PROGRAM || pid === PUMP_AMM_PROGRAM) && data.length >= 24) {
    const a = u64(data, 8), b = u64(data, 16);
    if (disc === D.buy && side === 'buy') {
      // pump: buy(amount tokens, max_sol_cost) / PumpSwap: buy(base_amount_out, max_quote_amount_in)
      if (!(solInLamports > 0)) return { ok: false, checked: false, detail: 'no SOL input to check against' };
      const ratio = b / solInLamports;
      return ratio <= 1 + lim ? { ok: true, checked: true, detail: `max cost ${(ratio * 100 - 100).toFixed(2)}% over input` }
        : { ok: false, checked: true, detail: `swap allows paying ${(ratio * 100 - 100).toFixed(2)}% over the input (limit ${(lim * 100).toFixed(2)}%)` };
    }
    if (disc === D.buyExactSolIn && side === 'buy') {
      if (a > solInLamports * (1 + lim)) return { ok: false, checked: true, detail: 'spend above input' };
      if (simOut > 0 && b < simOut * (1 - lim)) return { ok: false, checked: true, detail: `min tokens ${b} below ${(1 - lim) * 100}% of quote` };
      return { ok: true, checked: simOut > 0, detail: 'buy_exact_sol_in' };
    }
    if (disc === D.sell && side === 'sell') {
      // sell(amount, min_sol_output) / PumpSwap sell(base_amount_in, min_quote_amount_out)
      if (!(simOut > 0)) return { ok: true, checked: false, detail: 'no simulated SOL out to compare' };
      return b >= simOut * (1 - lim) ? { ok: true, checked: true, detail: 'min out within tolerance' }
        : { ok: false, checked: true, detail: `min SOL out ${b} is below ${((1 - lim) * 100).toFixed(2)}% of the quote ${simOut}` };
    }
    return { ok: false, checked: true, detail: `unexpected ${pid === PUMP_PROGRAM ? 'pump.fun' : 'PumpSwap'} instruction ${disc} for a ${side}` };
  }
  if (pid === JUPITER_V6_PROGRAM && (disc === D.route || disc === D.sharedRoute) && data.length >= 27) {
    // ... in_amount u64, quoted_out_amount u64, slippage_bps u16, platform_fee_bps u8
    const s = data.readUInt16LE(data.length - 3);
    return s <= bps ? { ok: true, checked: true, detail: `Jupiter slippage ${s} bps` } : { ok: false, checked: true, detail: `Jupiter route allows ${s} bps (asked ${bps})` };
  }
  // Other Jupiter layouts (v2 instructions): slippage is enforced via the API request and the
  // simulated min-out; the byte layout is not decoded here.
  return { ok: true, checked: false, detail: 'layout not decoded' };
}

/**
 * Inspect a decompiled FIRM tx.
 * @param {{payerKey: PublicKey, instructions: TransactionInstruction[]}} msg
 * @param {object} o {owner, feeWallet, feeLamports, side, tradeLamports, bps, simOut, requireFee}
 */
export function inspectFirmTx(msg, o) {
  const problems = [], notes = [];
  const owner = new PublicKey(o.owner).toBase58();
  if (msg.payerKey.toBase58() !== owner) problems.push('fee payer is not your wallet');
  let feeTransfers = 0, feeSeen = 0, tips = 0, tipLamports = 0, otherSolOut = 0, marker = null, swapIdx = -1, slip = null;
  msg.instructions.forEach((ix, i) => {
    const pid = ix.programId.toBase58();
    if (!ALLOWED_PROGRAMS[pid]) { problems.push(`unknown program ${pid}`); return; }
    const mk = ix.keys.find((k) => k.pubkey.toBase58().startsWith(DONT_FRONT_PREFIX));
    if (mk) {
      if (mk.isSigner || mk.isWritable) problems.push('jitodontfront account must be read-only and non-signer');
      if (marker == null) marker = { index: i, program: ALLOWED_PROGRAMS[pid] };
    }
    const data = Buffer.from(ix.data);
    if (pid === PUMP_PROGRAM || pid === PUMP_AMM_PROGRAM || pid === JUPITER_V6_PROGRAM) {
      if (swapIdx < 0) { swapIdx = i; slip = checkSwapSlippage(ix, { ...o, solInLamports: o.solInLamports ?? o.tradeLamports }); if (!slip.ok) problems.push(slip.detail); }
    } else if (pid === SYSTEM_PROGRAM) {
      const kind = data.length >= 4 ? data.readUInt32LE(0) : -1;
      if (kind === 2) {
        const from = ix.keys[0]?.pubkey.toBase58(), to = ix.keys[1]?.pubkey.toBase58();
        const lamports = u64(data, 4);
        if (from !== owner) return;
        if (o.feeWallet && to === o.feeWallet) { feeTransfers++; feeSeen += lamports; }
        else if (JITO_TIP_ACCOUNTS.includes(to)) { tips++; tipLamports += lamports; }
        else otherSolOut += lamports;
      } else if (kind === 0 || kind === 3) otherSolOut += u64(data, 4); // create account (WSOL wrap)
      else problems.push(`system instruction #${kind} not allowed`);
    } else if (pid === TOKEN_PROGRAM || pid === TOKEN_2022_PROGRAM) {
      const k = data[0];
      if (k === 9) { if (ix.keys[1]?.pubkey.toBase58() !== owner) problems.push('token account close sends rent to someone else'); }
      else if (![1, 16, 17, 18].includes(k)) problems.push(`token instruction #${k} not allowed at top level`);
    } else if (pid === ATA_PROGRAM) {
      if (ix.keys[0]?.pubkey.toBase58() !== owner) problems.push('token account payer is not your wallet');
    }
  });
  if (!marker) problems.push('jitodontfront account missing');
  if (swapIdx < 0) problems.push('no swap instruction');
  if (tips !== 1) problems.push(`expected exactly one Jito tip, found ${tips}`);
  if (tipLamports > MAX_TIP_LAMPORTS) problems.push(`tip ${tipLamports} lamports is above the cap`);
  if (o.requireFee !== false) {
    if (feeTransfers !== 1) problems.push(`expected exactly one FIRM fee transfer, found ${feeTransfers}`);
    else if (o.feeLamports != null && feeSeen !== o.feeLamports) problems.push(`fee is ${feeSeen} lamports, expected ${o.feeLamports}`);
  }
  // SOL leaving at top level besides tip+fee: only a WSOL wrap of the trade itself (+ rent).
  const limit = (o.side === 'buy' ? (o.tradeLamports || 0) * 1.05 : 0) + 10_000_000;
  if (otherSolOut > limit) problems.push(`moves ${(otherSolOut / 1e9).toFixed(4)} SOL out besides tip and fee`);
  if (slip && !slip.checked) notes.push(`slippage bytes not decoded (${slip.detail}); enforced by the router request + simulation`);
  return { ok: problems.length === 0, problems, notes, marker, swapIndex: swapIdx, feeLamports: feeSeen, tipLamports };
}
