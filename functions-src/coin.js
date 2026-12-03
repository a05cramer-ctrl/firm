// GET /api/coin?mint=<CA>     → name, image, price, venue (bonding curve / PumpSwap / other)
// GET /api/coin?owner=<wallet> → the wallet's token holdings (for sells) + SOL balance + FIRM holder status
import { send, query, env, fail, httpError, BASE58 } from './lib/http.js';
import { getAsset, getAssetBatch, holdings, tokenUiBalance, rpc } from './lib/chain.js';
import { detectVenue, jupPriceSol } from './lib/routers.js';
import { feeBpsFor } from '../lib/fee.js';
import { HOLDER_MIN_FIRM } from '../lib/constants.js';

export default async function handler(req, res) {
  try {
    const q = query(req);
    if (q.mint) {
      const mint = String(q.mint).trim();
      if (!BASE58.test(mint)) throw httpError(400, 'BAD_INPUT', 'that is not a Solana address');
      const [venue, asset] = await Promise.all([detectVenue(mint), getAsset(mint).catch(() => null)]);
      let solUsd = null;
      try { const p = await jupPriceSol('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'); solUsd = p > 0 ? 1 / p : null; } catch { /* optional */ }
      return send(res, 200, {
        ok: true, mint, name: asset?.name || '', symbol: asset?.symbol || '', image: asset?.image || '',
        decimals: venue.decimals, tokenProgram: venue.tokenProgram,
        venue: venue.venue, venueLabel: venue.venueLabel, curveProgressPct: venue.curveProgressPct ?? null,
        priceSol: venue.priceSol ?? null, priceUsd: venue.priceSol && solUsd ? venue.priceSol * solUsd : (asset?.usd ?? null),
      }, 5);
    }
    if (q.owner) {
      const owner = String(q.owner).trim();
      if (!BASE58.test(owner)) throw httpError(400, 'BAD_INPUT', 'bad wallet address');
      const [list, bal] = await Promise.all([holdings(owner), rpc('getBalance', [owner, { commitment: 'confirmed' }])]);
      const meta = await getAssetBatch(list.map((h) => h.mint)).catch(() => []);
      const byMint = Object.fromEntries(meta.filter(Boolean).map((m) => [m.mint, m]));
      const firmMint = env('FIRM_MINT');
      let firm = null;
      if (firmMint) { const f = await tokenUiBalance(owner, firmMint); firm = { balance: f.ui, holder: f.ui >= HOLDER_MIN_FIRM, feeBps: feeBpsFor(f.ui) }; }
      return send(res, 200, {
        ok: true, owner, sol: bal.value / 1e9, firm, holderMin: HOLDER_MIN_FIRM,
        holdings: list.map((h) => ({ ...h, name: byMint[h.mint]?.name || '', symbol: byMint[h.mint]?.symbol || '', image: byMint[h.mint]?.image || '' })),
      });
    }
    if ('config' in q) {
      return send(res, 200, { ok: true, trading: !!env('FEE_WALLET'), feeWallet: env('FEE_WALLET') || null, firmMint: env('FIRM_MINT') || null, helius: !!env('HELIUS_API_KEY') }, 30);
    }
    throw httpError(400, 'BAD_INPUT', 'pass ?mint=, ?owner= or ?config');
  } catch (e) { fail(res, e); }
}
