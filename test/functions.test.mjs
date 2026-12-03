// Runs the PREBUILT api/*.js (what Vercel deploys) against a mocked network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { VersionedTransaction } from '@solana/web3.js';
import * as F from './fixtures.mjs';
import { decompile } from '../lib/compose.js';
import { verifyBuilt } from '../lib/verify.js';
import { bondingCurvePda, canonicalPumpPoolPda } from '../lib/route.js';
import { DONT_FRONT, PUMP_PROGRAM, TOKEN_PROGRAM } from '../lib/constants.js';

const require = createRequire(import.meta.url);
const load = (n) => { const m = require(`../api/${n}.js`); return m.default || m; };
const FW = F.feeWallet.publicKey.toBase58();
const OWNER = F.owner.publicKey.toBase58();
const MINT = F.mint.toBase58();
const FIRM = F.firmMint.toBase58();

function call(handler, { method = 'GET', body, query = {}, headers = {} } = {}) {
  return new Promise((resolve) => {
    const res = { statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(s) { resolve({ status: this.statusCode, body: JSON.parse(s), headers: this.headers }); } };
    handler({ method, body, query, headers, url: '/x' }, res);
  });
}

const b64 = (buf) => Buffer.from(buf).toString('base64');
const acct = (data, owner = TOKEN_PROGRAM, lamports = 2_039_280) => ({ data: [b64(data), 'base64'], owner, lamports, executable: false, rentEpoch: 0 });

/** Install a fetch mock. `rpc` maps method → (params, n) => result. Records calls. */
function mockNet({ rpc = {}, pumpportal, jito, other } = {}) {
  const log = [];
  const counts = {};
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    const body = opts.body ? JSON.parse(opts.body) : null;
    log.push({ url: u, body });
    const json = (j, status = 200) => new Response(JSON.stringify(j), { status, headers: { 'content-type': 'application/json' } });
    if (u.startsWith('https://mainnet.helius-rpc.com/')) {
      if (body.method === 'sendTransaction' && rpc.sendTransaction) return json({ jsonrpc: '2.0', id: body.id, result: rpc.sendTransaction(body.params) });
      const f = rpc[body.method];
      if (!f) throw new Error(`unmocked rpc ${body.method}`);
      counts[body.method] = (counts[body.method] || 0) + 1;
      return json({ jsonrpc: '2.0', id: body.id, result: f(body.params, counts[body.method]) });
    }
    if (u.startsWith('https://pumpportal.fun/api/trade-local')) return pumpportal(body);
    if (u.startsWith('https://mainnet.block-engine.jito.wtf/')) return jito ? jito(body) : json({ result: 'x' });
    if (u.startsWith('https://bundles.jito.wtf/')) return json([{ landed_tips_50th_percentile: 0.00002 }]);
    if (other) { const r = other(u, body); if (r) return r; }
    throw new Error(`unmocked fetch ${u}`);
  };
  return log;
}

function setEnv(e) {
  for (const k of ['HELIUS_API_KEY', 'FEE_WALLET', 'FIRM_MINT', 'CRON_SECRET', 'FEE_WALLET_SECRET', 'JITO_TIP_LAMPORTS', 'JUP_API_KEY']) delete process.env[k];
  Object.assign(process.env, e);
}

function pumpBuyRpc({ firmUi = 0, simErr = [] } = {}) {
  const curve = bondingCurvePda(MINT).toBase58();
  return {
    getMultipleAccounts: ([keys]) => ({ context: { slot: 1 }, value: keys.map((k) => (k === MINT ? acct(F.mintAccountData(6)) : k === curve ? acct(F.curveAccountData(), PUMP_PROGRAM) : null)) }),
    getTokenAccountsByOwner: ([, filter]) => ({ value: filter.mint === FIRM && firmUi > 0 ? [{ pubkey: 'x', account: { owner: TOKEN_PROGRAM, data: { parsed: { info: { mint: FIRM, tokenAmount: { amount: String(firmUi * 1e6), decimals: 6, uiAmount: firmUi } } } } } }] : [] }),
    getBalance: () => ({ value: 10_000_000_000 }),
    getLatestBlockhash: () => ({ value: { blockhash: F.BLOCKHASH, lastValidBlockHeight: 1000 } }),
    simulateTransaction: (params, n) => {
      const e = simErr[n - 1];
      if (e) return { value: { err: e.err, logs: e.logs || [], accounts: [null], unitsConsumed: 0 } };
      return { value: { err: null, logs: [], accounts: [acct(F.tokenAccountData(35_000_000_000))], unitsConsumed: 70_000 } };
    },
  };
}

const ppOk = (seen) => async (body) => { seen.push(body); return new Response(F.pumpPortalBuyTx({ solIn: Math.round(body.amount * 1e9), slippageBps: body.slippage * 100 }).tx.serialize(), { status: 200 }); };

test('/api/build: pump curve buy → marker on swap ix, fee 0.5%, verifies in the browser check', async () => {
  setEnv({ HELIUS_API_KEY: 'k', FEE_WALLET: FW });
  const seen = [];
  const log = mockNet({ rpc: pumpBuyRpc(), pumpportal: ppOk(seen) });
  const r = await call(load('build'), { method: 'POST', body: { owner: OWNER, mint: MINT, side: 'buy', amountSol: 0.1, bps: 100, attempt: 1 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const b = r.body;
  assert.equal(b.venue, 'pump'); assert.equal(b.markerOn, 'swap');
  assert.equal(b.feeBps, 50); assert.equal(b.feeLamports, 500_000);
  assert.equal(b.tipLamports, 20_000);
  assert.equal(b.quoteOut, 35_000_000_000);
  assert.equal(b.lossBound20Lamports, 20_000_000); assert.equal(b.lossBoundLamports, 1_000_000);
  assert.equal(seen[0].slippage, 1); assert.equal(seen[0].pool, 'pump'); assert.equal(seen[0].denominatedInSol, 'true');
  const v = verifyBuilt(b, { owner: OWNER, feeWallet: FW, bps: 100, side: 'buy', amountLamports: 100_000_000 });
  assert.ok(v.ok, v.problems.join());
  const m = decompile(v.tx, []);
  const swap = m.instructions.find((ix) => ix.programId.toBase58() === PUMP_PROGRAM);
  assert.ok(swap.keys.some((k) => k.pubkey.toBase58() === DONT_FRONT && !k.isWritable && !k.isSigner));
  // both simulations ran with sigVerify off and the final tx is the one returned
  const sims = log.filter((l) => l.body?.method === 'simulateTransaction');
  assert.equal(sims.length, 2);
  assert.equal(sims[1].body.params[0], b.tx);
  assert.equal(sims[0].body.params[1].sigVerify, false);
});

test('/api/build: holder discount read server-side from FIRM_MINT balance', async () => {
  setEnv({ HELIUS_API_KEY: 'k', FEE_WALLET: FW, FIRM_MINT: FIRM });
  mockNet({ rpc: pumpBuyRpc({ firmUi: 1_200_000 }), pumpportal: ppOk([]) });
  const r = await call(load('build'), { method: 'POST', body: { owner: OWNER, mint: MINT, side: 'buy', amountSol: 0.1, bps: 100 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.feeBps, 25); assert.equal(r.body.feeLamports, 250_000); assert.equal(r.body.holder, true);
  mockNet({ rpc: pumpBuyRpc({ firmUi: 999_999 }), pumpportal: ppOk([]) });
  const r2 = await call(load('build'), { method: 'POST', body: { owner: OWNER, mint: MINT, side: 'buy', amountSol: 0.1, bps: 100 } });
  assert.equal(r2.body.feeBps, 50);
});

test('/api/build: slippage hit in simulation → 409 SLIPPAGE (client re-quotes, same bps)', async () => {
  setEnv({ HELIUS_API_KEY: 'k', FEE_WALLET: FW });
  mockNet({ rpc: pumpBuyRpc({ simErr: [{ err: { InstructionError: [4, { Custom: 6002 }] }, logs: ['Program log: Error Code: TooMuchSolRequired'] }] }), pumpportal: ppOk([]) });
  const r = await call(load('build'), { method: 'POST', body: { owner: OWNER, mint: MINT, side: 'buy', amountSol: 0.1, bps: 100 } });
  assert.equal(r.status, 409); assert.equal(r.body.code, 'SLIPPAGE');
});

test('/api/build: if the swap program rejects the marker account, it moves to the tip ix', async () => {
  setEnv({ HELIUS_API_KEY: 'k', FEE_WALLET: FW });
  mockNet({ rpc: pumpBuyRpc({ simErr: [{ err: { InstructionError: [3, { Custom: 3005 }] }, logs: ['AccountNotEnoughKeys?'] }] }), pumpportal: ppOk([]) });
  const r = await call(load('build'), { method: 'POST', body: { owner: OWNER, mint: MINT, side: 'buy', amountSol: 0.1, bps: 100 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.markerOn, 'tip');
  assert.ok(verifyBuilt(r.body, { owner: OWNER, feeWallet: FW, bps: 100, side: 'buy', amountLamports: 100_000_000 }).ok);
});

test('/api/build: refuses > 3% slippage, and refuses to trade without FEE_WALLET', async () => {
  setEnv({ HELIUS_API_KEY: 'k', FEE_WALLET: FW });
  mockNet({ rpc: pumpBuyRpc(), pumpportal: ppOk([]) });
  const r = await call(load('build'), { method: 'POST', body: { owner: OWNER, mint: MINT, side: 'buy', amountSol: 0.1, bps: 2000 } });
  assert.equal(r.status, 400); assert.equal(r.body.code, 'SLIPPAGE_CAP');
  setEnv({ HELIUS_API_KEY: 'k' });
  const r2 = await call(load('build'), { method: 'POST', body: { owner: OWNER, mint: MINT, side: 'buy', amountSol: 0.1, bps: 100 } });
  assert.equal(r2.status, 503); assert.match(r2.body.error, /FEE_WALLET is not set/);
});

test('/api/build: graduated coin on PumpSwap routes PumpPortal pool=pump-amm', async () => {
  setEnv({ HELIUS_API_KEY: 'k', FEE_WALLET: FW });
  const curve = bondingCurvePda(MINT).toBase58(), pool = canonicalPumpPoolPda(MINT).toBase58();
  const poolData = Buffer.alloc(300); F.mint.toBuffer().copy(poolData, 43);
  const base = pumpBuyRpc();
  const seen = [];
  mockNet({ rpc: { ...base, getMultipleAccounts: ([keys]) => ({ value: keys.map((k) => (k === MINT ? acct(F.mintAccountData(6)) : k === curve ? acct(F.curveAccountData({ complete: true }), PUMP_PROGRAM) : k === pool ? acct(poolData, 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA') : null)) }) }, pumpportal: ppOk(seen) });
  const r = await call(load('build'), { method: 'POST', body: { owner: OWNER, mint: MINT, side: 'buy', amountSol: 0.1, bps: 100 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.venue, 'pump-amm'); assert.equal(seen[0].pool, 'pump-amm');
});

async function signedFirmTx({ fee = 500_000 } = {}) {
  setEnv({ HELIUS_API_KEY: 'k', FEE_WALLET: FW });
  mockNet({ rpc: pumpBuyRpc(), pumpportal: ppOk([]) });
  const r = await call(load('build'), { method: 'POST', body: { owner: OWNER, mint: MINT, side: 'buy', amountSol: 0.1, bps: 100 } });
  const tx = VersionedTransaction.deserialize(Buffer.from(r.body.tx, 'base64'));
  if (fee !== 500_000) throw new Error('n/a');
  tx.sign([F.owner]);
  return tx;
}

test('/api/send: relays via Jito sendTransaction (bundleOnly, base64); falls back to Helius', async () => {
  const tx = await signedFirmTx();
  const log = mockNet({ rpc: {}, jito: async () => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: 'ok' }), { status: 200 }) });
  const r = await call(load('send'), { method: 'POST', body: { tx: b64(tx.serialize()) } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.via, 'jito');
  const j = log.find((l) => l.url.includes('block-engine'));
  assert.ok(j.url.endsWith('/api/v1/transactions?bundleOnly=true'));
  assert.equal(j.body.method, 'sendTransaction'); assert.equal(j.body.params[1].encoding, 'base64');
  const log2 = mockNet({ rpc: { sendTransaction: () => 'sig' }, jito: async () => new Response('rate limited', { status: 429 }) });
  const r2 = await call(load('send'), { method: 'POST', body: { tx: b64(tx.serialize()) } });
  assert.equal(r2.body.via, 'helius');
  assert.ok(log2.some((l) => l.body?.method === 'sendTransaction' && l.url.includes('helius')));
});

test('/api/send: refuses to relay an unsigned tx or one whose fee does not match its memo', async () => {
  setEnv({ HELIUS_API_KEY: 'k', FEE_WALLET: FW });
  mockNet({ rpc: pumpBuyRpc(), pumpportal: ppOk([]) });
  const r = await call(load('build'), { method: 'POST', body: { owner: OWNER, mint: MINT, side: 'buy', amountSol: 0.1, bps: 100 } });
  const unsigned = Buffer.from(r.body.tx, 'base64');
  mockNet({ rpc: {} });
  const r1 = await call(load('send'), { method: 'POST', body: { tx: b64(unsigned) } });
  assert.equal(r1.body.code, 'UNSIGNED');
  setEnv({ HELIUS_API_KEY: 'k', FEE_WALLET: F.mint.toBase58() }); // a different fee wallet → fee transfer missing
  const tx = VersionedTransaction.deserialize(unsigned); tx.sign([F.owner]);
  const r2 = await call(load('send'), { method: 'POST', body: { tx: b64(tx.serialize()) } });
  assert.equal(r2.status, 422); assert.match(r2.body.error, /FIRM fee transfer/);
});

test('/api/send status: pending → expired after lastValidBlockHeight (safe to re-quote)', async () => {
  setEnv({ HELIUS_API_KEY: 'k', FEE_WALLET: FW });
  const sig = '5'.repeat(87);
  mockNet({ rpc: { getSignatureStatuses: () => ({ value: [null] }), getBlockHeight: () => 999 } });
  assert.equal((await call(load('send'), { query: { sig, lvbh: '1000' } })).body.status, 'pending');
  mockNet({ rpc: { getSignatureStatuses: () => ({ value: [null] }), getBlockHeight: () => 1001 } });
  assert.equal((await call(load('send'), { query: { sig, lvbh: '1000' } })).body.status, 'expired');
});

test('/api/burn: guarded by CRON_SECRET; does nothing without FEE_WALLET_SECRET', async () => {
  setEnv({ HELIUS_API_KEY: 'k', FEE_WALLET: FW, FIRM_MINT: FIRM });
  assert.equal((await call(load('burn'))).status, 503);
  setEnv({ HELIUS_API_KEY: 'k', FEE_WALLET: FW, FIRM_MINT: FIRM, CRON_SECRET: 's3cret' });
  assert.equal((await call(load('burn'), { headers: { authorization: 'Bearer nope' } })).status, 401);
  const r = await call(load('burn'), { headers: { authorization: 'Bearer s3cret' } });
  assert.equal(r.body.ok, false); assert.match(r.body.reason, /FEE_WALLET_SECRET is not set/);
  setEnv({ HELIUS_API_KEY: 'k', FEE_WALLET: FW, FIRM_MINT: FIRM, CRON_SECRET: 's3cret', FEE_WALLET_SECRET: JSON.stringify(Array.from(F.owner.secretKey)) });
  const r2 = await call(load('burn'), { headers: { authorization: 'Bearer s3cret' } });
  assert.equal(r2.body.code, 'SECRET_MISMATCH');
  assert.ok(!JSON.stringify(r2.body).includes(String(F.owner.secretKey[0]) + ','), 'never echoes the key');
});

test('/api/burn ?dry=1 with the right key reports what it would do, no sends', async () => {
  setEnv({ HELIUS_API_KEY: 'k', FEE_WALLET: FW, FIRM_MINT: FIRM, CRON_SECRET: 's', FEE_WALLET_SECRET: JSON.stringify(Array.from(F.feeWallet.secretKey)) });
  const log = mockNet({ rpc: {
    getBalance: () => ({ value: 520_000_000 }),
    getTokenAccountsByOwner: () => ({ value: [{ pubkey: F.mint.toBase58(), account: { owner: TOKEN_PROGRAM, data: { parsed: { info: { tokenAmount: { amount: '5000000', decimals: 6, uiAmount: 5 } } } } } }] }),
  } });
  const r = await call(load('burn'), { headers: { authorization: 'Bearer s' }, query: { dry: '1' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.swap.would_spend_sol, 0.5); assert.equal(r.body.burn.would_burn, 5);
  assert.ok(!log.some((l) => l.body?.method === 'sendTransaction'));
});

test('/api/stats: zeros with no fee wallet; real aggregation from Helius pages', async () => {
  setEnv({ HELIUS_API_KEY: 'k' });
  const r0 = await call(load('stats'));
  assert.equal(r0.body.configured, false); assert.equal(r0.body.trades_routed, 0); assert.equal(r0.body.firm_burned, 0);
  setEnv({ HELIUS_API_KEY: 'k', FEE_WALLET: FW, FIRM_MINT: FIRM });
  mockNet({ other: (u) => (u.includes(`/v0/addresses/${FW}/transactions`) ? new Response(JSON.stringify(u.includes('before=') ? [] : [
    F.enhancedBurn({ sig: 'b1', fw: FW, firm: FIRM, raw: 3_000_000 }),
    F.enhancedTrade({ sig: 't1', payer: 'U1', side: 'buy', valueLamports: 100_000_000, quoteOut: 1000, filled: 990, attempt: 2, feeLamports: 500_000, fw: FW }),
  ]), { status: 200 }) : null) });
  const r = await call(load('stats'));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.trades_routed, 1); assert.equal(r.body.volume_sol, 0.1); assert.equal(r.body.retries, 1);
  assert.equal(r.body.avg_realized_slippage_pct, 1); assert.equal(r.body.firm_burned, 3); assert.equal(r.body.fee_wallet_sol_received, 0.0005);
  assert.match(r.headers['cache-control'], /s-maxage=60/);
});

test('/api/coin?config reports whether trading is on', async () => {
  setEnv({ HELIUS_API_KEY: 'k' });
  const r = await call(load('coin'), { query: { config: '' } });
  assert.equal(r.body.trading, false);
  setEnv({ HELIUS_API_KEY: 'k', FEE_WALLET: FW });
  assert.equal((await call(load('coin'), { query: { config: '' } })).body.feeWallet, FW);
});
