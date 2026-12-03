// Aggregate /api/stats from the fee wallet's on-chain history (Helius enhanced transactions).
// Everything comes from chain data: the FIRM memo each trade carries, the fee transfer, balance
// changes, and the fee wallet's own swap + burn transactions. Pure.
import bs58 from 'bs58';
import { MEMO_PROGRAM, TOKEN_PROGRAM, TOKEN_2022_PROGRAM, WSOL_MINT, JITO_TIP_ACCOUNTS } from './constants.js';
import { parseMemo } from './memo.js';

function memoText(ix) {
  if (ix.programId !== MEMO_PROGRAM || !ix.data) return null;
  try { return Buffer.from(bs58.decode(ix.data)).toString('utf8'); } catch { return null; }
}

function allIxs(tx) {
  const out = [];
  for (const ix of tx.instructions || []) { out.push(ix); for (const inner of ix.innerInstructions || []) out.push(inner); }
  return out;
}

function rawDelta(tx, owner, mintFilter) {
  let sum = 0, decimals = null;
  for (const a of tx.accountData || []) {
    for (const c of a.tokenBalanceChanges || []) {
      if (c.userAccount !== owner || !mintFilter(c.mint)) continue;
      sum += Number(c.rawTokenAmount?.tokenAmount || 0);
      decimals = c.rawTokenAmount?.decimals ?? decimals;
    }
  }
  return { raw: sum, decimals };
}

export function burnedRaw(tx, firmMint) {
  let total = 0;
  for (const ix of allIxs(tx)) {
    if (ix.programId !== TOKEN_PROGRAM && ix.programId !== TOKEN_2022_PROGRAM) continue;
    let d; try { d = Buffer.from(bs58.decode(ix.data || '')); } catch { continue; }
    if ((d[0] === 8 || d[0] === 15) && d.length >= 9 && (ix.accounts || [])[1] === firmMint) total += Number(d.readBigUInt64LE(1));
  }
  return total;
}

/**
 * @param {object[]} txs  Helius enhanced transactions involving the fee wallet (newest first, any order ok)
 * @param {{feeWallet:string, firmMint?:string}} o
 */
export function aggregateStats(txs, o) {
  const fw = o.feeWallet;
  const s = {
    trades_routed: 0, buys: 0, sells: 0, volume_sol: 0, avg_realized_slippage_pct: null, slippage_measured_trades: 0,
    retries: 0, trades_needing_retry: 0, fee_sol_from_trades: 0, fee_wallet_sol_received: 0,
    firm_bought: 0, firm_burned: 0, burn_txs: [], recent_trades: [],
  };
  let slipSum = 0, firmDecimals = 6;
  const seen = new Set();
  for (const tx of txs) {
    if (!tx?.signature || seen.has(tx.signature)) continue;
    seen.add(tx.signature);
    if (tx.transactionError) continue;
    const natives = tx.nativeTransfers || [];
    for (const n of natives) if (n.toUserAccount === fw && n.fromUserAccount !== fw) s.fee_wallet_sol_received += n.amount;

    if (tx.feePayer === fw) {
      // Owner-side: buys of $FIRM and burns.
      if (o.firmMint) {
        const got = rawDelta(tx, fw, (m) => m === o.firmMint);
        if (got.decimals != null) firmDecimals = got.decimals;
        if (got.raw > 0) s.firm_bought += got.raw;
        const b = burnedRaw(tx, o.firmMint);
        if (b > 0) { s.firm_burned += b; s.burn_txs.push({ sig: tx.signature, time: tx.timestamp, amount_raw: b }); }
      }
      continue;
    }
    const memo = allIxs(tx).map(memoText).map(parseMemo).find(Boolean);
    const fee = natives.filter((n) => n.fromUserAccount === tx.feePayer && n.toUserAccount === fw).reduce((a, n) => a + n.amount, 0);
    if (!memo || !(fee > 0)) continue;
    s.trades_routed++;
    s[memo.side === 'buy' ? 'buys' : 'sells']++;
    s.volume_sol += memo.valueLamports;
    s.fee_sol_from_trades += fee;
    if (memo.attempt > 1) { s.retries += memo.attempt - 1; s.trades_needing_retry++; }
    let filled = null;
    if (memo.side === 'buy') {
      const d = rawDelta(tx, tx.feePayer, (m) => m !== WSOL_MINT);
      if (d.raw > 0) filled = d.raw;
    } else {
      const me = (tx.accountData || []).find((a) => a.account === tx.feePayer);
      const tip = natives.filter((n) => n.fromUserAccount === tx.feePayer && JITO_TIP_ACCOUNTS.includes(n.toUserAccount)).reduce((a, n) => a + n.amount, 0);
      if (me) filled = me.nativeBalanceChange + (tx.fee || 0) + tip + fee;
    }
    let slip = null;
    if (filled != null && memo.quoteOut > 0) {
      slip = ((memo.quoteOut - filled) / memo.quoteOut) * 100;
      slipSum += slip; s.slippage_measured_trades++;
    }
    if (s.recent_trades.length < 20) s.recent_trades.push({ sig: tx.signature, time: tx.timestamp, side: memo.side, sol: memo.valueLamports / 1e9, attempts: memo.attempt, realized_slippage_pct: slip == null ? null : Math.round(slip * 100) / 100 });
  }
  s.avg_realized_slippage_pct = s.slippage_measured_trades ? Math.round((slipSum / s.slippage_measured_trades) * 1000) / 1000 : null;
  s.volume_sol /= 1e9; s.fee_sol_from_trades /= 1e9; s.fee_wallet_sol_received /= 1e9;
  s.firm_bought /= 10 ** firmDecimals; s.firm_burned /= 10 ** firmDecimals;
  s.burn_txs = s.burn_txs.map((b) => ({ sig: b.sig, time: b.time, amount: b.amount_raw / 10 ** firmDecimals }));
  return s;
}
