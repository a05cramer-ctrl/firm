// GET /api/stats — public live stats, read from the fee wallet's on-chain history via Helius.
// Real data only: with no fee wallet / no key / no trades yet every number is 0 or null.
import { send, env, fail } from './lib/http.js';
import { enhancedPage } from './lib/helius.js';
import { aggregateStats } from '../lib/stats-core.js';

const MAX_PAGES = 30; // 3,000 txs per cold scan
let cache = { at: 0, body: null, txs: [], newest: null };

function empty(reason) {
  return {
    ok: true, configured: false, reason, trades_routed: 0, buys: 0, sells: 0, volume_sol: 0, avg_realized_slippage_pct: null,
    slippage_measured_trades: 0, retries: 0, trades_needing_retry: 0, fee_sol_from_trades: 0, fee_wallet_sol_received: 0,
    firm_bought: 0, firm_burned: 0, burn_txs: [], recent_trades: [], updated: new Date().toISOString(),
  };
}

export default async function handler(req, res) {
  try {
    const feeWallet = env('FEE_WALLET');
    if (!feeWallet) return send(res, 200, empty('FEE_WALLET is not set'), 60);
    if (!env('HELIUS_API_KEY')) return send(res, 200, empty('HELIUS_API_KEY is not set'), 60);
    if (cache.body && Date.now() - cache.at < 60_000) return send(res, 200, cache.body, 60);

    // Warm instance: fetch only pages newer than what we have. Cold: scan up to MAX_PAGES.
    const fresh = []; let before = null, partial = false;
    for (let p = 0; p < MAX_PAGES; p++) {
      const page = await enhancedPage(feeWallet, before);
      if (!Array.isArray(page) || !page.length) break;
      let hitKnown = false;
      for (const t of page) { if (t.signature === cache.newest) { hitKnown = true; break; } fresh.push(t); }
      if (hitKnown) break;
      before = page[page.length - 1].signature;
      if (page.length < 100) break;
      if (p === MAX_PAGES - 1) partial = true;
    }
    const txs = [...fresh, ...cache.txs];
    const s = aggregateStats(txs, { feeWallet, firmMint: env('FIRM_MINT') || undefined });
    const body = { ok: true, configured: true, fee_wallet: feeWallet, firm_mint: env('FIRM_MINT') || null, ...s, scanned_txs: txs.length, partial_history: partial || undefined, updated: new Date().toISOString() };
    cache = { at: Date.now(), body, txs, newest: txs[0]?.signature || cache.newest };
    send(res, 200, body, 60);
  } catch (e) { fail(res, e); }
}
