# FIRM backend: the buy button that never gets sandwiched

Non-custodial. The server builds and simulates an unsigned transaction. The browser checks it, the user's wallet signs it (Wallet Standard `solana:signTransaction`, sign only), and the server relays it to Jito. No private key ever reaches the server, except the optional `FEE_WALLET_SECRET` used by `/api/burn`.

## Layout (Vercel Hobby)
- `public/` is the static site: `index.html`, `app.js` (prebuilt bundle), `config.js` (`window.FIRM_CFG`) and `style.css`.
- `api/*.js` holds 5 prebuilt CommonJS functions (coin, build, send, stats, burn), with deps inlined. Vercel runs no build.
- `functions-src/`, `src/` and `lib/` hold the sources. `npm run bundle` rebuilds `public/app.js` and `api/*.js`. `npm test` bundles and then runs the offline tests.
- `vercel.json` has function durations, a daily cron for `/api/burn` and security headers. It has no buildCommand or installCommand.
- `engines.node` is 22.x. The `rpc-websockets → uuid 11.1.0` override is set.

## The trade, step by step
1. **Coin.** `GET /api/coin?mint=` returns name, symbol and image (Helius DAS), price, and venue:
   - `pump`: the pump.fun bonding-curve PDA exists and `complete=false`. Price comes from virtual reserves, plus % to graduation.
   - `pump-amm`: the canonical PumpSwap pool PDA exists (graduated). Price comes from the pool vault balances.
   - `jupiter`: anything else. Price comes from the Jupiter price API.
   - `GET /api/coin?owner=` returns holdings for sells, the SOL balance and the $FIRM holder tier.
2. **Build (`POST /api/build`).** Slippage defaults to 100 bps. The range is 50–300 bps. Anything above 300 bps is refused with `SLIPPAGE_CAP`.
   - The route is PumpPortal `trade-local` (`pool: pump | pump-amm`, `slippage` = bps/100) for pump.fun and PumpSwap coins. Everything else goes through Jupiter Swap API v2 `/build`, with v1 `/quote` + `/swap-instructions` as a fallback.
   - The route's instructions are decompiled. We append, in order:
     - the **`jitodontfront111111111111111111111111111111`** account, read-only and non-signer, to the **swap instruction**;
     - a **Jito tip**: a SystemProgram transfer to a random Jito tip account, never placed in an ALT. Its amount is the tip-floor p50, clamped to 0.00001–0.001 SOL, with 0.0001 SOL as the default;
     - the **FIRM fee**: a SystemProgram transfer of `floor(value × bps / 10000)` lamports to `FEE_WALLET`. That is 50 bps, or 25 bps if the wallet holds ≥ 1,000,000 $FIRM. The server reads that balance from `FIRM_MINT`. The trade value is the SOL in for buys and the simulated SOL out for sells;
     - a memo: `FIRM1 b|s v=<value> q=<quote> a=<attempt> s=<bps> f=<feeBps>`. It is dropped if the tx would exceed 1232 bytes;
     - an existing compute-unit limit is raised by 30k for these extra instructions. If the route has none, the limit is set from the simulation.
   - **Simulated twice before any signature.** Pass 1 has no fee and reads the quote: tokens out from the user's ATA post-state, or SOL out from the owner's post-lamports. Pass 2 simulates the final tx.
   - A slippage error in simulation returns `409 SLIPPAGE`.
   - If the swap program rejects the extra account, the marker moves to the tip instruction. Jito accepts the marker on *any* instruction. The live log shows "marker on swap ix" or "marker on tip ix".
   - The server-side inspector checks the result before returning it:
     - program allowlist;
     - exactly one fee transfer of the exact amount, and exactly one tip;
     - marker present and read-only;
     - the slippage bytes in the swap ix are no wider than bps + 1.5% fee headroom. For pump buys that is max_sol_cost, for sells min_out, and for Jupiter `route` the slippage_bps;
     - SOL leaving the wallet besides tip and fee is limited to the trade.
3. **Browser check (`lib/verify.js`).** Before the wallet opens, the browser re-runs the same inspector on the returned tx with `config.js` `FEE_WALLET`. It also checks bps, side and size, and that the fee rate is 50 or 25 and the fee is the exact amount. On any mismatch it shows "Refused to sign".
4. **Send (`POST /api/send`).** The server re-inspects the **signed** tx. It reads the ALTs from chain for this and checks the fee against the memo's value and rate.
   - It then relays to `https://mainnet.block-engine.jito.wtf/api/v1/transactions?bundleOnly=true` (`sendTransaction`, base64; `JITO_UUID` is optional).
   - If Jito errors (429, timeout, error), it falls back to Helius `sendTransaction` (skipPreflight, maxRetries 0).
   - `GET /api/send?sig=&lvbh=&owner=&mint=` returns `pending`, `landed` (success plus a fill, or a failure classified as `SLIPPAGE`/`OTHER`), or `expired` (block height past `lastValidBlockHeight`).
5. **Retries (`lib/attempts.js`).** The loop allows at most 3 attempts. **The same bps is sent every time.** A retry happens after a simulated slippage miss, an on-chain slippage failure, or a tx that expired without landing. Any other failure stops the loop.
   - Live lines look like `Attempt 2/3 · price moved 1.8% · waiting for your signature`.
   - **Every attempt needs a fresh wallet signature. Nothing is pre-signed.** A retry exists because the price moved, so it must be a new transaction at the new price with a new blockhash. Pre-signing variants at the old price would not help. Pre-signing several live variants could fill twice.
   - A tx that did not land is retried only after its blockhash has expired (~60–90 s worst case), so the earlier attempt can never fill as well.
6. **Result card.** It shows:
   - quoted vs filled price;
   - realized slippage: (quote − filled)/quote. Negative means better than quoted;
   - tokens or SOL received;
   - FIRM fee, Jito tip and attempts;
   - a Solscan link;
   - "What a 20% slippage trade would have risked": the max-loss bound `value × 20%` vs `value × your bps`. This is labelled as a bound, not a bot's take.
7. **Stats (`GET /api/stats`, cached 60 s).** Built only from the fee wallet's Helius enhanced-transaction history. A trade counts only if it has the FIRM memo and a fee transfer from the trader to `FEE_WALLET`. The fields are:
   - `trades_routed`, `buys`, `sells`
   - `volume_sol`: from the memo
   - `avg_realized_slippage_pct`: memo quote vs the actual balance change
   - `retries`: from the memo attempt
   - `fee_sol_from_trades`, `fee_wallet_sol_received`: all inflows
   - `firm_bought`: $FIRM received in fee-wallet-signed txs
   - `firm_burned`: Burn/BurnChecked of `FIRM_MINT`
   - `burn_txs`, `recent_trades`
   With no `FEE_WALLET`/key or no activity, every value is zero or null. The scan is in memory: a cold instance reads ≤ 3,000 txs (`partial_history: true` if it hits that cap). No database is used.
8. **Burn (`/api/burn`, Vercel cron daily 14:17 UTC).**
   - It requires `Authorization: Bearer $CRON_SECRET`. It does nothing (and says why) unless `FEE_WALLET_SECRET` and `FIRM_MINT` are set, and the secret must belong to `FEE_WALLET`.
   - It swaps fee-wallet SOL above `BURN_RESERVE_SOL` (default 0.02) for $FIRM via Jupiter at 3%, with jitodontfront and a tip.
   - It then BurnChecks **all** $FIRM in the fee wallet, with the memo `FIRMBURN`.
   - `?dry=1` reports what it would do.

## Env vars
| var | needed | what |
|---|---|---|
| `HELIUS_API_KEY` | yes | RPC, simulation, DAS metadata, enhanced txs (stats) |
| `FEE_WALLET` | yes, to trade | Where every FIRM fee goes. Must equal `FEE_WALLET` in `public/config.js`, otherwise the UI shows "Trading is off". |
| `FIRM_MINT` | after launch | Holder discount (≥ 1,000,000 → 0.25%), bought/burned stats, `/api/burn` |
| `CRON_SECRET` | for burn | Guards `/api/burn` (Vercel cron sends it automatically) |
| `FEE_WALLET_SECRET` | optional | base58 or JSON byte array. Only `/api/burn` uses it. Leave it unset to buy and burn by hand. |
| `JUP_API_KEY` | recommended | Uses `api.jup.ag` with `x-api-key`. Without it the app tries the keyless `lite-api.jup.ag`. |
| `JITO_UUID` | optional | `x-jito-auth` for higher Jito rate limits |
| `JITO_TIP_LAMPORTS` | optional | A fixed tip instead of the tip-floor p50 (clamped 10,000–1,000,000) |
| `PRIORITY_FEE_SOL` | optional | PumpPortal `priorityFee`, default 0.00005 |
| `BURN_RESERVE_SOL` | optional | SOL the burn job leaves in the fee wallet, default 0.02 |

`public/config.js`: `window.FIRM_CFG = {NAME:"FIRM",TICKER:"FIRM",CA:"",CHAIN:"solana",PAD:"pump.fun",X:"",BUY:"",CHART:"",FEE_WALLET:"",SLIPPAGE_BPS:100}`. With `FEE_WALLET` empty the page shows "Trading is off: no fee wallet is set in config.js." and the button is disabled.

## Verified offline (30 tests, `npm test`)
- **Fee math:** exact integer lamports at 50/25 bps, cross-checked against BigInt; clamp; the 20% loss bound.
- **Holder discount:** `feeBpsFor` at the edges. Through the real `api/build.js` with a mocked network, 1.2M $FIRM gives 25 bps and 0.25%, and 999,999 gives 50 bps.
- **jitodontfront:**
  - the pubkey is valid and has the prefix;
  - it is the last key of the pump swap ix, read-only and non-signer, and a static key in the read-only-unsigned section (also when the route uses an ALT);
  - it is present on a Jupiter route ix;
  - the tip-ix fallback works;
  - it is never added twice;
  - the inspector refuses a missing or writable marker.
- **Slippage never widened:**
  - the retry loop passes identical bps on all 3 attempts and gives up after 3;
  - a sim-failed attempt never asks for a signature;
  - other errors stop the loop;
  - bps > 300 is refused;
  - the swap-ix guard rejects a pump buy with 20% max cost, a low sell min-out, and a Jupiter route with 2000 bps;
  - PumpPortal receives `slippage: 1`.
- **Fee transfer:** exactly one payer → FEE_WALLET transfer of the exact lamports, after the swap; one tip; one signer; ≤ 1232 bytes; memo fits. The inspector catches a wrong amount, a missing fee, a duplicate fee and an extra drain. The browser `verifyBuilt` refuses a wrong fee wallet, rate, bps or size.
- **Prebuilt functions with a mocked network:**
  - `/api/build`: bonding-curve and PumpSwap buys, 409 on a simulated slippage miss, marker fallback, 503 without FEE_WALLET;
  - `/api/send`: Jito `bundleOnly` base64 request, Helius fallback on 429, refuses unsigned txs and txs without the right fee;
  - `/api/send` status: pending and expired;
  - `/api/burn`: auth, no-secret, key mismatch, dry run;
  - `/api/stats`: zeros, and aggregation from Helius pages;
  - `/api/coin?config`.
- **Stats aggregation:** trades, volume, retries, average realized slippage, bought and burned; failed txs and stray transfers are ignored.
- **Loading:** all `api/*.js` load with `node --no-experimental-require-module`. `vercel build --yes` passes (5 functions plus the cron).
- **Headless browser run:**
  - the "Trading is off" state;
  - a full buy flow with a fake Wallet Standard wallet: attempt 1 misses in simulation, attempt 2 re-quotes at the same 100 bps, one signature, result card filled;
  - no JS errors.

The fixtures are **synthetic**. They were built to the documented layouts and not captured from mainnet, because the sandbox has no mainnet access.

## NOT verified live
1. **Jito relay from Vercel.** Not checked: that `sendTransaction?bundleOnly=true` accepts these txs, the public rate limits from shared Vercel IPs (429s fall back to Helius), and landing rate at the chosen tip. A tx sent via the Helius fallback still carries the marker, but it has no `bundleOnly` revert protection.
2. **The extra account on pump.fun / PumpSwap swap instructions.** Anchor programs normally ignore trailing accounts, and the tip-ix fallback exists. Whether Jito honours the marker equally on the tip ix is per Jito docs ("any instruction") but not observed.
3. **PumpPortal trade-local real output.** Not checked: legacy vs v0, ALTs, the compute-budget ixs, and whether its txs use programs outside the allowlist or a different buy layout (e.g. `buy_exact_sol_in`) or their own fee transfer. If a real tx is refused, the error names the program or check. Add it in `lib/inspect.js` after checking.
4. **Jupiter.** Not checked: the Swap API v2 `/build` response fields (`addressesByLookupTableAddress`, the out-amount field name), whether keyless `lite-api` still works, and the v2 instruction byte layout. The slippage bytes are decoded only for v6 `route`/`shared_accounts_route`. Other layouts rely on the request bps plus simulation, and the UI notes that.
5. **Helius.** Not checked: that `simulateTransaction` returns the `accounts` post-state, and whether the simulated payer lamports already include the tx fee. That affects the sell quote by about the network fee. Also unchecked: the enhanced-tx JSON shape (memo data base58, `tokenBalanceChanges`, inner instructions for burns) and the `api-mainnet.helius-rpc.com` vs `api.helius.xyz` host.
6. **On-chain layouts.** Not checked: the canonical PumpSwap pool PDA seeds, the pool vault offsets, the bonding-curve field offsets, and the 793.1M initial real-token constant used for "% to graduation".
7. **Wallets.** Not checked: Phantom and Solflare `solana:signTransaction` with v0 txs via Wallet Standard, the legacy `window.phantom.solana` fallback, and that wallets do not broadcast on sign-only.
8. **Sell math.** Received SOL is the wallet SOL change plus network fee, tip and FIRM fee. If the route closes the token account on a 100% sell, the ~0.002 SOL rent refund makes the realized slippage look ~0.002 SOL better.
9. **Browser trust.** The browser decompiles v0 txs with the lookup-table contents the server returned. The wallet resolves the real ALTs itself, and `/api/send` re-reads them from chain.
10. **Burn job.** Not checked: a Jupiter route to $FIRM while it is still on the bonding curve, and Vercel cron delivery on Hobby (once per day).
11. **Stats at scale.** A cold instance counts at most 3,000 fee-wallet txs until a persistent store is added.

## First live test
1. Set `HELIUS_API_KEY` and `FEE_WALLET` (plus `JUP_API_KEY`), and put the same `FEE_WALLET` in `public/config.js`. Deploy. `GET /api/coin?config` should return `trading: true`.
2. `GET /api/coin?mint=<a coin still on the pump.fun curve>` should return `venue: "pump"`. A graduated coin should return `venue: "pump-amm"`.
3. Make a **0.01 SOL buy at 1% on a bonding-curve coin.** In the live log, expect "marker on swap ix" and "sent via Jito". On Solscan, check:
   - the pump buy ix's last account is `jitodontfront1111…`, read-only;
   - a 0.00005 SOL transfer to FEE_WALLET;
   - one Jito tip;
   - the `FIRM1` memo.
   Then check the result card numbers against Solscan.
4. Do the same 0.01 SOL buy on a **graduated PumpSwap coin**, and one on a non-pump token (Jupiter route).
5. Sell 100% of each (sell path, PumpPortal `"100%"`, Jupiter raw amount).
6. `GET /api/stats` should show the trades, volume and realized slippage.
7. `curl -H "Authorization: Bearer $CRON_SECRET" "/api/burn?dry=1"`.
