// Helius RPC / DAS / enhanced-transactions access. Keys only from env.
import { PublicKey, AddressLookupTableAccount } from '@solana/web3.js';
import { fetchJson, httpError } from './http.js';
import { heliusKey, rpcUrl } from './helius.js';
export { heliusKey, rpcUrl, enhancedPage } from './helius.js';
import { TOKEN_PROGRAM, TOKEN_2022_PROGRAM, ATA_PROGRAM } from '../../lib/constants.js';

let rid = 0;
export async function rpc(method, params, timeoutMs = 8000) {
  const j = await fetchJson(rpcUrl(), {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rid, method, params }),
  }, timeoutMs);
  if (j?.error) throw Object.assign(new Error(`${method}: ${j.error.message || JSON.stringify(j.error)}`), { rpcError: j.error });
  return j?.result;
}

export async function getAccounts(pubkeys) {
  const r = await rpc('getMultipleAccounts', [pubkeys, { encoding: 'base64', commitment: 'confirmed' }]);
  return (r?.value || []).map((a) => (a ? { owner: a.owner, lamports: a.lamports, data: Buffer.from(a.data[0], 'base64') } : null));
}

export async function getLatestBlockhash() {
  const r = await rpc('getLatestBlockhash', [{ commitment: 'confirmed' }]);
  return r.value; // {blockhash, lastValidBlockHeight}
}

export async function getLookupTables(keys) {
  if (!keys.length) return [];
  const accts = await getAccounts(keys.map((k) => (typeof k === 'string' ? k : k.toBase58())));
  return accts.map((a, i) => {
    if (!a) throw httpError(502, 'ALT_MISSING', `lookup table ${keys[i]} not found`);
    return new AddressLookupTableAccount({ key: new PublicKey(keys[i]), state: AddressLookupTableAccount.deserialize(a.data) });
  });
}

/** Sum of a wallet's UI balance for one mint (all token accounts, both token programs). */
export async function tokenUiBalance(owner, mint) {
  const r = await rpc('getTokenAccountsByOwner', [owner, { mint }, { encoding: 'jsonParsed', commitment: 'confirmed' }]);
  let ui = 0, raw = 0, decimals = null;
  for (const a of r?.value || []) {
    const t = a.account.data.parsed.info.tokenAmount;
    ui += Number(t.uiAmount || 0); raw += Number(t.amount || 0); decimals = t.decimals;
  }
  return { ui, raw, decimals };
}

export async function holdings(owner) {
  const out = [];
  for (const programId of [TOKEN_PROGRAM, TOKEN_2022_PROGRAM]) {
    const r = await rpc('getTokenAccountsByOwner', [owner, { programId }, { encoding: 'jsonParsed', commitment: 'confirmed' }]);
    for (const a of r?.value || []) {
      const info = a.account.data.parsed.info;
      const t = info.tokenAmount;
      if (Number(t.amount) > 0) out.push({ mint: info.mint, raw: t.amount, ui: Number(t.uiAmount || 0), decimals: t.decimals, tokenProgram: programId });
    }
  }
  return out;
}

export function ata(owner, mint, tokenProgram) {
  return PublicKey.findProgramAddressSync(
    [new PublicKey(owner).toBuffer(), new PublicKey(tokenProgram).toBuffer(), new PublicKey(mint).toBuffer()],
    new PublicKey(ATA_PROGRAM),
  )[0].toBase58();
}

/** DAS getAsset / getAssetBatch → {name, symbol, image, decimals, usd} */
export function assetSummary(a) {
  if (!a) return null;
  const md = a.content?.metadata || {};
  const img = a.content?.links?.image || (a.content?.files || []).find((f) => /image/.test(f.mime || ''))?.uri || a.content?.files?.[0]?.uri || '';
  return {
    mint: a.id, name: md.name || '', symbol: md.symbol || a.token_info?.symbol || '', image: img,
    decimals: a.token_info?.decimals ?? null, usd: a.token_info?.price_info?.price_per_token ?? null,
    tokenProgram: a.token_info?.token_program || null,
  };
}
export async function getAsset(id) { return assetSummary(await rpc('getAsset', { id })); }
export async function getAssetBatch(ids) {
  if (!ids.length) return [];
  const r = await rpc('getAssetBatch', { ids: ids.slice(0, 100) });
  return (r || []).map(assetSummary);
}

