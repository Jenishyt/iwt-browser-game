/* race.js - Sine Rider multiplayer client.
 * Each browser simulates ONLY its own car (physics.js, same as the solo game). About 10 times a second it
 * posts its position to room.php and gets everyone else's back, which are drawn as ghost cars.
 * Because the hills are a formula, every player sees identical terrain without sending any map data. */
(function () {
  'use strict';

  var P = window.Physics;
  var $ = function (id) { return document.getElementById(id); };
  var cv = $('c'), ctx = cv.getContext('2d'), wrap = $('wrap');
  var W = 960, H = 540;
  var COLORS = ['#e8453c', '#3b82f6', '#22c55e', '#f59e0b'];
  var CHECK = 50;                                   // checkpoint every 50 m: a crash sends you back to the last one

  /* ------------------------------------------------------------------ state */
  var phase = 'entry';                              // entry | lobby | race | results
  var me = { pid: '', code: '', slot: -1 };
  var room = null, offset = 0, haveOffset = false;  // offset = server clock minus this device's clock (seconds)
  var car = null, rs = null, ghosts = {};
  var cam = { x: 0, y: 0 }, keys = { gas: false, brake: false }, touch = { gas: false, brake: false };
  var pollTimer = null, clock = 0, lobbyKey = '';

  /* ------------------------------------------------------------------ biomes (same as the solo game) */
  var BIOMES = [
    { name: 'Meadow', sky: ['#5aa9f5', '#dff2ff'], far: '#8cc9a0', gnd: '#58a548', top: '#86e05a', dirt: '#5b4129' },
    { name: 'Desert', sky: ['#f59a52', '#ffe9bd'], far: '#dfae78', gnd: '#d79f58', top: '#f3c97f', dirt: '#8f5f33' },
    { name: 'Arctic', sky: ['#8dbcf5', '#f1f7ff'], far: '#c9dff2', gnd: '#e6f0f8', top: '#ffffff', dirt: '#8fb0cb' },
    { name: 'Mars',   sky: ['#25102e', '#b04e3d'], far: '#7d3b3b', gnd: '#b4523b', top: '#e8814f', dirt: '#6a2c25' }
  ];
  var BIOME_LEN = 250;
  function hex(c) { return [parseInt(c.substr(1, 2), 16), parseInt(c.substr(3, 2), 16), parseInt(c.substr(5, 2), 16)]; }
  function mix(a, b, t) {
    var x = hex(a), y = hex(b);
    return 'rgb(' + Math.round(x[0] + (y[0] - x[0]) * t) + ',' + Math.round(x[1] + (y[1] - x[1]) * t) + ',' + Math.round(x[2] + (y[2] - x[2]) * t) + ')';
  }
  function biomeAt(m) {
    var i = Math.floor(m / BIOME_LEN), f = (m % BIOME_LEN - (BIOME_LEN - 30)) / 30;
    f = Math.max(0, Math.min(1, f)); f = f * f * (3 - 2 * f);
    var a = BIOMES[i % 4], b = BIOMES[(i + 1) % 4];
    return { sky0: mix(a.sky[0], b.sky[0], f), sky1: mix(a.sky[1], b.sky[1], f), far: mix(a.far, b.far, f),
             gnd: mix(a.gnd, b.gnd, f), top: mix(a.top, b.top, f), dirt: mix(a.dirt, b.dirt, f) };
  }

  /* ------------------------------------------------------------------ helpers */
  function call(body) {
    return fetch('room.php', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json(); });
  }
  function getName() {
    var n = $('name').value.replace(/[^A-Za-z0-9 _-]/g, '').trim().slice(0, 12);
    return n || 'Guest';
  }
  function r1(v) { return Math.round(v * 10) / 10; }
  function sNow() { return Date.now() / 1000 + offset; }          // estimated server time
  function raceT() { return room ? sNow() - room.start_at : -99; } // seconds since GO (negative during the countdown)
  function distF() { return rs ? Math.max(0, (rs.maxX - P.START) / P.PX_PER_M) : 0; }

  var screens = ['entry', 'lobby', 'results'];
  function show(name) {
    screens.forEach(function (s) { $(s).classList.toggle('hidden', s !== name); });
    var racing = name === null;
    $('hud').classList.toggle('hidden', !racing);
    $('touch').classList.toggle('hidden', !racing);
    if (!racing) { $('count').style.display = 'none'; $('fin').classList.add('hidden'); }
  }
  var toastTimer;
  function toast(msg, bad) {
    var t = $('toast'); t.textContent = msg; t.className = bad ? 'bad' : '';
    void t.offsetWidth; t.className += ' show';
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.className = ''; }, 1200);
  }
  function msg(s) { $('eMsg').textContent = s || ''; }
  function row(parent, cells, cls) {
    var tr = document.createElement('tr'); if (cls) tr.className = cls;
    cells.forEach(function (v) { var td = document.createElement('td'); td.textContent = v; tr.appendChild(td); });  // textContent: names can never inject HTML
    parent.appendChild(tr);
  }

  /* ------------------------------------------------------------------ entry screen */
  function joined(j) {
    if (!j.ok) { msg(j.error); return; }
    me.pid = j.pid; me.code = j.code; me.slot = j.you; room = null; lobbyKey = '';
    phase = 'lobby'; show('lobby');
    $('rCode').textContent = j.code;
    $('rUrl').textContent = location.href.split('?')[0].split('#')[0];
    poll();
  }
  function netErr() { msg('Cannot reach the game server. Is it running?'); }
  $('bCreate').onclick = function () {
    msg('');
    call({ action: 'create', name: getName(), len: +$('len').value }).then(joined).catch(netErr);
  };
  function doJoin() {
    var code = $('code').value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
    if (code.length !== 4) { msg('Enter the 4-character room code'); return; }
    msg('');
    call({ action: 'join', name: getName(), code: code }).then(joined).catch(netErr);
  }
  $('bJoin').onclick = doJoin;
  $('code').addEventListener('keydown', function (e) { if (e.key === 'Enter') doJoin(); });
  $('name').addEventListener('input', function () { try { localStorage.setItem('sr_name', $('name').value); } catch (e) { } });

  function toEntry(message) {
    clearTimeout(pollTimer); phase = 'entry'; room = null; car = null; rs = null; ghosts = {};
    show('entry'); msg(message || '');
  }
  function leave() {
    var body = { action: 'leave', pid: me.pid, code: me.code };
    toEntry('');
    call(body).catch(function () { });
  }
  $('bLeave').onclick = leave;
  $('bLeave2').onclick = leave;
  $('bStart').onclick = function () { call({ action: 'start', pid: me.pid, code: me.code }).then(function (j) { if (!j.ok) toast(j.error, true); }); };
  $('bRematch').onclick = function () { call({ action: 'reset', pid: me.pid, code: me.code }).then(function (j) { if (!j.ok) toast(j.error, true); }); };

  /* ------------------------------------------------------------------ network loop */
  function poll() {
    clearTimeout(pollTimer);
    if (phase === 'entry') return;
    var body = { action: 'state', pid: me.pid, code: me.code };
    if (phase === 'race' && car && rs) {
      body.x = r1(car.x); body.y = r1(car.y); body.a = Math.round(car.a * 1000) / 1000; body.wr = r1(car.wheelRot);
      body.dist = r1(distF()); body.crashes = rs.crashes; body.finish = rs.fin;
    }
    call(body).then(onState).catch(function () { $('conn').classList.remove('hidden'); })
      .then(function () { pollTimer = setTimeout(poll, phase === 'race' ? 100 : 600); });
  }

  function onState(j) {
    if (phase === 'entry') return;
    if (!j.ok) { toEntry(j.error || 'Disconnected'); return; }
    $('conn').classList.add('hidden');
    var off = j.now - Date.now() / 1000;
    offset = haveOffset ? offset * 0.7 + off * 0.3 : off; haveOffset = true;   // smooth out network jitter
    room = j; me.slot = j.you;

    if (j.status === 'lobby') {
      if (phase !== 'lobby') { phase = 'lobby'; lobbyKey = ''; show('lobby'); }
      renderLobby();
    } else if (j.status === 'racing') {
      if (phase !== 'race') beginRace();
      j.players.forEach(function (p) {
        if (p.id === me.slot || p.x === null) return;
        var g = ghosts[p.id];
        if (!g) g = ghosts[p.id] = { x: p.x, y: p.y, a: p.a, wr: p.wr };
        g.tx = p.x; g.ty = p.y; g.ta = p.a; g.wr = p.wr; g.name = p.name; g.online = p.online;
      });
    } else if (j.status === 'done') {
      if (phase !== 'results') { phase = 'results'; show('results'); }
      renderResults();
    }
  }

  /* ------------------------------------------------------------------ lobby / results */
  function renderLobby() {
    var isHost = room.host === me.slot;
    var key = room.players.map(function (p) { return p.id + p.name; }).join() + '|' + room.host + '|' + me.slot + '|' + room.len;
    if (key !== lobbyKey) {
      lobbyKey = key;
      var list = $('plist'); list.textContent = '';
      room.players.forEach(function (p) {
        var d = document.createElement('div'); d.className = 'p';
        var dot = document.createElement('span'); dot.className = 'dot'; dot.style.background = COLORS[p.id % 4];
        var nm = document.createElement('b'); nm.textContent = p.name;
        var tag = document.createElement('small'); tag.textContent = (p.id === room.host ? 'host ' : '') + (p.id === me.slot ? '(you)' : '');
        d.appendChild(dot); d.appendChild(nm); d.appendChild(tag); list.appendChild(d);
      });
      $('rInfo').textContent = room.players.length + ' / 4 players  -  ' + room.len + ' m race';
    }
    $('bStart').classList.toggle('hidden', !isHost);
    $('lWait').classList.toggle('hidden', isHost);
  }

  function standings(local) {
    var arr = room.players.map(function (p) {
      return { id: p.id, name: p.name, finish: p.finish, crashes: p.crashes,
               dist: (local && p.id === me.slot && rs) ? distF() : p.dist };
    });
    arr.sort(function (a, b) {
      if (a.finish !== null && b.finish !== null) return a.finish - b.finish;
      if (a.finish !== null) return -1;
      if (b.finish !== null) return 1;
      return b.dist - a.dist;
    });
    return arr;
  }

  function renderResults() {
    var st = standings(false), body = $('rBody'); body.textContent = '';
    var winner = null;
    st.forEach(function (s, i) {
      if (i === 0 && s.finish !== null) winner = s;
      row(body, [i + 1, s.name + (s.id === me.slot ? ' (you)' : ''),
                 s.finish !== null ? s.finish.toFixed(2) + ' s' : 'DNF - ' + Math.floor(s.dist) + ' m', s.crashes],
          s.id === me.slot ? 'me' : '');
    });
    $('rTitle').textContent = !winner ? 'Race over' : (winner.id === me.slot ? 'YOU WIN!' : winner.name + ' wins!');
    var isHost = room.host === me.slot;
    $('bRematch').classList.toggle('hidden', !isHost);
    $('rWait').classList.toggle('hidden', isHost);
  }

  /* ------------------------------------------------------------------ race */
  function beginRace() {
    phase = 'race'; show(null);
    car = P.newCar(P.START); car.fuel = 100;
    rs = { cp: 0, maxX: P.START, crashT: 0, crashes: 0, fin: false, finT: 0, stuck: 0 };
    ghosts = {}; $('track').textContent = '';
    cam.x = car.x - 300; cam.y = car.y - 300;
  }

  function respawn() {
    var x = P.START + rs.cp * P.PX_PER_M;
    car = P.newCar(x); car.fuel = 100; rs.stuck = 0; rs.crashT = 0;
  }

  /* one fixed 1/60 s tick, split into 6 physics sub-steps for stability (same as the solo game) */
  function tick() {
    if (phase !== 'race' || !room || !car) return;
    if (raceT() < 0 || rs.fin) return;                       // frozen during the countdown, and after finishing
    if (rs.crashT > 0) { rs.crashT -= 1 / 60; if (rs.crashT <= 0) respawn(); return; }

    var inp = { gas: keys.gas || touch.gas, brake: keys.brake || touch.brake };
    car.fuel = 100;                                          // no fuel limit in race mode
    for (var i = 0; i < 6; i++) P.step(car, inp, 1 / 360);
    if (car.x > rs.maxX) rs.maxX = car.x;
    rs.cp = Math.max(rs.cp, Math.floor(distF() / CHECK) * CHECK);

    if (car.crashed) { rs.crashT = 1.2; rs.crashes++; toast('CRASH! Back to checkpoint', true); return; }

    /* stuck on a slope with the gas pressed: send the car back to the checkpoint after 3 seconds */
    if (inp.gas && car.grounded && Math.abs(car.vx) < 6) rs.stuck += 1 / 60; else rs.stuck = 0;
    if (rs.stuck > 3) { toast('Stuck! Back to checkpoint', true); respawn(); return; }

    if (distF() >= room.len) { rs.fin = true; rs.finT = raceT(); toast('FINISH!'); }
  }

  /* ------------------------------------------------------------------ drawing */
  function drawCar(sx, sy, a, wr, color, alpha, dead) {
    ctx.save(); ctx.globalAlpha = alpha;
    ctx.translate(sx, sy); ctx.rotate(a);
    ctx.fillStyle = dead ? '#555' : color; ctx.strokeStyle = '#1a1a1a'; ctx.lineWidth = 2; ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(-32, 8); ctx.lineTo(-32, -3); ctx.lineTo(-18, -6); ctx.lineTo(-8, -17); ctx.lineTo(10, -17);
    ctx.lineTo(19, -6); ctx.lineTo(32, -3); ctx.lineTo(32, 8); ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#bfe6ff'; ctx.beginPath(); ctx.moveTo(-14, -7); ctx.lineTo(-7, -14); ctx.lineTo(8, -14); ctx.lineTo(14, -7); ctx.closePath(); ctx.fill();
    [-24, 24].forEach(function (wx) {
      ctx.save(); ctx.translate(wx, 11); ctx.rotate(wr - a);
      ctx.fillStyle = '#1b1b1b'; ctx.beginPath(); ctx.arc(0, 0, P.R, 0, 7); ctx.fill();
      ctx.strokeStyle = '#cfd6e6'; ctx.lineWidth = 2;
      for (var s = 0; s < 3; s++) { ctx.beginPath(); ctx.moveTo(-5, 0); ctx.lineTo(5, 0); ctx.stroke(); ctx.rotate(Math.PI / 3); }
      ctx.restore();
    });
    ctx.restore();
  }

  function drawWorld(cx, cy, bm, len) {
    var x, y, g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, bm.sky0); g.addColorStop(1, bm.sky1);
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(255,255,255,.55)'; ctx.beginPath(); ctx.arc(760, 110, 46, 0, 7); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,.35)';
    for (var k = 0; k < 6; k++) {
      var cxk = ((k * 330 - cx * 0.12) % 1980 + 1980) % 1980 - 200, cyk = 70 + (k * 53) % 120;
      ctx.beginPath(); ctx.arc(cxk, cyk, 26, 0, 7); ctx.arc(cxk + 30, cyk + 6, 20, 0, 7); ctx.arc(cxk - 30, cyk + 8, 18, 0, 7); ctx.fill();
    }
    ctx.fillStyle = bm.far; ctx.globalAlpha = .75; ctx.beginPath(); ctx.moveTo(0, H);
    for (x = 0; x <= W; x += 8) {
      var fx = x + cx * 0.3;
      ctx.lineTo(x, 300 - (cy - 90) * 0.18 + 38 * Math.sin(fx / 140) + 22 * Math.sin(fx / 57));
    }
    ctx.lineTo(W, H); ctx.fill(); ctx.globalAlpha = 1;

    ctx.beginPath(); ctx.moveTo(0, H + 40);
    for (x = 0; x <= W + 6; x += 6) ctx.lineTo(x, P.ground(cx + x) - cy);
    ctx.lineTo(W + 6, H + 40); ctx.closePath(); ctx.fillStyle = bm.gnd; ctx.fill();
    ctx.save(); ctx.clip();
    ctx.beginPath(); ctx.moveTo(0, H + 80);
    for (x = 0; x <= W + 6; x += 6) ctx.lineTo(x, P.ground(cx + x) - cy + 34);
    ctx.lineTo(W + 6, H + 80); ctx.closePath(); ctx.fillStyle = bm.dirt; ctx.fill(); ctx.restore();
    ctx.beginPath();
    for (x = 0; x <= W + 6; x += 6) { y = P.ground(cx + x) - cy; if (x) ctx.lineTo(x, y); else ctx.moveTo(x, y); }
    ctx.strokeStyle = bm.top; ctx.lineWidth = 8; ctx.lineJoin = 'round'; ctx.stroke();

    /* start line, 100 m markers, finish gate */
    var sx = P.START - 60 - cx;
    if (sx > -20 && sx < W + 20) {
      var sy = P.ground(P.START - 60) - cy;
      ctx.fillStyle = '#fff'; ctx.fillRect(sx - 2, sy - 70, 4, 70);
      ctx.fillStyle = '#ff5252'; ctx.fillRect(sx + 2, sy - 70, 34, 20);
      ctx.fillStyle = '#fff'; ctx.font = 'bold 12px sans-serif'; ctx.fillText('START', sx + 5, sy - 56);
    }
    var m0 = Math.max(1, Math.floor((cx - P.START) / (100 * P.PX_PER_M)));
    for (var mk = m0; mk < m0 + 6; mk++) {
      if (len && mk * 100 >= len) break;
      var mx = P.START + mk * 100 * P.PX_PER_M - cx;
      if (mx < -40 || mx > W + 40) continue;
      var my = P.ground(P.START + mk * 100 * P.PX_PER_M) - cy;
      ctx.fillStyle = 'rgba(255,255,255,.9)'; ctx.fillRect(mx - 2, my - 46, 4, 46);
      ctx.fillStyle = 'rgba(20,33,61,.9)'; ctx.fillRect(mx - 26, my - 68, 52, 22);
      ctx.fillStyle = '#fff'; ctx.font = 'bold 13px sans-serif'; ctx.textAlign = 'center'; ctx.fillText(mk * 100 + ' m', mx, my - 52); ctx.textAlign = 'left';
    }
    if (len) {
      var gx = P.START + len * P.PX_PER_M - cx;
      if (gx > -120 && gx < W + 120) {
        var gy = P.ground(P.START + len * P.PX_PER_M) - cy;
        ctx.fillStyle = '#fff'; ctx.fillRect(gx - 3, gy - 120, 6, 120); ctx.fillRect(gx + 117, gy - 120, 6, 120);
        for (var r = 0; r < 3; r++) for (var c = 0; c < 12; c++) {
          ctx.fillStyle = (r + c) % 2 ? '#fff' : '#111'; ctx.fillRect(gx + 3 + c * 10, gy - 120 + r * 10, 10, 10);
        }
        ctx.fillStyle = '#fff'; ctx.font = 'bold 14px sans-serif'; ctx.textAlign = 'center'; ctx.fillText('FINISH', gx + 60, gy - 128); ctx.textAlign = 'left';
      }
    }
  }

  function render() {
    var cx, cy, bm, len = 0;
    if (phase === 'race' && car) {
      var tx = car.x - 300 + Math.max(0, Math.min(160, car.vx * 0.25)), ty = car.y - 300;
      cam.x += (tx - cam.x) * 0.12; cam.y += (ty - cam.y) * 0.08;
      cx = Math.round(cam.x); cy = Math.round(cam.y);
      bm = biomeAt(distF()); len = room ? room.len : 0;
    } else {                                                 // slow scenic scroll behind the menus
      cx = Math.round(P.START + clock * 90); cy = Math.round(P.ground(cx + 300) - 330);
      bm = biomeAt(((clock * 90) / P.PX_PER_M) % 1000);
    }
    drawWorld(cx, cy, bm, len);
    if (phase !== 'race' || !car || !room) return;

    /* ghosts of the other players */
    var off = 0;
    Object.keys(ghosts).forEach(function (id) {
      var g = ghosts[id]; if (g.tx === undefined) return;
      g.x += (g.tx - g.x) * 0.25; g.y += (g.ty - g.y) * 0.25; g.a += (g.ta - g.a) * 0.25;
      var sx = g.x - cx, sy = g.y - cy, col = COLORS[id % 4];
      if (sx > -60 && sx < W + 60) {
        drawCar(sx, sy, g.a, g.wr, col, g.online === false ? 0.25 : 0.6, false);
        ctx.fillStyle = '#fff'; ctx.strokeStyle = 'rgba(0,0,0,.6)'; ctx.lineWidth = 3; ctx.font = 'bold 13px sans-serif'; ctx.textAlign = 'center';
        ctx.strokeText(g.name, sx, sy - 34); ctx.fillText(g.name, sx, sy - 34); ctx.textAlign = 'left';
      } else {                                               // off-screen: show an arrow with the name at the screen edge
        var ahead = sx > W, label = (ahead ? g.name + ' ▶' : '◀ ' + g.name);
        ctx.font = 'bold 13px sans-serif'; ctx.textAlign = ahead ? 'right' : 'left';
        ctx.fillStyle = col; ctx.fillRect(ahead ? W - 6 : 0, 96 + off * 22, 6, 18);
        ctx.fillStyle = '#fff'; ctx.strokeStyle = 'rgba(0,0,0,.6)'; ctx.lineWidth = 3;
        ctx.strokeText(label, ahead ? W - 12 : 12, 110 + off * 22); ctx.fillText(label, ahead ? W - 12 : 12, 110 + off * 22);
        ctx.textAlign = 'left'; off++;
      }
    });

    /* my car */
    var dead = rs.crashT > 0;
    drawCar(car.x - cx, car.y - cy, car.a, car.wheelRot, COLORS[me.slot % 4], dead ? 0.5 : 1, dead);
  }

  function hud() {
    if (phase !== 'race' || !room || !rs) return;
    var t = raceT(), st = standings(true), pos = 1;
    st.forEach(function (s, i) { if (s.id === me.slot) pos = i + 1; });
    $('hPos').textContent = pos + '/' + st.length;
    $('hDist').textContent = Math.min(room.len, Math.floor(distF())) + ' / ' + room.len + ' m';
    $('hTime').textContent = (rs.fin ? rs.finT : Math.max(0, t)).toFixed(1) + ' s';

    var tr = $('track');
    st.forEach(function (s) {
      var d = $('dot' + s.id);
      if (!d) { d = document.createElement('i'); d.id = 'dot' + s.id; d.className = 'd' + (s.id === me.slot ? ' me' : ''); d.style.background = COLORS[s.id % 4]; tr.appendChild(d); }
      d.style.left = Math.max(0, Math.min(1, s.dist / room.len)) * 100 + '%';
    });

    var c = $('count');
    if (t < 0) { c.textContent = Math.ceil(-t); c.style.display = 'flex'; }
    else if (t < 0.9) { c.textContent = 'GO!'; c.style.display = 'flex'; }
    else c.style.display = 'none';

    var f = $('fin');
    if (rs.fin) {
      f.classList.remove('hidden');
      f.textContent = '';
      var b = document.createElement('b'); b.textContent = 'FINISHED  #' + pos + '  -  ' + rs.finT.toFixed(2) + ' s';
      var s2 = document.createElement('span'); s2.textContent = 'Waiting for the others...';
      f.appendChild(b); f.appendChild(s2);
    } else f.classList.add('hidden');
  }

  /* ------------------------------------------------------------------ main loop */
  var last = 0, acc = 0;
  function frame(t) {
    var dt = Math.min(0.1, (t - last) / 1000 || 0); last = t; acc += dt; clock += dt;
    while (acc >= 1 / 60) { tick(); acc -= 1 / 60; }
    render(); hud();
    requestAnimationFrame(frame);
  }

  /* ------------------------------------------------------------------ input */
  function typing() { var a = document.activeElement; return a && (a.tagName === 'INPUT' || a.tagName === 'SELECT'); }
  function key(e, down) {
    if (typing()) return;
    var k = e.key.toLowerCase(), used = true;
    if (k === 'arrowright' || k === 'd' || k === 'arrowup' || k === 'w') keys.gas = down;
    else if (k === 'arrowleft' || k === 'a' || k === 'arrowdown' || k === 's') keys.brake = down;
    else if (down && k === 'r' && phase === 'race' && rs && !rs.fin && raceT() > 0) { respawn(); toast('Back to checkpoint'); }
    else used = false;
    if (used) e.preventDefault();
  }
  window.addEventListener('keydown', function (e) { key(e, true); });
  window.addEventListener('keyup', function (e) { key(e, false); });
  window.addEventListener('blur', function () { keys.gas = keys.brake = touch.gas = touch.brake = false; });

  function hold(id, prop) {
    var el = $(id);
    function set(v) { touch[prop] = v; el.classList.toggle('on', v); }
    el.addEventListener('pointerdown', function (e) { e.preventDefault(); set(true); });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(function (ev) { el.addEventListener(ev, function () { set(false); }); });
    el.addEventListener('contextmenu', function (e) { e.preventDefault(); });
  }
  hold('tGas', 'gas'); hold('tBrake', 'brake');

  /* ------------------------------------------------------------------ sizing + boot */
  function fit() {
    var w = Math.floor(Math.min(window.innerWidth, window.innerHeight * 16 / 9, 1400)), dpr = Math.min(2, window.devicePixelRatio || 1);
    wrap.style.width = w + 'px'; wrap.style.height = Math.round(w * 9 / 16) + 'px';
    wrap.style.fontSize = (w / 960 * 16) + 'px';
    cv.width = Math.round(w * dpr); cv.height = Math.round(w * 9 / 16 * dpr);
    ctx.setTransform(cv.width / W, 0, 0, cv.height / H, 0, 0);
  }
  window.addEventListener('resize', fit);
  try { $('name').value = localStorage.getItem('sr_name') || ''; } catch (e) { }
  fit(); show('entry');
  requestAnimationFrame(frame);

  /* small hook so automated tests can drive the game */
  window.__race = { press: function (k, v) { keys[k] = v; }, car: function () { return car; }, phase: function () { return phase; },
                    room: function () { return room; }, rs: function () { return rs; }, P: P };
})();
