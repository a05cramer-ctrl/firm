// POST /api/build — build + simulate one FIRM attempt. Returns an UNSIGNED tx for the wallet.
// Body: {owner, mint, side:'buy'|'sell', amountSol?, percent?, bps, attempt}
import { PublicKey } from '@solana/web3.js';
import { send, readJson, env, fail, httpError, BASE58 } from './lib/http.js';
import { rpc, getLatestBlockhash, tokenUiBalance, ata } from './lib/chain.js';
import { detectVenue, jupiterRoute, pumpPortalRoute, tipLamports, pickTipAccount } from './lib/routers.js';
import { composeFirmTx, ComposeError } from '../lib/compose.js';
import { inspectFirmTx } from '../lib/inspect.js';
import { feeBpsFor, feeLamports, clampSlippageBps, solToLamports, maxLossBound } from '../lib/fee.js';
import { encodeMemo, classifyTxError } from '../lib/route.js';
import { WSOL_MINT, MAX_ATTEMPTS, MIN_TRADE_LAMPORTS, MAX_SLIPPAGE_BPS } from '../lib/constants.js';

async function simulate(tx, accounts) {
  const r = await rpc('simulateTransaction', [Buffer.from(tx.serialize()).toString('base64'), {
    encoding: 'base64', sigVerify: false, replaceRecentBlockhash: false, commitment: 'confirmed',
    accounts: { encoding: 'base64', addresses: accounts },
  }], 10000);
  return r.value; // {err, logs, accounts, unitsConsumed}
}

function lamportsOf(acc) { return acc ? acc.lamports : 0; }
function tokenAmountOf(acc) {
  if (!acc) return 0;
  const b = Buffer.from(acc.data[0], 'base64');
  return b.length >= 72 ? Number(b.readBigUInt64LE(64)) : 0;
}

export default async function handler(req, res) {
  try {
    if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'POST only' });
    const feeWallet = env('FEE_WALLET');
    if (!feeWallet) throw httpError(503, 'NO_FEE_WALLET', 'Trading is off: FEE_WALLET is not set on the server.');
    const b = await readJson(req);
    const owner = String(b.owner || ''), mint = String(b.mint || '');
    if (!BASE58.test(owner) || !BASE58.test(mint)) throw httpError(400, 'BAD_INPUT', 'owner and mint must be base58 addresses');
    new PublicKey(owner); new PublicKey(mint);
    const side = b.side === 'sell' ? 'sell' : b.side === 'buy' ? 'buy' : null;
    if (!side) throw httpError(400, 'BAD_INPUT', 'side must be buy or sell');
    const attempt = Math.max(1, Math.min(MAX_ATTEMPTS, Math.floor(Number(b.attempt) || 1)));
    const askedBps = Number(b.bps);
    if (askedBps > MAX_SLIPPAGE_BPS) throw httpError(400, 'SLIPPAGE_CAP', `slippage is capped at ${MAX_SLIPPAGE_BPS / 100}%`);
    const bps = clampSlippageBps(askedBps);
    if (mint === WSOL_MINT) throw httpError(400, 'BAD_INPUT', 'pick a token, not SOL');

    const venue = await detectVenue(mint);
    const firmMint = env('FIRM_MINT');
    let holderBalance = null;
    if (firmMint) holderBalance = (await tokenUiBalance(owner, firmMint)).ui;
    const feeBps = feeBpsFor(holderBalance);

    // Amounts
    let amountSol = null, percent = null, buyLamports = 0, sellRaw = 0;
    const ownerAta = ata(owner, mint, venue.tokenProgram);
    if (side === 'buy') {
      amountSol = Number(b.amountSol);
      buyLamports = solToLamports(amountSol);
      if (!(buyLamports >= MIN_TRADE_LAMPORTS)) throw httpError(400, 'BAD_INPUT', 'minimum buy is 0.001 SOL');
      const bal = await rpc('getBalance', [owner, { commitment: 'confirmed' }]);
      if (bal.value < buyLamports + 3_000_000) throw httpError(400, 'FUNDS', 'not enough SOL for this buy plus fees and token-account rent');
    } else {
      percent = Number(b.percent);
      if (!(percent > 0 && percent <= 100)) throw httpError(400, 'BAD_INPUT', 'sell percent must be between 0 and 100');
      const held = await tokenUiBalance(owner, mint);
      if (!(held.raw > 0)) throw httpError(400, 'FUNDS', 'you hold none of this token');
      sellRaw = percent >= 100 ? held.raw : Math.floor(held.raw * (percent / 100));
      percent = Math.round(percent * 100) / 100;
    }

    const route = venue.venue === 'jupiter'
      ? await jupiterRoute({ owner, inputMint: side === 'buy' ? WSOL_MINT : mint, outputMint: side === 'buy' ? mint : WSOL_MINT, amountRaw: side === 'buy' ? buyLamports : sellRaw, bps })
      : await pumpPortalRoute({ owner, side, mint, amountSol, percent, bps, pool: venue.venue });

    const { blockhash, lastValidBlockHeight } = await getLatestBlockhash();
    const tip = await tipLamports();
    const tipAccount = pickTipAccount();
    const watch = side === 'buy' ? ownerAta : owner;
    const pre = await rpc('getMultipleAccounts', [[watch], { encoding: 'base64', commitment: 'confirmed' }]);
    const preVal = side === 'buy' ? tokenAmountOf(pre.value[0]) : lamportsOf(pre.value[0]);
    const base = { payer: owner, recentBlockhash: blockhash, routeIxs: route.ixs, lookupTables: route.tables, swapHint: route.swapHint, tipAccount, tipLamports: tip };

    // Pass 1: no fee, to read the quote at the current price. Marker on the swap ix; if the
    // swap program rejects the extra account, fall back to carrying it on the tip ix.
    let markerOn = 'swap', sim, draft, notes = [];
    for (const where of ['swap', 'tip']) {
      draft = composeFirmTx({ ...base, markerOn: where });
      sim = await simulate(draft.tx, [watch]);
      const kind = classifyTxError(sim.err, sim.logs, draft.ixs.map((ix) => ix.programId.toBase58()));
      if (!sim.err) { markerOn = where; break; }
      if (kind === 'SLIPPAGE') throw httpError(409, 'SLIPPAGE', 'simulation: the price already moved past your slippage', { logs: (sim.logs || []).slice(-6) });
      if (where === 'tip') throw httpError(422, 'SIM_FAILED', `simulation failed: ${JSON.stringify(sim.err)}`, { logs: (sim.logs || []).slice(-8) });
      notes.push('swap program refused the extra marker account; marker carried on the tip instruction instead');
    }
    const post = side === 'buy' ? tokenAmountOf(sim.accounts[0]) : lamportsOf(sim.accounts[0]);
    // buy: tokens out. sell: SOL out before tip (sim lamports include the tip leaving).
    const quoteOut = side === 'buy' ? post - preVal : (post - preVal) + tip;
    if (!(quoteOut > 0)) throw httpError(422, 'SIM_FAILED', 'simulation shows nothing received');
    const valueLamports = side === 'buy' ? buyLamports : quoteOut;
    const firmFee = feeLamports(valueLamports, feeBps);

    // Pass 2: final tx with fee + memo; must simulate clean too.
    const memo = encodeMemo({ side, valueLamports, quoteOut, attempt, bps, feeBps });
    const cuLimit = sim.unitsConsumed && !route.ixs.some((ix) => ix.programId.toBase58() === 'ComputeBudget111111111111111111111111111111' && Buffer.from(ix.data)[0] === 2)
      ? Math.ceil(sim.unitsConsumed * 1.2) + 20_000 : undefined;
    const final = composeFirmTx({ ...base, markerOn, feeWallet, feeLamports: firmFee, memo, cuLimit });
    const sim2 = await simulate(final.tx, [watch]);
    if (sim2.err) {
      const kind = classifyTxError(sim2.err, sim2.logs, final.ixs.map((ix) => ix.programId.toBase58()));
      throw httpError(kind === 'SLIPPAGE' ? 409 : 422, kind === 'SLIPPAGE' ? 'SLIPPAGE' : 'SIM_FAILED', `simulation failed: ${JSON.stringify(sim2.err)}`, { logs: (sim2.logs || []).slice(-8) });
    }
    const check = inspectFirmTx({ payerKey: new PublicKey(owner), instructions: final.ixs }, { owner, feeWallet, feeLamports: firmFee, side, tradeLamports: buyLamports, bps, simOut: quoteOut });
    if (!check.ok) throw httpError(422, 'INSPECT', `refused to build: ${check.problems.join('; ')}`);

    const decimals = side === 'buy' ? venue.decimals : 9;
    send(res, 200, {
      ok: true, attempt, side, mint, owner, bps,
      tx: Buffer.from(final.tx.serialize()).toString('base64'),
      lookupTables: route.tables.map((t) => ({ key: t.key.toBase58(), addresses: t.state.addresses.map((a) => a.toBase58()) })),
      blockhash, lastValidBlockHeight,
      venue: venue.venue, venueLabel: venue.venueLabel, via: route.via, markerOn, memo: final.memo, bytes: final.bytes,
      quoteOut, quoteDecimals: decimals, valueLamports, amountRaw: side === 'sell' ? sellRaw : null, tokenDecimals: venue.decimals,
      feeLamports: firmFee, feeBps, holder: feeBps < 50, tipLamports: tip,
      lossBoundLamports: maxLossBound(valueLamports, bps), lossBound20Lamports: maxLossBound(valueLamports, 2000),
      unitsConsumed: sim2.unitsConsumed ?? null, inspectNotes: check.notes, notes,
    });
  } catch (e) {
    if (e instanceof ComposeError) e.status = 422;
    fail(res, e);
  }
}

