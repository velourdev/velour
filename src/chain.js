// The Robinhood Chain servers Velour reads from and sends through, best first.
// ALCHEMY_KEY is a Worker secret. It is only ever used here on the server: it is never sent to a browser, there is no
// open proxy for strangers to spend it through, and scrub() keeps it out of the logs.
const secret = env => {
  const key = String(env.ALCHEMY_KEY || '').trim().split('/').pop();   // a pasted full address works too
  return /^[\w-]{8,}$/.test(key) ? key : null;
};

export function servers(env) {
  const key = secret(env);
  const open = String(env.BACKUP_RPC || '').split(',').map(u => u.trim()).filter(Boolean);
  return [...(key ? [`https://robinhood-mainnet.g.alchemy.com/v2/${key}`] : []), ...open, env.TOKEN_RPC];
}

export function scrub(env, err) {
  const text = String((err && err.shortMessage) || err), key = secret(env);
  return key ? text.replaceAll(key, '[key]') : text;
}
