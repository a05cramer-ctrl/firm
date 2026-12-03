// Offline fixtures. These are SYNTHETIC: built locally to the documented on-chain layouts
// (pump.fun / PumpSwap anchor ix layout, Jupiter swap-instructions JSON, Helius enhanced tx JSON).
// They were not captured from mainnet (the sandbox has no mainnet access).
import {
  Keypair, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction, ComputeBudgetProgram,
  AddressLookupTableAccount,
} from '@solana/web3.js';
import bs58 from 'bs58';
import {
  PUMP_PROGRAM, PUMP_AMM_PROGRAM, JUPITER_V6_PROGRAM, TOKEN_PROGRAM, ATA_PROGRAM, SYSTEM_PROGRAM, WSOL_MINT, MEMO_PROGRAM,
  JITO_TIP_ACCOUNTS,
} from '../lib/constants.js';

export const owner = Keypair.fromSeed(Uint8Array.from({ length: 32 }, (_, i) => i + 1));
export const feeWallet = Keypair.fromSeed(Uint8Array.from({ length: 32 }, (_, i) => 200 - i));
export const mint = new PublicKey('9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin'); // any valid key
export const firmMint = new PublicKey('4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R');
export const BLOCKHASH = 'EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N';
const rnd = (n) => Keypair.fromSeed(Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + n) % 256)).publicKey;

const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const disc = (hex) => Buffer.from(hex, 'hex');

/** pump.fun buy(amount, max_sol_cost) with a pump-shaped account list. */
export function pumpBuyIx({ tokens = 35_000_000_000, maxSolCost }) {
  const keys = [
    rnd(1), rnd(2), mint, rnd(3) /* curve */, rnd(4), rnd(5), owner.publicKey, new PublicKey(SYSTEM_PROGRAM), new PublicKey(TOKEN_PROGRAM), rnd(6), rnd(7), new PublicKey(PUMP_PROGRAM),
  ].map((pubkey, i) => ({ pubkey, isSigner: i === 6, isWritable: [1, 3, 4, 5, 6, 9].includes(i) }));
  return new TransactionInstruction({ programId: new PublicKey(PUMP_PROGRAM), keys, data: Buffer.concat([disc('66063d1201daebea'), u64(tokens), u64(maxSolCost)]) });
}
export function pumpSellIx({ tokens, minSolOut, program = PUMP_PROGRAM }) {
  const keys = [rnd(1), rnd(2), mint, rnd(3), rnd(4), rnd(5), owner.publicKey].map((pubkey, i) => ({ pubkey, isSigner: i === 6, isWritable: i !== 2 }));
  return new TransactionInstruction({ programId: new PublicKey(program), keys, data: Buffer.concat([disc('33e685a4017f83ad'), u64(tokens), u64(minSolOut)]) });
}
function ataIdempotent() {
  return new TransactionInstruction({
    programId: new PublicKey(ATA_PROGRAM), data: Buffer.from([1]),
    keys: [owner.publicKey, rnd(9), owner.publicKey, mint, new PublicKey(SYSTEM_PROGRAM), new PublicKey(TOKEN_PROGRAM)].map((pubkey, i) => ({ pubkey, isSigner: i === 0, isWritable: i < 2 })),
  });
}

/** A PumpPortal-style trade-local response: v0 tx, compute budget, ATA, pump buy. */
export function pumpPortalBuyTx({ solIn = 100_000_000, slippageBps = 100, withAlt = false } = {}) {
  const ixs = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: 120_000 }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 400_000 }),
    ataIdempotent(),
    pumpBuyIx({ maxSolCost: Math.floor(solIn * (1 + slippageBps / 10000)) }),
  ];
  const tables = withAlt ? [altFixture()] : [];
  const msg = new TransactionMessage({ payerKey: owner.publicKey, recentBlockhash: BLOCKHASH, instructions: ixs }).compileToV0Message(tables);
  return { tx: new VersionedTransaction(msg), ixs, tables };
}
export function altFixture() {
  return new AddressLookupTableAccount({
    key: rnd(50),
    state: { deactivationSlot: BigInt('18446744073709551615'), lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, authority: undefined, addresses: [rnd(1), rnd(2), rnd(4), rnd(5), rnd(6), rnd(7), new PublicKey(TOKEN_PROGRAM), new PublicKey(SYSTEM_PROGRAM)] },
  });
}

/** Jupiter swap-instructions JSON (route ix with ... in_amount, quoted_out, slippage_bps u16, platform_fee_bps u8). */
export function jupiterInstructionsJson({ inAmount = 100_000_000, quotedOut = 5_000_000_000, slippageBps = 100 } = {}) {
  const tail = Buffer.alloc(19);
  tail.writeBigUInt64LE(BigInt(inAmount), 0); tail.writeBigUInt64LE(BigInt(quotedOut), 8); tail.writeUInt16LE(slippageBps, 16); tail[18] = 0;
  const data = Buffer.concat([disc('e517cb977ae3ad2a'), Buffer.from([1, 0, 0, 0, 7, 100, 0, 1]), tail]);
  const acc = (pk, w = false, s = false) => ({ pubkey: pk.toBase58(), isWritable: w, isSigner: s });
  return {
    computeBudgetInstructions: [{ programId: ComputeBudgetProgram.programId.toBase58(), accounts: [], data: Buffer.from([3, ...u64(100_000)]).toString('base64') }],
    setupInstructions: [{ programId: ATA_PROGRAM, accounts: [acc(owner.publicKey, true, true), acc(rnd(20), true), acc(owner.publicKey), acc(new PublicKey(WSOL_MINT)), acc(new PublicKey(SYSTEM_PROGRAM)), acc(new PublicKey(TOKEN_PROGRAM))], data: Buffer.from([1]).toString('base64') }],
    swapInstruction: { programId: JUPITER_V6_PROGRAM, accounts: [acc(new PublicKey(TOKEN_PROGRAM)), acc(owner.publicKey, false, true), acc(rnd(20), true), acc(rnd(21), true), acc(rnd(22)), acc(mint), acc(rnd(23), true)], data: data.toString('base64') },
    cleanupInstruction: { programId: TOKEN_PROGRAM, accounts: [acc(rnd(20), true), acc(owner.publicKey, true), acc(owner.publicKey, false, true)], data: Buffer.from([9]).toString('base64') },
    otherInstructions: [],
    addressLookupTableAddresses: [],
  };
}

// ---- raw account data for mocked RPC ----
export function mintAccountData(decimals = 6) { const b = Buffer.alloc(82); b.writeUInt32LE(0, 0); b[44] = decimals; b[45] = 1; return b; }
export function curveAccountData({ vTok = 1_000_000_000_000_000, vSol = 30_000_000_000, realTok = 700_000_000_000_000, complete = false } = {}) {
  const b = Buffer.alloc(81);
  disc('17b7f83760d8ac60').copy(b, 0);
  b.writeBigUInt64LE(BigInt(vTok), 8); b.writeBigUInt64LE(BigInt(vSol), 16); b.writeBigUInt64LE(BigInt(realTok), 24);
  b.writeBigUInt64LE(0n, 32); b.writeBigUInt64LE(1_000_000_000_000_000n, 40); b[48] = complete ? 1 : 0;
  return b;
}
export function tokenAccountData(amount, m = mint, o = owner.publicKey) {
  const b = Buffer.alloc(165); m.toBuffer().copy(b, 0); o.toBuffer().copy(b, 32); b.writeBigUInt64LE(BigInt(amount), 64); b[108] = 1; return b;
}

// ---- Helius enhanced transactions (shape per Helius docs) ----
const memoData = (t) => bs58.encode(Buffer.from(t, 'utf8'));
export function enhancedTrade({ sig, payer, side, valueLamports, quoteOut, attempt = 1, filled, feeLamports, tip = 100_000, txFee = 5000, fw }) {
  const natives = [
    { fromUserAccount: payer, toUserAccount: JITO_TIP_ACCOUNTS[0], amount: tip },
    { fromUserAccount: payer, toUserAccount: fw, amount: feeLamports },
  ];
  const accountData = side === 'buy'
    ? [{ account: payer, nativeBalanceChange: -(valueLamports + tip + feeLamports + txFee), tokenBalanceChanges: [] }, { account: 'ATA1', nativeBalanceChange: 0, tokenBalanceChanges: [{ userAccount: payer, mint: mint.toBase58(), rawTokenAmount: { tokenAmount: String(filled), decimals: 6 } }] }]
    : [{ account: payer, nativeBalanceChange: filled - tip - feeLamports - txFee, tokenBalanceChanges: [] }];
  return {
    signature: sig, timestamp: 1764700000, feePayer: payer, fee: txFee, transactionError: null, nativeTransfers: natives, tokenTransfers: [], accountData,
    instructions: [{ programId: PUMP_PROGRAM, data: '', accounts: [], innerInstructions: [] }, { programId: MEMO_PROGRAM, data: memoData(`FIRM1 ${side === 'buy' ? 'b' : 's'} v=${valueLamports} q=${quoteOut} a=${attempt} s=100 f=50`), accounts: [], innerInstructions: [] }],
  };
}
export function enhancedBurn({ sig, fw, firm, raw }) {
  const d = Buffer.alloc(10); d[0] = 15; d.writeBigUInt64LE(BigInt(raw), 1); d[9] = 6;
  return {
    signature: sig, timestamp: 1764700500, feePayer: fw, fee: 5000, transactionError: null, nativeTransfers: [], tokenTransfers: [],
    accountData: [{ account: 'FIRMATA', nativeBalanceChange: 0, tokenBalanceChanges: [{ userAccount: fw, mint: firm, rawTokenAmount: { tokenAmount: String(-raw), decimals: 6 } }] }],
    instructions: [{ programId: TOKEN_PROGRAM, data: bs58.encode(d), accounts: ['FIRMATA', firm, fw], innerInstructions: [] }],
  };
}
export function enhancedBuyback({ sig, fw, firm, raw, sol }) {
  return {
    signature: sig, timestamp: 1764700400, feePayer: fw, fee: 5000, transactionError: null,
    nativeTransfers: [{ fromUserAccount: fw, toUserAccount: 'POOL', amount: sol }], tokenTransfers: [],
    accountData: [{ account: 'FIRMATA', nativeBalanceChange: 0, tokenBalanceChanges: [{ userAccount: fw, mint: firm, rawTokenAmount: { tokenAmount: String(raw), decimals: 6 } }] }],
    instructions: [{ programId: JUPITER_V6_PROGRAM, data: '', accounts: [], innerInstructions: [] }],
  };
}
