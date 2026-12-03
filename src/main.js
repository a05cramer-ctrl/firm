// FIRM front-end. All network goes to this site's /api/*; the wallet only signs.
import { initWalletStandard, onWalletsChanged, usableWallets, connect, disconnect, connectedAddress, signTx } from './wallet.js';
import { verifyBuilt } from '../lib/verify.js';
import { runTrade, TradeError } from '../lib/attempts.js';
import { clampSlippageBps, solToLamports, realizedSlippageBps } from '../lib/fee.js';
import { DEFAULT_SLIPPAGE_BPS, MAX_ATTEMPTS } from '../lib/constants.js';

const CFG = window.FIRM_CFG || {};
const $ = (id) => document.getElementById(id);
const show = (el, on = true) => (typeof el === 'string' ? $(el) : el).classList.toggle('hidden', !on);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const state = { side: 'buy', coin: null, holdings: [], tradingOff: null, busy: false, owner: null, firm: null };

// ---------- formatting ----------
const fmtSol = (l) => `${(Number(l) / 1e9).toLocaleString(undefined, { maximumFractionDigits: 6 })} SOL`;
function fmtNum(n, max = 4) {
  const x = Number(n);
  if (!Number.isFinite(x)) return '—';
  if (x !== 0 && Math.abs(x) < 0.0001) return x.toExponential(3);
  return x.toLocaleString(undefined, { maximumFractionDigits: max });
}
function fmtPriceSol(p) { return p == null ? '—' : `${p < 0.000001 ? p.toExponential(4) : fmtNum(p, 9)} SOL`; }
const short = (a) => `${a.slice(0, 4)}…${a.slice(-4)}`;

async function api(path, opts) {
  const r = await fetch(path, opts);
  let j = null; try { j = await r.json(); } catch { /* non-json */ }
  if (!r.ok || !j?.ok) throw Object.assign(new Error(j?.error || `request failed (${r.status})`), { code: j?.code, status: r.status, logs: j?.logs });
  return j;
}

// ---------- config / links ----------
function applyConfig() {
  document.querySelectorAll('[data-cfg]').forEach((el) => { if (CFG[el.dataset.cfg]) el.textContent = CFG[el.dataset.cfg]; });
  document.querySelectorAll('[data-cfg-href]').forEach((el) => { const v = CFG[el.dataset.cfgHref]; if (v) el.href = v; else show(el, false); });
  if (CFG.CA) {
    const b = $('ca-copy'); b.textContent = `CA ${short(CFG.CA)}`; show(b);
    b.onclick = () => navigator.clipboard?.writeText(CFG.CA).then(() => { b.textContent = 'copied'; setTimeout(() => (b.textContent = `CA ${short(CFG.CA)}`), 1200); });
  }
  const bps = clampSlippageBps(CFG.SLIPPAGE_BPS ?? DEFAULT_SLIPPAGE_BPS);
  $('slippage').value = (bps / 100).toFixed(1);
  $('slippage-val').textContent = `${(bps / 100).toFixed(1)}%`;
}

async function checkTrading() {
  if (!CFG.FEE_WALLET || !BASE58.test(CFG.FEE_WALLET)) return off('Trading is off: no fee wallet is set in config.js.');
  try {
    const c = await api('/api/coin?config');
    if (!c.trading) return off('Trading is off: the server has no FEE_WALLET set.');
    if (c.feeWallet !== CFG.FEE_WALLET) return off('Trading is off: the fee wallet in config.js does not match the server.');
    if (!c.helius) return off('Trading is off: the server has no HELIUS_API_KEY set.');
  } catch (e) { return off(`Trading is off: the server is not reachable (${e.message}).`); }
  state.tradingOff = null; show('trading-off', false); refreshButton();
}
function off(msg) { state.tradingOff = msg; $('trading-off').textContent = msg; show('trading-off'); refreshButton(); }

// ---------- wallet ----------
function renderPicker() {
  const list = usableWallets();
  const p = $('wallet-picker'); p.innerHTML = '';
  if (!list.length) { p.innerHTML = '<div class="muted small" style="padding:8px">No Solana wallet found. Install Phantom or Solflare, or open this page in your wallet\'s browser.</div>'; return; }
  for (const w of list) {
    const b = document.createElement('button'); b.type = 'button';
    if (w.icon) { const i = document.createElement('img'); i.src = w.icon; i.alt = ''; b.append(i); }
    b.append(document.createTextNode(w.name));
    b.onclick = async () => {
      show(p, false);
      try { const addr = await connect(w); await onConnected(addr); } catch (e) { toastError(e.message); }
    };
    p.append(b);
  }
}
async function onConnected(addr) {
  state.owner = addr;
  show('wallet-connect', false); show('wallet-info');
  $('wallet-addr').textContent = short(addr);
  $('wallet-sol').textContent = '…'; $('wallet-tier').textContent = '';
  refreshButton();
  await loadHoldings();
}
async function loadHoldings() {
  if (!state.owner) return;
  try {
    const h = await api(`/api/coin?owner=${state.owner}`);
    state.holdings = h.holdings; state.firm = h.firm;
    $('wallet-sol').textContent = `${fmtNum(h.sol, 4)} SOL`;
    $('wallet-tier').textContent = h.firm?.holder ? '0.25% fee tier' : '';
    renderHoldings();
  } catch (e) { $('wallet-sol').textContent = ''; }
}
function renderHoldings() {
  const box = $('holdings-list'); box.innerHTML = '';
  const list = state.holdings.slice().sort((a, b) => b.ui - a.ui);
  show('holdings', state.side === 'sell' && list.length > 0);
  for (const h of list) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'holding';
    if (h.image) { const i = document.createElement('img'); i.src = h.image; i.alt = ''; b.append(i); }
    const n = document.createElement('span'); n.textContent = h.symbol ? `$${h.symbol}` : short(h.mint); b.append(n);
    const a = document.createElement('span'); a.className = 'h-amt mono'; a.textContent = fmtNum(h.ui, 2); b.append(a);
    b.onclick = () => { $('ca-input').value = h.mint; loadCoin(h.mint); };
    box.append(b);
  }
}

// ---------- coin ----------
let coinReq = 0;
async function loadCoin(mint) {
  const my = ++coinReq;
  state.coin = null; show('coin', false); show('coin-error', false); refreshButton();
  if (!mint) return;
  if (!BASE58.test(mint)) { $('coin-error').textContent = 'That is not a Solana address.'; show('coin-error'); return; }
  show('coin-skeleton');
  try {
    const c = await api(`/api/coin?mint=${mint}`);
    if (my !== coinReq) return;
    state.coin = c;
    $('coin-name').textContent = c.name || short(c.mint);
    $('coin-symbol').textContent = c.symbol ? `$${c.symbol}` : '';
    const img = $('coin-img'); if (c.image) { img.src = c.image; show(img); } else show(img, false);
    $('coin-venue').textContent = c.venueLabel;
    $('coin-progress').textContent = c.venue === 'pump' && c.curveProgressPct != null ? `${c.curveProgressPct}% to graduation` : '';
    $('coin-price-sol').textContent = fmtPriceSol(c.priceSol);
    $('coin-price-usd').textContent = c.priceUsd ? `$${fmtNum(c.priceUsd, 10)}` : '';
    show('coin');
  } catch (e) {
    if (my !== coinReq) return;
    $('coin-error').textContent = e.message; show('coin-error');
  } finally { if (my === coinReq) show('coin-skeleton', false); refreshButton(); }
  renderSellHeld();
}
function renderSellHeld() {
  const h = state.coin && state.holdings.find((x) => x.mint === state.coin.mint);
  $('sell-held').textContent = state.side === 'sell' && state.coin ? (h ? `You hold ${fmtNum(h.ui, 2)}` : 'You hold none of this token') : '';
}

// ---------- form ----------
const currentBps = () => clampSlippageBps(Math.round(Number($('slippage').value) * 100));
function readAmount() {
  if (state.side === 'buy') { const v = Number($('amount-sol').value); return v > 0 ? v : null; }
  const p = Number($('amount-pct').value); return p > 0 && p <= 100 ? p : null;
}
function refreshButton() {
  const b = $('trade-go');
  let label = state.side === 'buy' ? 'Buy' : 'Sell', ok = true;
  if (state.tradingOff) { label = 'Trading is off'; ok = false; }
  else if (!connectedAddress()) { label = 'Connect a wallet'; ok = false; }
  else if (!state.coin) { label = 'Paste a token address'; ok = false; }
  else if (!readAmount()) { label = state.side === 'buy' ? 'Enter an amount in SOL' : 'Enter a % to sell'; ok = false; }
  else label = `${label} ${state.coin.symbol ? '$' + state.coin.symbol : ''} at ${(currentBps() / 100).toFixed(1)}%`;
  if (state.busy) { ok = false; label = 'Working…'; }
  b.textContent = label; b.disabled = !ok;
  const feeBps = state.firm?.feeBps || 50;
  const a = readAmount();
  $('costs').textContent = state.side === 'buy' && a ? `FIRM fee ${(feeBps / 100).toFixed(2)}% ≈ ${fmtNum(a * feeBps / 10000, 6)} SOL · plus Jito tip and network fee` : `FIRM fee ${(feeBps / 100).toFixed(2)}% of the SOL value · plus Jito tip and network fee`;
}
function setSide(side) {
  state.side = side;
  document.querySelectorAll('.side').forEach((b) => b.classList.toggle('active', b.dataset.side === side));
  show('amount-buy', side === 'buy'); show('amount-sell', side === 'sell');
  renderHoldings(); renderSellHeld(); refreshButton();
}

// ---------- trade ----------
function logLine(text, cls = '') {
  const li = document.createElement('li'); li.textContent = text; if (cls) li.className = cls;
  $('attempt-log').append(li); return li;
}
function toastError(msg) { logLine(msg, 'bad'); show('attempts'); }

async function trade() {
  if (state.busy || state.tradingOff) return;
  const owner = connectedAddress(); const coin = state.coin; const amount = readAmount();
  if (!owner || !coin || !amount) return;
  const bps = currentBps(); const side = state.side;
  state.busy = true; refreshButton();
  $('attempt-log').innerHTML = ''; show('attempts'); show('result', false);
  let live = null;
  try {
    const res = await runTrade({
      bps,
      maxAttempts: MAX_ATTEMPTS,
      onEvent: (ev) => { live = logLine(ev.label, ev.phase === 'filled' ? 'good' : ev.phase === 'missed' || ev.phase === 'sim-failed' ? 'bad' : ''); },
      build: async (attempt, b) => {
        let built;
        try {
          built = await api('/api/build', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ owner, mint: coin.mint, side, amountSol: side === 'buy' ? amount : undefined, percent: side === 'sell' ? amount : undefined, bps: b, attempt }) });
        } catch (e) {
          if (e.code === 'SLIPPAGE') throw new TradeError('SLIPPAGE', e.message);
          throw e;
        }
        const v = verifyBuilt(built, { owner, feeWallet: CFG.FEE_WALLET, bps: b, side, amountLamports: side === 'buy' ? solToLamports(amount) : undefined });
        if (!v.ok) throw new TradeError('VERIFY', `Refused to sign: ${v.problems.join('; ')}`);
        built._tx = v.tx;
        logLine(`Simulated OK · quote ${side === 'buy' ? `${fmtNum(built.quoteOut / 10 ** built.quoteDecimals, 2)} tokens` : fmtSol(built.quoteOut)} · ${built.venueLabel} · marker on ${built.markerOn} ix`);
        return built;
      },
      sign: async (built) => signTx(built._tx.serialize()),
      send: async (signed) => {
        const b64 = btoa(String.fromCharCode(...signed));
        const r = await api('/api/send', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tx: b64 }) });
        if (r.via !== 'jito') logLine('Jito did not accept it; sent through Helius instead', 'bad');
        return r.sig;
      },
      confirm: async (sig, built) => {
        const t0 = Date.now(); let warned = false;
        for (;;) {
          await sleep(1500);
          let s;
          try { s = await api(`/api/send?sig=${sig}&lvbh=${built.lastValidBlockHeight}&owner=${owner}&mint=${coin.mint}`); } catch { continue; }
          if (s.status === 'landed') {
            if (s.success) return { ok: true, fill: s.fill };
            return { ok: false, error: new TradeError(s.errorKind === 'SLIPPAGE' ? 'SLIPPAGE' : 'FAILED', s.errorKind === 'SLIPPAGE' ? 'price moved past your slippage' : `transaction failed: ${JSON.stringify(s.err)}`) };
          }
          if (s.status === 'expired') return { ok: false, error: new TradeError('NOT_LANDED', 'did not land before it expired') };
          if (!warned && Date.now() - t0 > 20000) { warned = true; logLine(`Not landed yet · waiting for it to expire (${s.blocksLeft ?? '…'} blocks) so it can't fill twice`); }
        }
      },
    });
    renderResult(res, side, bps);
    loadHoldings();
  } catch (e) {
    logLine(e.message, 'bad');
    void live;
  } finally { state.busy = false; refreshButton(); }
}

function renderResult(res, side, bps) {
  const b = res.built, f = res.fill || {};
  const dec = b.tokenDecimals ?? 6;
  let filledOut, quotedPrice, filledPrice, received;
  if (side === 'buy') {
    filledOut = Number(f.tokenDeltaRaw || 0);
    quotedPrice = b.valueLamports / 1e9 / (b.quoteOut / 10 ** dec);
    filledPrice = filledOut > 0 ? b.valueLamports / 1e9 / (filledOut / 10 ** dec) : null;
    received = `${fmtNum(filledOut / 10 ** dec, 2)} ${state.coin?.symbol ? '$' + state.coin.symbol : 'tokens'}`;
    $('r-received-label').textContent = 'Tokens received';
  } else {
    // gross SOL from the swap = wallet SOL change + network fee + tip + FIRM fee
    filledOut = Number(f.solDeltaLamports || 0) + Number(f.txFeeLamports || 0) + Number(f.tipLamports || 0) + Number(f.firmFeeLamports || 0);
    const tokens = (b.amountRaw || 0) / 10 ** dec;
    quotedPrice = tokens > 0 ? b.quoteOut / 1e9 / tokens : null;
    filledPrice = tokens > 0 ? filledOut / 1e9 / tokens : null;
    received = `${fmtSol(filledOut)} (before fees)`;
    $('r-received-label').textContent = 'SOL received';
  }
  const slip = realizedSlippageBps(b.quoteOut, filledOut);
  $('result-title').textContent = side === 'buy' ? 'Bought' : 'Sold';
  $('r-quoted').textContent = fmtPriceSol(quotedPrice);
  $('r-filled').textContent = fmtPriceSol(filledPrice);
  $('r-slip').textContent = slip == null ? '—' : `${(slip / 100).toFixed(2)}%${slip < 0 ? ' (better than quoted)' : ''}`;
  $('r-received').textContent = received;
  $('r-fee').textContent = `${fmtSol(f.firmFeeLamports ?? b.feeLamports)} (${(b.feeBps / 100).toFixed(2)}%)`;
  $('r-tip').textContent = fmtSol(f.tipLamports ?? b.tipLamports);
  $('r-attempts').textContent = `${res.attempts}/${MAX_ATTEMPTS}`;
  const a = $('r-tx'); a.href = `https://solscan.io/tx/${res.sig}`; a.textContent = short(res.sig);
  $('r-risk').textContent = `What a 20% slippage ${side} would have risked: the swap would accept a fill down to 80% of this quote, so up to ${fmtSol(b.lossBound20Lamports)} of the ${fmtSol(b.valueLamports)} trade value was exposed. At your ${(bps / 100).toFixed(1)}% the most you could lose to price movement was ${fmtSol(b.lossBoundLamports)}. That is a maximum-loss bound, not what a bot would have taken.`;
  show('result');
}

// ---------- stats ----------
async function loadStats() {
  try {
    const s = await api('/api/stats');
    $('s-trades').textContent = fmtNum(s.trades_routed, 0);
    $('s-volume').textContent = `${fmtNum(s.volume_sol, 3)} SOL`;
    $('s-slip').textContent = s.avg_realized_slippage_pct == null ? '—' : `${fmtNum(s.avg_realized_slippage_pct, 3)}%`;
    $('s-retries').textContent = fmtNum(s.retries, 0);
    $('s-fees').textContent = `${fmtNum(s.fee_wallet_sol_received, 4)} SOL`;
    $('s-bought').textContent = fmtNum(s.firm_bought, 0);
    $('s-burned').textContent = fmtNum(s.firm_burned, 0);
    $('stats-note').textContent = s.configured ? `Read from the fee wallet on chain · updated ${new Date(s.updated).toLocaleTimeString()}` : `Not counting yet: ${s.reason}.`;
  } catch (e) {
    $('stats-note').textContent = `Stats unavailable: ${e.message}`;
    ['s-trades', 's-volume', 's-slip', 's-retries', 's-fees', 's-bought', 's-burned'].forEach((id) => { $(id).textContent = '—'; });
  }
}

// ---------- boot ----------
function boot() {
  applyConfig();
  initWalletStandard();
  onWalletsChanged(renderPicker);
  $('wallet-connect').onclick = () => { renderPicker(); $('wallet-picker').classList.toggle('hidden'); };
  $('wallet-disconnect').onclick = async () => { await disconnect(); state.owner = null; state.holdings = []; state.firm = null; show('wallet-info', false); show('wallet-connect'); renderHoldings(); refreshButton(); };
  document.querySelectorAll('.side').forEach((b) => (b.onclick = () => setSide(b.dataset.side)));
  let t; $('ca-input').addEventListener('input', (e) => { clearTimeout(t); t = setTimeout(() => loadCoin(e.target.value.trim()), 250); });
  $('amount-sol').addEventListener('input', refreshButton); $('amount-pct').addEventListener('input', refreshButton);
  document.querySelectorAll('[data-sol]').forEach((c) => (c.onclick = () => { $('amount-sol').value = c.dataset.sol; refreshButton(); }));
  document.querySelectorAll('[data-pct]').forEach((c) => (c.onclick = () => { $('amount-pct').value = c.dataset.pct; refreshButton(); }));
  $('slippage').addEventListener('input', () => { $('slippage-val').textContent = `${(currentBps() / 100).toFixed(1)}%`; refreshButton(); });
  $('trade-go').onclick = trade;
  const qsMint = new URLSearchParams(location.search).get('ca');
  if (qsMint) { $('ca-input').value = qsMint; loadCoin(qsMint); }
  refreshButton();
  checkTrading();
  loadStats(); setInterval(loadStats, 60_000);
}
boot();
