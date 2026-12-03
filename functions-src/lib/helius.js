// Helius key + enhanced-transactions API. No @solana/web3.js here (keeps /api/stats light).
import { env, fetchJson, httpError } from './http.js';

export function heliusKey() {
  const k = env('HELIUS_API_KEY');
  if (!k) throw httpError(503, 'NO_HELIUS', 'HELIUS_API_KEY is not set on the server');
  return k;
}
export const rpcUrl = () => `https://mainnet.helius-rpc.com/?api-key=${heliusKey()}`;

/** Helius enhanced transactions for an address, newest first. */
export async function enhancedPage(address, before) {
  const k = heliusKey();
  const qs = `api-key=${k}&limit=100${before ? `&before=${before}` : ''}`;
  try {
    return await fetchJson(`https://api-mainnet.helius-rpc.com/v0/addresses/${address}/transactions?${qs}`, {}, 15000);
  } catch (e) {
    if (e.httpStatus && e.httpStatus !== 404) throw e;
    return fetchJson(`https://api.helius.xyz/v0/addresses/${address}/transactions?${qs}`, {}, 15000);
  }
}
