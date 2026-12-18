/* game.js - Sine Rider: rendering, input, collectibles, scoring, screens and server calls. */
(function () {
  'use strict';

  var P = window.Physics;
  var $ = function (id) { return document.getElementById(id); };
  var cv = $('c'), ctx = cv.getContext('2d'), wrap = $('wrap');
  var W = 960, H = 540;

  /* ------------------------------------------------------------------ state */
  var state = 'menu';                 // menu | play | over
  var car, demo, cam = { x: 0, y: 0 };
  var keys = { gas: false, brake: false }, touch = { gas: false, brake: false };
  var got = {}, stats, parts = [], clock = 0, showPoints = false, muted = false;
  var token = '', idle = 0, lastBiome = -1, demoAge = 0;
  var COIN_VALUE = 5, FUEL_VALUE = 40, AIR_MIN = 0.35, AIR_RATE = 20, WHEELIE_RATE = 10;

  /* ------------------------------------------------------------------ biomes */
  var BIOMES = [
    { name: 'Meadow', sky: ['#5aa9f5', '#dff2ff'], far: '#8cc9a0', gnd: '#58a548', top: '#86e05a', dirt: '#5b4129' },
    { name: 'Desert', sky: ['#f59a52', '#ffe9bd'], far: '#dfae78', gnd: '#d79f58', top: '#f3c97f', dirt: '#8f5f33' },
    { name: 'Arctic', sky: ['#8dbcf5', '#f1f7ff'], far: '#c9dff2', gnd: '#e6f0f8', top: '#ffffff', dirt: '#8fb0cb' },
    { name: 'Mars',   sky: ['#25102e', '#b04e3d'], far: '#7d3b3b', gnd: '#b4523b', top: '#e8814f', dirt: '#6a2c25' }
  ];
  var BIOME_LEN = 250;                // metres per biome

  function hex(c) { return [parseInt(c.substr(1, 2), 16), parseInt(c.substr(3, 2), 16), parseInt(c.substr(5, 2), 16)]; }
  function mix(a, b, t) {
    var x = hex(a), y = hex(b);
    return 'rgb(' + Math.round(x[0] + (y[0] - x[0]) * t) + ',' + Math.round(x[1] + (y[1] - x[1]) * t) + ',' + Math.round(x[2] + (y[2] - x[2]) * t) + ')';
  }
  function biomeAt(m) {
    var i = Math.floor(m / BIOME_LEN), f = (m % BIOME_LEN - (BIOME_LEN - 30)) / 30;
    f = Math.max(0, Math.min(1, f)); f = f * f * (3 - 2 * f);
    var a = BIOMES[i % 4], b = BIOMES[(i + 1) % 4];
    return { index: i, name: a.name, s0: mix(a.sky[0], b.sky[0], f), s1: mix(a.sky[1], b.sky[1], f),
             far: mix(a.far, b.far, f), gnd: mix(a.gnd, b.gnd, f), top: mix(a.top, b.top, f), dirt: mix(a.dirt, b.dirt, f) };
  }

  /* ------------------------------------------------------------------ collectibles (generated from x, no storage) */
  function rnd(n) { var s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); }
  function coinX(i) { var g = Math.floor(i / 6), k = i % 6; return 560 + g * 1200 + rnd(g) * 400 + k * 52; }
  function fuelX(j) { return 1100 + j * 1500 + rnd(j + 50) * 350; }

  function eachVisible(cb) {
    var x0 = cam.x - 80, x1 = cam.x + W + 80, i, j, x;
    for (i = Math.max(0, Math.floor((x0 - 560 - 700) / 1200) * 6); (x = coinX(i)) < x1; i++) if (x > x0) cb('c', i, x, P.ground(x) - 36);
    for (j = Math.max(0, Math.floor((x0 - 1100 - 350) / 1500)); (x = fuelX(j)) < x1; j++) if (x > x0) cb('f', j, x, P.ground(x) - 40);
  }

  /* ------------------------------------------------------------------ audio (tiny WebAudio engine) */
  var AC = null, osc, gain;
  function audioInit() {
    if (AC) return;
    try {
      AC = new (window.AudioContext || window.webkitAudioContext)();
      osc = AC.createOscillator(); osc.type = 'sawtooth';
      var f = AC.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 450;
      gain = AC.createGain(); gain.gain.value = 0;
      osc.connect(f); f.connect(gain); gain.connect(AC.destination); osc.start();
    } catch (e) { AC = null; }
  }
  function engine(on) {
    if (!AC) return;
    var t = AC.currentTime;
    gain.gain.setTargetAtTime(on && !muted ? 0.05 : 0, t, 0.05);
    if (car) osc.frequency.setTargetAtTime(50 + Math.abs(car.vx) * 0.2 + (keys.gas || touch.gas ? 22 : 0), t, 0.05);
  }
  function beep(freq, dur, type) {
    if (!AC || muted) return;
    var o = AC.createOscillator(), g = AC.createGain(), t = AC.currentTime;
    o.type = type || 'square'; o.frequency.value = freq; g.gain.value = 0.06;
    o.connect(g); g.connect(AC.destination); o.start(t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur); o.stop(t + dur);
  }

  /* ------------------------------------------------------------------ UI helpers */
  var screens = ['menu', 'help', 'board', 'over'];
  function show(name) {
    screens.forEach(function (s) { $(s).classList.toggle('hidden', s !== name); });
    var playing = name === null;
    $('hud').classList.toggle('hidden', !playing);
    $('touch').classList.toggle('hidden', !playing);
  }
  var toastTimer;
  function toast(msg, bad) {
    var t = $('toast'); t.textContent = msg; t.className = bad ? 'bad' : '';
    void t.offsetWidth; t.className += ' show';
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.className = ''; }, 1200);
  }
  function getName() {
    var n = $('name').value.replace(/[^A-Za-z0-9 _-]/g, '').trim().slice(0, 12);
    return n || 'Guest';
  }
  function bestLocal() { try { return +localStorage.getItem('sr_best') || 0; } catch (e) { return 0; } }
  function setBest(v) { try { localStorage.setItem('sr_best', v); } catch (e) { } }

  /* ------------------------------------------------------------------ server (PHP) */
  function api(url, opts) {
    return fetch(url, opts).then(function (r) { return r.json(); });
  }
  function fillBoard(tbody, rows, me) {
    tbody.textContent = '';
    if (!rows || !rows.length) {
      var tr = document.createElement('tr'), td = document.createElement('td');
      td.colSpan = 4; td.textContent = 'No scores yet - be the first!'; tr.appendChild(td); tbody.appendChild(tr); return;
    }
    rows.forEach(function (r, i) {
      var tr = document.createElement('tr'), cells = [i + 1, r.name, r.score, r.dist + ' m'];
      if (tbody.id === 'oBoard') cells.pop();
      if (me && r.id && r.id === me) tr.className = 'me';
      cells.forEach(function (v) { var td = document.createElement('td'); td.textContent = v; tr.appendChild(td); });   // textContent: names can never inject HTML
      tbody.appendChild(tr);
    });
  }
  function loadBoard() {
    $('lbNote').textContent = 'Loading...';
    api('api.php?action=top').then(function (j) {
      fillBoard($('lbBody'), j.top); $('lbNote').textContent = 'Scores are stored on the server by PHP.';
    }).catch(function () {
      fillBoard($('lbBody'), []); $('lbNote').textContent = 'Leaderboard offline (open the game through a PHP server).';
    });
  }
  function startToken() {
    token = '';
    api('api.php?action=start').then(function (j) { token = j.token || ''; }).catch(function () { });
  }

  /* ------------------------------------------------------------------ game flow */
  function autopilot(c) {                       // used for the menu's attract mode
    var err = c.a - Math.atan(P.slope(c.x + 40));
    if (c.grounded === 0) return { gas: err > -0.1, brake: err < -0.1 };
    return { gas: c.a - Math.atan(P.slope(c.x)) > -0.45, brake: false };
  }
  function newDemo() { demo = P.newCar(P.START + Math.random() * 4000); demo.fuel = 1e9; demoAge = 0; cam.x = demo.x - 300; }

  function startGame() {
    audioInit(); startToken();
    car = P.newCar(P.START);
    stats = { maxX: P.START, coins: 0, airBonus: 0, wheelie: 0, airT: 0, wT: 0, lowFuel: false };
    got = {}; parts = []; idle = 0; lastBiome = 0;
    cam.x = car.x - 300; cam.y = car.y - 300;
    state = 'play'; show(null); $('name').blur();
    $('hBiome').textContent = BIOMES[0].name;
  }
  function distM() { return Math.max(0, Math.floor((stats.maxX - P.START) / P.PX_PER_M)); }
  function total() { return distM() + stats.coins * COIN_VALUE + stats.airBonus + stats.wheelie; }

  function endGame(reason) {
    state = 'over'; engine(false); beep(110, .5, 'sawtooth');
    var s = total(), best = bestLocal(), isBest = s > best;
    if (isBest) setBest(s);
    $('oTitle').textContent = reason;
    $('oScore').textContent = s;
    $('oBest').classList.toggle('hidden', !isBest);
    $('oDist').textContent = distM() + ' m';
    $('oCoins').textContent = stats.coins + '  (+' + stats.coins * COIN_VALUE + ')';
    $('oAir').textContent = '+' + stats.airBonus;
    $('oFlips').textContent = '+' + stats.wheelie;
    $('oRank').textContent = 'Saving score...';
    fillBoard($('oBoard'), []);
    setTimeout(function () { if (state === 'over') show('over'); }, 700);
    submit(s);
  }
  function submit(s) {
    var body = JSON.stringify({ name: getName(), score: s, dist: distM(), coins: stats.coins, token: token });
    api('api.php', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body }).then(function (j) {
      if (j.ok) { $('oRank').textContent = 'Saved! You are rank #' + j.rank + ' of ' + j.total + '.'; fillBoard($('oBoard'), j.top, j.id); }
      else { $('oRank').textContent = 'Score not saved: ' + (j.error || 'unknown error'); loadOver(); }
    }).catch(function () { $('oRank').textContent = 'Offline: score kept on this device only.'; });
  }
  function loadOver() { api('api.php?action=top').then(function (j) { fillBoard($('oBoard'), j.top); }).catch(function () { }); }

  function popScore(msg) { toast(msg); beep(880, .12); }

  /* one fixed 1/60 s tick, split into 6 physics sub-steps for stability */
  function tick() {
    var dt = 1 / 360, i, inp;
    if (state === 'play') {
      inp = { gas: keys.gas || touch.gas, brake: keys.brake || touch.brake };
      for (i = 0; i < 6; i++) P.step(car, inp, dt);

      /* fuel */
      car.fuel = Math.max(0, car.fuel - ((inp.gas ? 6 : 1.2) / 60));

      /* distance / speed */
      if (car.x > stats.maxX) stats.maxX = car.x;

      /* air time: awarded on a safe landing */
      if (car.grounded === 0) stats.airT += 1 / 60;
      else {
        if (stats.airT >= AIR_MIN && !car.crashed) { var b = Math.floor(stats.airT * AIR_RATE); stats.airBonus += b; popScore('AIR TIME +' + b); }
        stats.airT = 0;
      }

      /* wheelie: rear wheel on the ground, front wheel up. +10 for every full second */
      if (car.gw[0] && !car.gw[1]) {
        stats.wT += 1 / 60;
        if (stats.wT >= 1) { stats.wT -= 1; stats.wheelie += WHEELIE_RATE; popScore('WHEELIE +' + WHEELIE_RATE); }
      } else if (car.gw[1]) stats.wT = 0;

      /* pick-ups */
      var cx = car.x, cy = car.y;
      eachVisible(function (kind, idx, x, y) {
        var key = kind + idx;
        if (got[key]) return;
        var dx = x - cx, dy = y - cy;
        if (dx * dx + dy * dy < 30 * 30) {
          got[key] = true;
          if (kind === 'c') { stats.coins++; beep(1320, .08); }
          else { car.fuel = Math.min(100, car.fuel + FUEL_VALUE); toast('FUEL +' + FUEL_VALUE); beep(660, .18); }
        }
      });

      /* dust */
      if (car.grounded && Math.abs(car.vx) > 120 && inp.gas && Math.random() < 0.6) {
        var rp = P.points(car)[0];
        parts.push({ x: rp.x, y: rp.y + 6, vx: -car.vx * 0.15 + (Math.random() - .5) * 30, vy: -20 - Math.random() * 40, life: 1 });
      }

      /* biome banner */
      var bi = Math.floor(distM() / BIOME_LEN);
      if (bi !== lastBiome) { lastBiome = bi; toast(BIOMES[bi % 4].name.toUpperCase()); }

      /* low fuel warning */
      var low = car.fuel < 25 && car.fuel > 0;
      if (low && !stats.lowFuel) toast('LOW FUEL', true);
      stats.lowFuel = low;

      /* end conditions */
      if (car.crashed) endGame('CRASHED!');
      else if (car.fuel <= 0 && Math.abs(car.vx) < 10) { idle += 1 / 60; if (idle > 1.2) endGame('OUT OF FUEL'); }
      else idle = 0;

      engine(true);
    } else {
      /* attract mode behind the menu */
      if (!demo || demo.crashed || demoAge > 30) newDemo();
      demoAge += 1 / 60;
      inp = autopilot(demo);
      for (i = 0; i < 6; i++) P.step(demo, inp, dt);
    }

    /* particles */
    for (i = parts.length - 1; i >= 0; i--) {
      var p = parts[i]; p.x += p.vx / 60; p.y += p.vy / 60; p.life -= 0.04;
      if (p.life <= 0) parts.splice(i, 1);
    }
  }

  /* ------------------------------------------------------------------ drawing */
  function render() {
    var c = state === 'play' || state === 'over' ? car : demo;
    if (!c) return;
    var dm = state === 'menu' ? 0 : distM();
    var bm = biomeAt(state === 'menu' ? Math.max(0, (c.x - P.START) / P.PX_PER_M) : dm);

    /* camera: look a little ahead of the car, smooth vertically */
    var tx = c.x - 300 + Math.max(0, Math.min(160, c.vx * 0.25)), ty = c.y - 300;
    cam.x += (tx - cam.x) * 0.12; cam.y += (ty - cam.y) * 0.08;
    var cx = Math.round(cam.x), cy = Math.round(cam.y), x, y;

    /* sky */
    var g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, bm.s0); g.addColorStop(1, bm.s1);
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);

    /* sun + clouds */
    ctx.fillStyle = 'rgba(255,255,255,.55)'; ctx.beginPath(); ctx.arc(760, 110, 46, 0, 7); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,.35)';
    for (var k = 0; k < 6; k++) {
      var cxk = ((k * 330 - cx * 0.12) % 1980 + 1980) % 1980 - 200, cyk = 70 + (k * 53) % 120;
      ctx.beginPath(); ctx.arc(cxk, cyk, 26, 0, 7); ctx.arc(cxk + 30, cyk + 6, 20, 0, 7); ctx.arc(cxk - 30, cyk + 8, 18, 0, 7); ctx.fill();
    }

    /* far hills (parallax, same sine idea) */
    ctx.fillStyle = bm.far; ctx.globalAlpha = .75; ctx.beginPath(); ctx.moveTo(0, H);
    for (x = 0; x <= W; x += 8) {
      var fx = x + cx * 0.3;
      y = 300 - (cy - 90) * 0.18 + 38 * Math.sin(fx / 140) + 22 * Math.sin(fx / 57);
      ctx.lineTo(x, y);
    }
    ctx.lineTo(W, H); ctx.fill(); ctx.globalAlpha = 1;

    /* ground */
    ctx.beginPath(); ctx.moveTo(0, H + 40);
    for (x = 0; x <= W + 6; x += 6) ctx.lineTo(x, P.ground(cx + x) - cy);
    ctx.lineTo(W + 6, H + 40); ctx.closePath();
    ctx.fillStyle = bm.gnd; ctx.fill();
    ctx.save(); ctx.clip();
    ctx.beginPath(); ctx.moveTo(0, H + 80);
    for (x = 0; x <= W + 6; x += 6) ctx.lineTo(x, P.ground(cx + x) - cy + 34);
    ctx.lineTo(W + 6, H + 80); ctx.closePath();
    ctx.fillStyle = bm.dirt; ctx.fill(); ctx.restore();
    ctx.beginPath();
    for (x = 0; x <= W + 6; x += 6) { y = P.ground(cx + x) - cy; if (x) ctx.lineTo(x, y); else ctx.moveTo(x, y); }
    ctx.strokeStyle = bm.top; ctx.lineWidth = 8; ctx.lineJoin = 'round'; ctx.stroke();

    /* start line */
    var sx = P.START - 60 - cx;
    if (sx > -20 && sx < W + 20) {
      var sy = P.ground(P.START - 60) - cy;
      ctx.fillStyle = '#fff'; ctx.fillRect(sx - 2, sy - 70, 4, 70);
      ctx.fillStyle = '#ff5252'; ctx.fillRect(sx + 2, sy - 70, 34, 20);
      ctx.fillStyle = '#fff'; ctx.font = 'bold 12px sans-serif'; ctx.fillText('START', sx + 5, sy - 56);
    }
    /* distance markers every 100 m */
    var m0 = Math.max(1, Math.floor((cx - P.START) / (100 * P.PX_PER_M)));
    for (var mk = m0; mk < m0 + 6; mk++) {
      var mx = P.START + mk * 100 * P.PX_PER_M - cx;
      if (mx < -40 || mx > W + 40) continue;
      var my = P.ground(P.START + mk * 100 * P.PX_PER_M) - cy;
      ctx.fillStyle = 'rgba(255,255,255,.9)'; ctx.fillRect(mx - 2, my - 46, 4, 46);
      ctx.fillStyle = 'rgba(20,33,61,.9)'; ctx.fillRect(mx - 26, my - 68, 52, 22);
      ctx.fillStyle = '#fff'; ctx.font = 'bold 13px sans-serif'; ctx.textAlign = 'center'; ctx.fillText(mk * 100 + ' m', mx, my - 52); ctx.textAlign = 'left';
    }

    /* pick-ups */
    if (state !== 'menu') {
      eachVisible(function (kind, idx, wx, wy) {
        if (got[kind + idx]) return;
        var px = wx - cx, py = wy - cy + Math.sin(clock * 4 + idx) * 3;
        if (kind === 'c') {
          var sq = Math.abs(Math.cos(clock * 3 + idx));
          ctx.fillStyle = '#ffc533'; ctx.strokeStyle = '#b8860b'; ctx.lineWidth = 2;
          ctx.beginPath(); ctx.ellipse(px, py, 4 + 8 * sq, 11, 0, 0, 7); ctx.fill(); ctx.stroke();
        } else {
          ctx.fillStyle = '#e53935'; ctx.strokeStyle = '#7f1010'; ctx.lineWidth = 2;
          ctx.fillRect(px - 13, py - 15, 26, 30); ctx.strokeRect(px - 13, py - 15, 26, 30);
          ctx.fillRect(px - 8, py - 21, 12, 6);
          ctx.fillStyle = '#fff'; ctx.font = 'bold 17px sans-serif'; ctx.textAlign = 'center'; ctx.fillText('F', px, py + 6); ctx.textAlign = 'left';
        }
      });
    }

    /* dust */
    parts.forEach(function (p) { ctx.fillStyle = 'rgba(255,255,255,' + (p.life * 0.5) + ')'; ctx.beginPath(); ctx.arc(p.x - cx, p.y - cy, 5 * (1.4 - p.life), 0, 7); ctx.fill(); });

    drawCar(c, cx, cy);
  }

  function drawCar(c, cx, cy) {
    ctx.save();
    ctx.translate(c.x - cx, c.y - cy); ctx.rotate(c.a);
    /* body built around the three physics points: rear wheel (-24,11), front wheel (24,11), roof (0,-17) */
    ctx.fillStyle = c.crashed ? '#7a1f1f' : '#e8453c'; ctx.strokeStyle = '#3a0d0b'; ctx.lineWidth = 2; ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(-32, 8); ctx.lineTo(-32, -3); ctx.lineTo(-18, -6); ctx.lineTo(-8, -17); ctx.lineTo(10, -17);
    ctx.lineTo(19, -6); ctx.lineTo(32, -3); ctx.lineTo(32, 8); ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#bfe6ff'; ctx.beginPath(); ctx.moveTo(-14, -7); ctx.lineTo(-7, -14); ctx.lineTo(8, -14); ctx.lineTo(14, -7); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#ffd9a8'; ctx.beginPath(); ctx.arc(0, -10, 4, 0, 7); ctx.fill();       // driver
    [-24, 24].forEach(function (wx) {
      ctx.save(); ctx.translate(wx, 11); ctx.rotate(c.wheelRot - c.a);
      ctx.fillStyle = '#1b1b1b'; ctx.beginPath(); ctx.arc(0, 0, P.R, 0, 7); ctx.fill();
      ctx.strokeStyle = '#cfd6e6'; ctx.lineWidth = 2;
      for (var s = 0; s < 3; s++) { ctx.beginPath(); ctx.moveTo(-5, 0); ctx.lineTo(5, 0); ctx.stroke(); ctx.rotate(Math.PI / 3); }
      ctx.restore();
    });
    if (showPoints) {                                  // press T: show the 3 points the physics really uses
      ctx.fillStyle = '#00ff9c'; ctx.strokeStyle = '#00ff9c'; ctx.lineWidth = 1.5;
      var pts = [[-24, 11], [24, 11], [0, -17]];
      ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]); ctx.lineTo(pts[1][0], pts[1][1]); ctx.lineTo(pts[2][0], pts[2][1]); ctx.closePath(); ctx.stroke();
      pts.forEach(function (p) { ctx.beginPath(); ctx.arc(p[0], p[1], 4, 0, 7); ctx.fill(); });
    }
    ctx.restore();
  }

  function hud() {
    if (state !== 'play') return;
    $('hDist').textContent = distM() + ' m';
    $('hScore').textContent = total();
    $('hCoins').textContent = stats.coins;
    $('hFuel').style.width = car.fuel + '%';
    $('hFuelLabel').parentNode.classList.toggle('low', car.fuel < 25);
    $('hBiome').textContent = BIOMES[Math.floor(distM() / BIOME_LEN) % 4].name;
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
  function key(e, down) {
    var k = e.key.toLowerCase(), used = true;
    if (k === 'arrowright' || k === 'd' || k === 'arrowup' || k === 'w') keys.gas = down;
    else if (k === 'arrowleft' || k === 'a' || k === 'arrowdown' || k === 's') keys.brake = down;
    else if (down && k === 'r' && state !== 'menu' && document.activeElement !== $('name')) startGame();
    else if (down && k === 'm') { muted = !muted; if (muted) engine(false); }
    else if (down && k === 't' && document.activeElement !== $('name')) showPoints = !showPoints;
    else if (down && k === 'enter' && state === 'menu') startGame();
    else used = false;
    if (used && document.activeElement !== $('name')) e.preventDefault();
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

  $('bPlay').onclick = startGame;
  $('bAgain').onclick = startGame;
  $('bHelp').onclick = function () { show('help'); };
  $('bBoard').onclick = function () { loadBoard(); show('board'); };
  $('bMenu').onclick = function () { state = 'menu'; $('mBest').textContent = bestLocal(); newDemo(); show('menu'); };
  Array.prototype.forEach.call(document.querySelectorAll('.back'), function (b) { b.onclick = function () { show('menu'); }; });
  $('name').addEventListener('input', function () { try { localStorage.setItem('sr_name', $('name').value); } catch (e) { } });

  /* ------------------------------------------------------------------ sizing */
  function fit() {
    var w = Math.floor(Math.min(window.innerWidth, window.innerHeight * 16 / 9, 1400)), dpr = Math.min(2, window.devicePixelRatio || 1);
    wrap.style.width = w + 'px'; wrap.style.height = Math.round(w * 9 / 16) + 'px';
    wrap.style.fontSize = (w / 960 * 16) + 'px';
    cv.width = Math.round(w * dpr); cv.height = Math.round(w * 9 / 16 * dpr);
    ctx.setTransform(cv.width / W, 0, 0, cv.height / H, 0, 0);
  }
  window.addEventListener('resize', fit);

  /* ------------------------------------------------------------------ boot */
  try { $('name').value = localStorage.getItem('sr_name') || ''; } catch (e) { }
  $('mBest').textContent = bestLocal();
  fit(); newDemo(); show('menu');
  requestAnimationFrame(frame);

  /* tiny hook so automated tests can drive the game */
  window.__sr = { start: startGame, state: function () { return { state: state, car: car, stats: stats, total: total() }; },
                  press: function (k, v) { keys[k] = v; }, P: P };
})();
