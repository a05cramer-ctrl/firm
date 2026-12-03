import test from 'node:test';
import assert from 'node:assert/strict';
import { PublicKey, VersionedTransaction, SystemProgram } from '@solana/web3.js';
import * as F from './fixtures.mjs';
import { feeLamports, feeBpsFor, clampSlippageBps, maxLossBound, realizedSlippageBps } from '../lib/fee.js';
import { composeFirmTx, decompile, ixFromJson, withDontFront } from '../lib/compose.js';
import { inspectFirmTx, checkSwapSlippage } from '../lib/inspect.js';
import { runTrade, TradeError, attemptLabel } from '../lib/attempts.js';
import { verifyBuilt } from '../lib/verify.js';
import { aggregateStats } from '../lib/stats-core.js';
import { encodeMemo, parseMemo, classifyTxError, bondingCurvePda, parseBondingCurve, curvePriceSol } from '../lib/route.js';
import { DONT_FRONT, JITO_TIP_ACCOUNTS, PUMP_PROGRAM, JUPITER_V6_PROGRAM, SYSTEM_PROGRAM, MAX_SLIPPAGE_BPS } from '../lib/constants.js';

const FW = F.feeWallet.publicKey.toBase58();
const OWNER = F.owner.publicKey.toBase58();
const TIP = JITO_TIP_ACCOUNTS[3];

function composePump({ solIn = 100_000_000, fee = feeLamports(100_000_000, 50), markerOn = 'swap', withAlt = false, slippageBps = 100 } = {}) {
  const pp = F.pumpPortalBuyTx({ solIn, withAlt, slippageBps });
  const routeIxs = decompile(pp.tx, pp.tables).instructions;
  return composeFirmTx({ payer: OWNER, recentBlockhash: F.BLOCKHASH, routeIxs, lookupTables: pp.tables, tipAccount: TIP, tipLamports: 100_000, feeWallet: FW, feeLamports: fee, memo: encodeMemo({ side: 'buy', valueLamports: solIn, quoteOut: 35_000_000_000, attempt: 1, bps: 100, feeBps: 50 }), markerOn });
}
const roundTrip = (c, tables = []) => decompile(VersionedTransaction.deserialize(c.tx.serialize()), tables);

// ---------------- fee math ----------------
test('fee math: 0.5% / 0.25% in integer lamports, exact', () => {
  assert.equal(feeLamports(1_000_000_000, 50), 5_000_000);
  assert.equal(feeLamports(1_000_000_000, 25), 2_500_000);
  assert.equal(feeLamports(123_456_789, 50), 617_283); // floor(617283.945)
  assert.equal(feeLamports(1, 50), 0);
  assert.equal(feeLamports(0, 50), 0);
  for (const v of [9_999, 10_000, 10_001, 987_654_321_123, 9_007_199_254_740_000]) {
    for (const bps of [25, 50, 2000]) assert.equal(feeLamports(v, bps), Number((BigInt(v) * BigInt(bps)) / 10000n), `${v}@${bps}`);
  }
  assert.throws(() => feeLamports(1.5, 50));
  assert.throws(() => feeLamports(-1, 50));
  assert.equal(maxLossBound(100_000_000, 2000), 20_000_000); // 20% of 0.1 SOL
  assert.equal(maxLossBound(100_000_000, 100), 1_000_000);
  assert.equal(realizedSlippageBps(1000, 990), 100);
  assert.equal(realizedSlippageBps(1000, 1010), -100);
});

test('holder discount: >= 1,000,000 $FIRM → 25 bps, else 50 bps', () => {
  assert.equal(feeBpsFor(1_000_000), 25);
  assert.equal(feeBpsFor(5_000_000.5), 25);
  assert.equal(feeBpsFor(999_999.999999), 50);
  assert.equal(feeBpsFor(0), 50);
  assert.equal(feeBpsFor(null), 50); // unknown (FIRM_MINT unset) → full rate
  assert.equal(feeBpsFor(undefined), 50);
});

test('slippage clamp: default 1%, range 0.5–3%, hard max 3%', () => {
  assert.equal(clampSlippageBps(undefined), 100);
  assert.equal(clampSlippageBps(2000), MAX_SLIPPAGE_BPS);
  assert.equal(clampSlippageBps(5000), 300);
  assert.equal(clampSlippageBps(10), 50);
  assert.equal(clampSlippageBps(150), 150);
});

// ---------------- jitodontfront ----------------
test('jitodontfront: marker pubkey is valid and starts with the prefix', () => {
  const pk = new PublicKey(DONT_FRONT);
  assert.equal(pk.toBytes().length, 32);
  assert.ok(pk.toBase58().startsWith('jitodontfront'));
});

for (const withAlt of [false, true]) {
  test(`jitodontfront is a read-only, non-signer account on the pump swap ix (ALT=${withAlt})`, () => {
    const c = composePump({ withAlt });
    const pp = F.pumpPortalBuyTx({ withAlt });
    const m = roundTrip(c, pp.tables);
    const swap = m.instructions.find((ix) => ix.programId.toBase58() === PUMP_PROGRAM);
    const mk = swap.keys.find((k) => k.pubkey.toBase58() === DONT_FRONT);
    assert.ok(mk, 'marker on the swap ix');
    assert.equal(mk.isSigner, false);
    assert.equal(mk.isWritable, false);
    assert.equal(swap.keys[swap.keys.length - 1].pubkey.toBase58(), DONT_FRONT, 'appended after the program accounts');
    assert.equal(c.swapIndex, m.instructions.indexOf(swap));
    // original swap accounts untouched
    const orig = F.pumpBuyIx({ maxSolCost: 101_000_000 });
    assert.deepEqual(swap.keys.slice(0, -1).map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]), orig.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]));
    // in the compiled message the marker is a static, read-only, unsigned key (never from an ALT)
    const keys = c.tx.message.staticAccountKeys.map((k) => k.toBase58());
    const idx = keys.indexOf(DONT_FRONT);
    const h = c.tx.message.header;
    assert.ok(idx >= keys.length - h.numReadonlyUnsignedAccounts, 'in the read-only unsigned section');
  });
}

test('jitodontfront on the Jupiter route ix', () => {
  const j = F.jupiterInstructionsJson();
  const routeIxs = [...j.computeBudgetInstructions, ...j.setupInstructions, j.swapInstruction, j.cleanupInstruction].map(ixFromJson);
  const c = composeFirmTx({ payer: OWNER, recentBlockhash: F.BLOCKHASH, routeIxs, tipAccount: TIP, tipLamports: 100_000, feeWallet: FW, feeLamports: 500_000 });
  const m = roundTrip(c);
  const swap = m.instructions.find((ix) => ix.programId.toBase58() === JUPITER_V6_PROGRAM);
  assert.ok(swap.keys.some((k) => k.pubkey.toBase58() === DONT_FRONT && !k.isWritable && !k.isSigner));
});

test('marker fallback placement on the tip ix, and never twice', () => {
  const c = composePump({ markerOn: 'tip' });
  const m = roundTrip(c);
  const tip = m.instructions.find((ix) => ix.programId.toBase58() === SYSTEM_PROGRAM && ix.keys[1]?.pubkey.toBase58() === TIP);
  assert.ok(tip.keys.some((k) => k.pubkey.toBase58() === DONT_FRONT && !k.isWritable && !k.isSigner));
  const swap = m.instructions.find((ix) => ix.programId.toBase58() === PUMP_PROGRAM);
  assert.ok(!swap.keys.some((k) => k.pubkey.toBase58() === DONT_FRONT));
  const twice = withDontFront(withDontFront(F.pumpBuyIx({ maxSolCost: 1 })));
  assert.equal(twice.keys.filter((k) => k.pubkey.toBase58() === DONT_FRONT).length, 1);
});

test('inspector refuses a tx with no marker or a writable marker', () => {
  const c = composePump();
  const m = roundTrip(c);
  const base = { owner: OWNER, feeWallet: FW, feeLamports: 500_000, side: 'buy', tradeLamports: 100_000_000, bps: 100 };
  assert.ok(inspectFirmTx(m, base).ok, inspectFirmTx(m, base).problems.join());
  const noMarker = { payerKey: m.payerKey, instructions: m.instructions.map((ix) => ({ ...ix, programId: ix.programId, data: ix.data, keys: ix.keys.filter((k) => k.pubkey.toBase58() !== DONT_FRONT) })) };
  assert.ok(inspectFirmTx(noMarker, base).problems.includes('jitodontfront account missing'));
  const writable = { payerKey: m.payerKey, instructions: m.instructions.map((ix) => ({ ...ix, programId: ix.programId, data: ix.data, keys: ix.keys.map((k) => (k.pubkey.toBase58() === DONT_FRONT ? { ...k, isWritable: true } : k)) })) };
  assert.ok(inspectFirmTx(writable, base).problems.some((p) => /read-only/.test(p)));
});

// ---------------- fee transfer ----------------
test('fee transfer: exactly one System transfer payer → FEE_WALLET of the right lamports, after the swap; one Jito tip', () => {
  const fee = feeLamports(100_000_000, 50);
  const c = composePump({ fee });
  const m = roundTrip(c);
  const transfers = m.instructions.filter((ix) => ix.programId.toBase58() === SYSTEM_PROGRAM && Buffer.from(ix.data).readUInt32LE(0) === 2);
  const toFee = transfers.filter((ix) => ix.keys[1].pubkey.toBase58() === FW);
  assert.equal(toFee.length, 1);
  assert.equal(toFee[0].keys[0].pubkey.toBase58(), OWNER);
  assert.equal(toFee[0].keys[0].isSigner, true);
  assert.equal(Number(Buffer.from(toFee[0].data).readBigUInt64LE(4)), 500_000);
  assert.ok(m.instructions.indexOf(toFee[0]) > c.swapIndex);
  const tips = transfers.filter((ix) => JITO_TIP_ACCOUNTS.includes(ix.keys[1].pubkey.toBase58()));
  assert.equal(tips.length, 1);
  assert.equal(c.tx.message.header.numRequiredSignatures, 1);
  assert.ok(c.bytes <= 1232);
  assert.ok(c.memo, 'memo fits');
  // compute limit raised to cover our extra instructions
  const cu = m.instructions.find((ix) => ix.programId.toBase58() === 'ComputeBudget111111111111111111111111111111' && Buffer.from(ix.data)[0] === 2);
  assert.equal(Buffer.from(cu.data).readUInt32LE(1), 150_000);
});

test('inspector catches a wrong fee amount, a missing fee and a second fee', () => {
  const m = roundTrip(composePump({ fee: 400_000 }));
  const o = { owner: OWNER, feeWallet: FW, feeLamports: 500_000, side: 'buy', tradeLamports: 100_000_000, bps: 100 };
  assert.ok(inspectFirmTx(m, o).problems.some((p) => /fee is 400000 lamports, expected 500000/.test(p)));
  const m2 = roundTrip(composePump({ fee: 0 }));
  assert.ok(inspectFirmTx(m2, o).problems.some((p) => /found 0/.test(p)));
  const dup = { payerKey: m.payerKey, instructions: [...m.instructions, SystemProgram.transfer({ fromPubkey: F.owner.publicKey, toPubkey: F.feeWallet.publicKey, lamports: 1 })] };
  assert.ok(inspectFirmTx(dup, { ...o, feeLamports: null }).problems.some((p) => /found 2/.test(p)));
  const drain = { payerKey: m.payerKey, instructions: [...m.instructions, SystemProgram.transfer({ fromPubkey: F.owner.publicKey, toPubkey: F.mint, lamports: 5_000_000_000 })] };
  assert.ok(inspectFirmTx(drain, { ...o, feeLamports: 400_000 }).problems.some((p) => /SOL out besides tip and fee/.test(p)));
});

test('browser verifyBuilt: fee wallet, fee rate, bps and size must match before signing', () => {
  const c = composePump();
  const built = { tx: Buffer.from(c.tx.serialize()).toString('base64'), lookupTables: [], bps: 100, side: 'buy', feeBps: 50, valueLamports: 100_000_000, feeLamports: 500_000, quoteOut: 35_000_000_000 };
  const want = { owner: OWNER, feeWallet: FW, bps: 100, side: 'buy', amountLamports: 100_000_000 };
  assert.ok(verifyBuilt(built, want).ok, verifyBuilt(built, want).problems.join());
  assert.ok(!verifyBuilt(built, { ...want, feeWallet: F.mint.toBase58() }).ok);
  assert.ok(!verifyBuilt({ ...built, bps: 300 }, want).ok);
  assert.ok(!verifyBuilt({ ...built, feeBps: 10, feeLamports: 100_000 }, want).ok);
  assert.ok(!verifyBuilt(built, { ...want, amountLamports: 200_000_000 }).ok);
  // holder rate (25 bps) accepted when the tx carries the matching fee
  const c25 = composePump({ fee: 250_000 });
  assert.ok(verifyBuilt({ ...built, tx: Buffer.from(c25.tx.serialize()).toString('base64'), feeBps: 25, feeLamports: 250_000 }, want).ok);
});

// ---------------- slippage never widened ----------------
test('swap ix slippage guard: pump buy with 20% max cost is refused, 1% passes', () => {
  const o = { side: 'buy', bps: 100, solInLamports: 100_000_000 };
  assert.ok(checkSwapSlippage(F.pumpBuyIx({ maxSolCost: 101_000_000 }), o).ok);
  const wide = checkSwapSlippage(F.pumpBuyIx({ maxSolCost: 120_000_000 }), o);
  assert.equal(wide.ok, false);
  assert.ok(!checkSwapSlippage(F.pumpBuyIx({ maxSolCost: 101_000_000 }), { ...o, bps: 301 }).ok);
  // sell min-out vs simulated quote
  assert.ok(checkSwapSlippage(F.pumpSellIx({ tokens: 1, minSolOut: 99_000_000 }), { side: 'sell', bps: 100, simOut: 100_000_000 }).ok);
  assert.ok(!checkSwapSlippage(F.pumpSellIx({ tokens: 1, minSolOut: 80_000_000 }), { side: 'sell', bps: 100, simOut: 100_000_000 }).ok);
  // Jupiter route slippage_bps
  const j = (s) => ixFromJson(F.jupiterInstructionsJson({ slippageBps: s }).swapInstruction);
  assert.ok(checkSwapSlippage(j(100), { side: 'buy', bps: 100 }).ok);
  assert.ok(!checkSwapSlippage(j(2000), { side: 'buy', bps: 100 }).ok);
});

test('retries: same slippage on every attempt, max 3, re-quote label shows the move', async () => {
  const seen = [], events = [];
  const quotes = [1000, 982, 970];
  let n = 0;
  const r = await runTrade({
    bps: 100,
    onEvent: (e) => events.push(e.label),
    build: async (attempt, bps) => { seen.push(bps); return { quoteOut: quotes[attempt - 1], attempt }; },
    sign: async (b) => ({ signed: b.attempt }),
    send: async (s) => `sig${s.signed}`,
    confirm: async () => (++n < 3 ? { ok: false, error: new TradeError('SLIPPAGE', 'moved') } : { ok: true, fill: { tokenDeltaRaw: 969 } }),
  });
  assert.deepEqual(seen, [100, 100, 100]);
  assert.equal(r.attempts, 3);
  assert.ok(events.includes('Attempt 2/3 · price moved 1.8% · waiting for your signature'), events.join('\n'));
  assert.equal(attemptLabel(2, 3, 1.8, 're-quoting'), 'Attempt 2/3 · price moved 1.8% · re-quoting');
});

test('retries: gives up after 3 without widening; simulation-slippage and not-landed are retried; other errors stop', async () => {
  const seen = []; let signs = 0;
  await assert.rejects(runTrade({
    bps: 150,
    build: async (a, bps) => { seen.push(bps); if (a === 1) throw new TradeError('SLIPPAGE', 'sim'); return { quoteOut: 100 }; },
    sign: async () => { signs++; return 'x'; },
    send: async () => 'sig',
    confirm: async () => ({ ok: false, error: new TradeError('NOT_LANDED', 'expired') }),
  }), (e) => e.code === 'GAVE_UP' && /slippage was not widened/.test(e.message));
  assert.deepEqual(seen, [150, 150, 150]);
  assert.equal(signs, 2, 'a sim-failed attempt never asks for a signature');
  let calls = 0;
  await assert.rejects(runTrade({
    bps: 100, build: async () => { calls++; return { quoteOut: 1 }; }, sign: async () => 'x', send: async () => 's',
    confirm: async () => ({ ok: false, error: new TradeError('FAILED', 'custom program error') }),
  }), (e) => e.code === 'FAILED');
  assert.equal(calls, 1);
  await assert.rejects(runTrade({ bps: 301, build: async () => ({}) }), (e) => e.code === 'BAD_SLIPPAGE');
  await assert.rejects(runTrade({ bps: 100, maxAttempts: 10, build: async () => { throw new TradeError('SLIPPAGE', 'x'); } }), (e) => e.code === 'GAVE_UP' && e.history.length === 3);
});

// ---------------- memo / errors / curve ----------------
test('memo round-trip and error classification', () => {
  const t = encodeMemo({ side: 'sell', valueLamports: 123, quoteOut: 456, attempt: 2, bps: 100, feeBps: 25 });
  assert.deepEqual(parseMemo(t), { side: 'sell', valueLamports: 123, quoteOut: 456, attempt: 2, bps: 100, feeBps: 25 });
  assert.equal(parseMemo('hello'), null);
  assert.equal(classifyTxError({ InstructionError: [3, { Custom: 6002 }] }, [], [null, null, null, PUMP_PROGRAM]), 'SLIPPAGE');
  assert.equal(classifyTxError({ InstructionError: [3, { Custom: 6001 }] }, [], [null, null, null, JUPITER_V6_PROGRAM]), 'SLIPPAGE');
  assert.equal(classifyTxError({ InstructionError: [0, 'InsufficientFunds'] }, ['Program log: insufficient lamports']), 'OTHER');
  assert.equal(classifyTxError({ InstructionError: [3, { Custom: 6002 }] }, ['Program log: AnchorError ... Error Code: TooMuchSolRequired']), 'SLIPPAGE');
  assert.equal(classifyTxError(null), null);
  const c = parseBondingCurve(F.curveAccountData());
  assert.equal(c.complete, false);
  assert.ok(Math.abs(curvePriceSol(c) - 3e-8) < 1e-15);
  assert.ok(bondingCurvePda(F.mint) instanceof PublicKey);
});

// ---------------- stats ----------------
test('stats from fee-wallet history: trades, volume, slippage, retries, fees, bought & burned', () => {
  const fw = FW, firm = F.firmMint.toBase58();
  const txs = [
    F.enhancedBurn({ sig: 's5', fw, firm, raw: 2_000_000_000_000 }),
    F.enhancedBuyback({ sig: 's4', fw, firm, raw: 2_000_000_000_000, sol: 1_000_000 }),
    F.enhancedTrade({ sig: 's3', payer: 'U3', side: 'sell', valueLamports: 200_000_000, quoteOut: 200_000_000, filled: 198_000_000, feeLamports: 1_000_000, fw }),
    F.enhancedTrade({ sig: 's2', payer: 'U2', side: 'buy', valueLamports: 100_000_000, quoteOut: 1_000_000, filled: 995_000, attempt: 3, feeLamports: 500_000, fw }),
    F.enhancedTrade({ sig: 's1', payer: 'U1', side: 'buy', valueLamports: 100_000_000, quoteOut: 1_000_000, filled: 1_000_000, feeLamports: 500_000, fw }),
    { signature: 'junk', feePayer: 'X', nativeTransfers: [{ fromUserAccount: 'X', toUserAccount: fw, amount: 7 }], instructions: [], accountData: [] },
    { ...F.enhancedTrade({ sig: 'failed', payer: 'U9', side: 'buy', valueLamports: 1e9, quoteOut: 1, filled: 1, feeLamports: 5e6, fw }), transactionError: { InstructionError: [0, 'x'] } },
  ];
  const s = aggregateStats(txs, { feeWallet: fw, firmMint: firm });
  assert.equal(s.trades_routed, 3);
  assert.equal(s.buys, 2); assert.equal(s.sells, 1);
  assert.equal(s.volume_sol, 0.4);
  assert.equal(s.retries, 2); assert.equal(s.trades_needing_retry, 1);
  assert.equal(s.avg_realized_slippage_pct, 0.5); // (0 + 0.5 + 1.0) / 3
  assert.equal(s.fee_sol_from_trades, 0.002);
  assert.equal(s.fee_wallet_sol_received, 0.002000007);
  assert.equal(s.firm_bought, 2_000_000);
  assert.equal(s.firm_burned, 2_000_000);
  assert.equal(s.burn_txs[0].sig, 's5');
  const empty = aggregateStats([], { feeWallet: fw });
  assert.equal(empty.trades_routed, 0); assert.equal(empty.avg_realized_slippage_pct, null); assert.equal(empty.firm_burned, 0);
});
