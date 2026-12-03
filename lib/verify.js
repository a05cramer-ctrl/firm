// Browser-side check of what /api/build returned, before the wallet is asked to sign.
import { PublicKey, VersionedTransaction, AddressLookupTableAccount } from '@solana/web3.js';
import { decompile } from './compose.js';
import { inspectFirmTx } from './inspect.js';
import { feeLamports } from './fee.js';
import { FEE_BPS, HOLDER_FEE_BPS } from './constants.js';

export function tablesFromJson(list = []) {
  return list.map((t) => new AddressLookupTableAccount({
    key: new PublicKey(t.key),
    state: { deactivationSlot: BigInt('18446744073709551615'), lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, authority: undefined, addresses: t.addresses.map((a) => new PublicKey(a)) },
  }));
}

/**
 * @param {object} built   /api/build response
 * @param {{owner:string, feeWallet:string, bps:number, side:'buy'|'sell', amountLamports?:number}} want
 */
export function verifyBuilt(built, want) {
  const problems = [];
  if (built.bps !== want.bps) problems.push(`server used ${built.bps} bps, you chose ${want.bps}`);
  if (built.side !== want.side) problems.push('side changed');
  if (![FEE_BPS, HOLDER_FEE_BPS].includes(built.feeBps)) problems.push(`unexpected fee rate ${built.feeBps} bps`);
  if (want.side === 'buy' && want.amountLamports != null && built.valueLamports !== want.amountLamports) problems.push('trade size changed');
  const expectedFee = feeLamports(built.valueLamports, built.feeBps);
  if (built.feeLamports !== expectedFee) problems.push(`fee ${built.feeLamports} != ${expectedFee}`);
  const tx = VersionedTransaction.deserialize(Buffer.from(built.tx, 'base64'));
  const tables = tablesFromJson(built.lookupTables);
  const msg = decompile(tx, tables);
  const chk = inspectFirmTx(msg, {
    owner: want.owner, feeWallet: want.feeWallet, feeLamports: expectedFee, side: want.side,
    tradeLamports: want.side === 'buy' ? built.valueLamports : 0, bps: want.bps, simOut: built.quoteOut,
  });
  problems.push(...chk.problems);
  return { ok: problems.length === 0, problems, tx, check: chk };
}
