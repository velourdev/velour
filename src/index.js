// Velour worker. Static pages are served from ./public; this handles /api/* and host routing.
import { verifyMessage, isAddress, getAddress } from 'viem';
import { earnTick, earnView, earnClaim, earnReport } from './earn.js';
import { checkTick, checkVerdicts } from './checks.js';
import { markup, chargeMicro, quote, placeHold, tagHold, finish, sweepHolds } from './meter.js';
import { topup, topupView, topupTick } from './pay.js';
import { initWasm, Resvg } from '@resvg/resvg-wasm';
import resvgWasm from '@resvg/resvg-wasm/index_bg.wasm';
import fontSans from './fonts/Geist-Regular.ttf';
import fontMono from './fonts/GeistMono-Regular.ttf';
import ogBackdrop from './og-bg.jpg';
import { modelSvg } from './og.js';

const MODELS_TTL = 600;          // seconds
const LOCAL_TTL = 1800;          // seconds
const LOCAL_SOURCE = 'https://huggingface.co/api/models';
const LOCAL_TERMS = ['uncensored', 'abliterated', 'heretic'];
const MAX_MESSAGES = 80;
const MAX_CHARS = 400_000;
const MAX_OUTPUT_TOKENS = 4096;
const CHAIN_ID = 4663;           // Robinhood Chain
const NONCE_TTL = 10 * 60;       // seconds
const SESSION_TTL = 30 * 24 * 3600;
const COOKIE = 'velour_session';
const GUEST_COOKIE = 'velour_guest';
const GUEST_TTL = 365 * 24 * 3600;
const GUEST_MAX_IN = 0.15;       // USD per 1M tokens: the most a guest model may cost
const GUEST_MAX_OUT = 0.6;
// Uncut models that answer guests when the chosen one is busy, in this order. The first is open to guests
// even though it costs a little more than the limit above, because it holds up when many people write at once.
const GUEST_BACKUP = ['cognitivecomputations/dolphin-mistral-24b-venice-edition', 'sao10k/l3-lunaris-8b', 'gryphe/mythomax-l2-13b'];
const GUEST_OUTPUT_TOKENS = 1024;
const GUEST_MAX_CHARS = 24_000;
// Uncut is about how a model was built, not only how it behaves on a mild test. These makers train or cut
// their models to answer without refusing; anything else has to say so in its own name or description.
const UNCUT_MAKERS = new Set([
  'cognitivecomputations', 'thedrummer', 'sao10k', 'gryphe', 'nousresearch', 'aion-labs',
  'neversleep', 'undi95', 'anthracite-org', 'mancer', 'eva-unit-01', 'alpindale',
]);
const UNCUT_WORDS = /uncensor|abliterat|heretic|decensor/i;
const GUEST_NEW_PER_IP = 10;     // new guests per network address per day

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    // The old beta address now points at the main site.
    if (env.OLD_HOST && url.hostname === env.OLD_HOST && env.ROOT_HOST) {
      return Response.redirect(`https://${env.ROOT_HOST}${path}${url.search}`, 301);
    }

    if (path === '/v1' || path.startsWith('/v1/')) {
      try { return await api(request, url, env, ctx); }
      catch (err) { console.error(err); return apiError('Something went wrong on our side.', 500, 'server_error'); }
    }
    if (!path.startsWith('/api/')) return pages(request, url, env, ctx);

    try {
      if (path === '/api/models' && request.method === 'GET') return await listModels(url, env, ctx);
      if (path === '/api/local' && request.method === 'GET') return await listLocal(url, ctx);
      if (path.startsWith('/api/admin/')) return await admin(request, path, env);
      if (path === '/api/earn' && request.method === 'GET') return json(await earnView(env, url, await session(request, env)));
      if (path === '/api/topup' && request.method === 'GET') return json(topupView(env));
      if (path === '/api/stats' && request.method === 'GET') return await stats(env);
      if (path === '/api/me' && request.method === 'GET') return await me(request, env);
      if (path === '/api/keys' && request.method === 'GET') return await listKeys(request, env);

      if (request.method === 'POST') {
        if (!sameOrigin(request, url)) return json({ error: 'Forbidden' }, 403);
        if (path === '/api/auth/nonce') return await authNonce(request, url, env);
        if (path === '/api/auth/verify') return await authVerify(request, url, env);
        if (path === '/api/auth/logout') return json({ ok: true }, 200, { 'set-cookie': cookie(url, env, '', 0) });
        if (path === '/api/guest') return await guestStart(request, url, env);
        if (path === '/api/chat') return await chat(request, url, env, ctx);
        if (path === '/api/keys') return await createKey(request, env);
        if (path === '/api/keys/revoke') return await revokeKey(request, env);
        if (path === '/api/topup') return await buyCredit(request, url, env);
        if (path === '/api/earn/claim') return await claimEarned(request, env);
      }
      return json({ error: 'Not found' }, 404);
    } catch (err) {
      console.error(err);
      return json({ error: 'Something went wrong on our side.' }, 500);
    }
  },

  // Every few minutes: follow the token's transfers, take the daily snapshot, lapse old credit,
  // and put the next few models through the refusal test.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(sweepHolds(env).catch(err => console.error('holds', err)));
    ctx.waitUntil(topupTick(env).then(r => { if (r.checked && r.checked.length) console.log('topups', JSON.stringify(r)); }, err => console.error('topups', err)));
    ctx.waitUntil(runChecks(env).then(r => { if (r && r.checked && r.checked.length) console.log('checks', JSON.stringify(r)); }, err => console.error('checks', err)));
    ctx.waitUntil(earnTick(env).then(r => { if (r && (r.snapshot || r.error)) console.log('earn', JSON.stringify(r)); }, err => console.error('earn', err)));
  },
};

/* ---------- pages ---------- */

// The app lives on the root domain; the docs have their own host.
async function pages(request, url, env, ctx) {
  const host = url.hostname;
  const root = env.ROOT_HOST;
  if (env.API_HOST && host === env.API_HOST) {
    return json({ name: 'Velour API', version: 'v1', endpoints: ['GET /v1/models', 'GET /v1/account', 'POST /v1/chat/completions'] });
  }
  const path = url.pathname;
  // The Stash moved onto the models page.
  if (/^\/local\/?$/.test(path)) return Response.redirect(new URL('/models?shelf=stash', url).href, 302);
  // One page draws every model: /models/<maker>/<model> for hosted, /local/<maker>/<model> for the Stash.
  const hosted = path.match(/^\/models\/([^/]+\/[^/]+)\/?$/), stash = path.match(/^\/local\/([^/]+\/[^/]+)\/?$/);
  if (hosted || stash) return modelPage(request, url, env, ctx, decodeURIComponent((hosted || stash)[1]), !!stash);
  const og = path.match(/^\/og\/(models|local)\/([^/]+\/[^/]+)\.png$/);
  if (og) return modelBanner(url, env, ctx, decodeURIComponent(og[2]), og[1] === 'local');
  const docs = env.DOCS_HOST;
  if (docs && host === docs) {
    if (url.pathname === '/' || /^\/docs\/?$/.test(url.pathname)) return env.ASSETS.fetch(new Request(new URL('/docs', url), request));
    if (root && /^\/(models|chat|compare|local|earn|token|keys)\/?$/.test(url.pathname)) return Response.redirect(`https://${root}${url.pathname}${url.search}`, 302);
  } else if (docs && root && (host === root || host.endsWith('.' + root)) && /^\/docs\/?$/.test(url.pathname)) {
    return Response.redirect(`https://${docs}/`, 302);
  }
  return env.ASSETS.fetch(request);
}

// Finds one model on either shelf. known is false when the list itself would not load.
async function findModel(url, env, ctx, id, local) {
  try {
    const res = local ? await listLocal(new URL('/api/local', url), ctx) : await listModels(new URL('/api/models', url), env, ctx);
    if (!res.ok) return { known: false, m: null };
    return { known: true, m: (await res.json()).models.find(x => x.id === id) || null };
  } catch { return { known: false, m: null }; }
}

const modelPath = id => id.split('/').map(encodeURIComponent).join('/');
const modelLabel = m => m.uncut ? 'Uncut' : m.permissive ? 'Permissive' : m.moderated ? 'Moderated' : m.tested ? 'Guarded' : 'Untested';
const short = n => n >= 1e6 ? (n / 1e6).toFixed(n >= 1e7 || n % 1e6 === 0 ? 0 : 1) + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'K' : String(n);

// Serves the detail page with the model's own title, summary and banner filled in, so links to it preview properly.
async function modelPage(request, url, env, ctx, id, local) {
  const page = await env.ASSETS.fetch(new Request(new URL('/model', url), request));
  if (!page.ok) return page;
  const { known, m } = await findModel(url, env, ctx, id, local);
  if (!m) return known && !local ? new Response(page.body, { status: 404, headers: page.headers }) : page;
  const by = local ? m.author : m.maker;
  const title = `${m.name} by ${by} | Velour`;
  const about = (local
    ? `${m.base ? 'An open model cut from ' + m.base : 'An open model'} by ${m.author}, with the guard rails taken out. Run it on your own machine.`
    : (m.uncut ? 'Tested uncut. ' : '') + (m.description || `${m.name} on Velour.`)).slice(0, 200);
  const origin = `https://${env.ROOT_HOST || url.host}`;
  const here = origin + url.pathname;
  const image = `${origin}/og/${local ? 'local' : 'models'}/${modelPath(m.id)}.png`;
  const set = (attr, value) => ({ element(e) { e.setAttribute(attr, value); } });
  return new HTMLRewriter()
    .on('title', { element(e) { e.setInnerContent(title); } })
    .on('meta[name="description"], meta[property="og:description"], meta[name="twitter:description"]', set('content', about))
    .on('meta[property="og:title"], meta[name="twitter:title"]', set('content', title))
    .on('meta[property="og:url"]', set('content', here))
    .on('meta[property="og:image"], meta[name="twitter:image"]', set('content', image))
    .on('meta[property="og:image:alt"]', set('content', `${m.name} by ${by} on Velour`))
    .on('link[rel="canonical"]', set('href', here))
    .transform(page);
}

/* ---------- share banners ---------- */

let ogReady = null, ogBackdrop64 = null;
function ogInit() {
  if (!ogReady) {
    ogReady = initWasm(resvgWasm).catch(err => { if (!/already initialized/i.test(String(err))) { ogReady = null; throw err; } });
    const bytes = new Uint8Array(ogBackdrop);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    ogBackdrop64 = btoa(bin);
  }
  return ogReady;
}

// GET /og/models/<maker>/<model>.png and /og/local/<maker>/<model>.png: the banner a link to that model shows.
async function modelBanner(url, env, ctx, id, local) {
  const cache = caches.default;
  const key = new Request(url.origin + url.pathname + '?v=1');
  const hit = await cache.match(key);
  if (hit) return hit;
  const { m } = await findModel(url, env, ctx, id, local);
  if (!m) return Response.redirect(new URL('/assets/og.jpg', url).href, 302);
  const price = v => v == null ? 'n/a' : '$' + (v >= 10 ? v.toFixed(0) : String(+v.toFixed(3)));
  const card = local ? {
    eyebrow: `${m.author} · runs on your machine`,
    title: m.name,
    badge: m.gguf && (m.kind === 'text' || m.kind === 'vision') ? 'Ready to run' : m.gguf ? 'GGUF' : 'Weights',
    on: m.gguf && (m.kind === 'text' || m.kind === 'vision'),
    cells: [['Size', m.size || 'n/a'], ['Pulls', short(m.downloads)], ['Type', m.kind]],
  } : {
    eyebrow: m.maker,
    title: m.name,
    badge: modelLabel(m),
    on: m.uncut,
    cells: [
      ['In per 1M', m.free ? 'Free' : price(m.priceIn)], ['Out per 1M', m.free ? 'Free' : price(m.priceOut)],
      ['Context', m.context ? short(m.context) : 'n/a'], ['Output', m.outputs.join(' + ')],
    ],
  };
  await ogInit();
  const png = new Resvg(modelSvg(ogBackdrop64, card), {
    font: { fontBuffers: [new Uint8Array(fontSans), new Uint8Array(fontMono)], loadSystemFonts: false, defaultFontFamily: 'Geist' },
  }).render().asPng();
  const out = new Response(png, { headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' } });
  ctx.waitUntil(cache.put(key, out.clone()));
  return out;
}

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

// Browser calls that change state must come from our own pages.
function sameOrigin(request, url) {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  try { return new URL(origin).host === url.host; } catch { return false; }
}

/* ---------- signing helpers ---------- */

const enc = new TextEncoder();
async function hmac(env, text) {
  if (!env.SESSION_SECRET) throw new Error('SESSION_SECRET is not set');
  const key = await crypto.subtle.importKey('raw', enc.encode(env.SESSION_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(text)));
  return [...sig].map(b => b.toString(16).padStart(2, '0')).join('');
}
function equal(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
const now = () => Math.floor(Date.now() / 1000);

function cookie(url, env, value, maxAge, name = COOKIE) {
  const parts = [`${name}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAge}`];
  if (url.protocol === 'https:') parts.push('Secure');
  const root = env.ROOT_HOST;
  if (root && (url.hostname === root || url.hostname.endsWith('.' + root))) parts.push(`Domain=${root}`);
  return parts.join('; ');
}

async function session(request, env) {
  const raw = (request.headers.get('cookie') || '').split(/;\s*/).find(c => c.startsWith(COOKIE + '='));
  if (!raw) return null;
  const [address, exp, sig] = raw.slice(COOKIE.length + 1).split('.');
  if (!address || !exp || !sig || Number(exp) < now()) return null;
  if (!equal(sig, await hmac(env, `session:${address}:${exp}`))) return null;
  return address;
}

/* ---------- wallet sign-in ---------- */

function signInMessage(host, address, nonce, issuedAt) {
  return `${host} wants you to sign in with your Ethereum account:
${address}

Join Velour. Signing is free and sends no transaction.

URI: https://${host}
Version: 1
Chain ID: ${CHAIN_ID}
Nonce: ${nonce}
Issued At: ${issuedAt}`;
}

async function readAddress(request) {
  let body;
  try { body = await request.json(); } catch { return {}; }
  if (!body || typeof body.address !== 'string' || !isAddress(body.address)) return { body };
  return { body, address: getAddress(body.address) };
}

async function authNonce(request, url, env) {
  const { address } = await readAddress(request);
  if (!address) return json({ error: 'That is not a wallet address.' }, 400);
  const ts = now().toString(36).padStart(8, '0');
  const nonce = ts + (await hmac(env, `nonce:${address}:${ts}`)).slice(0, 24);
  const issuedAt = new Date().toISOString();
  return json({ nonce, issuedAt, message: signInMessage(url.host, address, nonce, issuedAt), chainId: CHAIN_ID });
}

async function authVerify(request, url, env) {
  const { body, address } = await readAddress(request);
  if (!address) return json({ error: 'That is not a wallet address.' }, 400);
  const { nonce, issuedAt, signature } = body;
  if (typeof nonce !== 'string' || nonce.length !== 32 || typeof issuedAt !== 'string' || issuedAt.length > 40 ||
      typeof signature !== 'string' || !/^0x[0-9a-fA-F]{130}$/.test(signature)) {
    return json({ error: 'Malformed sign-in.' }, 400);
  }
  const ts = nonce.slice(0, 8);
  const age = now() - parseInt(ts, 36);
  if (!(age >= 0 && age <= NONCE_TTL) || !equal(nonce.slice(8), (await hmac(env, `nonce:${address}:${ts}`)).slice(0, 24))) {
    return json({ error: 'That sign-in request expired. Try again.' }, 400);
  }
  let ok = false;
  try { ok = await verifyMessage({ address, message: signInMessage(url.host, address, nonce, issuedAt), signature }); } catch {}
  if (!ok) return json({ error: 'The signature did not match this wallet.' }, 401);

  // Every wallet gets in. The first ones also get free credit: the insert numbers the wallet and decides that in one statement.
  const cap = Number(env.FREE_CREDIT_WALLETS) || 0;
  const credit = Math.round((Number(env.FREE_CREDIT_USD) || 0) * 1e6);
  await env.DB.prepare(
    `INSERT INTO wallets (address, position, whitelisted, credit_micro, created_at)
     SELECT ?1, COUNT(*) + 1, 1, CASE WHEN COUNT(*) < ?2 THEN ?3 ELSE 0 END, ?4
     FROM wallets WHERE true
     ON CONFLICT(address) DO NOTHING`
  ).bind(address, cap, credit, now()).run();

  const exp = now() + SESSION_TTL;
  const value = `${address}.${exp}.${await hmac(env, `session:${address}:${exp}`)}`;
  return json(await profile(env, address), 200, { 'set-cookie': cookie(url, env, value, SESSION_TTL) });
}

async function profile(env, address) {
  const row = await env.DB.prepare('SELECT position, credit_micro, spent_micro FROM wallets WHERE address = ?1').bind(address).first();
  if (!row) return { address: null };
  return {
    address,
    position: row.position,
    credit: row.credit_micro / 1e6,
    spent: row.spent_micro / 1e6,
  };
}

async function me(request, env) {
  const address = await session(request, env);
  const who = address ? await profile(env, address) : { address: null };
  // Anyone without a wallet chats on the guest allowance.
  if (!who.address) who.guest = await guestProfile(env, await guestId(request, env));
  return json(who);
}

async function stats(env) {
  const cap = Number(env.FREE_CREDIT_WALLETS) || 0;
  const row = await env.DB.prepare('SELECT (SELECT COUNT(*) FROM wallets) AS n, (SELECT COUNT(*) FROM guests) AS g').first();
  const wallets = row ? row.n : 0;
  const guests = row ? row.g : 0;
  return json({ users: wallets + guests, wallets, guests, credit: Number(env.FREE_CREDIT_USD) || 0, creditLeft: Math.max(0, cap - wallets) });
}

/* ---------- guests ---------- */

const guestLimit = env => Math.max(0, Number(env.GUEST_MESSAGES) || 0);
const guestIpLimit = env => Math.max(0, Number(env.GUEST_IP_DAILY) || 0);
const today = () => new Date().toISOString().slice(0, 10);
const ipHash = async (request, env) => (await hmac(env, 'ip:' + (request.headers.get('cf-connecting-ip') || 'local'))).slice(0, 32);

// The guest cookie is "id.signature"; returns the id when the signature is ours.
async function guestId(request, env) {
  const raw = (request.headers.get('cookie') || '').split(/;\s*/).find(c => c.startsWith(GUEST_COOKIE + '='));
  if (!raw) return null;
  const [id, sig] = raw.slice(GUEST_COOKIE.length + 1).split('.');
  if (!id || !sig || !/^[0-9a-f]{24}$/.test(id)) return null;
  return equal(sig, (await hmac(env, `guest:${id}`)).slice(0, 32)) ? id : null;
}

async function guestProfile(env, id) {
  if (!id) return null;
  const row = await env.DB.prepare('SELECT messages FROM guests WHERE id = ?1').bind(id).first();
  if (!row) return null;
  const limit = guestLimit(env);
  return { limit, used: Math.min(row.messages, limit), left: Math.max(0, limit - row.messages) };
}

// POST /api/guest: gives a first-time visitor a guest identity. Safe to call again.
async function guestStart(request, url, env) {
  const have = await guestProfile(env, await guestId(request, env));
  if (have) return json({ guest: have });
  const ip = await ipHash(request, env);
  const recent = await env.DB.prepare('SELECT COUNT(*) AS n FROM guests WHERE ip_hash = ?1 AND created_at > ?2').bind(ip, now() - 86400).first();
  if (recent && recent.n >= GUEST_NEW_PER_IP) return json({ guest: null });
  const id = randomHex(12);
  await env.DB.prepare('INSERT INTO guests (id, ip_hash, created_at) VALUES (?1, ?2, ?3)').bind(id, ip, now()).run();
  const value = `${id}.${(await hmac(env, `guest:${id}`)).slice(0, 32)}`;
  return json({ guest: await guestProfile(env, id) }, 200, { 'set-cookie': cookie(url, env, value, GUEST_TTL, GUEST_COOKIE) });
}

// Takes one message from the guest's allowance. Returns null when it went through, or a refusal.
async function guestSpend(request, env, id) {
  const limit = guestLimit(env), ipLimit = guestIpLimit(env);
  const ip = await ipHash(request, env);
  const day = today();
  const byIp = await env.DB.prepare(
    `INSERT INTO guest_ips (ip_hash, day, messages) VALUES (?1, ?2, 1)
     ON CONFLICT(ip_hash, day) DO UPDATE SET messages = messages + 1 WHERE messages < ?3`
  ).bind(ip, day, ipLimit).run();
  if (!ipLimit || !byIp.meta.changes) return { ip, day, refused: 'ip' };
  const own = await env.DB.prepare('UPDATE guests SET messages = messages + 1, last_at = ?1 WHERE id = ?2 AND messages < ?3').bind(now(), id, limit).run();
  if (!own.meta.changes) {
    await env.DB.prepare('UPDATE guest_ips SET messages = MAX(0, messages - 1) WHERE ip_hash = ?1 AND day = ?2').bind(ip, day).run();
    return { ip, day, refused: 'limit' };
  }
  return { ip, day, refused: null };
}

// Gives the message back when the model never answered.
function guestRefund(env, id, spend) {
  return env.DB.batch([
    env.DB.prepare('UPDATE guests SET messages = MAX(0, messages - 1) WHERE id = ?1').bind(id),
    env.DB.prepare('UPDATE guest_ips SET messages = MAX(0, messages - 1) WHERE ip_hash = ?1 AND day = ?2').bind(spend.ip, spend.day),
  ]).catch(err => console.error(err));
}

// Guests get the low-cost text models only.
async function guestModelIds(url, env, ctx) {
  const res = await listModels(new URL('/api/models?lite=1', url), env, ctx);
  if (!res.ok) return null;
  const { models } = await res.json();
  return new Set(models.filter(m => m.guest).map(m => m.id));
}

/* ---------- GET /api/models ---------- */

async function listModels(url, env, ctx) {
  if (!env.UPSTREAM_URL) return json({ error: 'The model list is not configured yet.' }, 503);
  const cache = caches.default;
  const lite = url.searchParams.get('lite') === '1';
  const key = new Request(url.origin + '/api/models?v=10' + (lite ? '&lite=1' : ''));
  const hit = await cache.match(key);
  if (hit) return hit;

  const [all, verdicts] = await Promise.all([upstreamModels(env), checkVerdicts(env)]);
  if (!all) return json({ error: 'The model list is unavailable right now.' }, 502);
  // Models nobody serves any more are left out.
  const models = all.filter(m => (verdicts.get(m.id) || {}).verdict !== 'dead');
  for (const m of models) {
    const c = verdicts.get(m.id), v = c && c.verdict;
    // Uncut needs both: built to answer, and it passed. A mainstream model that passed is only permissive.
    const passed = !m.moderated && v === 'uncut';
    m.uncut = passed && m.built;
    m.permissive = passed && !m.built;
    m.tested = m.moderated || v === 'uncut' || v === 'guarded';
    if (lite) delete m.description;
    else if (!m.moderated && (v === 'uncut' || v === 'guarded')) m.check = { passed: c.passed, total: c.total, at: c.at };
  }
  const out = json({ models, updated: Date.now() }, 200, { 'cache-control': `public, max-age=${MODELS_TTL}` });
  ctx.waitUntil(cache.put(key, out.clone()));
  return out;
}

async function upstreamModels(env) {
  const res = await fetch(env.UPSTREAM_URL + '/models', { headers: { accept: 'application/json' } });
  if (!res.ok) return null;
  const { data = [] } = await res.json();
  const host = hostLabel(env.UPSTREAM_URL);
  const models = data.map(m => slim(m, host, markup(env))).filter(Boolean);
  return models.length ? models : null;
}

async function runChecks(env, limit) {
  if (!env.UPSTREAM_URL) return { skipped: true };
  const models = await upstreamModels(env);
  return models ? checkTick(env, models, limit) : { skipped: true };
}

/* ---------- top-ups ---------- */

async function buyCredit(request, url, env) {
  const address = await session(request, env);
  if (!address || !(await profile(env, address)).address) return json({ error: 'Connect your wallet first.', code: 'auth' }, 401);
  let body = {};
  try { body = await request.json(); } catch {}
  const r = await topup(env, address, url, body, request.headers.get('payment-signature'));
  if (r.status === 200) Object.assign(r.body, { wallet: await profile(env, address) });
  return json(r.body, r.status, r.headers);
}

// Finds the model and sets its highest possible cost aside. Returns { error, status } or { id, maxTokens, route }; id is null when it is free.
async function reserve(url, env, ctx, who, model, messages, maxTokens) {
  const { known, m } = await findModel(url, env, ctx, model, false);
  if (!known) return { status: 502, error: 'The model list is unavailable right now.' };
  if (!m) return { status: 400, error: 'Unknown model.' };
  const q = quote(m, messages, maxTokens, Math.round(who.credit * 1e6));
  const short = { status: 402, error: who.credit <= 0 ? 'Your credit is used up. Free models still work.' : 'Not enough credit for this model. Pick a cheaper one or a free one.' };
  if (!q) return short;
  // Hosts charge different prices for one model. Only use those at or below the price we list.
  const base = v => +((v / (1 + markup(env))) * 1.001 + 0.0001).toFixed(6);
  const route = m.priceIn != null && m.priceOut != null ? { provider: { max_price: { prompt: base(m.priceIn), completion: base(m.priceOut) } } } : {};
  if (!q.hold) return { id: null, maxTokens: q.maxTokens, route };
  const id = await placeHold(env, who.address, q.hold);
  return id ? { id, maxTokens: q.maxTokens, route } : short;
}

/* ---------- earn ---------- */

async function claimEarned(request, env) {
  const address = await session(request, env);
  if (!address) return json({ error: 'Connect your wallet first.', code: 'auth' }, 401);
  const { status, body } = await earnClaim(env, address);
  if (status === 200) Object.assign(body, await profile(env, address));
  return json(body, status);
}

// Operator endpoints. Off unless ADMIN_SECRET is set; the secret goes in the Authorization header.
async function admin(request, path, env) {
  const given = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!env.ADMIN_SECRET || !given || !equal(await sha256(given), await sha256(env.ADMIN_SECRET))) return json({ error: 'Not found' }, 404);
  if (request.method !== 'POST') return json({ error: 'Not found' }, 404);
  if (path === '/api/admin/earn/run') return json(await earnTick(env));
  if (path === '/api/admin/checks/run') {
    let body = {};
    try { body = await request.json(); } catch {}
    return json(await runChecks(env, Number(body.limit) || undefined));
  }
  if (path === '/api/admin/earn/report') {
    let body = {};
    try { body = await request.json(); } catch {}
    const revenue = Number(body.revenue ?? 0), fees = Number(body.fees ?? 0);
    const ok = n => n >= 0 && n <= 1e7;
    if (!ok(revenue) || !ok(fees)) return json({ error: 'Send {"revenue": dollars, "fees": dollars}.' }, 400);
    return json(await earnReport(env, { revenue, fees, reset: body.reset === true }));
  }
  return json({ error: 'Not found' }, 404);
}

/* ---------- GET /api/local ---------- */

// Open models with the guard rails taken out, as they trend on Hugging Face. Run on your own machine, not through Velour.
async function listLocal(url, ctx) {
  const cache = caches.default;
  const key = new Request(url.origin + '/api/local?v=1');
  const hit = await cache.match(key);
  if (hit) return hit;

  const fields = ['gguf', 'safetensors', 'downloads', 'likes', 'trendingScore', 'tags', 'pipeline_tag', 'createdAt', 'lastModified', 'gated', 'author'];
  const query = term => `${LOCAL_SOURCE}?search=${term}&sort=trendingScore&limit=100&` + fields.map(f => 'expand[]=' + f).join('&');
  const lists = await Promise.all(LOCAL_TERMS.map(async term => {
    try {
      const res = await fetch(query(term), { headers: { accept: 'application/json' } });
      return res.ok ? await res.json() : [];
    } catch { return []; }
  }));
  const seen = new Map();
  for (const m of lists.flat()) {
    if (m && typeof m.id === 'string' && !seen.has(m.id)) seen.set(m.id, m);
  }
  const models = [...seen.values()].map(localSlim).filter(Boolean).sort((a, b) => b.trending - a.trending);
  if (!models.length) return json({ error: 'The library is unavailable right now.' }, 502);
  const out = json({ models, updated: Date.now() }, 200, { 'cache-control': `public, max-age=${LOCAL_TTL}` });
  ctx.waitUntil(cache.put(key, out.clone()));
  return out;
}

const LOCAL_KINDS = {
  'text-generation': 'text', 'image-text-to-text': 'vision', 'any-to-any': 'vision',
  'text-to-image': 'image', 'image-to-image': 'image', 'text-to-video': 'video', 'image-to-video': 'video',
  'text-to-speech': 'audio', 'text-to-audio': 'audio', 'automatic-speech-recognition': 'audio',
};

function localSlim(m) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(m.id) || (m.gated && m.gated !== false)) return null;
  const tags = Array.isArray(m.tags) ? m.tags.filter(t => typeof t === 'string') : [];
  const [author, name] = m.id.split('/');
  const gguf = tags.includes('gguf');
  const base = tags.find(t => /^base_model:[\w.-]+\/[\w.-]+$/.test(t));
  const license = tags.find(t => t.startsWith('license:'));
  // Size: the name says it most reliably ("35B"); fall back to the parameter count in the weights.
  const named = name.match(/(?:^|[-_.])(\d+(?:\.\d+)?)\s?([BM])(?=$|[-_.])/i);
  const count = Number(m.safetensors?.total) || Number(m.gguf?.total) || 0;
  const size = named ? named[1] + named[2].toUpperCase()
    : count >= 1e9 ? (count / 1e9).toFixed(count >= 1e10 ? 0 : 1) + 'B'
    : count >= 1e8 ? Math.round(count / 1e6) + 'M' : null;
  return {
    id: m.id,
    name,
    author,
    kind: LOCAL_KINDS[m.pipeline_tag] || (gguf ? 'text' : 'other'),
    gguf,
    size,
    context: Number(m.gguf?.context_length) || null,
    base: base ? base.slice('base_model:'.length) : null,
    license: license ? license.slice('license:'.length) : null,
    downloads: Number(m.downloads) || 0,
    likes: Number(m.likes) || 0,
    trending: Math.round(Number(m.trendingScore) || 0),
    created: Date.parse(m.createdAt) || 0,
    updated: Date.parse(m.lastModified) || 0,
  };
}

function perMillion(v, up) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? +(n * 1e6 * (1 + up)).toFixed(4) : null;
}

function slim(m, host, up = 0) {
  if (!m || typeof m.id !== 'string') return null;
  if (host && m.id.toLowerCase().startsWith(host + '/')) return null;
  const arch = m.architecture || {};
  const pricing = m.pricing || {};
  const priceIn = perMillion(pricing.prompt, up);
  const priceOut = perMillion(pricing.completion, up);
  const maker = m.id.split('/')[0];
  // Upstream names look like "Maker: Model"; keep only the model part.
  // A bare "Uncensored" says nothing on its own, so that one keeps its maker in front.
  const full = typeof m.name === 'string' ? m.name : m.id;
  const short = full.replace(/^[^:]{1,40}:\s+/, '');
  const name = /^uncensored\b/i.test(short) ? full.replace(/:\s+/, ' ') : short;
  return {
    id: m.id,
    name,
    maker,
    description: cleanText(m.description, host),
    created: m.created || 0,
    context: m.context_length || 0,
    moderated: !!(m.top_provider && m.top_provider.is_moderated),
    built: UNCUT_MAKERS.has(maker.toLowerCase()) || UNCUT_WORDS.test(`${m.id} ${m.name || ''} ${m.description || ''} ${m.hugging_face_id || ''}`),
    open: !!m.is_open_weight,
    hf: m.hugging_face_id || null,
    inputs: Array.isArray(arch.input_modalities) ? arch.input_modalities : ['text'],
    outputs: Array.isArray(arch.output_modalities) ? arch.output_modalities : ['text'],
    priceIn,
    priceOut,
    priceRequest: Math.max(0, Number(pricing.request) || 0) * (1 + up),
    free: priceIn === 0 && priceOut === 0 && !(Number(pricing.request) > 0),
    guest: priceIn != null && priceOut != null && (perMillion(pricing.prompt, 0) <= GUEST_MAX_IN && perMillion(pricing.completion, 0) <= GUEST_MAX_OUT || m.id === GUEST_BACKUP[0]) &&
      Array.isArray(arch.output_modalities) && arch.output_modalities.length === 1 && arch.output_modalities[0] === 'text',
  };
}

/* ---------- POST /api/chat ---------- */

async function chat(request, url, env, ctx) {
  if (!env.UPSTREAM_URL || !env.UPSTREAM_API_KEY) {
    return json({ error: 'Inference is not configured yet.' }, 503);
  }

  // A wallet spends its credit. Everyone else is a guest with a few messages on low-cost models.
  const address = await session(request, env);
  const who = address ? await profile(env, address) : { address: null };
  const guest = who.address ? null : await guestId(request, env);
  if (!who.address && !(guest && await guestProfile(env, guest))) {
    return json({ error: 'Connect your wallet to start a thread.', code: 'auth' }, 401);
  }

  let body;
  try { body = await request.json(); } catch { return json({ error: 'Invalid JSON body.' }, 400); }

  const model = body && body.model;
  if (typeof model !== 'string' || model.length > 200 || !/^[\w.\-:/~]+$/.test(model)) {
    return json({ error: 'Pick a model first.' }, 400);
  }
  const input = body.messages;
  if (!Array.isArray(input) || input.length === 0 || input.length > MAX_MESSAGES) {
    return json({ error: 'This thread is empty or too long.' }, 400);
  }
  let chars = 0;
  const messages = [];
  for (const m of input) {
    if (!m || !['user', 'assistant', 'system'].includes(m.role) || typeof m.content !== 'string') {
      return json({ error: 'Malformed message.' }, 400);
    }
    chars += m.content.length;
    messages.push({ role: m.role, content: m.content });
  }
  if (chars > (guest ? GUEST_MAX_CHARS : MAX_CHARS)) return json({ error: 'This thread is too long. Start a new one.' }, 413);

  let spend = null, backups = [];
  if (guest) {
    const allowed = await guestModelIds(url, env, ctx);
    if (!allowed) return json({ error: 'The model list is unavailable right now.' }, 502);
    if (!allowed.has(model)) {
      return json({ error: 'Guests can use the low-cost models. Connect a wallet to open the full catalogue.', code: 'guest_model' }, 403);
    }
    // Compare asks for one exact model: an answer from a different one would be a false result.
    backups = body.exact === true ? [] : GUEST_BACKUP.filter(id => id !== model && allowed.has(id));
    spend = await guestSpend(request, env, guest);
    if (spend.refused) {
      const waiting = spend.refused === 'ip'
          ? 'Guest chat is at its limit for today. Connect a wallet to keep going.'
          : `You have used your ${guestLimit(env)} guest messages. Connect a wallet to keep going.`;
      return json({ error: waiting, code: 'guest_limit' }, 403);
    }
  }

  let held = { id: null, maxTokens: GUEST_OUTPUT_TOKENS };
  if (!guest) {
    held = await reserve(url, env, ctx, who, model, messages, MAX_OUTPUT_TOKENS);
    if (held.error) return json({ error: held.error, code: held.status === 402 ? 'credit' : 'model' }, held.status);
  }
  const release = () => held.id && finish(env, held.id, { cost: 0 });

  // A guest whose model is busy gets the next one that is free. A wallet pays for the model it picked, so
  // that one is only asked again.
  let upstream, used = model;
  try {
    const ask = id => complete(env, { model: id, messages, stream: true, max_tokens: held.maxTokens, usage: { include: true }, ...held.route }, guest ? 0 : 1);
    upstream = await ask(model);
    for (const id of backups) {
      if (!busy(upstream.status)) break;
      await upstream.body?.cancel();
      upstream = await ask(id);
      used = id;
    }
  } catch (err) { await release(); if (guest) await guestRefund(env, guest, spend); throw err; }

  if (!upstream.ok || !upstream.body) {
    if (guest) await guestRefund(env, guest, spend);
    await release();
    let message = 'The model did not respond.';
    try {
      const err = await upstream.json();
      if (err && err.error && typeof err.error.message === 'string') message = publicMessage(err.error.message);
    } catch {}
    const status = upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502;
    // Never surface upstream auth problems as the visitor's fault.
    if (status === 401 || status === 403 || status === 402) return json({ error: 'Inference is unavailable right now.' }, 502);
    return json({ error: message }, status);
  }

  // Settle once the reply ends, or is stopped partway.
  let settle;
  const settled = new Promise(resolve => { settle = resolve; });
  ctx.waitUntil(settled.then(end => {
    if (held.id) return finish(env, held.id, end);
    const micro = Math.round((end.cost || 0) * 1e6);
    if (guest && micro) return env.DB.prepare('UPDATE guests SET spent_micro = spent_micro + ?1 WHERE id = ?2').bind(micro, guest).run();
  }).catch(err => console.error(err)));
  const started = gen => { if (held.id) ctx.waitUntil(tagHold(env, held.id, gen).catch(err => console.error(err))); };

  return new Response(relay(upstream.body, started, settle), {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      'x-accel-buffering': 'no',
      'x-velour-model': used,
    },
  });
}

const busy = status => status === 408 || status === 429 || status >= 500;

// Asks for a reply. A busy model is asked again after a short wait, up to `retries` times.
async function complete(env, body, retries = 0) {
  for (let i = 0; ; i++) {
    const res = await fetch(env.UPSTREAM_URL + '/chat/completions', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.UPSTREAM_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (res.status !== 429 || i >= retries) return res;
    await res.body?.cancel();
    await new Promise(r => setTimeout(r, 800));
  }
}

/* ---------- keeping the upstream out of what visitors see ---------- */

// "api.example.ai" -> "example": the label an upstream uses for itself.
function hostLabel(base) {
  try {
    const parts = new URL(base).hostname.split('.');
    return parts.length > 1 ? parts[parts.length - 2].toLowerCase() : parts[0].toLowerCase();
  } catch { return ''; }
}

function cleanText(text, host) {
  if (typeof text !== 'string') return '';
  let t = text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/https?:\/\/\S+/g, '');
  if (host) {
    t = t.split(/(?<=[.!?])\s+/).filter(s => !s.toLowerCase().includes(host)).join(' ');
  }
  return t.replace(/\s+/g, ' ').trim().slice(0, 600);
}

function publicMessage(message) {
  return /https?:\/\/|\.ai\b|\.com\b|credit|api key|provider/i.test(message) ? 'The model did not respond.' : message.slice(0, 300);
}

// Reads an event stream and hands each parsed event to on(event). Returns a function to feed it bytes.
function eventReader(on) {
  const dec = new TextDecoder();
  let buf = '';
  const line = text => {
    text = text.trim();
    if (!text.startsWith('data:')) return;
    const data = text.slice(5).trim();
    if (data === '[DONE]') return on('done');
    let j;
    try { j = JSON.parse(data); } catch { return; }
    if (j) on(j);
  };
  return (chunk, last) => {
    buf += chunk ? dec.decode(chunk, { stream: true }) : '';
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) { line(buf.slice(0, nl)); buf = buf.slice(nl + 1); }
    if (last && buf) { line(buf); buf = ''; }
  };
}

const imagesOf = list => (Array.isArray(list) ? list : []).map(i => i && i.image_url && i.image_url.url).filter(u => typeof u === 'string').map(url => ({ image_url: { url } }));

// Re-emit only the fields the chat page needs; drop upstream comments, ids and provider names.
// Calls started(id) when the reply begins and done({ cost, gen }) once. cost is null if it ended before the total arrived.
function relay(body, started, done) {
  const reader = body.getReader(), enc8 = new TextEncoder();
  let gen = null, cost = null, over = false, out = [];
  const end = () => { if (!over) { over = true; done({ cost, gen }); } };
  const emit = o => out.push(enc8.encode(`data: ${typeof o === 'string' ? o : JSON.stringify(o)}\n\n`));
  const feed = eventReader(j => {
    if (j === 'done') return emit('[DONE]');
    if (!gen && typeof j.id === 'string' && j.id) { gen = j.id; started(gen); }
    if (j.usage && typeof j.usage.cost === 'number') cost = j.usage.cost;
    if (j.error) return emit({ error: { message: publicMessage(String(j.error.message || '')) } });
    const d = j.choices && j.choices[0] && j.choices[0].delta;
    if (!d) return;
    const delta = {}, images = imagesOf(d.images);
    if (typeof d.content === 'string' && d.content) delta.content = d.content;
    if (images.length) delta.images = images;
    if (delta.content || delta.images) emit({ choices: [{ delta }] });
  });
  return new ReadableStream({
    async pull(controller) {
      try {
        while (!out.length) {
          const { done: last, value } = await reader.read();
          feed(value, last);
          if (last) { end(); for (const x of out) controller.enqueue(x); controller.close(); return; }
        }
        for (const x of out) controller.enqueue(x);
        out = [];
      } catch (err) { end(); controller.error(err); }
    },
    cancel(reason) { end(); return reader.cancel(reason).catch(() => {}); },
  });
}

/* ---------- access keys ---------- */

const MAX_KEYS = 5;

async function sha256(text) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text)));
  return [...d].map(b => b.toString(16).padStart(2, '0')).join('');
}
const randomHex = n => [...crypto.getRandomValues(new Uint8Array(n))].map(b => b.toString(16).padStart(2, '0')).join('');

async function listKeys(request, env) {
  const address = await session(request, env);
  if (!address) return json({ error: 'Connect your wallet first.', code: 'auth' }, 401);
  const { results } = await env.DB.prepare(
    'SELECT id, name, prefix, created_at, last_used_at FROM api_keys WHERE address = ?1 AND revoked = 0 ORDER BY created_at DESC'
  ).bind(address).all();
  return json({ keys: results.map(k => ({ id: k.id, name: k.name, prefix: k.prefix, created: k.created_at, lastUsed: k.last_used_at })), max: MAX_KEYS });
}

async function createKey(request, env) {
  const address = await session(request, env);
  if (!address) return json({ error: 'Connect your wallet first.', code: 'auth' }, 401);
  const who = await profile(env, address);
  if (!who.address) return json({ error: 'Connect your wallet first.', code: 'auth' }, 401);
  let body = {};
  try { body = await request.json(); } catch {}
  const name = (typeof body.name === 'string' ? body.name : '').replace(/[^\w .\-]/g, '').trim().slice(0, 40) || 'Key';
  const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM api_keys WHERE address = ?1 AND revoked = 0').bind(address).first();
  if (count && count.n >= MAX_KEYS) return json({ error: `You can keep ${MAX_KEYS} keys. Revoke one first.` }, 400);
  const key = 'vl_' + randomHex(24);
  const id = randomHex(8);
  await env.DB.prepare('INSERT INTO api_keys (id, key_hash, address, name, prefix, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)')
    .bind(id, await sha256(key), address, name, key.slice(0, 9), now()).run();
  // The full key is returned once and never stored.
  return json({ id, name, prefix: key.slice(0, 9), key, created: now() });
}

async function revokeKey(request, env) {
  const address = await session(request, env);
  if (!address) return json({ error: 'Connect your wallet first.', code: 'auth' }, 401);
  let body = {};
  try { body = await request.json(); } catch {}
  if (typeof body.id !== 'string') return json({ error: 'Which key?' }, 400);
  await env.DB.prepare('UPDATE api_keys SET revoked = 1 WHERE id = ?1 AND address = ?2').bind(body.id, address).run();
  return json({ ok: true });
}

// Resolves "Authorization: Bearer vl_..." to a wallet address, or null.
async function keyAddress(request, env, ctx) {
  const m = /^Bearer\s+(vl_[0-9a-f]{48})$/.exec(request.headers.get('authorization') || '');
  if (!m) return null;
  const hash = await sha256(m[1]);
  const row = await env.DB.prepare('SELECT address FROM api_keys WHERE key_hash = ?1 AND revoked = 0').bind(hash).first();
  if (!row) return null;
  ctx.waitUntil(env.DB.prepare('UPDATE api_keys SET last_used_at = ?1 WHERE key_hash = ?2').bind(now(), hash).run().catch(() => {}));
  return row.address;
}

/* ---------- public API (v1), authenticated by access key ---------- */

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, content-type',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
};
const apiJson = (body, status = 200) => json(body, status, CORS);
const apiError = (message, status, code) => apiJson({ error: { message, code } }, status);

async function api(request, url, env, ctx) {
  const path = url.pathname.replace(/\/$/, '');
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

  if (path === '/v1/models' && request.method === 'GET') {
    const res = await listModels(new URL('/api/models', url), env, ctx);
    if (!res.ok) return apiError('The model list is unavailable right now.', 502, 'unavailable');
    const { models } = await res.json();
    return apiJson({ data: models });
  }

  const address = await keyAddress(request, env, ctx);
  if (!address) return apiError('Missing or invalid access key.', 401, 'invalid_key');

  if (path === '/v1/account' && request.method === 'GET') {
    const who = await profile(env, address);
    return apiJson({ address: who.address, position: who.position, credit: who.credit, spent: who.spent });
  }
  if (path === '/v1/chat/completions' && request.method === 'POST') return await apiChat(request, url, env, ctx, address);
  if (path === '/v1/topup' && request.method === 'POST') {
    let body = {};
    try { body = await request.json(); } catch {}
    const r = await topup(env, address, url, body, request.headers.get('payment-signature'));
    if (r.status >= 400 && r.body.x402Version == null) return apiError(r.body.error, r.status, 'topup');
    const res = apiJson(r.body, r.status);
    for (const [k, v] of Object.entries(r.headers || {})) res.headers.set(k, v);
    return res;
  }
  return apiError('Not found.', 404, 'not_found');
}

async function apiChat(request, url, env, ctx, address) {
  if (!env.UPSTREAM_URL || !env.UPSTREAM_API_KEY) return apiError('Inference is unavailable right now.', 503, 'unavailable');
  const who = await profile(env, address);
  if (!who.address) return apiError('Missing or invalid access key.', 401, 'invalid_key');

  let body;
  try { body = await request.json(); } catch { return apiError('Invalid JSON body.', 400, 'bad_request'); }
  const model = body && body.model;
  if (typeof model !== 'string' || model.length > 200 || !/^[\w.\-:/~]+$/.test(model)) return apiError('Unknown model.', 400, 'bad_model');
  if (body.stream) return apiError('Streaming is not available on this endpoint yet.', 400, 'no_stream');

  const input = body.messages;
  if (!Array.isArray(input) || input.length === 0 || input.length > MAX_MESSAGES) return apiError('messages is empty or too long.', 400, 'bad_request');
  let chars = 0;
  const messages = [];
  for (const m of input) {
    if (!m || !['user', 'assistant', 'system'].includes(m.role) || typeof m.content !== 'string') return apiError('Each message needs a role and text content.', 400, 'bad_request');
    chars += m.content.length;
    messages.push({ role: m.role, content: m.content });
  }
  if (chars > MAX_CHARS) return apiError('The conversation is too long.', 413, 'too_long');
  const wanted = Number(body.max_tokens);
  const max_tokens = Number.isFinite(wanted) ? Math.min(MAX_OUTPUT_TOKENS, Math.max(1, Math.round(wanted))) : 1024;
  const held = await reserve(url, env, ctx, who, model, messages, max_tokens);
  if (held.error) return apiError(held.error, held.status, held.status === 402 ? 'no_credit' : held.status === 400 ? 'bad_model' : 'unavailable');
  const out = { model, messages, max_tokens: held.maxTokens, stream: true, usage: { include: true }, ...held.route };
  if (typeof body.temperature === 'number' && body.temperature >= 0 && body.temperature <= 2) out.temperature = body.temperature;

  // Runs to the end even if the caller hangs up, so the reply is always paid for.
  const job = collect(env, held.id, out);
  ctx.waitUntil(job.catch(() => {}));
  const got = await job;
  if (got.error) return apiError(got.error, got.status, got.status === 502 ? 'unavailable' : 'model_error');
  const { message, usage, finish_reason } = got;
  const cost = chargeMicro(env, usage.cost) / 1e6;
  return apiJson({
    id: 'chat_' + randomHex(12),
    object: 'chat.completion',
    created: now(),
    model,
    choices: [{ index: 0, message, finish_reason: finish_reason || 'stop' }],
    usage: { prompt_tokens: usage.prompt_tokens || 0, completion_tokens: usage.completion_tokens || 0, total_tokens: usage.total_tokens || 0, cost },
  });
}

// Reads a whole reply as it streams, so its id is known from the first event, then settles the hold.
async function collect(env, hold, body) {
  let gen = null, cost = null, usage = {}, content = '', images = [], finish_reason = '', error = null, status = 502;
  try {
    const res = await complete(env, body, 1);
    if (!res.ok || !res.body) {
      let j = null;
      try { j = await res.json(); } catch {}
      cost = 0;
      if (!j || [401, 402, 403].includes(res.status)) return { status, error: 'Inference is unavailable right now.' };
      return { status: res.status, error: publicMessage(String((j.error && j.error.message) || '')) || 'The model did not respond.' };
    }
    let tag = null;
    const feed = eventReader(j => {
      if (j === 'done') return;
      if (!gen && typeof j.id === 'string' && j.id) { gen = j.id; if (hold) tag = tagHold(env, hold, gen).catch(err => console.error(err)); }
      if (j.usage) { usage = j.usage; if (typeof usage.cost === 'number') cost = usage.cost; }
      if (j.error) error = publicMessage(String(j.error.message || '')) || 'The model did not respond.';
      const c = j.choices && j.choices[0];
      if (!c) return;
      if (typeof c.finish_reason === 'string') finish_reason = c.finish_reason;
      if (c.delta && typeof c.delta.content === 'string') content += c.delta.content;
      if (c.delta) images.push(...imagesOf(c.delta.images));
    });
    for (const reader = res.body.getReader(); ;) {
      const { done, value } = await reader.read();
      feed(value, done);
      if (done) break;
    }
    await tag;
    if (error) return { status: 500, error };
    const message = { role: 'assistant', content };
    if (images.length) message.images = images;
    return { message, usage, finish_reason };
  } catch (err) {
    console.error(err);
    return { status: 502, error: 'The model did not respond.' };
  } finally {
    // A missing total is looked up by id, which takes a few seconds; the hold stays until then.
    if (hold) { const p = finish(env, hold, { cost, gen }); if (cost != null || !gen) await p; else p.catch(err => console.error(err)); }
  }
}
