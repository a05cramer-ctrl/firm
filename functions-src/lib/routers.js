// Venue detection + route builders (PumpPortal trade-local for pump / pump-amm, Jupiter otherwise).
import { PublicKey, VersionedTransaction, AddressLookupTableAccount } from '@solana/web3.js';
import { env, fetchJson, httpError } from './http.js';
import { getAccounts, getLookupTables, rpc } from './chain.js';
import { decompile, ixFromJson } from '../../lib/compose.js';
import {
  bondingCurvePda, canonicalPumpPoolPda, parseBondingCurve, curvePriceSol, parsePumpPool, tokenAccountAmount, mintDecimals,
} from '../../lib/route.js';
import {
  WSOL_MINT, JITO_TIP_ACCOUNTS, JITO_TIP_FLOOR, DEFAULT_TIP_LAMPORTS, MIN_TIP_LAMPORTS, MAX_TIP_LAMPORTS, TOKEN_PROGRAM, TOKEN_2022_PROGRAM,
} from '../../lib/constants.js';

/** Where does this mint trade? 'pump' (bonding curve) | 'pump-amm' (graduated, PumpSwap) | 'jupiter' */
export async function detectVenue(mint) {
  const curve = bondingCurvePda(mint).toBase58();
  const pool = canonicalPumpPoolPda(mint).toBase58();
  const [mintAcc, curveAcc, poolAcc] = await getAccounts([mint, curve, pool]);
  if (!mintAcc) throw httpError(404, 'NO_MINT', 'no token at that address');
  if (mintAcc.owner !== TOKEN_PROGRAM && mintAcc.owner !== TOKEN_2022_PROGRAM) throw httpError(400, 'NOT_TOKEN', 'that address is not a token mint');
  const decimals = mintDecimals(mintAcc.data);
  const base = { mint, decimals, tokenProgram: mintAcc.owner };
  if (curveAcc) {
    const c = parseBondingCurve(curveAcc.data);
    if (!c.complete) {
      const INITIAL_REAL_TOKENS = 793_100_000_000_000; // pump.fun curve start (raw, 6 dp)
      const progress = c.realTokenReserves > 0 ? Math.max(0, Math.min(100, 100 - (c.realTokenReserves / INITIAL_REAL_TOKENS) * 100)) : null;
      return { ...base, venue: 'pump', venueLabel: 'pump.fun bonding curve', priceSol: curvePriceSol(c, decimals), curveProgressPct: progress == null ? null : Math.round(progress * 10) / 10 };
    }
  }
  if (poolAcc) {
    const p = parsePumpPool(poolAcc.data);
    const [b, q] = await getAccounts([p.poolBaseTokenAccount, p.poolQuoteTokenAccount]);
    let priceSol = null;
    if (b && q) { const br = tokenAccountAmount(b.data), qr = tokenAccountAmount(q.data); if (br > 0) priceSol = (qr / 1e9) / (br / 10 ** decimals); }
    return { ...base, venue: 'pump-amm', venueLabel: 'graduated · PumpSwap', pool, priceSol };
  }
  return { ...base, venue: 'jupiter', venueLabel: curveAcc ? 'graduated · other pool (via Jupiter)' : 'other DEX (via Jupiter)', priceSol: await jupPriceSol(mint) };
}

// ---- Jupiter ----
function jupBase() {
  const key = env('JUP_API_KEY');
  return key ? { base: 'https://api.jup.ag', headers: { 'x-api-key': key } } : { base: 'https://lite-api.jup.ag', headers: {} };
}

export async function jupPriceSol(mint) {
  const { base, headers } = jupBase();
  try {
    const j = await fetchJson(`${base}/price/v3?ids=${mint},${WSOL_MINT}`, { headers });
    const t = j?.[mint]?.usdPrice, s = j?.[WSOL_MINT]?.usdPrice;
    return t > 0 && s > 0 ? t / s : null;
  } catch { return null; }
}

/** Jupiter route ixs. Tries Swap API v2 /build, then v1 /quote + /swap-instructions. */
export async function jupiterRoute({ owner, inputMint, outputMint, amountRaw, bps }) {
  const { base, headers } = jupBase();
  const errs = [];
  try {
    const qs = new URLSearchParams({ inputMint, outputMint, amount: String(amountRaw), taker: owner, slippageBps: String(bps), maxAccounts: '48' });
    const j = await fetchJson(`${base}/swap/v2/build?${qs}`, { headers }, 10000);
    const altMap = j.addressesByLookupTableAddress || {};
    const tables = Object.entries(altMap).map(([k, addrs]) => new AddressLookupTableAccount({
      key: new PublicKey(k), state: { deactivationSlot: BigInt('18446744073709551615'), lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, authority: undefined, addresses: addrs.map((a) => new PublicKey(a)) },
    }));
    const ixs = [...(j.computeBudgetInstructions || []), ...(j.setupInstructions || []), j.swapInstruction, ...(j.cleanupInstruction ? [j.cleanupInstruction] : []), ...(j.otherInstructions || [])].filter(Boolean).map(ixFromJson);
    const swapIdx = (j.computeBudgetInstructions || []).length + (j.setupInstructions || []).length;
    const outAmount = Number(j.outAmount ?? j.outputAmountResult ?? j.quote?.outAmount ?? 0);
    if (j.slippageBps != null && Number(j.slippageBps) > bps) throw new Error(`Jupiter returned slippage ${j.slippageBps} bps`);
    return { ixs, tables, swapHint: swapIdx, routerOut: outAmount || null, via: 'jupiter-v2' };
  } catch (e) { errs.push(`v2: ${e.message}`); }
  try {
    const qs = new URLSearchParams({ inputMint, outputMint, amount: String(amountRaw), slippageBps: String(bps), maxAccounts: '48' });
    const quote = await fetchJson(`${base}/swap/v1/quote?${qs}`, { headers }, 10000);
    if (Number(quote.slippageBps) !== bps) throw new Error(`quote slippage ${quote.slippageBps} != ${bps}`);
    const j = await fetchJson(`${base}/swap/v1/swap-instructions`, {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ quoteResponse: quote, userPublicKey: owner, wrapAndUnwrapSol: true, dynamicComputeUnitLimit: true }),
    }, 10000);
    const tables = await getLookupTables(j.addressLookupTableAddresses || []);
    const ixs = [...(j.computeBudgetInstructions || []), ...(j.setupInstructions || []), j.swapInstruction, ...(j.cleanupInstruction ? [j.cleanupInstruction] : []), ...(j.otherInstructions || [])].filter(Boolean).map(ixFromJson);
    const swapIdx = (j.computeBudgetInstructions || []).length + (j.setupInstructions || []).length;
    return { ixs, tables, swapHint: swapIdx, routerOut: Number(quote.outAmount) || null, via: 'jupiter-v1' };
  } catch (e) { errs.push(`v1: ${e.message}`); }
  throw httpError(502, 'ROUTE', `Jupiter has no route right now (${errs.join(' | ').slice(0, 300)})`);
}

// ---- PumpPortal trade-local ----
export async function pumpPortalRoute({ owner, side, mint, amountSol, percent, bps, pool }) {
  const body = {
    publicKey: owner, action: side, mint,
    amount: side === 'buy' ? amountSol : `${percent}%`,
    denominatedInSol: side === 'buy' ? 'true' : 'false',
    slippage: bps / 100, // percent
    priorityFee: Number(env('PRIORITY_FEE_SOL') || 0.00005),
    pool,
  };
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 10000);
  let r;
  try { r = await fetch('https://pumpportal.fun/api/trade-local', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: ac.signal }); }
  finally { clearTimeout(t); }
  if (r.status !== 200) throw httpError(502, 'ROUTE', `PumpPortal ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const tx = VersionedTransaction.deserialize(new Uint8Array(await r.arrayBuffer()));
  const tables = tx.version === 'legacy' ? [] : await getLookupTables(tx.message.addressTableLookups.map((l) => l.accountKey.toBase58()));
  const m = decompile(tx, tables);
  if (m.payerKey.toBase58() !== owner) throw httpError(502, 'ROUTE', 'PumpPortal built a tx for a different payer');
  return { ixs: m.instructions, tables, swapHint: -1, routerOut: null, via: `pumpportal:${pool}` };
}

// ---- Jito tip ----
let tipCache = { at: 0, lamports: DEFAULT_TIP_LAMPORTS };
export async function tipLamports() {
  const fixed = Number(env('JITO_TIP_LAMPORTS'));
  if (fixed > 0) return Math.min(MAX_TIP_LAMPORTS, Math.max(MIN_TIP_LAMPORTS, Math.round(fixed)));
  if (Date.now() - tipCache.at < 30_000) return tipCache.lamports;
  try {
    const j = await fetchJson(JITO_TIP_FLOOR, {}, 3000);
    const p = Array.isArray(j) ? j[0] : j;
    const sol = Number(p?.landed_tips_50th_percentile);
    if (sol > 0) tipCache = { at: Date.now(), lamports: Math.min(MAX_TIP_LAMPORTS, Math.max(MIN_TIP_LAMPORTS, Math.round(sol * 1e9))) };
  } catch { /* keep default */ }
  return tipCache.lamports;
}
export const pickTipAccount = () => JITO_TIP_ACCOUNTS[Math.floor(Math.random() * JITO_TIP_ACCOUNTS.length)];

export async function blockHeight() { return rpc('getBlockHeight', [{ commitment: 'confirmed' }]); }
