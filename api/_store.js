/* Tiny key-value store used by the Vercel functions.
 * If Upstash Redis is connected (Vercel Marketplace -> Upstash Redis, which sets KV_REST_API_URL and
 * KV_REST_API_TOKEN) data is shared and permanent. Without it, data lives in the memory of the running
 * function: fine for trying the game, but scores can reset and race rooms can disappear. */
const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '';
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';
const persistent = !!(URL_ && TOKEN);

const mem = globalThis.__srMem || (globalThis.__srMem = new Map());   // key -> {v, exp}

async function redis(cmd) {
  const r = await fetch(URL_, { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify(cmd) });
  const j = await r.json();
  if (j.error) throw new Error(j.error);
  return j.result;
}

function memGet(k) {
  const e = mem.get(k);
  if (!e) return null;
  if (e.exp && e.exp < Date.now()) { mem.delete(k); return null; }
  return e.v;
}

async function get(k) {
  if (persistent) { const v = await redis(['GET', k]); return v == null ? null : JSON.parse(v); }
  const v = memGet(k);
  return v == null ? null : JSON.parse(v);
}

async function set(k, val, ttlSec) {
  const s = JSON.stringify(val);
  if (persistent) { return redis(ttlSec ? ['SET', k, s, 'EX', String(ttlSec)] : ['SET', k, s]); }
  mem.set(k, { v: s, exp: ttlSec ? Date.now() + ttlSec * 1000 : 0 });
}

/* set only if missing; returns true when this call created it */
async function setnx(k, val, ttlMs) {
  const s = JSON.stringify(val);
  if (persistent) { return (await redis(['SET', k, s, 'NX', 'PX', String(ttlMs)])) === 'OK'; }
  if (memGet(k) != null) return false;
  mem.set(k, { v: s, exp: Date.now() + ttlMs });
  return true;
}

async function del(k) {
  if (persistent) { return redis(['DEL', k]); }
  mem.delete(k);
}

/* run fn while holding a short lock on `name` (stops two players overwriting each other) */
async function withLock(name, fn) {
  const key = 'lock:' + name;
  let got = false;
  for (let i = 0; i < 40 && !got; i++) {
    got = await setnx(key, 1, 4000);
    if (!got) await new Promise(r => setTimeout(r, 25));
  }
  try { return await fn(); }
  finally { if (got) await del(key); }
}

module.exports = { get, set, setnx, del, withLock, persistent };
