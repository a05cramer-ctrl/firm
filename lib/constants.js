// Shared constants (browser + functions). No BigInt at module scope.

export const LAMPORTS_PER_SOL = 1_000_000_000;
export const WSOL_MINT = 'So11111111111111111111111111111111111111112';

// Programs
export const PUMP_PROGRAM = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
export const PUMP_AMM_PROGRAM = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
export const SYSTEM_PROGRAM = '11111111111111111111111111111111';
export const MEMO_PROGRAM = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
export const COMPUTE_BUDGET_PROGRAM = 'ComputeBudget111111111111111111111111111111';
export const JUPITER_V6_PROGRAM = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4';

// Jito "don't front" marker (Jito docs + solana.com/docs/defi/mev-protection):
// any valid pubkey that starts with "jitodontfront", added read-only, non-signer,
// to any instruction. Jito's block engine then rejects any bundle that places
// this tx anywhere but index 0, i.e. nobody can bundle a tx in front of it.
export const DONT_FRONT = 'jitodontfront111111111111111111111111111111';
export const DONT_FRONT_PREFIX = 'jitodontfront';

// Jito mainnet tip accounts (getTipAccounts). Never put these in an ALT.
export const JITO_TIP_ACCOUNTS = [
  '96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5',
  'HFqU5x63VTqvQss8hp11i4wVV8bD44PvwucfZ2bU7gRe',
  'Cw8CFyM9FkoMi7K7Crf6HNQqf4uEMzpKw6QNghXLvLkY',
  'ADaUMid9yfUytqMBgopwjb2DTLSokTSzL1zt6iGPaS49',
  'DfXygSm4jCyNCybVYYK6DwvWqjKee8pbDmJGcLWNDXjh',
  'ADuUkR4vqLUMWXxW9gh6D6L8pMSawimctcNZ5pGwDcEt',
  'DttWaMuVvTiduZRnguLF7jNxTgiMBZ1hyAumKUiL2KRL',
  '3AVi9Tg9Uo68tJfuvoKvqKNWKkC5wPdSSdeBnizKZ6jT',
];
export const JITO_BLOCK_ENGINE = 'https://mainnet.block-engine.jito.wtf';
export const JITO_TIP_FLOOR = 'https://bundles.jito.wtf/api/v1/bundles/tip_floor';

// Tip: default 0.0001 SOL, never more than 0.001 SOL (the client refuses above that).
export const DEFAULT_TIP_LAMPORTS = 100_000;
export const MIN_TIP_LAMPORTS = 10_000;
export const MAX_TIP_LAMPORTS = 1_000_000;

// Slippage policy (bps). Default 1%, user range 0.5–3%, hard max 3%.
export const DEFAULT_SLIPPAGE_BPS = 100;
export const MIN_SLIPPAGE_BPS = 50;
export const MAX_SLIPPAGE_BPS = 300;
export const MAX_ATTEMPTS = 3;

// FIRM fee: 0.5% of trade value in SOL; 0.25% for wallets holding >= 1,000,000 $FIRM.
export const FEE_BPS = 50;
export const HOLDER_FEE_BPS = 25;
export const HOLDER_MIN_FIRM = 1_000_000;

export const MIN_TRADE_LAMPORTS = 1_000_000; // 0.001 SOL
export const MAX_TX_BYTES = 1232;
export const MEMO_TAG = 'FIRM1';
export const BURN_MEMO_TAG = 'FIRMBURN';
