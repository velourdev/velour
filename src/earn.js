// Hold to earn. Holders of the token earn platform credit from a daily pool.
// Nothing is staked: the worker follows the token's Transfer logs, takes a snapshot each day at
// 00:00 UTC, and a wallet's share is based on the lower of its balance at the last two snapshots.
import { servers, scrub } from './chain.js';

const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
// The launchpad hook logs one fee event per trade: [_, launchpad fee, creator tax, _], paid in ETH.
// Velour keeps the creator tax and the launchpad's share of its own fee that it passes on to the creator.
const FEE_EVENT = '0xc532c43b3423e14ef72748f1c8291238829ca0af8ba9b67975ad1483485a4b4d';
const LAUNCHES = '0xad091230';   // launches(bytes32); word 7 is the launchpad's share of its fee, in basis points
const PRICE_WAIT = 1800;         // seconds a snapshot waits for an ETH price before it goes ahead without the fees
const ZERO = '0x0000000000000000000000000000000000000000';
const DEAD = '0x000000000000000000000000000000000000dead';
const DAY = 86400;
const CONFIRMATIONS = 200;       // blocks to stay behind the head, as some servers run a little late
const MAX_SPAN = 2_000_000;      // blocks per log query
const MIN_SPAN = 2_000;
const LOG_CALLS = 12;            // log queries per run
const CODE_CHECKS = 60;          // contract checks per run
const LIST_PAGE = 100;

const now = () => Math.floor(Date.now() / 1000);
const utcDay = t => new Date(t * 1000).toISOString().slice(0, 10);
const hex = n => '0x' + n.toString(16);
const isAddr = a => /^0x[0-9a-f]{40}$/.test(a);

const share = (v, fallback) => { const n = Number(v); return v !== undefined && v !== '' && n >= 0 && n <= 1 ? n : fallback; };

export function earnConfig(env) {
  const token = String(env.TOKEN_ADDRESS || '').toLowerCase();
  if (!isAddr(token) || !env.TOKEN_RPC) return null;
  const decimals = Number(env.TOKEN_DECIMALS) || 18;
  const extra = String(env.TOKEN_EXCLUDE || '').toLowerCase().split(/[\s,]+/).filter(isAddr);
  return {
    token,
    servers: servers(env),
    scrub: err => scrub(env, err),
    start: Number(env.TOKEN_START_BLOCK) || 0,
    decimals,
    unit: 10n ** BigInt(decimals),
    min: Math.max(1, Math.floor(Number(env.EARN_MIN_TOKENS) || 1)),
    expiryDays: Number(env.EARN_EXPIRY_DAYS) || 30,
    symbol: env.TOKEN_SYMBOL || 'VELOUR',
    revenueShare: share(env.EARN_REVENUE_SHARE, 0.5),   // of platform revenue
    feeShare: share(env.EARN_FEE_SHARE, 0.1),           // of the token's creator trading fees
    exclude: new Set([ZERO, DEAD, token, ...extra]),
    // Creator fees are read from the chain when both are set, and added to whatever the operator reports.
    feeHook: isAddr(String(env.FEE_HOOK || '').toLowerCase()) ? String(env.FEE_HOOK).toLowerCase() : null,
    feePool: /^0x[0-9a-f]{64}$/.test(String(env.FEE_POOL_ID || '').toLowerCase()) ? String(env.FEE_POOL_ID).toLowerCase() : null,
  };
}

async function rpc(cfg, method, params) {
  let error;
  // Each server in turn, then once more round: they differ in what they allow and how busy they are.
  for (let attempt = 0; attempt < cfg.servers.length * 2; attempt++) {
    if (attempt === cfg.servers.length) await new Promise(r => setTimeout(r, 500));
    try {
      const res = await fetch(cfg.servers[attempt % cfg.servers.length], {
        signal: AbortSignal.timeout(8000),
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      const body = await res.json();
      if (body && body.result !== undefined && !body.error) return body.result;
      error = new Error((body && body.error && body.error.message) || `rpc ${res.status}`);
    } catch (err) { error = err; }
  }
  throw new Error(cfg.scrub(error));
}

async function getState(db, key) {
  const row = await db.prepare('SELECT value FROM earn_state WHERE key = ?1').bind(key).first();
  return row ? row.value : null;
}
const setState = (db, key, value) =>
  db.prepare('INSERT INTO earn_state (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ?2').bind(key, String(value));

/* ---------- the run: sync, snapshot, expire ---------- */

// Called every few minutes. Each run does a bounded amount of work and picks up where the last one stopped.
export async function earnTick(env) {
  const cfg = earnConfig(env);
  if (!cfg) return { live: false };
  if (!cfg.start) return { live: true, error: 'TOKEN_START_BLOCK is not set' };
  const db = env.DB;
  const t = now();
  const lock = await db.prepare(
    `INSERT INTO earn_state (key, value) VALUES ('lock', ?1)
     ON CONFLICT(key) DO UPDATE SET value = ?1 WHERE CAST(value AS INTEGER) < ?2`
  ).bind(String(t), t - 240).run();
  if (!lock.meta.changes) return { live: true, busy: true };

  try {
    const head = parseInt(await rpc(cfg, 'eth_blockNumber', []), 16) - CONFIRMATIONS;
    const day = utcDay(t);

    // The first run of a UTC day pins the snapshot block. The ledger stops there until the snapshot is written.
    let pending = await getState(db, 'pending');
    if (!pending && !(await db.prepare('SELECT 1 FROM earn_days WHERE day = ?1').bind(day).first())) {
      pending = `${day}:${head}`;
      await setState(db, 'pending', pending).run();
    }
    const pendingDay = pending ? pending.slice(0, 10) : null;
    const pendingBlock = pending ? Number(pending.slice(11)) : null;
    const target = pending ? pendingBlock : head;

    const last = Number(await getState(db, 'last_block')) || cfg.start - 1;
    const synced = await sync(cfg, db, last, target);
    const unchecked = await classify(cfg, db);
    const feesTo = auto(cfg) ? await syncFees(cfg, db, target) : target;

    let snapshot = null, price = null, ready = pending && synced >= target && feesTo >= target && unchecked === 0;
    if (ready && auto(cfg) && BigInt((await getState(db, 'fees_wei')) || '0') > 0n) {
      price = await ethPrice();
      // Without a price the fees wait for the next day rather than being guessed.
      if (!price && t - Date.parse(pendingDay + 'T00:00:00Z') / 1000 < PRICE_WAIT) ready = false;
    }
    if (ready) snapshot = await takeSnapshot(cfg, env, db, pendingDay, pendingBlock, price);
    const expired = await expire(db, t);
    return { live: true, head, synced, feesTo, target, pending: snapshot ? null : pending, unchecked, snapshot, expired };
  } finally {
    await db.prepare("UPDATE earn_state SET value = '0' WHERE key = 'lock'").run();
  }
}

// Follows Transfer logs from `last` up to `target`, keeping every holder's balance.
async function sync(cfg, db, last, target) {
  let span = MAX_SPAN;
  for (let calls = 0; last < target && calls < LOG_CALLS; calls++) {
    const to = Math.min(target, last + span);
    let logs;
    try {
      logs = await rpc(cfg, 'eth_getLogs', [{ address: cfg.token, topics: [TRANSFER], fromBlock: hex(last + 1), toBlock: hex(to) }]);
    } catch (err) {
      if (span <= MIN_SPAN) throw err;
      span = Math.max(MIN_SPAN, Math.floor(span / 4));
      continue;
    }
    // A very full answer may have been cut short by the node: ask again for a narrower range.
    if (logs.length >= 9000 && to - last > MIN_SPAN) {
      span = Math.max(MIN_SPAN, Math.floor((to - last) / 4));
      continue;
    }
    await apply(cfg, db, logs, to);
    last = to;
  }
  return last;
}

const auto = cfg => Boolean(cfg.feeHook && cfg.feePool);

// Velour's part of one fee event, in wei. `keep` is what the launchpad passes on of its own fee, in basis points.
export function creatorWei(data, keep) {
  const word = i => BigInt('0x' + (String(data).slice(2 + i * 64, 2 + (i + 1) * 64) || '0'));
  return word(2) + word(1) * BigInt(keep) / 10000n;
}

// Follows the launchpad's fee events up to `target` and adds Velour's part to fees_wei.
export async function syncFees(cfg, db, target) {
  let last = Number(await getState(db, 'fee_block')) || cfg.start - 1;
  if (last >= target) return last;
  const saved = await getState(db, 'fee_keep_bps');
  let keep = Number(saved);
  if (saved == null || saved === '' || !(keep >= 0 && keep <= 10000)) {
    const words = await rpc(cfg, 'eth_call', [{ to: cfg.feeHook, data: LAUNCHES + cfg.feePool.slice(2) }, 'latest']);
    const share = parseInt(String(words).slice(2 + 7 * 64, 2 + 8 * 64), 16);
    if (!(share >= 0 && share <= 10000)) throw new Error('Could not read the launchpad fee share');
    keep = 10000 - share;
    await setState(db, 'fee_keep_bps', keep).run();
  }
  let span = MAX_SPAN;
  for (let calls = 0; last < target && calls < LOG_CALLS; calls++) {
    const to = Math.min(target, last + span);
    let logs;
    try {
      logs = await rpc(cfg, 'eth_getLogs', [{ address: cfg.feeHook, topics: [FEE_EVENT, cfg.feePool], fromBlock: hex(last + 1), toBlock: hex(to) }]);
    } catch (err) {
      if (span <= MIN_SPAN) throw err;
      span = Math.max(MIN_SPAN, Math.floor(span / 4));
      continue;
    }
    if (logs.length >= 9000 && to - last > MIN_SPAN) {
      span = Math.max(MIN_SPAN, Math.floor((to - last) / 4));
      continue;
    }
    let add = 0n;
    for (const l of logs) if (!l.removed) add += creatorWei(l.data, keep);
    const had = BigInt((await getState(db, 'fees_wei')) || '0');
    // The total and the block it reaches are written together, so a stopped run never counts a fee twice.
    await db.batch([setState(db, 'fees_wei', (had + add).toString()), setState(db, 'fee_block', to)]);
    last = to;
  }
  return last;
}

// ETH in US dollars from two public sources. Both must agree within 3% when both answer.
export async function ethPrice() {
  const get = async (url, pick) => {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(6000), headers: { accept: 'application/json' } });
      const n = Number(pick(await r.json()));
      return r.ok && n > 100 && n < 100000 ? n : null;
    } catch { return null; }
  };
  const [a, b] = await Promise.all([
    get('https://api.coinbase.com/v2/prices/ETH-USD/spot', d => d && d.data && d.data.amount),
    get('https://api.coingecko.com/api/v3/simple/price?ids=ethereum&vs_currencies=usd', d => d && d.ethereum && d.ethereum.usd),
  ]);
  if (a && b) return Math.abs(a - b) / Math.min(a, b) <= 0.03 ? (a + b) / 2 : null;
  return a || b || null;
}

// Applies logs in order. Each write carries the block it reaches, so a stopped run never counts a transfer twice.
async function apply(cfg, db, logs, to) {
  const block = l => parseInt(l.blockNumber, 16);
  logs.sort((a, b) => block(a) - block(b) || parseInt(a.logIndex, 16) - parseInt(b.logIndex, 16));
  let i = 0;
  while (i < logs.length) {
    const delta = new Map();
    let reached = 0;
    while (i < logs.length) {
      const bn = block(logs[i]);
      let end = i;
      while (end < logs.length && block(logs[end]) === bn) end++;
      if (delta.size && delta.size + (end - i) * 2 > 80) break;   // keep each write small, split only between blocks
      for (; i < end; i++) {
        const l = logs[i];
        if (l.removed || !l.topics || l.topics.length !== 3) continue;
        const value = BigInt(l.data && l.data !== '0x' ? l.data : 0);
        const from = '0x' + l.topics[1].slice(26).toLowerCase();
        const dest = '0x' + l.topics[2].slice(26).toLowerCase();
        delta.set(from, (delta.get(from) || 0n) - value);
        delta.set(dest, (delta.get(dest) || 0n) + value);
      }
      reached = bn;
    }
    await write(cfg, db, delta, i >= logs.length ? to : reached);
  }
  if (!logs.length) await setState(db, 'last_block', to).run();
}

async function write(cfg, db, delta, reached) {
  const addresses = [...delta.keys()].filter(a => delta.get(a) !== 0n);
  const current = new Map();
  for (let i = 0; i < addresses.length; i += 90) {
    const part = addresses.slice(i, i + 90);
    const { results } = await db.prepare(
      `SELECT address, balance FROM earn_holders WHERE address IN (${part.map((_, n) => '?' + (n + 1)).join(',')})`
    ).bind(...part).all();
    for (const r of results) current.set(r.address, r.balance);
  }
  const statements = addresses.map(a => {
    const balance = BigInt(current.get(a) || '0') + delta.get(a);
    const units = balance > 0n ? Number(balance / cfg.unit) : 0;
    return db.prepare(
      'INSERT INTO earn_holders (address, balance, units) VALUES (?1, ?2, ?3) ON CONFLICT(address) DO UPDATE SET balance = ?2, units = ?3'
    ).bind(a, balance.toString(), units);
  });
  statements.push(setState(db, 'last_block', reached));
  await db.batch(statements);
}

// Marks which holders are contracts (pools, routers, the launch curve). Only wallets can sign in, so only wallets earn.
async function classify(cfg, db) {
  const pendingSql = 'FROM earn_holders WHERE contract IS NULL AND units >= ?1';
  const { results } = await db.prepare(`SELECT address ${pendingSql} ORDER BY units DESC LIMIT ?2`).bind(cfg.min, CODE_CHECKS).all();
  const statements = [];
  for (let i = 0; i < results.length; i += 5) {
    await Promise.all(results.slice(i, i + 5).map(async ({ address }) => {
      let code;
      try { code = await rpc(cfg, 'eth_getCode', [address, 'latest']); } catch { return; }
      // 0xef0100 is a wallet that has delegated to a contract; it is still a wallet.
      const contract = code && code !== '0x' && !code.startsWith('0xef0100') ? 1 : 0;
      statements.push(db.prepare('UPDATE earn_holders SET contract = ?1 WHERE address = ?2').bind(contract, address));
    }));
  }
  if (statements.length) await db.batch(statements);
  const left = await db.prepare(`SELECT COUNT(*) AS n ${pendingSql}`).bind(cfg.min).first();
  return left ? left.n : 0;
}

// What the operator reported since the last snapshot: platform revenue and creator trading fees, in micro dollars.
async function reported(db) {
  return { revenue: Number(await getState(db, 'revenue_micro')) || 0, fees: Number(await getState(db, 'fees_micro')) || 0 };
}

async function takeSnapshot(cfg, env, db, day, block, price = null) {
  const held = (await db.prepare('SELECT address, balance FROM earn_holders WHERE contract = 0 AND units >= ?1').bind(cfg.min).all())
    .results.filter(h => !cfg.exclude.has(h.address));
  const prev = await db.prepare('SELECT day, pool_micro, claimed_micro FROM earn_days WHERE day < ?1 ORDER BY day DESC LIMIT 1').bind(day).first();
  const before = new Map();
  if (prev) {
    const { results } = await db.prepare('SELECT address, balance FROM earn_shares WHERE day = ?1').bind(prev.day).all();
    for (const r of results) before.set(r.address, BigInt(r.balance));
  }

  // Today's pool: a share of platform revenue, a share of the token's creator trading fees,
  // and whatever went unclaimed the day before.
  const source = await reported(db);
  // Fees read from the chain are priced once, here, at the ETH price of the snapshot.
  const wei = auto(cfg) ? BigInt((await getState(db, 'fees_wei')) || '0') : 0n;
  const onchain = price && wei > 0n ? Math.floor(Number(wei / 10n ** 9n) / 1e9 * price * 1e6) : 0;
  const fees = source.fees + onchain;
  const fromRevenue = Math.floor(source.revenue * cfg.revenueShare);
  const fromFees = Math.floor(fees * cfg.feeShare);
  let pool = fromRevenue + fromFees + (prev ? Math.max(0, prev.pool_micro - prev.claimed_micro) : 0);
  const cap = Number(env.EARN_POOL_MAX_USD) || 0;
  if (cap > 0) pool = Math.min(pool, Math.round(cap * 1e6));

  const floor = BigInt(cfg.min) * cfg.unit;
  let total = 0n;
  const rows = held.map(h => {
    const balance = BigInt(h.balance);
    const earlier = before.get(h.address) || 0n;
    let eligible = balance < earlier ? balance : earlier;
    if (eligible < floor) eligible = 0n;
    total += eligible;
    return { address: h.address, balance, eligible };
  }).sort((a, b) => (a.eligible === b.eligible ? (a.balance > b.balance ? -1 : 1) : a.eligible > b.eligible ? -1 : 1));

  let wallets = 0;
  const statements = rows.map((r, i) => {
    const amount = total > 0n ? Number(BigInt(pool) * r.eligible / total) : 0;
    if (r.eligible > 0n) wallets++;
    return db.prepare(
      'INSERT OR REPLACE INTO earn_shares (day, address, balance, eligible, rank, amount_micro) VALUES (?1, ?2, ?3, ?4, ?5, ?6)'
    ).bind(day, r.address, r.balance.toString(), r.eligible.toString(), i + 1, amount);
  });
  for (let i = 0; i < statements.length; i += 50) await db.batch(statements.slice(i, i + 50));

  // Writing the day row is what opens the snapshot for claims.
  await db.batch([
    db.prepare(
      'INSERT OR REPLACE INTO earn_days (day, block, pool_micro, revenue_micro, fees_micro, eligible, wallets, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)'
    ).bind(day, block, pool, fromRevenue, fromFees, total.toString(), wallets, now()),
    // The reported amounts are used once; the next day starts from zero. Unpriced fees wait for the next snapshot.
    db.prepare(`DELETE FROM earn_state WHERE key IN ('pending', 'revenue_micro', 'fees_micro'${onchain ? ", 'fees_wei'" : ''})`),
    ...(onchain ? [setState(db, 'last_fee', JSON.stringify({ day, eth: Number(wei / 10n ** 9n) / 1e9, price, usd: onchain / 1e6 }))] : []),
  ]);
  return { day, block, pool: pool / 1e6, wallets, holders: rows.length, feesEth: Number(wei / 10n ** 9n) / 1e9, price, feesUsd: onchain / 1e6 };
}

/* ---------- credit: claim, spend order, expiry ---------- */

// Earned credit is spent before any other credit. This counts spending since the last look against the oldest lots.
async function attribute(db, address) {
  const w = await db.prepare('SELECT spent_micro, earn_mark FROM wallets WHERE address = ?1').bind(address).first();
  if (!w) return;
  let spent = w.spent_micro - w.earn_mark;
  if (spent <= 0) return;
  const { results } = await db.prepare('SELECT day, left_micro FROM earn_lots WHERE address = ?1 AND left_micro > 0 ORDER BY day').bind(address).all();
  const statements = [];
  for (const lot of results) {
    const use = Math.min(lot.left_micro, spent);
    if (use <= 0) break;
    statements.push(db.prepare('UPDATE earn_lots SET left_micro = left_micro - ?1 WHERE address = ?2 AND day = ?3').bind(use, address, lot.day));
    spent -= use;
  }
  statements.push(db.prepare('UPDATE wallets SET earn_mark = ?1 WHERE address = ?2').bind(w.spent_micro, address));
  await db.batch(statements);
}

// Takes back earned credit that sat unused past its expiry.
async function expire(db, t) {
  const { results } = await db.prepare('SELECT DISTINCT address FROM earn_lots WHERE expires_at <= ?1 AND left_micro > 0 LIMIT 40').bind(t).all();
  for (const { address } of results) {
    await attribute(db, address);
    const due = await db.prepare('SELECT COALESCE(SUM(left_micro), 0) AS n FROM earn_lots WHERE address = ?1 AND expires_at <= ?2 AND left_micro > 0').bind(address, t).first();
    if (!due || !due.n) continue;
    await db.batch([
      db.prepare('UPDATE wallets SET credit_micro = MAX(0, credit_micro - ?1) WHERE address = ?2').bind(due.n, address),
      db.prepare('UPDATE earn_lots SET left_micro = 0 WHERE address = ?1 AND expires_at <= ?2').bind(address, t),
    ]);
  }
  return results.length;
}

// `address` is the signed-in wallet. The claim is one click and sends no transaction.
export async function earnClaim(env, address) {
  const cfg = earnConfig(env);
  if (!cfg) return { status: 503, body: { error: 'Earning is not live yet.', code: 'not_live' } };
  const db = env.DB;
  const key = address.toLowerCase();
  const open = await db.prepare('SELECT day FROM earn_days ORDER BY day DESC LIMIT 1').first();
  const share = open && await db.prepare('SELECT amount_micro, claim_id FROM earn_shares WHERE day = ?1 AND address = ?2').bind(open.day, key).first();
  if (!share || !share.amount_micro) {
    return { status: 403, body: { error: 'This wallet has no share in the current snapshot.', code: 'not_eligible' } };
  }
  if (share.claim_id) return { status: 409, body: { error: 'This wallet has already claimed today.', code: 'claimed' } };

  await attribute(db, address);
  const id = crypto.randomUUID();
  const t = now();
  const amount = share.amount_micro;
  const mine = 'EXISTS (SELECT 1 FROM earn_shares WHERE day = ?1 AND address = ?2 AND claim_id = ?3)';
  const res = await db.batch([
    db.prepare(
      `UPDATE earn_shares SET claim_id = ?3, claimed_at = ?4
       WHERE day = ?1 AND address = ?2 AND claim_id IS NULL AND day = (SELECT MAX(day) FROM earn_days)`
    ).bind(open.day, key, id, t),
    db.prepare(`UPDATE wallets SET credit_micro = credit_micro + ?4 WHERE address = ?5 AND ${mine}`).bind(open.day, key, id, amount, address),
    db.prepare(`UPDATE earn_days SET claimed_micro = claimed_micro + ?4, claims = claims + 1 WHERE day = ?1 AND ${mine}`).bind(open.day, key, id, amount),
    db.prepare(
      `INSERT INTO earn_lots (address, day, amount_micro, left_micro, expires_at)
       SELECT ?5, ?1, ?4, ?4, ?6 WHERE ${mine} ON CONFLICT(address, day) DO NOTHING`
    ).bind(open.day, key, id, amount, address, t + cfg.expiryDays * DAY),
  ]);
  if (!res[0].meta.changes) return { status: 409, body: { error: 'This wallet has already claimed today.', code: 'claimed' } };
  return { status: 200, body: { claimed: amount / 1e6, day: open.day } };
}

/* ---------- the public view ---------- */

const tokens = (cfg, raw) => Number(BigInt(raw) / (cfg.unit / 100n)) / 100;   // whole tokens, two decimals

export async function earnView(env, url, address) {
  const cfg = earnConfig(env);
  if (!cfg) return { live: false, symbol: env.TOKEN_SYMBOL || 'VELOUR' };
  const db = env.DB;
  const t = now();
  const out = {
    live: true,
    symbol: cfg.symbol,
    token: cfg.token,
    min: cfg.min,
    expiryDays: cfg.expiryDays,
    revenueShare: cfg.revenueShare,
    feeShare: cfg.feeShare,
    next: (Math.floor(t / DAY) + 1) * DAY,
    day: null,
    rows: [],
  };
  const d = await db.prepare('SELECT * FROM earn_days ORDER BY day DESC LIMIT 1').first();
  if (!d) return out;

  const row = r => ({
    rank: r.rank,
    address: r.address,
    held: tokens(cfg, r.balance),
    eligible: tokens(cfg, r.eligible),
    amount: r.amount_micro / 1e6,
    claimed: !!r.claim_id,
  });
  const offset = Math.max(0, Math.floor(Number(url.searchParams.get('offset')) || 0));
  const { results } = await db.prepare(
    "SELECT * FROM earn_shares WHERE day = ?1 AND eligible != '0' ORDER BY rank LIMIT ?2 OFFSET ?3"
  ).bind(d.day, LIST_PAGE, offset).all();

  Object.assign(out, {
    day: d.day,
    block: d.block,
    pool: d.pool_micro / 1e6,
    fromRevenue: d.revenue_micro / 1e6,
    fromFees: d.fees_micro / 1e6,
    rolledOver: Math.max(0, d.pool_micro - d.revenue_micro - d.fees_micro) / 1e6,
    claimed: d.claimed_micro / 1e6,
    claims: d.claims,
    wallets: d.wallets,
    eligible: tokens(cfg, d.eligible),
    rows: results.map(row),
    offset,
    page: LIST_PAGE,
  });

  const one = async a => {
    const r = await db.prepare('SELECT * FROM earn_shares WHERE day = ?1 AND address = ?2').bind(d.day, a).first();
    return r ? row(r) : null;
  };
  const q = String(url.searchParams.get('q') || '').toLowerCase();
  if (isAddr(q)) out.found = { address: q, share: await one(q) };
  if (address) {
    const key = address.toLowerCase();
    const h = await db.prepare('SELECT balance FROM earn_holders WHERE address = ?1').bind(key).first();
    out.me = { address, holding: h ? tokens(cfg, h.balance.startsWith('-') ? '0' : h.balance) : 0, share: await one(key) };
  }
  return out;
}

// The operator reports platform revenue and creator trading fees taken since the last snapshot, in dollars.
// Amounts add up until the next snapshot uses them. Pass reset to start the count again.
export async function earnReport(env, { revenue = 0, fees = 0, reset = false }) {
  const cfg = earnConfig(env);
  const db = env.DB;
  const have = reset ? { revenue: 0, fees: 0 } : await reported(db);
  const next = { revenue: have.revenue + Math.round(revenue * 1e6), fees: have.fees + Math.round(fees * 1e6) };
  await db.batch([setState(db, 'revenue_micro', next.revenue), setState(db, 'fees_micro', next.fees)]);
  const r = cfg ? cfg.revenueShare : 0.5, f = cfg ? cfg.feeShare : 0.1;
  return {
    revenue: next.revenue / 1e6,
    fees: next.fees / 1e6,
    nextPool: (Math.floor(next.revenue * r) + Math.floor(next.fees * f)) / 1e6,
    note: 'Unclaimed credit from the day before is added on top at the snapshot.',
  };
}
