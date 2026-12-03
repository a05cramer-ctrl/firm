// GET|POST /api/burn — fee wallet SOL → $FIRM via Jupiter, then burn every $FIRM the fee wallet holds.
// Guarded by CRON_SECRET (Vercel cron sends "Authorization: Bearer <CRON_SECRET>").
// Does nothing unless FEE_WALLET_SECRET is set. Never logs or returns the key. ?dry=1 = report only.
import { Keypair, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction } from '@solana/web3.js';
import bs58 from 'bs58';
import { send, query, env, fail, httpError } from './lib/http.js';
import { rpc, getLatestBlockhash, tokenUiBalance } from './lib/chain.js';
import { jupiterRoute, tipLamports, pickTipAccount } from './lib/routers.js';
import { composeFirmTx, memoIx } from '../lib/compose.js';
import { WSOL_MINT, BURN_MEMO_TAG, TOKEN_PROGRAM, TOKEN_2022_PROGRAM } from '../lib/constants.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function loadKeypair(secret) {
  const s = secret.trim();
  const bytes = s.startsWith('[') ? Uint8Array.from(JSON.parse(s)) : bs58.decode(s);
  return Keypair.fromSecretKey(bytes);
}

async function sendAndConfirm(tx) {
  const b64 = Buffer.from(tx.serialize()).toString('base64');
  const sig = await rpc('sendTransaction', [b64, { encoding: 'base64', skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 3 }]);
  for (let i = 0; i < 40; i++) {
    await sleep(1500);
    const st = (await rpc('getSignatureStatuses', [[sig]]))?.value?.[0];
    if (st?.err) throw new Error(`tx ${sig} failed: ${JSON.stringify(st.err)}`);
    if (st && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized')) return sig;
  }
  throw new Error(`tx ${sig} not confirmed in time`);
}

/** Token BurnChecked: data [15, amount u64 LE, decimals u8]; keys [account w, mint w, owner s]. */
export function burnCheckedIx({ account, mint, owner, amountRaw, decimals, tokenProgram }) {
  const data = Buffer.alloc(10);
  data[0] = 15; data.writeBigUInt64LE(BigInt(amountRaw), 1); data[9] = decimals;
  return new TransactionInstruction({
    programId: new PublicKey(tokenProgram), data,
    keys: [{ pubkey: new PublicKey(account), isSigner: false, isWritable: true }, { pubkey: new PublicKey(mint), isSigner: false, isWritable: true }, { pubkey: new PublicKey(owner), isSigner: true, isWritable: false }],
  });
}

export default async function handler(req, res) {
  try {
    const secret = env('CRON_SECRET');
    if (!secret) throw httpError(503, 'NO_CRON_SECRET', 'CRON_SECRET is not set; /api/burn is disabled');
    if ((req.headers.authorization || '') !== `Bearer ${secret}`) throw httpError(401, 'UNAUTHORIZED', 'unauthorized');
    const feeWallet = env('FEE_WALLET'), firmMint = env('FIRM_MINT'), key = env('FEE_WALLET_SECRET');
    if (!feeWallet) return send(res, 200, { ok: false, reason: 'FEE_WALLET is not set; nothing was swapped or burned' });
    if (!firmMint) return send(res, 200, { ok: false, reason: 'FIRM_MINT is not set; nothing was swapped or burned' });
    if (!key) return send(res, 200, { ok: false, reason: 'FEE_WALLET_SECRET is not set; nothing was swapped or burned. The owner can buy and burn by hand.' });
    let kp;
    try { kp = loadKeypair(key); } catch { throw httpError(500, 'BAD_SECRET', 'FEE_WALLET_SECRET could not be parsed (base58 or JSON byte array)'); }
    if (kp.publicKey.toBase58() !== feeWallet) throw httpError(500, 'SECRET_MISMATCH', 'FEE_WALLET_SECRET does not belong to FEE_WALLET');

    const dry = 'dry' in query(req);
    const reserve = Math.round(Number(env('BURN_RESERVE_SOL') || 0.02) * 1e9);
    const bal = (await rpc('getBalance', [feeWallet, { commitment: 'confirmed' }])).value;
    const spend = bal - reserve;
    const out = { ok: true, dry, fee_wallet_sol: bal / 1e9, reserve_sol: reserve / 1e9, swap: null, burn: null };

    if (spend >= 5_000_000) {
      if (dry) out.swap = { would_spend_sol: spend / 1e9 };
      else {
        const route = await jupiterRoute({ owner: feeWallet, inputMint: WSOL_MINT, outputMint: firmMint, amountRaw: spend, bps: 300 });
        const { blockhash } = await getLatestBlockhash();
        const c = composeFirmTx({ payer: feeWallet, recentBlockhash: blockhash, routeIxs: route.ixs, lookupTables: route.tables, swapHint: route.swapHint, tipAccount: pickTipAccount(), tipLamports: await tipLamports(), memo: `${BURN_MEMO_TAG} buy` });
        c.tx.sign([kp]);
        out.swap = { spent_sol: spend / 1e9, sig: await sendAndConfirm(c.tx) };
      }
    } else out.swap = { skipped: `less than 0.005 SOL above the ${reserve / 1e9} SOL reserve` };

    const accts = await rpc('getTokenAccountsByOwner', [feeWallet, { mint: firmMint }, { encoding: 'jsonParsed', commitment: 'confirmed' }]);
    const ixs = [];
    let total = 0, decimals = 6;
    for (const a of accts?.value || []) {
      const t = a.account.data.parsed.info.tokenAmount;
      if (!(Number(t.amount) > 0)) continue;
      const prog = a.account.owner === TOKEN_2022_PROGRAM ? TOKEN_2022_PROGRAM : TOKEN_PROGRAM;
      ixs.push(burnCheckedIx({ account: a.pubkey, mint: firmMint, owner: feeWallet, amountRaw: t.amount, decimals: t.decimals, tokenProgram: prog }));
      total += Number(t.uiAmount || 0); decimals = t.decimals;
    }
    if (!ixs.length) out.burn = { skipped: 'no $FIRM in the fee wallet' };
    else if (dry) out.burn = { would_burn: total };
    else {
      const { blockhash } = await getLatestBlockhash();
      const msg = new TransactionMessage({ payerKey: kp.publicKey, recentBlockhash: blockhash, instructions: [...ixs, memoIx(`${BURN_MEMO_TAG} ${total}`)] }).compileToV0Message();
      const tx = new VersionedTransaction(msg); tx.sign([kp]);
      out.burn = { burned: total, decimals, sig: await sendAndConfirm(tx) };
    }
    out.firm_left = (await tokenUiBalance(feeWallet, firmMint)).ui;
    send(res, 200, out);
  } catch (e) { fail(res, e); }
}
