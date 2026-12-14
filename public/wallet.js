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

  status('Sign the message to join. It is free and sends no transaction.');
  const { message, nonce, issuedAt } = await post('/api/auth/nonce', { address });
  const signature = await provider.request({ method: 'personal_sign', params: [toHex(message), address] });
  status('Checking…');
  set(await post('/api/auth/verify', { address, nonce, issuedAt, signature }));
  paint();
}

async function logout() {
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
  if (me.address) {
    html = `<div class="vw-head"><h2>Your wallet</h2><button class="vw-x" data-close aria-label="Close">×</button></div>
      <dl class="vw-body">
        <div class="vw-row"><dt>Address</dt><dd>${esc(short(me.address))}</dd></div>
        <div class="vw-row"><dt>Waitlist</dt><dd>No. ${me.position}${me.whitelisted ? ' · beta access' : ' · waiting'}</dd></div>
        ${me.whitelisted ? `<div class="vw-row"><dt>Free credit left</dt><dd>${usd(me.credit)}</dd></div>`
          : me.guest ? `<div class="vw-row"><dt>Guest messages left</dt><dd>${me.guest.left} of ${me.guest.limit}</dd></div>` : ''}
      </dl>
      <div class="vw-foot"><button class="vw-btn" data-logout>DISCONNECT</button><button class="vw-btn go" data-close>DONE</button></div>`;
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

function open(text) { note = typeof text === 'string' ? text : ''; bad = false; modal.hidden = false; discover(); paint(); }
function close() { modal.hidden = true; }

modal.addEventListener('click', async e => {
  if (e.target === modal || e.target.closest('[data-close]')) return close();
  if (e.target.closest('[data-logout]')) return logout();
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
}
if (document.body) boot(); else document.addEventListener('DOMContentLoaded', boot);

window.Velour = {
  get me() { return me; },
  open, close, refresh, logout,
  onChange(fn) { listeners.add(fn); if (ready) fn(me); return () => listeners.delete(fn); },
};
})();
