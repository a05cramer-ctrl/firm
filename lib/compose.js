// Turn a route's swap instructions into the FIRM transaction:
//   [compute budget] [route ixs, swap ix carries the jitodontfront marker] [Jito tip] [FIRM fee] [memo]
// Pure: no network. Works on decompiled TransactionInstructions so it is identical for
// PumpPortal (decompiled from its serialized tx) and Jupiter (instruction JSON).
import {
  PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction, ComputeBudgetProgram,
} from '@solana/web3.js';
import {
  DONT_FRONT, DONT_FRONT_PREFIX, PUMP_PROGRAM, PUMP_AMM_PROGRAM, JUPITER_V6_PROGRAM, MEMO_PROGRAM,
  COMPUTE_BUDGET_PROGRAM, MAX_TX_BYTES, JITO_TIP_ACCOUNTS, MAX_TIP_LAMPORTS,
} from './constants.js';

export class ComposeError extends Error {
  constructor(code, msg) { super(msg); this.code = code; }
}

const SWAP_PROGRAMS = new Set([PUMP_PROGRAM, PUMP_AMM_PROGRAM, JUPITER_V6_PROGRAM]);

/** Index of the swap instruction: first ix of a known swap program, else `hint`. */
export function findSwapIx(ixs, hint = -1) {
  const i = ixs.findIndex((ix) => SWAP_PROGRAMS.has(ix.programId.toBase58()));
  if (i >= 0) return i;
  if (hint >= 0 && hint < ixs.length) return hint;
  throw new ComposeError('NO_SWAP_IX', 'could not find the swap instruction');
}

export const isDontFrontKey = (pk) => pk.toBase58().startsWith(DONT_FRONT_PREFIX);

/** Copy of `ix` with the dontfront marker appended read-only, non-signer (no-op if already there). */
export function withDontFront(ix) {
  if (ix.keys.some((k) => isDontFrontKey(k.pubkey))) return ix;
  return new TransactionInstruction({
    programId: ix.programId,
    data: Buffer.from(ix.data),
    keys: [...ix.keys, { pubkey: new PublicKey(DONT_FRONT), isSigner: false, isWritable: false }],
  });
}

export function memoIx(text) {
  return new TransactionInstruction({ programId: new PublicKey(MEMO_PROGRAM), keys: [], data: Buffer.from(text, 'utf8') });
}

/** Compute-unit limit (if any) set by a ComputeBudget SetComputeUnitLimit (discriminator 2). */
export function readCuLimit(ixs) {
  for (const ix of ixs) {
    if (ix.programId.toBase58() !== COMPUTE_BUDGET_PROGRAM) continue;
    const d = Buffer.from(ix.data);
    if (d[0] === 2 && d.length >= 5) return d.readUInt32LE(1);
  }
  return null;
}

function setCuLimit(ixs, units) {
  const out = ixs.filter((ix) => !(ix.programId.toBase58() === COMPUTE_BUDGET_PROGRAM && Buffer.from(ix.data)[0] === 2));
  out.unshift(ComputeBudgetProgram.setComputeUnitLimit({ units }));
  return out;
}

/**
 * @param {object} o
 * @param {PublicKey|string} o.payer
 * @param {string} o.recentBlockhash
 * @param {TransactionInstruction[]} o.routeIxs  instructions from the router (compute budget included, if any)
 * @param {AddressLookupTableAccount[]} [o.lookupTables]
 * @param {'swap'|'tip'} [o.markerOn='swap']  where the jitodontfront account goes
 * @param {string} o.tipAccount   Jito tip account
 * @param {number} o.tipLamports
 * @param {string} [o.feeWallet]  FIRM fee wallet (omit only for a fee-less pre-simulation)
 * @param {number} [o.feeLamports]
 * @param {string} [o.memo]
 * @param {number} [o.extraCu=30000]  CU headroom added to an existing limit for our extra ixs
 * @param {number} [o.cuLimit]  explicit CU limit (overrides)
 * @returns {{tx: VersionedTransaction, ixs: TransactionInstruction[], swapIndex:number, bytes:number, memo:boolean}}
 */
export function composeFirmTx(o) {
  const payer = new PublicKey(o.payer);
  if (!JITO_TIP_ACCOUNTS.includes(o.tipAccount)) throw new ComposeError('TIP_ACCOUNT', 'not a Jito tip account');
  if (!Number.isInteger(o.tipLamports) || o.tipLamports <= 0 || o.tipLamports > MAX_TIP_LAMPORTS) throw new ComposeError('TIP', 'bad tip amount');
  const tables = o.lookupTables || [];
  const tipIn = tables.some((t) => t.state.addresses.some((a) => a.toBase58() === o.tipAccount));
  if (tipIn) throw new ComposeError('TIP_IN_ALT', 'tip account is inside a lookup table');

  let ixs = o.routeIxs.map((ix) => new TransactionInstruction({ programId: ix.programId, keys: ix.keys.map((k) => ({ ...k })), data: Buffer.from(ix.data) }));
  // No router-supplied dontfront markers of other shapes: strip and re-add ours.
  ixs = ixs.map((ix) => (ix.keys.some((k) => isDontFrontKey(k.pubkey)) ? new TransactionInstruction({ programId: ix.programId, data: Buffer.from(ix.data), keys: ix.keys.filter((k) => !isDontFrontKey(k.pubkey)) }) : ix));
  const swapIndex = findSwapIx(ixs, o.swapHint ?? -1);

  const tipIx = SystemProgram.transfer({ fromPubkey: payer, toPubkey: new PublicKey(o.tipAccount), lamports: o.tipLamports });
  const markerOn = o.markerOn || 'swap';
  if (markerOn === 'swap') ixs[swapIndex] = withDontFront(ixs[swapIndex]);
  const swapObj = ixs[swapIndex];
  const extra = [markerOn === 'tip' ? withDontFront(tipIx) : tipIx];
  if (o.feeWallet && o.feeLamports > 0) {
    extra.push(SystemProgram.transfer({ fromPubkey: payer, toPubkey: new PublicKey(o.feeWallet), lamports: o.feeLamports }));
  }
  ixs = [...ixs, ...extra];

  const cur = readCuLimit(ixs);
  if (o.cuLimit) ixs = setCuLimit(ixs, o.cuLimit);
  else if (cur != null) ixs = setCuLimit(ixs, Math.min(1_400_000, cur + (o.extraCu ?? 30_000)));

  const compile = (list) => {
    const m = new TransactionMessage({ payerKey: payer, recentBlockhash: o.recentBlockhash, instructions: list }).compileToV0Message(tables);
    return new VersionedTransaction(m);
  };
  let withMemo = false;
  let tx;
  if (o.memo) {
    const t = compile([...ixs, memoIx(o.memo)]);
    if (t.serialize().length <= MAX_TX_BYTES) { tx = t; withMemo = true; ixs = [...ixs, memoIx(o.memo)]; }
  }
  if (!tx) tx = compile(ixs);
  const bytes = tx.serialize().length;
  if (bytes > MAX_TX_BYTES) throw new ComposeError('TOO_LARGE', `transaction would be ${bytes} bytes (max ${MAX_TX_BYTES})`);
  if (tx.message.header.numRequiredSignatures !== 1) throw new ComposeError('MULTISIG', 'route needs more than one signer');
  return { tx, ixs, swapIndex: ixs.indexOf(swapObj), bytes, memo: withMemo };
}

/** Decompile any (legacy or v0) tx with its lookup tables. */
export function decompile(tx, lookupTables = []) {
  return TransactionMessage.decompile(tx.message, tx.version === 'legacy' ? undefined : { addressLookupTableAccounts: lookupTables });
}

/** Instruction JSON (Jupiter format) -> TransactionInstruction. */
export function ixFromJson(j) {
  return new TransactionInstruction({
    programId: new PublicKey(j.programId),
    keys: (j.accounts || []).map((a) => ({ pubkey: new PublicKey(a.pubkey), isSigner: !!a.isSigner, isWritable: !!a.isWritable })),
    data: Buffer.from(j.data || '', 'base64'),
  });
}
