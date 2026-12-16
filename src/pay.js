// Top-ups: a wallet signs a USDG transfer (EIP-3009) and the settler sends it, so the payer needs no ETH.
// Spoken as x402 version 2: ask without a payment and get a 402 that says what to sign; ask again with it and get credit.
// Closed until both TREASURY_ADDRESS and the SETTLER_PRIVATE_KEY secret are set. The settler only pays gas: every
// authorization names the treasury as its recipient, so the settler can never redirect the money.
import { createPublicClient, createWalletClient, fallback, http, isAddress, getAddress, keccak256, parseAbi, parseEventLogs, encodeFunctionData, recoverTypedDataAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { servers, scrub } from './chain.js';

const CHAIN_ID = 4663;
const NETWORK = 'eip155:' + CHAIN_ID;
const USDG = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168';
const NAME = 'Global Dollar', VERSION = '1';
const WINDOW = 600;                 // seconds a signature may stay valid
const SPAN = 9000n;                 // blocks per log query
const now = () => Math.floor(Date.now() / 1000);

const ABI = parseAbi([
  'function balanceOf(address) view returns (uint256)',
  'function authorizationState(address,bytes32) view returns (bool)',
  'function transferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce,uint8 v,bytes32 r,bytes32 s)',
  'event Transfer(address indexed from,address indexed to,uint256 value)',
  'event AuthorizationUsed(address indexed authorizer,bytes32 indexed nonce)',
]);
const TYPES = {
  TransferWithAuthorization: [
    { name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' },
    { name: 'validAfter', type: 'uint256' }, { name: 'validBefore', type: 'uint256' }, { name: 'nonce', type: 'bytes32' },
  ],
};
const DOMAIN = { name: NAME, version: VERSION, chainId: CHAIN_ID, verifyingContract: USDG };

function config(env) {
  const treasury = isAddress(env.TREASURY_ADDRESS || '') ? getAddress(env.TREASURY_ADDRESS) : null;
  const key = /^0x[0-9a-fA-F]{64}$/.test(env.SETTLER_PRIVATE_KEY || '') ? env.SETTLER_PRIVATE_KEY : null;
  if (!treasury || !key || !env.TOKEN_RPC) return null;
  const account = privateKeyToAccount(key);
  if (account.address === treasury) return null;
  const chain = { id: CHAIN_ID, name: 'Robinhood Chain', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [env.TOKEN_RPC] } } };
  const all = servers(env);
  const via = urls => fallback(urls.map(u => http(u, { timeout: 6_000, retryCount: 1 })), { retryCount: 1 });
  const transport = via(all);
  return {
    treasury, account,
    min: Math.max(0.01, Number(env.TOPUP_MIN_USD) || 1), max: Number(env.TOPUP_MAX_USD) || 500,
    read: createPublicClient({ chain, transport }),
    // Proof that money arrived comes from the chain's own server first.
    proof: createPublicClient({ chain, transport: via([env.TOKEN_RPC, ...all.slice(0, -1)]) }),
    write: createWalletClient({ account, chain, transport }),
  };
}

export function topupView(env) {
  const cfg = config(env);
  return cfg ? { open: true, min: cfg.min, max: cfg.max, treasury: cfg.treasury, settler: cfg.account.address, token: 'USDG', chainId: CHAIN_ID } : { open: false };
}

const b64 = o => btoa(JSON.stringify(o));
const fail = (status, error) => ({ status, body: { error } });

// Returns { status, body, headers }. address is the wallet that gets the credit; it must also be the payer.
export async function topup(env, address, url, body, header) {
  const cfg = config(env);
  if (!cfg) return fail(503, 'Top-ups are not open yet.');
  const usd = Number(body && body.amount);
  const micro = Math.round(usd * 1e6);
  if (!Number.isFinite(usd) || usd < cfg.min || usd > cfg.max) return fail(400, `Pick an amount from $${cfg.min} to $${cfg.max}.`);

  const want = {
    scheme: 'exact', network: NETWORK, amount: String(micro), asset: USDG, payTo: cfg.treasury,
    maxTimeoutSeconds: WINDOW, extra: { name: NAME, version: VERSION },
  };
  if (!header) {
    const ask = { x402Version: 2, error: 'Payment required', resource: { url: url.origin + url.pathname, description: 'Velour credit', mimeType: 'application/json' }, accepts: [want] };
    return { status: 402, body: ask, headers: { 'payment-required': b64(ask) } };
  }

  let a, signature;
  try {
    const p = JSON.parse(atob(header));
    if (p.x402Version !== 2 || p.accepted.scheme !== 'exact' || p.accepted.network !== NETWORK) throw 0;
    a = p.payload.authorization; signature = p.payload.signature;
    if (!isAddress(a.from) || !isAddress(a.to) || !/^0x[0-9a-fA-F]{64}$/.test(a.nonce) || !/^0x[0-9a-fA-F]{130}$/.test(signature)) throw 0;
    a = { from: getAddress(a.from), to: getAddress(a.to), value: String(BigInt(a.value)), validAfter: String(BigInt(a.validAfter)), validBefore: String(BigInt(a.validBefore)), nonce: a.nonce.toLowerCase() };
  } catch { return fail(400, 'That payment could not be read.'); }

  const id = `${a.from}:${a.nonce}`.toLowerCase();
  const known = await env.DB.prepare('SELECT * FROM topups WHERE id = ?1').bind(id).first();
  if (known) return known.address === address ? report(env, cfg, known) : fail(409, 'That payment was already used.');

  if (a.from !== address) return fail(400, 'Pay from the wallet you signed in with.');
  if (a.to !== cfg.treasury || a.value !== String(micro)) return fail(400, 'That payment does not match the amount.');
  const before = Number(a.validBefore);
  if (Number(a.validAfter) > now() || before < now() + 20 || before > now() + WINDOW + 60) return fail(400, 'That signature has expired. Try again.');
  let signer = null;
  try { signer = await recoverTypedDataAddress({ domain: DOMAIN, types: TYPES, primaryType: 'TransferWithAuthorization', message: typed(a), signature }); } catch {}
  if (signer !== a.from) return fail(400, 'The signature did not match this wallet.');

  const auth = { ...a, signature };
  let block;
  try {
    const [balance, used, head] = await Promise.all([
      cfg.read.readContract({ address: USDG, abi: ABI, functionName: 'balanceOf', args: [a.from] }),
      cfg.read.readContract({ address: USDG, abi: ABI, functionName: 'authorizationState', args: [a.from, a.nonce] }),
      cfg.read.getBlockNumber(),
    ]);
    if (used) return fail(409, 'That payment was already used.');
    if (balance < BigInt(micro)) return fail(400, 'This wallet does not hold enough USDG on Robinhood Chain.');
    block = Number(head);
    await cfg.read.simulateContract({ account: cfg.account, ...call(auth) });
  } catch (err) {
    console.error('topup check', scrub(env, err));
    return fail(502, 'The payment could not be checked. Nothing was taken.');
  }

  // Written down before it is sent, so a payment can never go through without a record of who to credit.
  const made = await env.DB.prepare(
    `INSERT INTO topups (id, address, amount_micro, treasury, status, auth, valid_before, from_block, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, 'sent', ?5, ?6, ?7, ?8, ?8) ON CONFLICT(id) DO NOTHING`
  ).bind(id, address, micro, cfg.treasury, JSON.stringify(auth), before, block, now()).run();
  const row = await env.DB.prepare('SELECT * FROM topups WHERE id = ?1').bind(id).first();
  if (made.meta.changes) {
    try {
      row.tx_hash = await send(env, cfg, row);
      await cfg.read.waitForTransactionReceipt({ hash: row.tx_hash, timeout: 15_000, pollingInterval: 500 });
    } catch (err) { console.error('topup send', scrub(env, err)); }
  }
  return report(env, cfg, row);
}

const typed = a => ({ from: a.from, to: a.to, value: BigInt(a.value), validAfter: BigInt(a.validAfter), validBefore: BigInt(a.validBefore), nonce: a.nonce });
function call(a) {
  let v = parseInt(a.signature.slice(130), 16);
  if (v < 27) v += 27;
  return {
    address: USDG, abi: ABI, functionName: 'transferWithAuthorization',
    args: [a.from, a.to, BigInt(a.value), BigInt(a.validAfter), BigInt(a.validBefore), a.nonce, v, '0x' + a.signature.slice(2, 66), '0x' + a.signature.slice(66, 130)],
  };
}

// Signs and sends the transfer. Two top-ups at once can pick the same transaction number, so it tries again.
async function send(env, cfg, row) {
  const c = call(JSON.parse(row.auth));
  let last;
  for (let i = 0; i < 4; i++) {
    try {
      await cfg.read.simulateContract({ account: cfg.account, ...c });
      const tx = await cfg.write.prepareTransactionRequest({ to: USDG, data: encodeFunctionData(c) });
      const raw = await cfg.write.signTransaction(tx);
      const hash = keccak256(raw);
      await env.DB.prepare('UPDATE topups SET tx_hash = ?1, updated_at = ?2 WHERE id = ?3').bind(hash, now(), row.id).run();
      await cfg.read.sendRawTransaction({ serializedTransaction: raw });
      return hash;
    } catch (err) {
      last = err;
      if (!/nonce|underpriced|already known|replacement/i.test(String(err.details || err.message))) break;
      await new Promise(r => setTimeout(r, 300 + Math.random() * 700));
    }
  }
  throw last;
}

// True when this transaction used this exact authorization and moved the money to the treasury.
async function paid(cfg, row, hash) {
  let receipt;
  try { receipt = await cfg.proof.getTransactionReceipt({ hash }); } catch { return false; }
  if (receipt.status !== 'success') return false;
  const [from, nonce] = row.id.split(':');
  const logs = parseEventLogs({ abi: ABI, logs: receipt.logs.filter(l => l.address.toLowerCase() === USDG.toLowerCase()) });
  return logs.some(l => l.eventName === 'AuthorizationUsed' && l.args.authorizer.toLowerCase() === from && l.args.nonce.toLowerCase() === nonce) &&
    logs.some(l => l.eventName === 'Transfer' && l.args.from.toLowerCase() === from && l.args.to.toLowerCase() === row.treasury.toLowerCase() && l.args.value === BigInt(row.amount_micro));
}

// Anyone can submit a signed authorization, so if ours did not land, look for the one that did.
async function findPayment(cfg, row) {
  if (row.tx_hash && await paid(cfg, row, row.tx_hash)) return row.tx_hash;
  const [from, nonce] = row.id.split(':');
  if (!await cfg.read.readContract({ address: USDG, abi: ABI, functionName: 'authorizationState', args: [from, nonce] })) return null;
  const head = await cfg.read.getBlockNumber();
  for (let start = BigInt(row.from_block), i = 0; start <= head && i < 12; start += SPAN, i++) {
    const end = start + SPAN - 1n < head ? start + SPAN - 1n : head;
    const logs = await cfg.read.getLogs({ address: USDG, event: ABI.find(x => x.name === 'AuthorizationUsed'), args: { authorizer: from, nonce }, fromBlock: start, toBlock: end });
    for (const l of logs) if (await paid(cfg, row, l.transactionHash)) return l.transactionHash;
  }
  return 'missing';
}

// Adds the credit and closes the row in one transaction, so it can only happen once.
const credit = (env, row, hash) => env.DB.batch([
  env.DB.prepare(`UPDATE wallets SET credit_micro = credit_micro + ?1 WHERE address = ?2 AND EXISTS (SELECT 1 FROM topups WHERE id = ?3 AND status = 'sent')`).bind(row.amount_micro, row.address, row.id),
  env.DB.prepare(`UPDATE topups SET status = 'credited', tx_hash = ?1, updated_at = ?2 WHERE id = ?3 AND status = 'sent'`).bind(hash, now(), row.id),
]);

async function settle(env, cfg, row) {
  if (row.status !== 'sent') return row.status;
  const hash = await findPayment(cfg, row);
  if (hash && hash !== 'missing') { await credit(env, row, hash); row.tx_hash = hash; return 'credited'; }
  const close = status => env.DB.prepare(`UPDATE topups SET status = ?1, updated_at = ?2 WHERE id = ?3 AND status = 'sent'`).bind(status, now(), row.id).run().then(() => status);
  // Expired unused: it can never go through, so nothing was taken. Used but not found: a person should look.
  if (now() > row.valid_before + 300) return close(hash === 'missing' ? 'review' : 'failed');
  return 'sent';
}

async function report(env, cfg, row) {
  let status = row.status;
  try { status = await settle(env, cfg, row); } catch (err) { console.error('topup settle', scrub(env, err)); }
  const tx = row.tx_hash || null, amount = row.amount_micro / 1e6;
  if (status === 'credited') {
    const receipt = { success: true, transaction: tx, network: NETWORK, payer: row.address, amount: String(row.amount_micro) };
    return { status: 200, body: { status, amount, tx }, headers: { 'payment-response': b64(receipt) } };
  }
  if (status === 'failed') return fail(402, 'The payment did not go through. Nothing was taken.');
  return { status: 202, body: { status: 'pending', amount, tx } };
}

// Finishes top-ups whose request ended early, and sends again any that never landed.
export async function topupTick(env) {
  const cfg = config(env);
  if (!cfg) return { skipped: true };
  const { results = [] } = await env.DB.prepare(`SELECT * FROM topups WHERE status = 'sent' AND updated_at < ?1 ORDER BY updated_at LIMIT 10`).bind(now() - 30).all();
  const out = [];
  for (const row of results) {
    try {
      let status = await settle(env, cfg, row);
      if (status === 'sent') {
        await env.DB.prepare('UPDATE topups SET updated_at = ?1 WHERE id = ?2').bind(now(), row.id).run();
        if (row.valid_before > now() + 20) await send(env, cfg, row);
      }
      out.push({ status, amount: row.amount_micro / 1e6 });
    } catch (err) { console.error('topup tick', scrub(env, err)); }
  }
  return { checked: out };
}
