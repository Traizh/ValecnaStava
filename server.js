'use strict';
/**
 * Iron Crown Arena — server
 * Express (static files) + Socket.io (rooms, relay of movement, authoritative combat).
 *
 * Authority model:
 *  - Clients own their own movement (position/rotation are relayed at ~25Hz and sanity-checked).
 *  - The server owns everything that matters for fairness: cooldowns, hit validation, damage,
 *    health, projectiles, fire trails, round/score state and the upgrade (self-balancing) flow.
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');

const PORT = process.env.PORT || 3000;

const app = express();
const server = http.createServer(app);
// CORS is open so the client can also be hosted elsewhere (e.g. itch.io) and still connect here.
const io = new Server(server, { cors: { origin: '*' } });

// Works with the intended layout (public/index.html + public/client.js) and also with a flat repo
// where index.html and client.js sit next to server.js. In the flat case ONLY those two files are
// served, so server.js and package.json are never exposed.
const PUBLIC_DIR = path.join(__dirname, 'public');
if (fs.existsSync(path.join(PUBLIC_DIR, 'index.html'))) {
  app.use(express.static(PUBLIC_DIR));
} else {
  app.get('/client.js', (req, res) => res.sendFile(path.join(__dirname, 'client.js')));
  app.get(['/', '/index.html'], (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
}
app.get('/healthz', (req, res) => res.status(200).send('ok'));

/* ------------------------------------------------------------------ */
/* Constants                                                          */
/* ------------------------------------------------------------------ */
const TICK_RATE = 30;          // server broadcast / simulation rate (Hz)
const ARENA_R = 13;            // playable radius
const WIN_SCORE = 5;           // first to 5 round wins
const MAX_PLAYERS = 3;
const COUNTDOWN_MS = 3000;
const UPGRADE_MS = 15000;
const MATCH_OVER_MS = 8000;

const BASE = {
  hp: 100,
  speed: 6.2,
  damage: 20,
  reach: 2.4,
  arcHalf: 1.1,        // half-angle of the slash cone (radians)
  attackCd: 0.55,      // seconds
  dashCd: 1.8,         // seconds
  dashDist: 4.4,
  blinkDist: 7,
  knock: 11,
  projSpeed: 15,
  spawnR: 8,
};

const UPGRADES = [
  { id: 'goliath',    name: "Goliath's Blade",   icon: '🗡️', desc: '+50% sword size and reach.' },
  { id: 'zephyr',     name: 'Zephyr Boots',      icon: '👢', desc: '+30% movement speed and faster dash cooldown.' },
  { id: 'juggernaut', name: 'Juggernaut Plate',  icon: '🛡️', desc: '+50% max health. You grow larger.' },
  { id: 'vampiric',   name: 'Vampiric Edge',     icon: '🩸', desc: 'Heal 25% of the damage you deal.' },
  { id: 'berserker',  name: 'Berserker Rage',    icon: '💢', desc: 'Attack speed doubled and +25% damage.' },
  { id: 'thorns',     name: 'Thorns Armor',      icon: '🌵', desc: 'Reflect 30% of melee damage to the attacker.' },
  { id: 'shockwave',  name: 'Shockwave Slash',   icon: '🌊', desc: 'Sword swings fire a short-range energy projectile.' },
  { id: 'blink',      name: 'Blink Step',        icon: '🔥', desc: 'Dash teleports forward and leaves a damaging fire trail.' },
];
const UPGRADE_IDS = UPGRADES.map((u) => u.id);

/** Derive every gameplay number from the stack counts of a player's upgrades. */
function computeStats(up) {
  const n = (id) => up[id] || 0;
  const shock = n('shockwave');
  const blink = n('blink');
  return {
    swordScale: 1 + 0.5 * n('goliath'),
    reach: BASE.reach * (1 + 0.5 * n('goliath')),
    speed: BASE.speed * (1 + 0.3 * n('zephyr')),
    dashCd: BASE.dashCd * Math.pow(0.75, n('zephyr')),
    maxHp: Math.round(BASE.hp * (1 + 0.5 * n('juggernaut'))),
    size: 1 + 0.2 * n('juggernaut'),
    lifesteal: 0.25 * n('vampiric'),
    attackCd: BASE.attackCd / (1 + n('berserker')),
    damage: 1 + 0.25 * n('berserker'),
    thorns: Math.min(0.9, 0.3 * n('thorns')),
    shock,
    shockDmg: shock ? 10 * (1 + 0.5 * (shock - 1)) : 0,
    shockRange: shock ? 7 + 2 * (shock - 1) : 0,
    blink,
    fireDps: 10 * blink,
    dashDist: blink ? BASE.blinkDist : BASE.dashDist,
  };
}

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */
const rooms = new Map();
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const r2 = (v) => Math.round(v * 100) / 100;

function cleanName(raw) {
  let s = typeof raw === 'string' ? raw : '';
  s = s.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 14);
  return s || 'Knight';
}

function newCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I / O to avoid confusion
  for (let tries = 0; tries < 500; tries++) {
    let c = '';
    for (let i = 0; i < 4; i++) c += A[Math.floor(Math.random() * A.length)];
    if (!rooms.has(c)) return c;
  }
  return null;
}

function spawnFor(slot) {
  const a = slot * ((Math.PI * 2) / 3) + Math.PI;
  const x = Math.sin(a) * BASE.spawnR;
  const z = Math.cos(a) * BASE.spawnR;
  return { x: r2(x), z: r2(z), rot: r2(Math.atan2(-x, -z)) };
}

function createRoom() {
  const code = newCode();
  if (!code) return null;
  const room = {
    code,
    hostId: null,
    players: new Map(),
    inMatch: false,
    phase: 'lobby', // lobby | countdown | fight | upgrade | transition | over
    round: 0,
    projectiles: [],
    fires: [],
    nextId: 1,
    token: 0,
    timeouts: new Set(),
    pending: new Set(),
    autoTimer: null,
    lastTick: Date.now(),
  };
  rooms.set(code, room);
  return room;
}

function schedule(room, ms, fn) {
  const tok = room.token;
  const h = setTimeout(() => {
    room.timeouts.delete(h);
    if (room.token !== tok || !rooms.has(room.code)) return;
    fn();
  }, ms);
  room.timeouts.add(h);
}

function clearTimers(room) {
  room.timeouts.forEach(clearTimeout);
  room.timeouts.clear();
  room.token++;
}

function makePlayer(id, name, slot) {
  const sp = spawnFor(slot);
  const stats = computeStats({});
  return {
    id, name, slot,
    score: 0,
    up: {},
    stats,
    x: sp.x, z: sp.z, rot: sp.rot,
    hp: stats.maxHp,
    alive: true,
    burning: false,
    lastSlash: 0,
    lastDash: 0,
    ignoreUntil: 0,
    lastSnap: 0,
    rejects: 0,
    offers: null,
  };
}

function publicRoom(room) {
  const players = [...room.players.values()]
    .sort((a, b) => a.slot - b.slot)
    .map((p) => ({
      id: p.id, name: p.name, slot: p.slot, score: p.score,
      up: p.up, stats: p.stats, spawn: spawnFor(p.slot),
    }));
  return {
    code: room.code,
    hostId: room.hostId,
    inMatch: room.inMatch,
    phase: room.phase,
    round: room.round,
    pending: [...room.pending],
    players,
  };
}

function emitRoom(room) {
  io.to(room.code).emit('room', publicRoom(room));
}

function roomOf(socket) {
  const code = socket.data && socket.data.code;
  return code ? rooms.get(code) : null;
}

/* ------------------------------------------------------------------ */
/* Room membership                                                    */
/* ------------------------------------------------------------------ */
function joinRoomInternal(socket, room, name) {
  let slot = 0;
  const used = new Set([...room.players.values()].map((p) => p.slot));
  while (used.has(slot)) slot++;
  const p = makePlayer(socket.id, name, slot);
  room.players.set(socket.id, p);
  if (!room.hostId) room.hostId = socket.id;
  socket.join(room.code);
  socket.data.code = room.code;
  emitRoom(room);

  if (room.players.size === MAX_PLAYERS && !room.inMatch) {
    if (room.autoTimer) clearTimeout(room.autoTimer);
    room.autoTimer = setTimeout(() => {
      room.autoTimer = null;
      if (rooms.has(room.code) && !room.inMatch && room.players.size === MAX_PLAYERS) startMatch(room);
    }, 1500);
  }
}

function removePlayer(socket) {
  const room = roomOf(socket);
  if (!room) return;
  room.players.delete(socket.id);
  socket.leave(room.code);
  socket.data.code = null;

  if (room.players.size === 0) {
    clearTimers(room);
    if (room.autoTimer) clearTimeout(room.autoTimer);
    rooms.delete(room.code);
    return;
  }
  if (room.hostId === socket.id) room.hostId = room.players.keys().next().value;
  if (room.autoTimer && room.players.size < MAX_PLAYERS) {
    clearTimeout(room.autoTimer);
    room.autoTimer = null;
  }
  room.pending.delete(socket.id);

  if (room.inMatch) {
    if (room.players.size < 2) {
      backToLobby(room, 'An opponent left — match ended.');
      return;
    }
    emitRoom(room);
    if (room.phase === 'fight') checkRoundEnd(room);
    else if (room.phase === 'upgrade') onPicked(room);
    return;
  }
  emitRoom(room);
}

/* ------------------------------------------------------------------ */
/* Match flow                                                         */
/* ------------------------------------------------------------------ */
function startMatch(room) {
  if (room.inMatch || room.players.size < 2) return;
  clearTimers(room);
  room.inMatch = true;
  room.round = 0;
  for (const p of room.players.values()) {
    p.score = 0;
    p.up = {};
    p.stats = computeStats(p.up);
  }
  startRound(room);
}

function startRound(room) {
  clearTimers(room);
  room.round++;
  room.phase = 'countdown';
  room.projectiles = [];
  room.fires = [];
  room.pending.clear();
  const now = Date.now();
  for (const p of room.players.values()) {
    p.stats = computeStats(p.up);
    const sp = spawnFor(p.slot);
    p.x = sp.x; p.z = sp.z; p.rot = sp.rot;
    p.hp = p.stats.maxHp;
    p.alive = true;
    p.burning = false;
    p.offers = null;
    p.lastSlash = 0;
    p.lastDash = 0;
    p.ignoreUntil = now + 300;
  }
  emitRoom(room);
  io.to(room.code).emit('roundStart', { round: room.round, countdown: COUNTDOWN_MS / 1000 });
  schedule(room, COUNTDOWN_MS, () => {
    room.phase = 'fight';
    room.lastTick = Date.now();
    io.to(room.code).emit('fight');
  });
}

function checkRoundEnd(room) {
  if (room.phase !== 'fight') return;
  const alive = [...room.players.values()].filter((p) => p.alive);
  if (alive.length > 1) return;
  endRound(room, alive[0] || null);
}

function pickOffers() {
  const pool = UPGRADE_IDS.slice();
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, 3);
}

function endRound(room, winner) {
  room.phase = 'upgrade';
  room.projectiles = [];
  room.fires = [];
  for (const p of room.players.values()) p.burning = false;
  if (winner) winner.score++;

  const scores = {};
  for (const p of room.players.values()) scores[p.id] = p.score;

  if (winner && winner.score >= WIN_SCORE) {
    matchOver(room, winner, scores);
    return;
  }

  // Self-balancing: only the LOSERS get to choose an upgrade. The winner gets nothing.
  const losers = [...room.players.values()].filter((p) => p !== winner);
  room.pending = new Set(losers.map((p) => p.id));
  for (const l of losers) l.offers = pickOffers();

  io.to(room.code).emit('roundOver', {
    round: room.round,
    winnerId: winner ? winner.id : null,
    winnerName: winner ? winner.name : null,
    scores,
    losers: losers.map((l) => l.id),
    timeout: UPGRADE_MS / 1000,
  });
  for (const l of losers) io.to(l.id).emit('offers', { offers: l.offers, timeout: UPGRADE_MS / 1000 });
  emitRoom(room);

  schedule(room, UPGRADE_MS + 250, () => {
    // Timer ran out: auto-pick a random offered card for anyone who hasn't chosen.
    for (const id of [...room.pending]) {
      const p = room.players.get(id);
      if (p && p.offers) applyPick(room, p, p.offers[Math.floor(Math.random() * p.offers.length)]);
      else room.pending.delete(id);
    }
    onPicked(room);
  });
}

function applyPick(room, p, upgradeId) {
  p.up[upgradeId] = (p.up[upgradeId] || 0) + 1;
  p.stats = computeStats(p.up);
  p.offers = null;
  room.pending.delete(p.id);
  io.to(p.id).emit('picked', { id: upgradeId });
  emitRoom(room);
}

function onPicked(room) {
  if (room.phase !== 'upgrade' || room.pending.size > 0) return;
  room.phase = 'transition';
  clearTimers(room);
  schedule(room, 1800, () => startRound(room));
}

function matchOver(room, winner, scores) {
  room.phase = 'over';
  clearTimers(room);
  io.to(room.code).emit('matchOver', { winnerId: winner.id, winnerName: winner.name, scores });
  emitRoom(room);
  schedule(room, MATCH_OVER_MS, () => backToLobby(room, null));
}

function backToLobby(room, message) {
  clearTimers(room);
  room.inMatch = false;
  room.phase = 'lobby';
  room.round = 0;
  room.projectiles = [];
  room.fires = [];
  room.pending.clear();
  for (const p of room.players.values()) {
    p.score = 0;
    p.up = {};
    p.stats = computeStats(p.up);
    p.hp = p.stats.maxHp;
    p.alive = true;
    p.burning = false;
    p.offers = null;
    const sp = spawnFor(p.slot);
    p.x = sp.x; p.z = sp.z; p.rot = sp.rot;
  }
  if (message) io.to(room.code).emit('toast', message);
  emitRoom(room);
}

/* ------------------------------------------------------------------ */
/* Combat                                                             */
/* ------------------------------------------------------------------ */
function applyDamage(room, atk, tgt, dmg, dx, dz, kind) {
  if (!tgt.alive) return;
  tgt.hp = Math.max(0, tgt.hp - dmg);

  let heal = 0;
  if (atk && atk.alive && atk.stats.lifesteal > 0 && kind !== 'thorns') {
    heal = dmg * atk.stats.lifesteal;
    atk.hp = Math.min(atk.stats.maxHp, atk.hp + heal);
  }

  const kb = (kind === 'proj' ? 6 : BASE.knock) / tgt.stats.size; // big knights resist knockback
  io.to(room.code).emit('hit', {
    a: atk ? atk.id : null, t: tgt.id,
    d: Math.round(dmg), heal: Math.round(heal),
    x: r2(tgt.x), z: r2(tgt.z),
    kx: r2(dx * kb), kz: r2(dz * kb),
    k: kind,
  });

  if (tgt.hp <= 0) {
    tgt.alive = false;
    io.to(room.code).emit('kill', { t: tgt.id, a: atk ? atk.id : null, x: r2(tgt.x), z: r2(tgt.z) });
  }

  // Thorns: reflect part of MELEE damage back to the attacker.
  if (kind === 'melee' && atk && atk.id !== tgt.id && atk.alive && tgt.stats.thorns > 0) {
    const refl = dmg * tgt.stats.thorns;
    atk.hp = Math.max(0, atk.hp - refl);
    io.to(room.code).emit('hit', {
      a: tgt.id, t: atk.id, d: Math.round(refl), heal: 0,
      x: r2(atk.x), z: r2(atk.z), kx: 0, kz: 0, k: 'thorns',
    });
    if (atk.hp <= 0) {
      atk.alive = false;
      io.to(room.code).emit('kill', { t: atk.id, a: tgt.id, x: r2(atk.x), z: r2(atk.z) });
    }
  }
}

function doSlash(room, p, rot) {
  const now = Date.now();
  if (room.phase !== 'fight' || !p.alive) return;
  const s = p.stats;
  if (now - p.lastSlash < s.attackCd * 1000 * 0.8) return; // cooldown validation (with latency slack)
  p.lastSlash = now;
  p.rot = rot;

  io.to(room.code).emit('slashFx', { id: p.id, rot: r2(rot), reach: r2(s.reach), scale: r2(s.swordScale), cd: r2(s.attackCd) });

  const fx = Math.sin(rot), fz = Math.cos(rot);
  for (const t of room.players.values()) {
    if (t === p || !t.alive) continue;
    const dx = t.x - p.x, dz = t.z - p.z;
    const dist = Math.hypot(dx, dz);
    const tr = 0.55 * t.stats.size;
    if (dist > s.reach + tr + 0.3) continue;
    let ux = fx, uz = fz;
    if (dist > 0.001) {
      ux = dx / dist; uz = dz / dist;
      const ang = Math.acos(clamp(ux * fx + uz * fz, -1, 1));
      if (ang > BASE.arcHalf + Math.atan2(tr, dist)) continue;
    }
    applyDamage(room, p, t, BASE.damage * s.damage, ux, uz, 'melee');
  }

  if (s.shock > 0 && p.alive) {
    room.projectiles.push({
      id: room.nextId++, owner: p.id,
      x: p.x + fx * 1.0, z: p.z + fz * 1.0,
      vx: fx * BASE.projSpeed, vz: fz * BASE.projSpeed,
      life: s.shockRange / BASE.projSpeed,
      dmg: s.shockDmg,
    });
  }
  checkRoundEnd(room);
}

function doDash(room, p, rot) {
  const now = Date.now();
  if (room.phase !== 'fight' || !p.alive) return;
  const s = p.stats;
  if (now - p.lastDash < s.dashCd * 1000 * 0.8) return;
  p.lastDash = now;

  if (s.blink > 0) {
    const fx = Math.sin(rot), fz = Math.cos(rot);
    const sx = p.x, sz = p.z;
    let ex = sx + fx * s.dashDist, ez = sz + fz * s.dashDist;
    const m = Math.hypot(ex, ez), maxR = ARENA_R - 0.6;
    if (m > maxR) { ex *= maxR / m; ez *= maxR / m; }
    p.x = ex; p.z = ez; p.rot = rot;
    p.ignoreUntil = now + 160; // ignore stale client inputs sent from the old position
    const len = Math.hypot(ex - sx, ez - sz);
    const steps = Math.max(2, Math.ceil(len / 0.9));
    for (let i = 0; i <= steps; i++) {
      const k = i / steps;
      room.fires.push({
        id: room.nextId++, owner: p.id,
        x: sx + (ex - sx) * k, z: sz + (ez - sz) * k,
        r: 1.0, dps: s.fireDps, expire: now + 3200,
      });
    }
    io.to(room.code).emit('blink', { id: p.id, sx: r2(sx), sz: r2(sz), ex: r2(ex), ez: r2(ez) });
  } else {
    p.rot = rot;
    io.to(room.code).emit('dashFx', { id: p.id, rot: r2(rot), x: r2(p.x), z: r2(p.z) });
  }
}

function stepProjectiles(room, dt) {
  for (let i = room.projectiles.length - 1; i >= 0; i--) {
    const pr = room.projectiles[i];
    pr.x += pr.vx * dt;
    pr.z += pr.vz * dt;
    pr.life -= dt;
    let remove = pr.life <= 0 || Math.hypot(pr.x, pr.z) > ARENA_R + 1;
    if (!remove) {
      const spd = Math.hypot(pr.vx, pr.vz) || 1;
      for (const t of room.players.values()) {
        if (!t.alive || t.id === pr.owner) continue;
        if (Math.hypot(t.x - pr.x, t.z - pr.z) < 0.75 + 0.5 * t.stats.size) {
          applyDamage(room, room.players.get(pr.owner) || null, t, pr.dmg, pr.vx / spd, pr.vz / spd, 'proj');
          remove = true;
          break;
        }
      }
    }
    if (remove) room.projectiles.splice(i, 1);
  }
}

function stepFires(room, now, dt) {
  room.fires = room.fires.filter((f) => f.expire > now);
  for (const p of room.players.values()) {
    p.burning = false;
    if (!p.alive) continue;
    let best = 0, owner = null;
    for (const f of room.fires) {
      if (f.owner === p.id) continue;
      if (f.dps > best && Math.hypot(p.x - f.x, p.z - f.z) < f.r + 0.45 * p.stats.size) {
        best = f.dps; owner = f.owner;
      }
    }
    if (best > 0) {
      p.burning = true;
      const dmg = best * dt;
      p.hp = Math.max(0, p.hp - dmg);
      const o = room.players.get(owner);
      if (o && o.alive && o.stats.lifesteal > 0) o.hp = Math.min(o.stats.maxHp, o.hp + dmg * o.stats.lifesteal);
      if (p.hp <= 0) {
        p.alive = false;
        io.to(room.code).emit('kill', { t: p.id, a: owner, x: r2(p.x), z: r2(p.z) });
      }
    }
  }
}

/* ------------------------------------------------------------------ */
/* Game loop                                                          */
/* ------------------------------------------------------------------ */
setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    if (!room.inMatch) continue;
    const dt = Math.min(0.1, (now - room.lastTick) / 1000);
    room.lastTick = now;

    if (room.phase === 'fight') {
      stepProjectiles(room, dt);
      stepFires(room, now, dt);
      checkRoundEnd(room);
    }

    io.to(room.code).emit('state', {
      ps: [...room.players.values()].map((p) => ({
        i: p.id, x: r2(p.x), z: r2(p.z), r: r2(p.rot),
        h: Math.ceil(p.hp), a: p.alive ? 1 : 0, b: p.burning ? 1 : 0,
      })),
      pr: room.projectiles.map((p) => ({ i: p.id, x: r2(p.x), z: r2(p.z), r: r2(Math.atan2(p.vx, p.vz)) })),
      fr: room.fires.map((f) => ({ i: f.id, x: r2(f.x), z: r2(f.z), l: r2((f.expire - now) / 1000) })),
    });
  }
}, 1000 / TICK_RATE);

/* ------------------------------------------------------------------ */
/* Sockets                                                            */
/* ------------------------------------------------------------------ */
io.on('connection', (socket) => {
  socket.data.code = null;
  socket.emit('defs', {
    upgrades: UPGRADES,
    ARENA_R, WIN_SCORE,
    ARC_HALF: BASE.arcHalf,
    DASH_DIST: BASE.dashDist,
    BASE_STATS: computeStats({}),
  });

  socket.on('createRoom', (data, cb) => {
    const reply = typeof cb === 'function' ? cb : () => {};
    removePlayer(socket);
    const room = createRoom();
    if (!room) return reply({ ok: false, error: 'Could not create a room. Try again.' });
    joinRoomInternal(socket, room, cleanName(data && data.name));
    reply({ ok: true, code: room.code, id: socket.id });
  });

  socket.on('joinRoom', (data, cb) => {
    const reply = typeof cb === 'function' ? cb : () => {};
    const code = String((data && data.code) || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
    const room = rooms.get(code);
    if (!room) return reply({ ok: false, error: `Room "${code || '????'}" was not found.` });
    if (room.inMatch) return reply({ ok: false, error: 'That match is already in progress.' });
    if (room.players.size >= MAX_PLAYERS) return reply({ ok: false, error: 'That room is full.' });
    if (room.players.has(socket.id)) return reply({ ok: true, code: room.code, id: socket.id });
    removePlayer(socket);
    joinRoomInternal(socket, room, cleanName(data && data.name));
    reply({ ok: true, code: room.code, id: socket.id });
  });

  socket.on('startMatch', () => {
    const room = roomOf(socket);
    if (!room || room.inMatch || room.hostId !== socket.id) return;
    if (room.players.size < 2) return;
    if (room.autoTimer) { clearTimeout(room.autoTimer); room.autoTimer = null; }
    startMatch(room);
  });

  socket.on('leaveRoom', () => removePlayer(socket));

  // Relay of client-owned movement, with light sanity checks.
  socket.on('input', (d) => {
    const room = roomOf(socket);
    if (!room || room.phase !== 'fight' || !d) return;
    const p = room.players.get(socket.id);
    if (!p || !p.alive) return;
    const now = Date.now();
    if (now < p.ignoreUntil) return;
    if (!isNum(d.x) || !isNum(d.z) || !isNum(d.r)) return;

    let x = d.x, z = d.z;
    if (Math.hypot(x - p.x, z - p.z) > 7) {
      // Looks like a teleport: reject and pull the client back (rate-limited).
      if (++p.rejects > 5 && now - p.lastSnap > 250) {
        p.lastSnap = now;
        p.rejects = 0;
        socket.emit('snap', { x: r2(p.x), z: r2(p.z) });
      }
      return;
    }
    p.rejects = 0;
    const m = Math.hypot(x, z), maxR = ARENA_R - 0.5;
    if (m > maxR) { x *= maxR / m; z *= maxR / m; }
    p.x = x; p.z = z; p.rot = d.r;
  });

  socket.on('slash', (d) => {
    const room = roomOf(socket);
    if (!room || !d || !isNum(d.r)) return;
    const p = room.players.get(socket.id);
    if (p) doSlash(room, p, d.r);
  });

  socket.on('dash', (d) => {
    const room = roomOf(socket);
    if (!room || !d || !isNum(d.r)) return;
    const p = room.players.get(socket.id);
    if (p) doDash(room, p, d.r);
  });

  socket.on('pick', (id, cb) => {
    const reply = typeof cb === 'function' ? cb : () => {};
    const room = roomOf(socket);
    if (!room || room.phase !== 'upgrade') return reply({ ok: false });
    const p = room.players.get(socket.id);
    if (!p || !room.pending.has(p.id) || !p.offers || !p.offers.includes(id)) return reply({ ok: false });
    applyPick(room, p, id);
    reply({ ok: true });
    onPicked(room);
  });

  socket.on('disconnect', () => removePlayer(socket));
});

server.listen(PORT, () => {
  console.log(`Iron Crown Arena listening on port ${PORT}`);
  console.log(`Public URL: ${process.env.RENDER_EXTERNAL_URL || 'https://valecnastava.onrender.com'}`);
});
