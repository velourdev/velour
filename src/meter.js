// Metering: set the most a reply can cost aside first, then settle at what it really cost.

const now = () => Math.floor(Date.now() / 1000);
const FLOOR_MEDIA = 300_000;        // micro dollars held for models that make images, audio or video
const MIN_TOKENS = 32;              // below this a reply is not worth starting

export const markup = env => Math.min(1, Math.max(0, Number(env.MARKUP) || 0));
export const chargeMicro = (env, cost) => Math.ceil(Math.max(0, Number(cost) || 0) * 1e6 * (1 + markup(env)) - 1e-6);

// Works out the hold. m is the model as listed, with its prices in dollars per 1M tokens (so: micro dollars per token).
// Trims max_tokens to what the balance covers. Returns null when the balance is too small.
export function quote(m, messages, maxTokens, creditMicro) {
  if (m.free) return { hold: 0, maxTokens };
  const bytes = messages.reduce((n, x) => n + new TextEncoder().encode(x.content).length + 16, 0);
  const media = m.outputs.some(o => o !== 'text') || m.priceIn == null || m.priceOut == null;
  const fixed = Math.ceil((bytes / 2) * (m.priceIn || 0)) + Math.ceil((m.priceRequest || 0) * 1e6) + (media ? FLOOR_MEDIA : 0);
  const out = m.priceOut || 0;
  const room = creditMicro - fixed - 1;
  if (room < 0) return null;
  const tokens = out > 0 ? Math.min(maxTokens, Math.floor(room / out)) : maxTokens;
  if (tokens < Math.min(MIN_TOKENS, maxTokens)) return null;
  return { hold: fixed + Math.ceil(tokens * out) + 1, maxTokens: tokens };
}

// Takes the hold off the balance, or returns null if the balance no longer covers it.
export async function placeHold(env, address, amount) {
  const id = crypto.randomUUID();
  const [made] = await env.DB.batch([
    env.DB.prepare('INSERT INTO holds (id, address, amount_micro, created_at) SELECT ?1, ?2, ?3, ?4 FROM wallets WHERE address = ?2 AND credit_micro >= ?3').bind(id, address, amount, now()),
    env.DB.prepare('UPDATE wallets SET credit_micro = credit_micro - ?1 WHERE address = ?2 AND EXISTS (SELECT 1 FROM holds WHERE id = ?3)').bind(amount, address, id),
  ]);
  return made.meta.changes ? id : null;
}

export const tagHold = (env, id, gen) => env.DB.prepare('UPDATE holds SET gen_id = ?1 WHERE id = ?2').bind(gen, id).run();

// Gives the hold back and takes the real cost. Safe to call twice: the second call finds no hold.
export function settleHold(env, id, micro) {
  return env.DB.batch([
    env.DB.prepare(`UPDATE wallets SET credit_micro = MAX(0, credit_micro + (SELECT amount_micro FROM holds WHERE id = ?1) - ?2), spent_micro = spent_micro + ?2
      WHERE address = (SELECT address FROM holds WHERE id = ?1)`).bind(id, micro),
    env.DB.prepare('DELETE FROM holds WHERE id = ?1').bind(id),
  ]);
}

// What a reply cost, asked for by id. null when it is not known yet.
async function lookup(env, gen) {
  try {
    const res = await fetch(`${env.UPSTREAM_URL}/generation?id=${encodeURIComponent(gen)}`, { headers: { authorization: `Bearer ${env.UPSTREAM_API_KEY}` } });
    if (!res.ok) return null;
    const { data } = await res.json();
    return data && typeof data.total_cost === 'number' ? data.total_cost : null;
  } catch { return null; }
}

// end: { cost, gen }. cost is null when the reply was stopped or broke off before its total arrived.
export async function finish(env, id, end) {
  if (end.cost != null) return settleHold(env, id, chargeMicro(env, end.cost));
  if (!end.gen) return settleHold(env, id, 0);
  await tagHold(env, id, end.gen);
  for (const wait of [1500, 3000, 5000, 8000]) {
    await new Promise(r => setTimeout(r, wait));
    const cost = await lookup(env, end.gen);
    if (cost != null) return settleHold(env, id, chargeMicro(env, cost));
  }
  // Still unknown: the sweep below settles it.
}

// Settles holds nobody came back for. A reply still being written has no cost to look up yet, so its hold is left alone.
export async function sweepHolds(env) {
  const { results = [] } = await env.DB.prepare('SELECT id, gen_id, created_at FROM holds WHERE created_at < ?1 OR (gen_id IS NOT NULL AND created_at < ?2) ORDER BY created_at LIMIT 20').bind(now() - 600, now() - 60).all();
  for (const h of results) {
    const cost = h.gen_id ? await lookup(env, h.gen_id) : 0;
    if (cost != null) await settleHold(env, h.id, chargeMicro(env, cost));
    else if (now() - h.created_at > 24 * 3600) { console.error('hold released without a cost', h.id); await settleHold(env, h.id, 0); }
  }
  return results.length;
}
