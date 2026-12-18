/* Vercel version of room.php (multiplayer rooms). Same requests, same replies.
 * Each room is one key in the store; every change happens under a lock on that room. */
const crypto = require('crypto');
const store = require('./_store');

const MAX_PLAYERS = 4, COUNTDOWN = 4, MAX_MPS = 40, ABSENT = 6, LOBBY_DROP = 25, RACE_TIMEOUT = 240, ROOM_TTL = 7200;
const now = () => Date.now() / 1000;
const hex = (n) => crypto.randomBytes(n).toString('hex');
const num = (v) => v !== undefined && v !== null && v !== '' && Number.isFinite(+v);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const r1 = (v, d) => { const m = Math.pow(10, d); return Math.round(v * m) / m; };

function cleanName(s) {
  s = String(s == null ? '' : s).replace(/[^A-Za-z0-9 _-]/g, '').slice(0, 12).trim();
  return s === '' ? 'Guest' : s;
}
const newPlayer = (id, pid, name) => ({ id, pid, name, x: null, y: 0, a: 0, wr: 0, dist: 0, crashes: 0, finish: null, seen: now() });
const findPlayer = (room, pid) => (typeof pid !== 'string' || !pid) ? -1 : room.players.findIndex(p => p.pid === pid);
function fixHost(room) {
  const ids = room.players.map(p => p.id);
  if (ids.length && !ids.includes(room.host)) room.host = ids[0];
}
function dropStale(room) {
  if (room.status !== 'lobby') return;
  const t = now();
  room.players = room.players.filter(p => t - p.seen <= LOBBY_DROP);
  fixHost(room);
}
function resetPlayers(room) {
  room.players.forEach(q => { q.x = null; q.y = 0; q.a = 0; q.wr = 0; q.dist = 0; q.crashes = 0; q.finish = null; });
  room.winner = null;
}

module.exports = async (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const out = (code, data) => res.status(code).send(JSON.stringify(data));

  if (req.method !== 'POST') return out(405, { ok: false, error: 'POST only' });
  let inp = req.body;
  if (typeof inp === 'string') { try { inp = JSON.parse(inp); } catch (e) { inp = null; } }
  if (!inp || typeof inp !== 'object') return out(400, { ok: false, error: 'Bad request' });
  const action = String(inp.action || '');
  const pid = inp.pid || '';

  try {
    if (action === 'create') {
      const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      let code = '';
      for (let t = 0; t < 30; t++) {
        code = '';
        for (let i = 0; i < 4; i++) code += alphabet[crypto.randomInt(alphabet.length)];
        if (!(await store.get('room:' + code))) break;
      }
      const len = num(inp.len) ? Math.trunc(clamp(Math.trunc(+inp.len), 100, 1000)) : 400;
      const p = hex(8);
      const room = { code, host: 0, status: 'lobby', start_at: 0, len, winner: null, players: [newPlayer(0, p, cleanName(inp.name))] };
      await store.set('room:' + code, room, ROOM_TTL);
      return out(200, { ok: true, code, pid: p, you: 0 });
    }

    const code = String(inp.code || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    if (code.length !== 4 || !(await store.get('room:' + code))) return out(404, { ok: false, error: 'Room not found. Check the code.' });
    if (!['join', 'state', 'start', 'reset', 'leave'].includes(action)) return out(400, { ok: false, error: 'Unknown action' });

    const result = await store.withLock('room:' + code, async () => {
      const room = await store.get('room:' + code);
      if (!room) return { code: 404, body: { ok: false, error: 'Room not found. Check the code.' } };
      const res = await run(room);
      await store.set('room:' + code, room, ROOM_TTL);
      return { code: 200, body: res };
    });
    return out(result.code, result.body);

    async function run(room) {
      if (action === 'join') {
        dropStale(room);
        if (room.status !== 'lobby') return { ok: false, error: 'That race has already started' };
        if (room.players.length >= MAX_PLAYERS) return { ok: false, error: 'Room is full (4 players)' };
        const used = room.players.map(p => p.id);
        let id = 0; while (used.includes(id)) id++;
        const p = hex(8);
        room.players.push(newPlayer(id, p, cleanName(inp.name)));
        return { ok: true, code: room.code, pid: p, you: id };
      }

      if (action === 'state') {
        const t = now();
        let i = findPlayer(room, pid);
        if (i < 0) return { ok: false, error: 'You are no longer in this room' };
        room.players[i].seen = t;
        dropStale(room);
        i = findPlayer(room, pid);
        const p = room.players[i];

        if (room.status === 'racing') {
          const limits = { x: [0, 2000000], y: [-5000, 5000], a: [-60, 60], wr: [-1000000, 1000000], dist: [0, 2000] };
          for (const k in limits) if (num(inp[k])) p[k] = clamp(+inp[k], limits[k][0], limits[k][1]);
          if (num(inp.crashes)) p.crashes = Math.trunc(clamp(+inp.crashes, 0, 999));

          if (inp.finish && p.finish === null) {
            const el = t - room.start_at;
            const dist = num(inp.dist) ? +inp.dist : 0;
            if (el > 0 && dist >= room.len - 2 && el * MAX_MPS >= room.len) {
              p.finish = r1(el, 2);
              if (room.winner === null) room.winner = p.id;
            }
          }
          const el = t - room.start_at;
          let all = true;
          for (const q of room.players) if (q.finish === null && (t - q.seen) < ABSENT) all = false;
          if ((all && el > 0) || el > RACE_TIMEOUT) room.status = 'done';
        }

        const pub = room.players.map(q => ({
          id: q.id, name: q.name, x: q.x === null ? null : r1(q.x, 1), y: r1(q.y, 1), a: r1(q.a, 3), wr: r1(q.wr, 2),
          dist: r1(q.dist, 1), crashes: q.crashes, finish: q.finish, online: (t - q.seen) < ABSENT }));
        return { ok: true, now: t, code: room.code, status: room.status, start_at: room.start_at, len: room.len,
                 host: room.host, you: room.players[i].id, winner: room.winner, players: pub };
      }

      if (action === 'start' || action === 'reset') {
        const i = findPlayer(room, pid);
        if (i < 0) return { ok: false, error: 'You are no longer in this room' };
        if (room.players[i].id !== room.host) return { ok: false, error: 'Only the host can do that' };
        if (action === 'start') {
          dropStale(room);
          if (room.status !== 'lobby') return { ok: false, error: 'Race already started' };
          resetPlayers(room);
          room.status = 'racing';
          room.start_at = now() + COUNTDOWN;
        } else { resetPlayers(room); room.status = 'lobby'; }
        return { ok: true };
      }

      /* leave */
      const i = findPlayer(room, pid);
      if (i >= 0) { room.players.splice(i, 1); fixHost(room); }
      return { ok: true };
    }
  } catch (e) {
    return out(500, { ok: false, error: 'Server storage error' });
  }
};
