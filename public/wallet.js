// Wallet sign-in for Velour. Finds browser wallets (EIP-6963), switches to Robinhood Chain,
// and signs a free message to prove ownership. Exposes window.Velour.
(() => {
'use strict';

const CHAIN = {
  chainId: '0x1237', // 4663
  chainName: 'Robinhood Chain',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: ['https://rpc.mainnet.chain.robinhood.com/'],
  blockExplorerUrls: ['https://robinhoodchain.blockscout.com'],
};

const wallets = new Map();   // rdns/uuid -> { info, provider }
const listeners = new Set();
let me = { address: null };
let ready = false;
let current = null;            // the wallet used to sign in on this page
let shop = { open: false };    // whether credit can be bought, and the limits
let adding = false, busy = false, amount = 5;

/* ---------- discovery ---------- */
window.addEventListener('eip6963:announceProvider', e => {
  const d = e.detail;
  if (!d || !d.info || !d.provider) return;
  wallets.set(d.info.rdns || d.info.uuid, d);
  if (!modal.hidden) paint();
});
const discover = () => window.dispatchEvent(new Event('eip6963:requestProvider'));
function found() {
  const list = [...wallets.values()];
  if (!list.length && window.ethereum) list.push({ info: { name: 'Browser wallet', icon: '' }, provider: window.ethereum });
  return list;
}

/* ---------- api ---------- */
async function post(path, body) {
  const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Something went wrong.');
  return data;
}
function set(next) { me = next && (next.address || next.guest) ? next : { address: null }; ready = true; buttons(); listeners.forEach(fn => { try { fn(me); } catch {} }); }
async function refresh() {
  try { set(await fetch('/api/me').then(r => r.json())); } catch { set(null); }
  return me;
}

const toHex = s => '0x' + [...new TextEncoder().encode(s)].map(b => b.toString(16).padStart(2, '0')).join('');

async function connect(entry) {
  const provider = entry.provider;
  status('Approve the connection in your wallet…');
  const accounts = await provider.request({ method: 'eth_requestAccounts' });
  const address = accounts && accounts[0];
  if (!address) throw new Error('No account was shared.');

  status('Switching to Robinhood Chain…');
  try {
    await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: CHAIN.chainId }] });
  } catch (err) {
    // 4902: the wallet does not know the chain yet. Anything else (including a refusal) is not fatal for sign-in.
    if (err && (err.code === 4902 || (err.data && err.data.originalError && err.data.originalError.code === 4902))) {
      try { await provider.request({ method: 'wallet_addEthereumChain', params: [CHAIN] }); } catch {}
    }
  }

  status('Sign the message to sign in. It is free and sends no transaction.');
  const { message, nonce, issuedAt } = await post('/api/auth/nonce', { address });
  const signature = await provider.request({ method: 'personal_sign', params: [toHex(message), address] });
  status('Checking…');
  set(await post('/api/auth/verify', { address, nonce, issuedAt, signature }));
  current = provider;
  paint();
}

// After a reload the page has to find the wallet that holds the signed-in address again.
async function provider() {
  const list = found().map(w => w.provider);
  for (const p of current ? [current, ...list] : list) {
    try {
      const accounts = await p.request({ method: 'eth_accounts' });
      if ((accounts || []).some(a => a.toLowerCase() === me.address.toLowerCase())) return (current = p);
    } catch {}
  }
  throw new Error('Open the wallet you signed in with, or disconnect and connect again.');
}

async function onChain(p) {
  const on = async () => parseInt(await p.request({ method: 'eth_chainId' }), 16) === parseInt(CHAIN.chainId, 16);
  if (await on()) return;
  try { await p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: CHAIN.chainId }] }); }
  catch (err) { if (err && err.code === 4001) throw err; await p.request({ method: 'wallet_addEthereumChain', params: [CHAIN] }); }
  if (!await on()) throw new Error('Switch your wallet to Robinhood Chain, then try again.');
}

// Buys credit: ask what to sign, sign a USDG transfer, hand it back. Velour sends it and pays the gas.
async function buy() {
  const send = header => fetch('/api/topup', { method: 'POST', headers: { 'content-type': 'application/json', ...(header ? { 'payment-signature': header } : {}) }, body: JSON.stringify({ amount }) });
  const p = await provider();
  status('Switching to Robinhood Chain...');
  await onChain(p);
  const asked = await send();
  const ask = await asked.json().catch(() => ({}));
  if (asked.status !== 402 || !ask.accepts) throw new Error(ask.error || 'Could not start the payment.');
  const want = ask.accepts[0];
  if (want.amount !== String(Math.round(amount * 1e6)) || want.payTo.toLowerCase() !== shop.treasury.toLowerCase()) throw new Error('The payment details did not match. Nothing was signed.');
  const authorization = {
    from: me.address, to: want.payTo, value: want.amount, validAfter: '0',
    validBefore: String(Math.floor(Date.now() / 1000) + want.maxTimeoutSeconds),
    nonce: '0x' + [...crypto.getRandomValues(new Uint8Array(32))].map(b => b.toString(16).padStart(2, '0')).join(''),
  };
  const field = (name, type) => ({ name, type });
  const typed = {
    domain: { name: want.extra.name, version: want.extra.version, chainId: shop.chainId, verifyingContract: want.asset },
    primaryType: 'TransferWithAuthorization',
    types: {
      EIP712Domain: [field('name', 'string'), field('version', 'string'), field('chainId', 'uint256'), field('verifyingContract', 'address')],
      TransferWithAuthorization: [field('from', 'address'), field('to', 'address'), field('value', 'uint256'), field('validAfter', 'uint256'), field('validBefore', 'uint256'), field('nonce', 'bytes32')],
    },
    message: authorization,
  };
  status(`Approve the ${amount} USDG payment in your wallet.`);
  const signature = await p.request({ method: 'eth_signTypedData_v4', params: [me.address, JSON.stringify(typed)] });
  status('Sending your payment. This takes a few seconds...');
  const header = btoa(JSON.stringify({ x402Version: 2, resource: ask.resource, accepted: want, payload: { signature, authorization } }));
  // The same signature can only ever be paid once, so asking again is safe and also tells us when it lands.
  for (let i = 0; i < 12; i++) {
    let res = null, data = {};
    try { res = await send(header); data = await res.json(); } catch {}
    if (res && res.status === 200) { adding = false; await refresh(); status(`${usd(data.amount)} of credit added.`); return; }
    if (res && res.status !== 202 && res.status < 500) throw new Error(data.error || 'The payment did not go through.');
    if (res && res.status >= 500 && i > 1) throw new Error(data.error || 'The payment could not be checked.');
    await new Promise(r => setTimeout(r, 3000));
  }
  adding = false;
  status('Your payment is still on its way. The credit will appear here once it lands.');
}

async function logout() {
  current = null; adding = false;
  try { await post('/api/auth/logout'); } catch {}
  set(null);
  paint();
}

/* ---------- ui ---------- */
const style = document.createElement('style');
style.textContent = `
.vw-back{position:fixed;inset:0;z-index:100;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(6,5,5,.72)}
.vw-back[hidden]{display:none}
.vw{width:min(400px,100%);background:#110E0E;border:1px solid rgba(235,199,201,.32);color:#EBC7C9;font-family:"Geist",system-ui,sans-serif;font-weight:500;font-size:15px;line-height:1.35}
.vw *{box-sizing:border-box;margin:0;padding:0}
.vw button{font:inherit;color:inherit;background:none;border:0;border-radius:0;cursor:pointer}
.vw-head{display:flex;align-items:center;justify-content:space-between;padding:14px 16px;border-bottom:1px solid rgba(235,199,201,.16)}
.vw-head h2{font-weight:500;font-size:19px;letter-spacing:-.04em}
.vw-x{font-family:"Geist Mono",ui-monospace,monospace;font-size:14px;opacity:.6;padding:2px 6px}
.vw-x:hover{opacity:1}
.vw-body{padding:8px 0}
.vw-opt{display:flex;align-items:center;gap:12px;width:100%;padding:11px 16px;text-align:left}
.vw-opt:hover{background:#1B1616}
.vw-opt img,.vw-opt i{flex:none;width:26px;height:26px}
.vw-opt i{display:block;background:#D98A3D}
.vw-opt span{flex:1}
.vw-opt small,.vw-note,.vw-row dt{font-family:"Geist Mono",ui-monospace,monospace;font-weight:400;font-size:11px;letter-spacing:-.01em;text-transform:uppercase;opacity:.6}
.vw-note{padding:12px 16px;text-transform:none;line-height:1.4}
.vw-status{padding:12px 16px;border-top:1px solid rgba(235,199,201,.16);font-size:13px}
.vw-status.bad{color:#D98A3D}
.vw-row{display:flex;justify-content:space-between;gap:16px;padding:9px 16px}
.vw-row dd{font-size:14px;text-align:right;overflow-wrap:anywhere}
.vw-foot{display:flex;gap:8px;padding:12px 16px;border-top:1px solid rgba(235,199,201,.16)}
.vw-btn{flex:1;height:36px;border:1px solid rgba(235,199,201,.4) !important;font-family:"Geist Mono",ui-monospace,monospace !important;font-weight:400;font-size:12px}
.vw-btn:hover{background:#EBC7C9 !important;color:#0D0B0B !important}
.vw-btn.go{background:#D98A3D !important;border-color:#D98A3D !important;color:#0D0B0B !important}
.vw button[disabled],.vw input[disabled]{opacity:.5;pointer-events:none}
.vw-amts{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;padding:16px 16px 0}
.vw-amts button{height:44px;border:1px solid rgba(235,199,201,.3);font-size:16px}
.vw-amts button:hover{border-color:#EBC7C9}
.vw-amts button[aria-pressed="true"]{border-color:#D98A3D;background:#1B1616}
.vw-own{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:12px 16px 0;font-size:14px}
.vw-own input{width:140px;height:36px;padding:0 10px;border:1px solid rgba(235,199,201,.3);border-radius:0;background:none;color:inherit;font:inherit;font-size:16px}
.vw :focus-visible{outline:1px solid #D98A3D;outline-offset:2px}
`;
document.head.appendChild(style);

const modal = document.createElement('div');
modal.className = 'vw-back';
modal.hidden = true;
modal.innerHTML = '<div class="vw" role="dialog" aria-modal="true" aria-label="Wallet"></div>';
const box = modal.firstChild;
let note = '', bad = false;

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const short = a => a.slice(0, 6) + '…' + a.slice(-4);
const usd = n => '$' + (Math.max(0, n)).toFixed(2);
function status(text, isBad) { note = text || ''; bad = !!isBad; paint(); }

function paint() {
  if (modal.hidden) return;
  let html = '';
  if (me.address && adding) {
    html = `<div class="vw-head"><h2>Add credit</h2><button class="vw-x" data-close aria-label="Close">×</button></div>
      <div class="vw-amts">${[5, 10, 25, 50].map(n => `<button data-amt="${n}" aria-pressed="${n === amount}"${busy ? ' disabled' : ''}>$${n}</button>`).join('')}</div>
      <label class="vw-own"><span>Other amount</span><input data-own type="number" inputmode="decimal" min="${shop.min}" max="${shop.max}" step="1" value="${[5, 10, 25, 50].includes(amount) ? '' : esc(amount || '')}" placeholder="$${shop.min} to $${shop.max}"${busy ? ' disabled' : ''}></label>
      <p class="vw-note">Paid in USDG on Robinhood Chain. 1 USDG is $1 of credit. You only sign: no ETH needed. Credit is spent on Velour and cannot be withdrawn.</p>
      <div class="vw-foot"><button class="vw-btn" data-back${busy ? ' disabled' : ''}>BACK</button><button class="vw-btn go" data-pay${busy ? ' disabled' : ''}>${busy ? 'WORKING...' : amount ? `PAY ${esc(amount)} USDG` : 'PICK AN AMOUNT'}</button></div>`;
  } else if (me.address) {
    html = `<div class="vw-head"><h2>Your wallet</h2><button class="vw-x" data-close aria-label="Close">×</button></div>
      <dl class="vw-body">
        <div class="vw-row"><dt>Address</dt><dd>${esc(short(me.address))}</dd></div>
        <div class="vw-row"><dt>Member</dt><dd>No. ${me.position}</dd></div>
        <div class="vw-row"><dt>Credit left</dt><dd>${usd(me.credit)}</dd></div>
      </dl>
      <div class="vw-foot"><button class="vw-btn" data-logout>DISCONNECT</button>${shop.open ? '<button class="vw-btn go" data-add>ADD CREDIT</button>' : '<button class="vw-btn go" data-close>DONE</button>'}</div>`;
  } else {
    const list = found();
    html = `<div class="vw-head"><h2>Connect a wallet</h2><button class="vw-x" data-close aria-label="Close">×</button></div>
      <div class="vw-body">${list.length
        ? list.map((w, i) => `<button class="vw-opt" data-w="${i}">${w.info.icon && /^data:image\//.test(w.info.icon) ? `<img src="${esc(w.info.icon)}" alt="">` : '<i></i>'}<span>${esc(w.info.name)}</span><small>Detected</small></button>`).join('')
        : '<p class="vw-note">No wallet found in this browser. Install a wallet extension such as Rainbow or MetaMask, or open this page inside your wallet app, then try again.</p>'}
      </div>
      <p class="vw-note">Velour runs on Robinhood Chain. Connecting only proves the wallet is yours.</p>`;
  }
  if (note) html += `<div class="vw-status${bad ? ' bad' : ''}" role="status">${esc(note)}</div>`;
  box.innerHTML = html;
}

function open(text) { if (!busy) adding = false; note = typeof text === 'string' ? text : ''; bad = false; modal.hidden = false; discover(); paint(); }
function close() { modal.hidden = true; }

modal.addEventListener('click', async e => {
  if (e.target === modal || e.target.closest('[data-close]')) return close();
  if (e.target.closest('[data-logout]')) return logout();
  if (e.target.closest('[data-add]')) { adding = true; return status(''); }
  if (e.target.closest('[data-back]')) { adding = false; return status(''); }
  const pick = e.target.closest('[data-amt]');
  if (pick) { amount = Number(pick.dataset.amt); return status(''); }
  if (e.target.closest('[data-pay]')) {
    if (busy) return;
    if (!(amount >= shop.min && amount <= shop.max)) return status(`Pick an amount from $${shop.min} to $${shop.max}.`, true);
    busy = true;
    try { await buy(); }
    catch (err) {
      const refused = err && (err.code === 4001 || /reject|denied/i.test(err.message || ''));
      status(refused ? 'Cancelled in the wallet. Nothing was taken.' : (err && err.message) || 'The payment did not go through.', true);
    }
    busy = false;
    return paint();
  }
  const opt = e.target.closest('[data-w]');
  if (!opt) return;
  const entry = found()[Number(opt.dataset.w)];
  if (!entry) return;
  try {
    await connect(entry);
    note = '';
    paint();
  } catch (err) {
    const refused = err && (err.code === 4001 || /reject|denied/i.test(err.message || ''));
    status(refused ? 'Cancelled in the wallet.' : (err && err.message) || 'Could not connect.', true);
  }
});
modal.addEventListener('input', e => {
  if (!e.target.matches('[data-own]')) return;
  amount = Math.round(Number(e.target.value) * 100) / 100 || 0;
  box.querySelectorAll('[data-amt]').forEach(b => b.setAttribute('aria-pressed', 'false'));
  box.querySelector('[data-pay]').textContent = amount ? `PAY ${amount} USDG` : 'PICK AN AMOUNT';
});
document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });

// Any element with [data-wallet] becomes the connect / account button.
function buttons() {
  document.querySelectorAll('[data-wallet]').forEach(b => {
    const small = window.innerWidth <= 640 && !!b.closest('.bar');
    b.textContent = !ready ? 'WALLET' : me.address ? (small ? short(me.address) : `${short(me.address)} · ${usd(me.credit)}`) : small ? 'CONNECT' : 'CONNECT WALLET';
  });
}
document.addEventListener('click', e => { if (e.target.closest('[data-wallet]')) { e.preventDefault(); open(); } });

window.addEventListener('resize', () => buttons());

function boot() {
  document.body.appendChild(modal);
  buttons();
  discover();
  refresh();
  fetch('/api/topup').then(r => r.json()).then(d => { shop = d; paint(); }).catch(() => {});
}
if (document.body) boot(); else document.addEventListener('DOMContentLoaded', boot);

window.Velour = {
  get me() { return me; },
  open, close, refresh, logout,
  onChange(fn) { listeners.add(fn); if (ready) fn(me); return () => listeners.delete(fn); },
};
})();
