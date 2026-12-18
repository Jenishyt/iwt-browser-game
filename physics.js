/* physics.js - terrain + three-point car. Pure functions, no DOM, so it can be unit-tested in Node. */
(function (root) {
  'use strict';

  var BASE = 420;        // ground level at the start (px)
  var K = 1.7;           // vertical scale of the hills
  var START = 120;       // car start x
  var PX_PER_M = 20;     // 20 px = 1 metre
  var R = 9;             // wheel radius

  /* The famous two-line hill formula:
       h = sin(x/72) + sin(x/31);  h *= 9 * atan(x/2700)
     atan() makes the start flat and the hills taller and steeper the further you go. */
  function hill(x) {
    var h = Math.sin(x / 72) + Math.sin(x / 31);
    return h * 9 * Math.atan(x / 2700);
  }

  function ground(x) {
    if (x < 0) return ground(0) - (-x) * 3;     // wall behind the start line
    return BASE - hill(x) * K;
  }

  function slope(x) {                            // dy/dx (screen coordinates, y points down)
    return (ground(x + 1) - ground(x - 1)) / 2;
  }

  /* The car is just THREE points: rear wheel, front wheel, roof. Offsets are in the car's own frame. */
  var PTS = [[-24, 11], [24, 11], [0, -17]];

  function newCar(x) {
    return { x: x, y: ground(x) - 30, a: 0, vx: 0, vy: 0, w: 0, fuel: 100,
             grounded: 0, gw: [false, false], crashed: false, wheelRot: 0 };
  }

  function points(c) {
    var s = Math.sin(c.a), co = Math.cos(c.a), out = [];
    for (var i = 0; i < 3; i++) {
      var p = PTS[i];
      out.push({ x: c.x + p[0] * co - p[1] * s, y: c.y + p[0] * s + p[1] * co });
    }
    return out;
  }

  var G = 900, INERTIA = 1100, KS = 650, CD = 20, MU = 1.25, DRIVE = 520, DRAG = 1.2, VMAX = 430, WHEELIE = 0.4;

  /* advance the car by dt seconds. inp = {gas:bool, brake:bool}. returns nothing, mutates c. */
  function step(c, inp, dt) {
    if (c.crashed) return;
    var p = points(c);
    var ax = -c.vx * DRAG * 0.25, ay = G, aw = -c.w * 0.8, touching = 0;
    c.gw = [false, false];                       // which wheel touches the ground: [rear, front]

    for (var i = 0; i < 2; i++) {
      var gy = ground(p[i].x), d = p[i].y + R - gy;
      if (d <= 0) continue;
      touching++; c.gw[i] = true;
      var s = slope(p[i].x), len = Math.sqrt(1 + s * s);
      var nx = s / len, ny = -1 / len, tx = 1 / len, ty = s / len;
      var rx = p[i].x - c.x, ry = p[i].y - c.y;
      var vx = c.vx - c.w * ry, vy = c.vy + c.w * rx;
      var vn = vx * nx + vy * ny, vt = vx * tx + vy * ty;
      var F = Math.max(0, KS * (d / len) - CD * vn);
      var fx = F * nx, fy = F * ny;

      var Ft = 0;
      if (inp.gas && c.fuel > 0) Ft = DRIVE * Math.max(0, 1 - vt / VMAX);   // engine fades near top speed
      else if (inp.brake) Ft = vt > 25 ? -DRIVE * 0.9 : -DRIVE * 0.45;
      else Ft = -vt * 0.35;
      var lim = MU * F;
      if (Ft > lim) Ft = lim; else if (Ft < -lim) Ft = -lim;
      var dx = Ft * tx, dy = Ft * ty;            // drive force along the ground

      ax += fx + dx; ay += fy + dy;
      aw += rx * (fy + dy) - ry * (fx + dx * WHEELIE);   // WHEELIE < 1 softens the nose-up torque
      c.wheelRot += vt / R * dt;
    }

    if (touching === 0) {                        // air control: gas = nose up, brake = nose down
      if (inp.gas) aw -= 9000;
      if (inp.brake) aw += 9000;
    }
    c.grounded = touching;

    c.vx += ax * dt; c.vy += ay * dt; c.w += aw / INERTIA * dt;
    c.x += c.vx * dt; c.y += c.vy * dt; c.a += c.w * dt;

    var q = points(c)[2];                        // roof touches the ground = crash
    if (q.y > ground(q.x) - 3) c.crashed = true;
  }

  var api = { hill: hill, ground: ground, slope: slope, newCar: newCar, points: points, step: step,
              BASE: BASE, K: K, START: START, PX_PER_M: PX_PER_M, R: R };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Physics = api;
})(typeof window !== 'undefined' ? window : this);
