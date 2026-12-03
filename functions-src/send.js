// POST /api/send {tx: base64 SIGNED tx}  → relays via Jito block engine (bundleOnly), falls back to Helius.
// GET  /api/send?sig=&lvbh=&owner=&mint=  → status: pending | landed (ok/fill or error kind) | expired
import { VersionedTransaction } from '@solana/web3.js';
import bs58 from 'bs58';
import { send, readJson, query, env, fail, httpError, fetchJson, BASE58 } from './lib/http.js';
import { rpc, getLookupTables, rpcUrl } from './lib/chain.js';
import { decompile } from '../lib/compose.js';
import { inspectFirmTx } from '../lib/inspect.js';
import { classifyTxError, parseMemo } from '../lib/route.js';
import { JITO_BLOCK_ENGINE, JITO_TIP_ACCOUNTS } from '../lib/constants.js';
import { feeLamports } from '../lib/fee.js';

async function relayJito(b64) {
  const headers = { 'content-type': 'application/json' };
  const uuid = env('JITO_UUID'); if (uuid) headers['x-jito-auth'] = uuid;
  const j = await fetchJson(`${JITO_BLOCK_ENGINE}/api/v1/transactions?bundleOnly=true`, {
    method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'sendTransaction', params: [b64, { encoding: 'base64' }] }),
  }, 6000);
  if (j?.error) throw new Error(`jito: ${j.error.message || JSON.stringify(j.error)}`);
  return j.result;
}

async function relayHelius(b64) {
  const j = await fetchJson(rpcUrl(), {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'sendTransaction', params: [b64, { encoding: 'base64', skipPreflight: true, maxRetries: 0 }] }),
  }, 6000);
  if (j?.error) throw new Error(`helius: ${j.error.message || JSON.stringify(j.error)}`);
  return j.result;
}

async function post(req, res) {
  const feeWallet = env('FEE_WALLET');
  if (!feeWallet) throw httpError(503, 'NO_FEE_WALLET', 'Trading is off: FEE_WALLET is not set on the server.');
  const b = await readJson(req);
  const raw = Buffer.from(String(b.tx || ''), 'base64');
  if (raw.length < 100 || raw.length > 1232) throw httpError(400, 'BAD_TX', 'bad transaction');
  const tx = VersionedTransaction.deserialize(raw);
  const sig0 = tx.signatures[0];
  if (!sig0 || sig0.every((x) => x === 0)) throw httpError(400, 'UNSIGNED', 'transaction is not signed');
  // Re-check what we relay, with lookup tables read from chain (not from the client).
  const tables = tx.version === 'legacy' ? [] : await getLookupTables(tx.message.addressTableLookups.map((l) => l.accountKey.toBase58()));
  const m = decompile(tx, tables);
  const memoIx = m.instructions.find((ix) => ix.programId.toBase58() === 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
  const memo = memoIx ? parseMemo(Buffer.from(memoIx.data).toString('utf8')) : null;
  const check = inspectFirmTx(m, {
    owner: m.payerKey.toBase58(), feeWallet, side: memo?.side || 'buy', bps: memo?.bps || 100,
    tradeLamports: memo?.side === 'buy' ? memo.valueLamports : 0,
    feeLamports: memo && memo.feeBps != null ? feeLamports(memo.valueLamports, memo.feeBps) : null,
  });
  if (!check.ok) throw httpError(422, 'INSPECT', `not relayed: ${check.problems.join('; ')}`);
  if (memo && ![25, 50].includes(memo.feeBps)) throw httpError(422, 'INSPECT', 'not relayed: unexpected fee rate');
  const b64 = raw.toString('base64');
  const sig = bs58.encode(sig0);
  let via = 'jito', jitoError = null;
  try { await relayJito(b64); }
  catch (e) {
    jitoError = e.message; via = 'helius';
    try { await relayHelius(b64); } catch (e2) { throw httpError(502, 'RELAY', `could not send: ${jitoError}; ${e2.message}`); }
  }
  send(res, 200, { ok: true, sig, via, jitoError });
}

function tokenDelta(meta, owner, mint) {
  let pre = 0, post = 0, decimals = null;
  for (const t of meta.preTokenBalances || []) if (t.owner === owner && t.mint === mint) { pre += Number(t.uiTokenAmount.amount); decimals = t.uiTokenAmount.decimals; }
  for (const t of meta.postTokenBalances || []) if (t.owner === owner && t.mint === mint) { post += Number(t.uiTokenAmount.amount); decimals = t.uiTokenAmount.decimals; }
  return { raw: post - pre, decimals };
}

async function status(req, res) {
  const q = query(req);
  const sig = String(q.sig || '');
  if (!/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(sig)) throw httpError(400, 'BAD_INPUT', 'bad signature');
  const st = await rpc('getSignatureStatuses', [[sig], { searchTransactionHistory: false }]);
  const s = st?.value?.[0];
  if (!s || !s.confirmationStatus || s.confirmationStatus === 'processed') {
    const lvbh = Number(q.lvbh);
    if (lvbh > 0) {
      const h = await rpc('getBlockHeight', [{ commitment: 'confirmed' }]);
      if (h > lvbh) return send(res, 200, { ok: true, status: 'expired', blockHeight: h });
      return send(res, 200, { ok: true, status: 'pending', blockHeight: h, blocksLeft: lvbh - h });
    }
    return send(res, 200, { ok: true, status: 'pending' });
  }
  const t = await rpc('getTransaction', [sig, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }]);
  if (!t) return send(res, 200, { ok: true, status: 'pending' });
  const meta = t.meta || {};
  const keys = t.transaction.message.accountKeys.map((k) => (typeof k === 'string' ? k : k.pubkey));
  const programs = t.transaction.message.instructions.map((ix) => ix.programId);
  if (meta.err) {
    const kind = classifyTxError(meta.err, meta.logMessages || [], programs);
    return send(res, 200, { ok: true, status: 'landed', success: false, errorKind: kind, err: meta.err, logs: (meta.logMessages || []).slice(-6) });
  }
  const owner = BASE58.test(String(q.owner || '')) ? q.owner : keys[0];
  const mint = BASE58.test(String(q.mint || '')) ? q.mint : null;
  const i = keys.indexOf(owner);
  const solDelta = i >= 0 ? meta.postBalances[i] - meta.preBalances[i] : null;
  let tip = 0, firmFee = 0;
  const fw = env('FEE_WALLET');
  for (const ix of t.transaction.message.instructions) {
    if (ix.program !== 'system' || ix.parsed?.type !== 'transfer') continue;
    const inf = ix.parsed.info;
    if (inf.source !== owner) continue;
    if (JITO_TIP_ACCOUNTS.includes(inf.destination)) tip += inf.lamports;
    else if (inf.destination === fw) firmFee += inf.lamports;
  }
  const tok = mint ? tokenDelta(meta, owner, mint) : { raw: null, decimals: null };
  send(res, 200, {
    ok: true, status: 'landed', success: true, slot: t.slot, blockTime: t.blockTime,
    fill: { tokenDeltaRaw: tok.raw, tokenDecimals: tok.decimals, solDeltaLamports: solDelta, txFeeLamports: meta.fee, tipLamports: tip, firmFeeLamports: firmFee },
  });
}

export default async function handler(req, res) {
  try {
    if (req.method === 'POST') return await post(req, res);
    if (req.method === 'GET') return await status(req, res);
    send(res, 405, { ok: false, error: 'GET or POST' });
  } catch (e) { fail(res, e); }
}

