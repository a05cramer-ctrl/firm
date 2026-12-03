// Wallet Standard (Phantom, Solflare, Backpack…): discover, connect, sign (sign only — FIRM
// sends the signed tx itself through Jito, so the wallet must not broadcast it).
const wallets = [];
const listeners = new Set();
const api = Object.freeze({
  register: (...ws) => {
    for (const w of ws) if (!wallets.includes(w)) wallets.push(w);
    listeners.forEach((f) => f());
    return () => {};
  },
});

export function initWalletStandard() {
  window.addEventListener('wallet-standard:register-wallet', ({ detail: callback }) => { try { callback(api); } catch { /* ignore */ } });
  try { window.dispatchEvent(new CustomEvent('wallet-standard:app-ready', { detail: api })); } catch { /* ignore */ }
}

export const onWalletsChanged = (f) => listeners.add(f);

/** Wallets that can sign Solana mainnet transactions. */
export function usableWallets() {
  const list = wallets.filter((w) => w.features?.['solana:signTransaction'] && w.features?.['standard:connect'] && (w.chains || []).some((c) => c.startsWith('solana:')));
  // Legacy injected Phantom without Wallet Standard (old versions).
  if (!list.some((w) => /phantom/i.test(w.name)) && window.phantom?.solana?.isPhantom) list.push(legacyPhantom());
  return list;
}

function legacyPhantom() {
  const p = window.phantom.solana;
  return {
    name: 'Phantom', icon: '', legacy: true, chains: ['solana:mainnet'],
    features: {
      'standard:connect': { connect: async () => { const r = await p.connect(); return { accounts: [{ address: (r?.publicKey || p.publicKey).toBase58() }] }; } },
      'standard:disconnect': { disconnect: () => p.disconnect() },
      'solana:signTransaction': { signTransaction: async ({ transaction }) => {
        const { VersionedTransaction } = await import('@solana/web3.js');
        const signed = await p.signTransaction(VersionedTransaction.deserialize(transaction));
        return [{ signedTransaction: signed.serialize() }];
      } },
    },
  };
}

let current = null; // {wallet, account}

export async function connect(wallet) {
  const r = await wallet.features['standard:connect'].connect();
  const account = (r?.accounts || wallet.accounts || [])[0];
  if (!account) throw new Error('the wallet did not share an account');
  current = { wallet, account };
  return account.address;
}

export async function disconnect() {
  try { await current?.wallet.features['standard:disconnect']?.disconnect(); } catch { /* ignore */ }
  current = null;
}

export const connectedAddress = () => current?.account.address || null;

/** Sign a serialized tx (Uint8Array). Returns the signed serialized tx. */
export async function signTx(bytes) {
  if (!current) throw new Error('connect a wallet first');
  const f = current.wallet.features['solana:signTransaction'];
  const [out] = await f.signTransaction({ account: current.account, transaction: bytes, chain: 'solana:mainnet' });
  return out.signedTransaction;
}
