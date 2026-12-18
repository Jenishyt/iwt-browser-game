/* Vercel version of api.php (solo leaderboard). Same requests, same replies.
 * PHP keeps the one-time run token in a session; serverless functions have no session, so the token
 * is signed instead: "<start-time>.<random>.<signature>", and each token can be used once. */
const crypto = require('crypto');
const store = require('./_store');

const SECRET = process.env.SR_SECRET || 'sine-rider-change-me';
const KEEP = 100, MAX_MPS = 60, MIN_SECONDS = 3;

const sign = (s) => crypto.createHmac('sha256', SECRET).update(s).digest('hex').slice(0, 24);
const top = (rows, n = 10) => rows.slice(0, n).map(r => ({ id: r.id, name: r.name, score: r.score | 0, dist: r.dist | 0 }));

module.exports = async (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const out = (code, data) => res.status(code).send(JSON.stringify(data));
  const action = (req.query && req.query.action) || 'top';

  try {
    if (req.method === 'GET' && action === 'start') {
      const t0 = Date.now(), nonce = crypto.randomBytes(8).toString('hex');
      const body = t0 + '.' + nonce;
      return out(200, { token: body + '.' + sign(body) });
    }
    if (req.method === 'GET') {
      const rows = (await store.get('scores')) || [];
      return out(200, { ok: true, top: top(rows) });
    }
    if (req.method !== 'POST') return out(405, { ok: false, error: 'Method not allowed' });

    let inp = req.body;
    if (typeof inp === 'string') { try { inp = JSON.parse(inp); } catch (e) { inp = null; } }
    if (!inp || typeof inp !== 'object') return out(400, { ok: false, error: 'Bad request' });

    const parts = String(inp.token || '').split('.');
    const okTok = parts.length === 3 && /^\d+$/.test(parts[0]) && sign(parts[0] + '.' + parts[1]) === parts[2];
    const fresh = okTok && await store.setnx('used:' + parts[1], 1, 24 * 3600 * 1000);   // one score per run
    if (!okTok || !fresh) return out(403, { ok: false, error: 'No active run (token missing or already used)' });
    const elapsed = (Date.now() - Number(parts[0])) / 1000;

    let name = String(inp.name == null ? '' : inp.name).replace(/[^A-Za-z0-9 _-]/g, '').slice(0, 12).trim();
    if (!name) name = 'Guest';
    const score = Number.isFinite(+inp.score) && inp.score !== '' && inp.score != null ? Math.trunc(+inp.score) : -1;
    const dist = Number.isFinite(+inp.dist) && inp.dist != null ? Math.trunc(+inp.dist) : -1;
    const coins = Number.isFinite(+inp.coins) && inp.coins != null ? Math.trunc(+inp.coins) : -1;

    if (score < 0 || dist < 0 || coins < 0 || score > 200000) return out(422, { ok: false, error: 'Invalid numbers' });
    if (elapsed < MIN_SECONDS) return out(422, { ok: false, error: 'Run too short' });
    if (dist > elapsed * MAX_MPS + 20) return out(422, { ok: false, error: 'Distance not plausible' });
    if (score > dist + coins * 5 + elapsed * 40 + 100) return out(422, { ok: false, error: 'Score not plausible' });

    const d = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
    const entry = { id: crypto.randomBytes(4).toString('hex'), name, score, dist, coins, date: d };

    const result = await store.withLock('scores', async () => {
      let rows = (await store.get('scores')) || [];
      rows.push(entry);
      rows.sort((a, b) => b.score - a.score);
      rows = rows.slice(0, KEEP);
      await store.set('scores', rows);
      return rows;
    });
    const idx = result.findIndex(r => r.id === entry.id);
    return out(200, { ok: true, id: entry.id, rank: idx >= 0 ? idx + 1 : result.length + 1, total: result.length, top: top(result) });
  } catch (e) {
    return out(500, { ok: false, error: 'Server storage error' });
  }
};
