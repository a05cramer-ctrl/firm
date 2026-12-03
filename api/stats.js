var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// functions-src/stats.js
var stats_exports = {};
__export(stats_exports, {
  default: () => handler
});
module.exports = __toCommonJS(stats_exports);

// functions-src/lib/http.js
function send(res, status, body, cacheSeconds = 0) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("cache-control", cacheSeconds > 0 ? `public, s-maxage=${cacheSeconds}, stale-while-revalidate=${cacheSeconds}` : "no-store");
  res.end(JSON.stringify(body));
}
function env(name) {
  const v = process.env[name];
  return v && String(v).trim() ? String(v).trim() : "";
}
function fail(res, e) {
  const status = e.status || 500;
  send(res, status, { ok: false, code: e.code || "ERROR", error: e.message || String(e), ...e.extra || {} });
}
function httpError(status, code, message, extra) {
  return Object.assign(new Error(message), { status, code, extra });
}
async function fetchJson(url, opts = {}, timeoutMs = 8e3) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetch(url, { ...opts, signal: ac.signal });
    const text = await r.text();
    let j = null;
    try {
      j = text ? JSON.parse(text) : null;
    } catch {
    }
    if (!r.ok) throw Object.assign(new Error(`${new URL(url).host} ${r.status}: ${text.slice(0, 200)}`), { httpStatus: r.status, body: j });
    return j;
  } finally {
    clearTimeout(t);
  }
}

// functions-src/lib/helius.js
function heliusKey() {
  const k = env("HELIUS_API_KEY");
  if (!k) throw httpError(503, "NO_HELIUS", "HELIUS_API_KEY is not set on the server");
  return k;
}
async function enhancedPage(address, before) {
  const k = heliusKey();
  const qs = `api-key=${k}&limit=100${before ? `&before=${before}` : ""}`;
  try {
    return await fetchJson(`https://api-mainnet.helius-rpc.com/v0/addresses/${address}/transactions?${qs}`, {}, 15e3);
  } catch (e) {
    if (e.httpStatus && e.httpStatus !== 404) throw e;
    return fetchJson(`https://api.helius.xyz/v0/addresses/${address}/transactions?${qs}`, {}, 15e3);
  }
}

// node_modules/base-x/src/esm/index.js
function base(ALPHABET2) {
  if (ALPHABET2.length >= 255) {
    throw new TypeError("Alphabet too long");
  }
  const BASE_MAP = new Uint8Array(256);
  for (let j = 0; j < BASE_MAP.length; j++) {
    BASE_MAP[j] = 255;
  }
  for (let i = 0; i < ALPHABET2.length; i++) {
    const x = ALPHABET2.charAt(i);
    const xc = x.charCodeAt(0);
    if (BASE_MAP[xc] !== 255) {
      throw new TypeError(x + " is ambiguous");
    }
    BASE_MAP[xc] = i;
  }
  const BASE = ALPHABET2.length;
  const LEADER = ALPHABET2.charAt(0);
  const FACTOR = Math.log(BASE) / Math.log(256);
  const iFACTOR = Math.log(256) / Math.log(BASE);
  function encode(source) {
    if (source instanceof Uint8Array) {
    } else if (ArrayBuffer.isView(source)) {
      source = new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
    } else if (Array.isArray(source)) {
      source = Uint8Array.from(source);
    }
    if (!(source instanceof Uint8Array)) {
      throw new TypeError("Expected Uint8Array");
    }
    if (source.length === 0) {
      return "";
    }
    let zeroes = 0;
    let length = 0;
    let pbegin = 0;
    const pend = source.length;
    while (pbegin !== pend && source[pbegin] === 0) {
      pbegin++;
      zeroes++;
    }
    const size = (pend - pbegin) * iFACTOR + 1 >>> 0;
    const b58 = new Uint8Array(size);
    while (pbegin !== pend) {
      let carry = source[pbegin];
      let i = 0;
      for (let it1 = size - 1; (carry !== 0 || i < length) && it1 !== -1; it1--, i++) {
        carry += 256 * b58[it1] >>> 0;
        b58[it1] = carry % BASE >>> 0;
        carry = carry / BASE >>> 0;
      }
      if (carry !== 0) {
        throw new Error("Non-zero carry");
      }
      length = i;
      pbegin++;
    }
    let it2 = size - length;
    while (it2 !== size && b58[it2] === 0) {
      it2++;
    }
    let str = LEADER.repeat(zeroes);
    for (; it2 < size; ++it2) {
      str += ALPHABET2.charAt(b58[it2]);
    }
    return str;
  }
  function decodeUnsafe(source) {
    if (typeof source !== "string") {
      throw new TypeError("Expected String");
    }
    if (source.length === 0) {
      return new Uint8Array();
    }
    let psz = 0;
    let zeroes = 0;
    let length = 0;
    while (source[psz] === LEADER) {
      zeroes++;
      psz++;
    }
    const size = (source.length - psz) * FACTOR + 1 >>> 0;
    const b256 = new Uint8Array(size);
    while (psz < source.length) {
      const charCode = source.charCodeAt(psz);
      if (charCode > 255) {
        return;
      }
      let carry = BASE_MAP[charCode];
      if (carry === 255) {
        return;
      }
      let i = 0;
      for (let it3 = size - 1; (carry !== 0 || i < length) && it3 !== -1; it3--, i++) {
        carry += BASE * b256[it3] >>> 0;
        b256[it3] = carry % 256 >>> 0;
        carry = carry / 256 >>> 0;
      }
      if (carry !== 0) {
        throw new Error("Non-zero carry");
      }
      length = i;
      psz++;
    }
    let it4 = size - length;
    while (it4 !== size && b256[it4] === 0) {
      it4++;
    }
    const vch = new Uint8Array(zeroes + (size - it4));
    let j = zeroes;
    while (it4 !== size) {
      vch[j++] = b256[it4++];
    }
    return vch;
  }
  function decode(string) {
    const buffer = decodeUnsafe(string);
    if (buffer) {
      return buffer;
    }
    throw new Error("Non-base" + BASE + " character");
  }
  return {
    encode,
    decodeUnsafe,
    decode
  };
}
var esm_default = base;

// node_modules/bs58/src/esm/index.js
var ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
var esm_default2 = esm_default(ALPHABET);

// lib/constants.js
var WSOL_MINT = "So11111111111111111111111111111111111111112";
var MEMO_PROGRAM = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
var TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
var TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
var JITO_TIP_ACCOUNTS = [
  "96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5",
  "HFqU5x63VTqvQss8hp11i4wVV8bD44PvwucfZ2bU7gRe",
  "Cw8CFyM9FkoMi7K7Crf6HNQqf4uEMzpKw6QNghXLvLkY",
  "ADaUMid9yfUytqMBgopwjb2DTLSokTSzL1zt6iGPaS49",
  "DfXygSm4jCyNCybVYYK6DwvWqjKee8pbDmJGcLWNDXjh",
  "ADuUkR4vqLUMWXxW9gh6D6L8pMSawimctcNZ5pGwDcEt",
  "DttWaMuVvTiduZRnguLF7jNxTgiMBZ1hyAumKUiL2KRL",
  "3AVi9Tg9Uo68tJfuvoKvqKNWKkC5wPdSSdeBnizKZ6jT"
];
var MEMO_TAG = "FIRM1";

// lib/memo.js
function parseMemo(text) {
  if (typeof text !== "string") return null;
  const i = text.indexOf(MEMO_TAG + " ");
  if (i < 0) return null;
  const parts = text.slice(i).trim().split(/\s+/);
  const side = parts[1] === "b" ? "buy" : parts[1] === "s" ? "sell" : null;
  if (!side) return null;
  const kv = {};
  for (const p of parts.slice(2)) {
    const [k, v] = p.split("=");
    if (k && v != null && /^\d+$/.test(v)) kv[k] = Number(v);
  }
  if (!(kv.v >= 0) || !(kv.q >= 0)) return null;
  return { side, valueLamports: kv.v, quoteOut: kv.q, attempt: kv.a || 1, bps: kv.s ?? null, feeBps: kv.f ?? null };
}

// lib/stats-core.js
function memoText(ix) {
  if (ix.programId !== MEMO_PROGRAM || !ix.data) return null;
  try {
    return Buffer.from(esm_default2.decode(ix.data)).toString("utf8");
  } catch {
    return null;
  }
}
function allIxs(tx) {
  const out = [];
  for (const ix of tx.instructions || []) {
    out.push(ix);
    for (const inner of ix.innerInstructions || []) out.push(inner);
  }
  return out;
}
function rawDelta(tx, owner, mintFilter) {
  let sum = 0, decimals = null;
  for (const a of tx.accountData || []) {
    for (const c of a.tokenBalanceChanges || []) {
      if (c.userAccount !== owner || !mintFilter(c.mint)) continue;
      sum += Number(c.rawTokenAmount?.tokenAmount || 0);
      decimals = c.rawTokenAmount?.decimals ?? decimals;
    }
  }
  return { raw: sum, decimals };
}
function burnedRaw(tx, firmMint) {
  let total = 0;
  for (const ix of allIxs(tx)) {
    if (ix.programId !== TOKEN_PROGRAM && ix.programId !== TOKEN_2022_PROGRAM) continue;
    let d;
    try {
      d = Buffer.from(esm_default2.decode(ix.data || ""));
    } catch {
      continue;
    }
    if ((d[0] === 8 || d[0] === 15) && d.length >= 9 && (ix.accounts || [])[1] === firmMint) total += Number(d.readBigUInt64LE(1));
  }
  return total;
}
function aggregateStats(txs, o) {
  const fw = o.feeWallet;
  const s = {
    trades_routed: 0,
    buys: 0,
    sells: 0,
    volume_sol: 0,
    avg_realized_slippage_pct: null,
    slippage_measured_trades: 0,
    retries: 0,
    trades_needing_retry: 0,
    fee_sol_from_trades: 0,
    fee_wallet_sol_received: 0,
    firm_bought: 0,
    firm_burned: 0,
    burn_txs: [],
    recent_trades: []
  };
  let slipSum = 0, firmDecimals = 6;
  const seen = /* @__PURE__ */ new Set();
  for (const tx of txs) {
    if (!tx?.signature || seen.has(tx.signature)) continue;
    seen.add(tx.signature);
    if (tx.transactionError) continue;
    const natives = tx.nativeTransfers || [];
    for (const n of natives) if (n.toUserAccount === fw && n.fromUserAccount !== fw) s.fee_wallet_sol_received += n.amount;
    if (tx.feePayer === fw) {
      if (o.firmMint) {
        const got = rawDelta(tx, fw, (m) => m === o.firmMint);
        if (got.decimals != null) firmDecimals = got.decimals;
        if (got.raw > 0) s.firm_bought += got.raw;
        const b = burnedRaw(tx, o.firmMint);
        if (b > 0) {
          s.firm_burned += b;
          s.burn_txs.push({ sig: tx.signature, time: tx.timestamp, amount_raw: b });
        }
      }
      continue;
    }
    const memo = allIxs(tx).map(memoText).map(parseMemo).find(Boolean);
    const fee = natives.filter((n) => n.fromUserAccount === tx.feePayer && n.toUserAccount === fw).reduce((a, n) => a + n.amount, 0);
    if (!memo || !(fee > 0)) continue;
    s.trades_routed++;
    s[memo.side === "buy" ? "buys" : "sells"]++;
    s.volume_sol += memo.valueLamports;
    s.fee_sol_from_trades += fee;
    if (memo.attempt > 1) {
      s.retries += memo.attempt - 1;
      s.trades_needing_retry++;
    }
    let filled = null;
    if (memo.side === "buy") {
      const d = rawDelta(tx, tx.feePayer, (m) => m !== WSOL_MINT);
      if (d.raw > 0) filled = d.raw;
    } else {
      const me = (tx.accountData || []).find((a) => a.account === tx.feePayer);
      const tip = natives.filter((n) => n.fromUserAccount === tx.feePayer && JITO_TIP_ACCOUNTS.includes(n.toUserAccount)).reduce((a, n) => a + n.amount, 0);
      if (me) filled = me.nativeBalanceChange + (tx.fee || 0) + tip + fee;
    }
    let slip = null;
    if (filled != null && memo.quoteOut > 0) {
      slip = (memo.quoteOut - filled) / memo.quoteOut * 100;
      slipSum += slip;
      s.slippage_measured_trades++;
    }
    if (s.recent_trades.length < 20) s.recent_trades.push({ sig: tx.signature, time: tx.timestamp, side: memo.side, sol: memo.valueLamports / 1e9, attempts: memo.attempt, realized_slippage_pct: slip == null ? null : Math.round(slip * 100) / 100 });
  }
  s.avg_realized_slippage_pct = s.slippage_measured_trades ? Math.round(slipSum / s.slippage_measured_trades * 1e3) / 1e3 : null;
  s.volume_sol /= 1e9;
  s.fee_sol_from_trades /= 1e9;
  s.fee_wallet_sol_received /= 1e9;
  s.firm_bought /= 10 ** firmDecimals;
  s.firm_burned /= 10 ** firmDecimals;
  s.burn_txs = s.burn_txs.map((b) => ({ sig: b.sig, time: b.time, amount: b.amount_raw / 10 ** firmDecimals }));
  return s;
}

// functions-src/stats.js
var MAX_PAGES = 30;
var cache = { at: 0, body: null, txs: [], newest: null };
function empty(reason) {
  return {
    ok: true,
    configured: false,
    reason,
    trades_routed: 0,
    buys: 0,
    sells: 0,
    volume_sol: 0,
    avg_realized_slippage_pct: null,
    slippage_measured_trades: 0,
    retries: 0,
    trades_needing_retry: 0,
    fee_sol_from_trades: 0,
    fee_wallet_sol_received: 0,
    firm_bought: 0,
    firm_burned: 0,
    burn_txs: [],
    recent_trades: [],
    updated: (/* @__PURE__ */ new Date()).toISOString()
  };
}
async function handler(req, res) {
  try {
    const feeWallet = env("FEE_WALLET");
    if (!feeWallet) return send(res, 200, empty("FEE_WALLET is not set"), 60);
    if (!env("HELIUS_API_KEY")) return send(res, 200, empty("HELIUS_API_KEY is not set"), 60);
    if (cache.body && Date.now() - cache.at < 6e4) return send(res, 200, cache.body, 60);
    const fresh = [];
    let before = null, partial = false;
    for (let p = 0; p < MAX_PAGES; p++) {
      const page = await enhancedPage(feeWallet, before);
      if (!Array.isArray(page) || !page.length) break;
      let hitKnown = false;
      for (const t of page) {
        if (t.signature === cache.newest) {
          hitKnown = true;
          break;
        }
        fresh.push(t);
      }
      if (hitKnown) break;
      before = page[page.length - 1].signature;
      if (page.length < 100) break;
      if (p === MAX_PAGES - 1) partial = true;
    }
    const txs = [...fresh, ...cache.txs];
    const s = aggregateStats(txs, { feeWallet, firmMint: env("FIRM_MINT") || void 0 });
    const body = { ok: true, configured: true, fee_wallet: feeWallet, firm_mint: env("FIRM_MINT") || null, ...s, scanned_txs: txs.length, partial_history: partial || void 0, updated: (/* @__PURE__ */ new Date()).toISOString() };
    cache = { at: Date.now(), body, txs, newest: txs[0]?.signature || cache.newest };
    send(res, 200, body, 60);
  } catch (e) {
    fail(res, e);
  }
}
