'use strict';
/**
 * Iron Crown Arena — server
 * Express (static files) + Socket.io (rooms, relay of movement, authoritative combat).
 *
 * Authority model:
 *  - Clients own their own movement (position/rotation are relayed at ~25Hz and sanity-checked).
 *  - The server owns everything that matters for fairness: cooldowns, hit validation, damage,
 *    health, projectiles, fire trails, round/score state and the upgrade (self-balancing) flow.
 *  - Every round a random arena layout is chosen (bridge / lava_pit / pillar_maze / winter_wasteland / abandoned_factory). The server
 *    owns spawn points, ring-out / lava deaths, pillar collisions and projectile blocking.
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
const WIN_SCORE = 5;
// --- King of the Hill (host-selectable mode) ---------------------------------------------------
const KOTH_ROUND_MS = 75000;     // one hill round lasts this long ...
const KOTH_TARGET = 45;          // ... or ends early when a knight banks this many crown-seconds
const KOTH_WIN_ROUNDS = 3;       // first to 3 round wins takes the match
const KOTH_ZONE_R = 2.4;         // radius of the crown circle
const KOTH_RESPAWN_MS = 3000;    // fallen knights rise again after this long
const winScoreOf = (room) => (room.mode === 'koth' ? KOTH_WIN_ROUNDS : WIN_SCORE);           // first to 5 round wins
const MAX_PLAYERS = 3;
const COUNTDOWN_MS = 3000;
const UPGRADE_MS = 15000;
const MATCH_OVER_MS = 60000;   // MVP screen waits for everyone to click "Return to Lobby" (or this timeout)
const REPLAY_MS = 3300;        // kill-cam replay after the slow-mo finisher (the clients play it back from their own recording)
const FREE_REROLLS = 1;         // free reroll(s) granted with every upgrade pick
const REROLL_BANK_MAX = 5;      // round wins bank extra rerolls, up to this many
const rerollInfo = (p) => ({ free: p.freeRerolls, bank: p.rerollBank });
const FINISHER_MS = 600;       // slow-mo finisher length before the upgrade screen appears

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
  leapDist: 8.5,       // Heroic Leap: horizontal distance of the jump
  leapDur: 0.7,        // Heroic Leap: airtime in seconds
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
  { id: 'anchor',     name: 'Heavy Anchor',      icon: '⚓', desc: 'Take 60% less knockback (×0.4 per stack). Wreathed in dark iron.' },
  { id: 'gust',       name: 'Gust Slash',        icon: '🌪️', desc: 'Your hits knock foes back twice as far, but sword damage is -15%.' },
  { id: 'ironstance', name: 'Iron Stance',       icon: '🗿', desc: 'Take 30% less knockback and 10% less damage.' },
  { id: 'fleet',      name: 'Fleet Footwork',    icon: '💨', desc: '+15% movement speed, with sharper turning and acceleration.' },
  { id: 'frostbite',  name: 'Frostbite Edge',    icon: '🧊', desc: 'Your hits chill foes: 30% slower for 1.6s (stacks stronger and longer).' },
  { id: 'secondwind', name: 'Second Wind',       icon: '🕊️', desc: 'Once per round, a killing blow leaves you alive with 20% health. +1 charge per stack.' },
  { id: 'executioner', name: "Executioner's Axe", icon: '🪓', desc: '+35% damage against foes below 40% health (per stack).' },
  { id: 'leap',       name: 'Heroic Leap',       icon: '🦅', desc: 'Dash becomes an airborne leap: soar over lava, bridge gaps and pillars. Stacks leap farther.' },
  { id: 'javelin',    name: "Hunter's Javelin",  icon: '🔱', desc: 'Every 3rd swing hurls a long-range javelin that pierces through foes.' },
  { id: 'twinstride', name: 'Twin Stride',       icon: '🌀', desc: '+1 stored dash charge. Works with Blink Step and Heroic Leap.' },
  { id: 'aegis',      name: "Guardian's Aegis",  icon: '💠', desc: 'A ward blocks one sword or projectile hit, then recharges in 7s.' },
  { id: 'warhorn',    name: 'War Horn',          icon: '📯', desc: 'Every dash, blink or leap blasts nearby foes away for light damage.' },
  { id: 'grapple',    name: 'Grappling Hook',    icon: '🪝', desc: 'Press E: hurl a hook that yanks the foe in your aim straight to you. Lethal over lava and chasms. 6s cooldown.' },
  { id: 'keenedge',   name: 'Keen Edge',         icon: '🎯', desc: '25% chance for a critical hit that deals double damage (+15% chance per stack). The blade glints gold.' },
  { id: 'frenzy',     name: 'Blood Frenzy',      icon: '😤', desc: 'Every hit you land stacks +8% damage (up to 5 stacks, lasts 4s). A red aura grows with your rage.' },
  { id: 'trollblood', name: 'Troll Blood',       icon: '🌿', desc: 'After 2.5s without being hit you regenerate 6 health per second. Wreathed in green.' },
  // --- ACTIVE abilities: one equipped at a time, fired with Q (picking another one equips it instead) ---
  { id: 'shieldbash', active: true, name: 'Shield Bash',  icon: '🛡️', desc: 'Press Q: lunge forward and slam your shield into foes in front of you: damage, huge knockback and a short stun.' },
  { id: 'warcry',     active: true, name: 'War Cry',      icon: '📣', desc: 'Press Q: roar. Foes nearby are slowed, and for a few seconds you deal more and take less damage.' },
  { id: 'groundslam', active: true, name: 'Ground Slam',  icon: '🔨', desc: 'Press Q: smash the ground. Everything around you takes damage, is thrown back and slowed.' },
  // --- legendaries: never drafted by losers; the reward for winning several rounds in a row ---
  { id: 'dragonblade', legendary: true, name: 'Dragonfire Blade', icon: '🐉', desc: 'Sword hits set foes ablaze: 12 extra damage over 3s.' },
  { id: 'stormcrown',  legendary: true, name: 'Storm Crown',      icon: '👑', desc: 'Every 4s lightning strikes the nearest foe in range for 7 damage.' },
  { id: 'phoenix',     legendary: true, name: 'Phoenix Wings',    icon: '🪽', desc: 'Once per round below 30% health: a fire burst throws foes back and heals you 15%.' },
];
const UPGRADE_IDS = UPGRADES.filter((u) => !u.legendary).map((u) => u.id);
const ACTIVE_IDS = UPGRADES.filter((u) => u.active).map((u) => u.id);
const LEGENDARY_IDS = UPGRADES.filter((u) => u.legendary).map((u) => u.id);
const MAX_TIER = 3;               // every normal upgrade has three tiers (I, II, III)
const STREAK_FOR_LEGENDARY = 3;
const BONUS_CARD_CHANCE = 0.3;   // chance that a loser is shown 4 cards instead of 3 (still picks only one)

/** Derive every gameplay number from the stack counts of a player's upgrades. */
/* Round mutators: from round 2 on, roughly every third round bends the rules for everybody. */
const MUTATOR_CHANCE = 0.35;
const MUTATORS = [
  { id: 'glass', icon: '💎', name: 'Glass Cannon', desc: 'Everyone hits twice as hard — and has half the health.',
    apply(s) { s.damage *= 2; s.shockDmg *= 2; s.javelinDmg *= 2; s.hornDmg *= 2; s.maxHp = Math.round(s.maxHp * 0.5); } },
  { id: 'rubber', icon: '🏀', name: 'Rubber Knights', desc: 'Knockback is more than doubled. Mind the edge!',
    apply(s) { s.kbIn *= 2.4; } },
  { id: 'giants', icon: '🗿', name: "Giants' Day", desc: 'Everyone is huge: longer reach and heavier blows, but slower.',
    apply(s) { s.size *= 1.35; s.reach *= 1.3; s.swordScale *= 1.3; s.speed *= 0.88; s.damage *= 1.2; } },
  { id: 'rush', icon: '⚡', name: 'Rush Hour', desc: 'Everyone moves, swings and dashes much faster.',
    apply(s) { s.speed *= 1.3; s.attackCd *= 0.7; s.dashCd *= 0.7; } },
  { id: 'blood', icon: '🩸', name: 'Bloodbath', desc: 'Every hit heals you for 35% of the damage dealt.',
    apply(s) { s.lifesteal += 0.35; } },
  { id: 'ironclad', icon: '🛡️', name: 'Ironclad', desc: 'Heavy plate: almost no knockback, less damage taken — but slow.',
    apply(s) { s.kbIn *= 0.25; s.dmgTaken *= 0.75; s.speed *= 0.85; } },
];

function computeStats(up, active) {
  const n = (id) => Math.min(MAX_TIER, up[id] || 0);
  // Only ONE active ability is equipped: the one last picked (or the first owned if none is recorded).
  const act = active && (up[active] || 0) > 0 ? active : (ACTIVE_IDS.find((id) => (up[id] || 0) > 0) || null);
  const ab = act ? n(act) : 0;
  const shock = n('shockwave');
  const blink = n('blink');
  const leap = n('leap');
  const stance = n('ironstance');
  const fleet = n('fleet');
  const javelin = n('javelin');
  const aegis = n('aegis');
  const horn = n('warhorn');
  const keen = n('keenedge');
  const grapple = n('grapple');
  const frenzy = n('frenzy');
  const troll = n('trollblood');
  const st = {
    swordScale: 1 + 0.5 * n('goliath'),
    reach: BASE.reach * (1 + 0.5 * n('goliath')),
    speed: BASE.speed * (1 + 0.3 * n('zephyr') + 0.15 * fleet),
    dashCd: BASE.dashCd * Math.pow(0.75, n('zephyr')) * (leap ? 1.4 : 1),
    maxHp: Math.round(BASE.hp * (1 + 0.5 * n('juggernaut'))),
    size: 1 + 0.2 * n('juggernaut'),
    lifesteal: 0.25 * n('vampiric'),
    attackCd: BASE.attackCd / (1 + n('berserker')),
    damage: (1 + 0.25 * n('berserker')) * Math.pow(0.85, n('gust')),   // Gust Slash: -15% sword damage per stack
    thorns: Math.min(0.9, 0.3 * n('thorns')),
    shock,
    shockDmg: shock ? 10 * (1 + 0.5 * (shock - 1)) : 0,
    shockRange: shock ? 7 + 2 * (shock - 1) : 0,
    blink,
    fireDps: 10 * blink,
    dashDist: blink ? BASE.blinkDist : BASE.dashDist,
    // --- map-synergy upgrades ---
    anchor: n('anchor'),
    kbIn: Math.pow(0.4, n('anchor')) * Math.pow(0.7, stance),   // Heavy Anchor + Iron Stance: never reaches 0
    gust: n('gust'),
    kbOut: 1 + n('gust'),                        // Gust Slash: +100% knockback per stack
    leap,                                        // Heroic Leap replaces the dash (takes priority over Blink Step)
    leapDist: BASE.leapDist + Math.max(0, leap - 1),
    leapDur: BASE.leapDur,
    // --- universal upgrades ---
    ironStance: stance,
    dmgTaken: Math.pow(0.9, stance),                 // incoming damage multiplier
    fleet,
    turnMul: 1 + 0.6 * fleet,                        // turning / ice acceleration (movement is client-owned)
    javelin,
    javelinDmg: javelin ? 18 * (1 + 0.5 * (javelin - 1)) : 0,
    dashCharges: 1 + n('twinstride'),
    aegis,
    aegisCd: aegis ? 7 * Math.pow(0.75, aegis - 1) : 0,
    horn,
    hornR: horn ? 3.6 * (1 + 0.25 * (horn - 1)) : 0,
    hornKb: horn ? 13 * (1 + 0.25 * (horn - 1)) : 0,
    hornDmg: horn ? 6 : 0,
    // --- Grappling Hook ---
    grapple,
    hookRange: grapple ? 11 + 2 * (grapple - 1) : 0,
    hookCd: grapple ? 6 * Math.pow(0.8, grapple - 1) : 0,
    hookDmg: grapple ? 6 : 0,
    // --- battle perks: strong in any arena ---
    keen,
    critChance: keen ? Math.min(0.75, 0.25 + 0.15 * (keen - 1)) : 0,
    critMul: 2,
    frenzy,
    frenzyPer: frenzy ? 0.08 * (1 + 0.5 * (frenzy - 1)) : 0,   // damage bonus per rage stack
    frenzyMax: frenzy ? 5 : 0,
    troll,
    trollHps: 6 * troll,                                       // regeneration per second
    trollDelay: Math.max(1200, 2500 - 300 * (troll - 1)),      // ms without being hit before it kicks in
    // --- active ability (Q) ---
    abId: act, abTier: ab,
    abCd: act === 'shieldbash' ? 9 * Math.pow(0.9, ab - 1) : act === 'warcry' ? 14 - (ab - 1) : act === 'groundslam' ? 12 - (ab - 1) : 0,
    bashDmg: act === 'shieldbash' ? 10 + 4 * (ab - 1) : 0,
    bashKb: act === 'shieldbash' ? 16 + 3 * (ab - 1) : 0,
    bashStun: act === 'shieldbash' ? 0.45 + 0.15 * (ab - 1) : 0,
    bashReach: 3.4,
    cryDur: act === 'warcry' ? 4 + (ab - 1) : 0,
    cryDmg: act === 'warcry' ? 0.25 + 0.1 * (ab - 1) : 0,
    cryDef: 0.8,                                        // incoming damage multiplier while roaring
    crySlowR: act === 'warcry' ? 5.5 + 0.75 * (ab - 1) : 0,
    crySlow: 0.35, crySlowDur: 2,
    slamR: act === 'groundslam' ? 3.4 + 0.5 * (ab - 1) : 0,
    slamDmg: act === 'groundslam' ? 12 + 4 * (ab - 1) : 0,
    slamKb: act === 'groundslam' ? 15 : 0,
    slamSlow: 0.4, slamSlowDur: 1.5,
    slamFire: 0,
    // --- legendaries (never stack) ---
    dragonblade: n('dragonblade') ? 1 : 0,
    stormcrown: n('stormcrown') ? 1 : 0,
    phoenix: n('phoenix') ? 1 : 0,
    // --- utility upgrades ---
    frost: n('frostbite'),
    frostSlow: n('frostbite') ? Math.min(0.6, 0.3 + 0.1 * (n('frostbite') - 1)) : 0,
    frostDur: n('frostbite') ? 1.6 + 0.4 * (n('frostbite') - 1) : 0,
    secondWind: n('secondwind'),                     // death-saves per round
    exec: n('executioner'),
    execMul: 1 + 0.35 * n('executioner'),
    // --- values that evolutions can modify ---
    phoenixHeal: 0.15, phoenixDmg: 8, phoenixR: 4,
    boltEvery: 4000,
    evos: [],
  };
  applyEvolutions(st, up);
  return st;
}

/* ------------------------------------------------------------------ */
/* Synergies / evolutions: owning BOTH upgrades of a pair unlocks a stronger combined effect.   */
/* Four of them are wired to the legendary relics.                                              */
/* ------------------------------------------------------------------ */
const EVOLUTIONS = [
  { id: 'dragondash',    name: 'Dragon Dash',      icon: '🔥', a: 'blink',      b: 'dragonblade', desc: 'Blink trails burn 2.5× hotter and ignite every foe who touches them.' },
  { id: 'dragonbreath',  name: 'Dragonbreath',     icon: '🐲', a: 'shockwave',  b: 'dragonblade', desc: 'Shockwave slashes set foes ablaze, just like your sword.' },
  { id: 'stormward',     name: 'Stormward',        icon: '⛈️', a: 'aegis',      b: 'stormcrown',  desc: 'When your ward blocks a hit, lightning strikes the attacker for 9 damage.' },
  { id: 'rebirth',       name: 'Ashes Reborn',     icon: '🌅', a: 'secondwind', b: 'phoenix',     desc: 'Phoenix Wings heal 30% (not 15%) and their fire burst hits harder and wider.' },
  { id: 'tempest',       name: 'Tempest Stride',   icon: '🌩️', a: 'fleet',      b: 'stormcrown',  desc: 'Storm Crown lightning strikes every 2.6s instead of every 4s.' },
  { id: 'galerunner',    name: 'Gale Runner',      icon: '🌬️', a: 'zephyr',     b: 'fleet',       desc: '+12% extra movement speed and dash cooldown −15%.' },
  { id: 'bastion',       name: 'Bastion',          icon: '🏰', a: 'juggernaut', b: 'ironstance',  desc: '+20% max health and a further 10% less damage taken.' },
  { id: 'bloodletter',   name: 'Bloodletter',      icon: '🩸', a: 'vampiric',   b: 'executioner', desc: 'Lifesteal is doubled against foes below 40% health.' },
  { id: 'spikedbulwark', name: 'Spiked Bulwark',   icon: '🦔', a: 'thorns',     b: 'anchor',      desc: 'Thorns reflect +25% more damage.' },
  { id: 'bloodlust',     name: 'Bloodlust',        icon: '🩸', a: 'berserker',  b: 'frenzy',      desc: 'Rage stacks 3 higher and each stack is 25% stronger.' },
  { id: 'headsman',      name: "Headsman's Verdict", icon: '⚰️', a: 'keenedge', b: 'executioner', desc: 'Critical hits deal ×2.75 instead of ×2.' },
  { id: 'thunderclap',   name: 'Thunderclap',      icon: '📯', a: 'warhorn',    b: 'gust',        desc: 'War Horn blasts hit harder (+8 damage) and reach 25% farther.' },
  { id: 'regentitan',    name: 'Regenerating Titan', icon: '🌿', a: 'trollblood', b: 'juggernaut', desc: 'Troll Blood heals 50% faster and starts 0.6s sooner.' },
  { id: 'rambulwark',    name: 'Ramming Bulwark',  icon: '🐗', a: 'shieldbash', b: 'juggernaut', desc: 'Shield Bash hits 60% harder and stuns 0.3s longer.' },
  { id: 'aegisbash',     name: 'Bulwark Bash',     icon: '💥', a: 'shieldbash', b: 'aegis',      desc: 'Shield Bash instantly recharges your Aegis ward.' },
  { id: 'rallyhorn',     name: 'Rallying Horn',    icon: '🎺', a: 'warcry',     b: 'warhorn',    desc: 'War Cry also blasts every nearby foe away, like a War Horn.' },
  { id: 'bloodcry',      name: 'Bloodcry',         icon: '🩸', a: 'warcry',     b: 'berserker',  desc: 'War Cry cooldown −35% and its damage bonus is +15% higher.' },
  { id: 'seismicgale',   name: 'Seismic Gale',     icon: '🌋', a: 'groundslam', b: 'gust',       desc: 'Ground Slam radius +30% and knockback ×1.5.' },
  { id: 'magmaslam',     name: 'Magma Slam',       icon: '🌶️', a: 'groundslam', b: 'blink',      desc: 'Ground Slam leaves a ring of fire around you.' },
  { id: 'sweepinggale',  name: 'Sweeping Gale',    icon: '🍃', a: 'goliath',    b: 'gust',        desc: 'Gust Slash no longer costs sword damage, and your reach grows another 10%.' },
];
const EVO_BY_ID = Object.fromEntries(EVOLUTIONS.map((e) => [e.id, e]));

function applyEvolutions(st, up) {
  const has = (id) => (up[id] || 0) > 0;
  for (const e of EVOLUTIONS) {
    if (!has(e.a) || !has(e.b)) continue;
    st.evos.push(e.id);
    switch (e.id) {
      case 'dragondash':    st.fireDps *= 2.5; st.evoDragonDash = true; break;
      case 'dragonbreath':  st.evoDragonbreath = true; break;
      case 'stormward':     st.evoStormward = true; break;
      case 'rebirth':       st.phoenixHeal = 0.3; st.phoenixDmg = 14; st.phoenixR = 5.2; break;
      case 'tempest':       st.boltEvery = 2600; break;
      case 'galerunner':    st.speed *= 1.12; st.dashCd *= 0.85; break;
      case 'bastion':       st.maxHp = Math.round(st.maxHp * 1.2); st.dmgTaken *= 0.9; break;
      case 'bloodletter':   st.evoBloodletter = true; break;
      case 'spikedbulwark': st.thorns = Math.min(0.9, st.thorns + 0.25); break;
      case 'bloodlust':     st.frenzyMax += 3; st.frenzyPer *= 1.25; break;
      case 'headsman':      st.critMul = 2.75; break;
      case 'thunderclap':   st.hornDmg += 8; st.hornR *= 1.25; break;
      case 'regentitan':    st.trollHps *= 1.5; st.trollDelay = Math.max(600, st.trollDelay - 600); break;
      case 'rambulwark':    if (st.abId === 'shieldbash') { st.bashDmg *= 1.6; st.bashStun += 0.3; } break;
      case 'aegisbash':     if (st.abId === 'shieldbash') st.evoAegisBash = true; break;
      case 'rallyhorn':     if (st.abId === 'warcry') st.evoRally = true; break;
      case 'bloodcry':      if (st.abId === 'warcry') { st.abCd *= 0.65; st.cryDmg += 0.15; } break;
      case 'seismicgale':   if (st.abId === 'groundslam') { st.slamR *= 1.3; st.slamKb *= 1.5; } break;
      case 'magmaslam':     if (st.abId === 'groundslam') st.slamFire = 12; break;
      case 'sweepinggale':  st.damage /= Math.pow(0.85, Math.min(MAX_TIER, up.gust || 0)); st.reach *= 1.1; break;
      default: break;
    }
  }
}
const newEvolutions = (before, after) => after.filter((id) => !before.includes(id));

/* Human-readable effect of each upgrade at every tier (shown on the draft cards: "Tier II → III"). */
const pc = (x) => `${Math.round(x * 100)}%`;
const TIER_FX = {
  goliath:    (s) => `Sword size & reach +${pc(s.swordScale - 1)}`,
  zephyr:     (s) => `Speed +${pc(s.speed / BASE.speed - 1)}, dash cooldown ${s.dashCd.toFixed(2)}s`,
  juggernaut: (s) => `Max health ${s.maxHp}, size +${pc(s.size - 1)}`,
  vampiric:   (s) => `Lifesteal ${pc(s.lifesteal)}`,
  berserker:  (s) => `Attack speed ×${(BASE.attackCd / s.attackCd).toFixed(0)}, damage +${pc(s.damage - 1)}`,
  thorns:     (s) => `Reflect ${pc(s.thorns)} of melee damage`,
  shockwave:  (s) => `Projectile ${Math.round(s.shockDmg)} dmg, range ${s.shockRange}`,
  blink:      (s) => `Fire trail ${s.fireDps} dmg/s`,
  anchor:     (s) => `Knockback taken −${pc(1 - s.kbIn)}`,
  gust:       (s) => `Knockback dealt +${pc(s.kbOut - 1)}, sword damage −${pc(1 - s.damage)}`,
  ironstance: (s) => `Knockback −${pc(1 - s.kbIn)}, damage taken −${pc(1 - s.dmgTaken)}`,
  fleet:      (s) => `Speed +${pc(s.speed / BASE.speed - 1)}, turning +${pc(s.turnMul - 1)}`,
  frostbite:  (s) => `Chill −${pc(s.frostSlow)} speed for ${s.frostDur.toFixed(1)}s`,
  secondwind: (s) => `${s.secondWind} death-save${s.secondWind > 1 ? 's' : ''} per round`,
  executioner:(s) => `+${pc(s.execMul - 1)} damage vs foes under 40% health`,
  leap:       (s) => `Leap distance ${s.leapDist.toFixed(1)}`,
  javelin:    (s) => `Javelin ${Math.round(s.javelinDmg)} damage`,
  twinstride: (s) => `${s.dashCharges} stored dash charges`,
  aegis:      (s) => `Ward recharge ${s.aegisCd.toFixed(1)}s`,
  warhorn:    (s) => `Blast radius ${s.hornR.toFixed(1)}, knockback ${s.hornKb.toFixed(0)}`,
  grapple:    (s) => `Hook range ${s.hookRange}, cooldown ${s.hookCd.toFixed(1)}s`,
  shieldbash: (s) => `Bash ${Math.round(s.bashDmg)} dmg, stun ${s.bashStun.toFixed(2)}s, cooldown ${s.abCd.toFixed(1)}s`,
  warcry:     (s) => `+${pc(s.cryDmg)} dmg & −20% taken for ${s.cryDur}s, cooldown ${s.abCd.toFixed(0)}s`,
  groundslam: (s) => `Slam ${Math.round(s.slamDmg)} dmg, radius ${s.slamR.toFixed(1)}, cooldown ${s.abCd.toFixed(0)}s`,
  keenedge:   (s) => `Critical chance ${pc(s.critChance)}`,
  frenzy:     (s) => `+${pc(s.frenzyPer)} damage per rage stack (max ${s.frenzyMax})`,
  trollblood: (s) => `Regenerate ${s.trollHps} HP/s after ${(s.trollDelay / 1000).toFixed(1)}s`,
};
for (const u of UPGRADES) {
  if (u.legendary) continue;
  const fx = TIER_FX[u.id];
  u.tiers = fx ? [1, 2, 3].map((t) => fx(computeStats({ [u.id]: t }, u.id))) : [];
}

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */
const JAVELIN_EVERY = 3;       // Hunter's Javelin: thrown on every Nth swing
const JAVELIN_SPEED = 20;
const JAVELIN_RANGE = 14;

const rooms = new Map();
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const r2 = (v) => Math.round(v * 100) / 100;

/* Cosmetic look: helmet + armor style. Purely visual (no stats) — the server only validates and relays it.
   Keep these counts in sync with HELMS / ARMORS in public/client.js. */
const HELM_COUNT = 6;
const ARMOR_COUNT = 5;
function cleanLook(raw) {
  const o = raw && typeof raw === 'object' ? raw : {};
  const pick = (v, n) => (Number.isInteger(v) && v >= 0 && v < n ? v : 0);
  return { helm: pick(o.helm, HELM_COUNT), armor: pick(o.armor, ARMOR_COUNT) };
}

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

/* ------------------------------------------------------------------ */
/* Arena layouts (map variants)                                       */
/* ------------------------------------------------------------------ */
const TAU = Math.PI * 2;
const MAP_TYPES = ['bridge', 'lava_pit', 'pillar_maze', 'winter_wasteland', 'abandoned_factory', 'sunken_ruins', 'battlements', 'classic'];
const EDGE_TOL = 0.1; // how far a knight's centre may overhang an edge before falling

// Pillar Maze: staggered grid of stone pillars (centre left open for the brawl).
const MAZE_PILLARS = (() => {
  const out = [];
  for (const z of [-8, -4, 0, 4, 8]) {
    const xs = (z === -4 || z === 4) ? [-6, -2, 2, 6] : [-8, -4, 0, 4, 8];
    for (const x of xs) if (!(x === 0 && z === 0)) out.push({ x, z });
  }
  return out;
})();

// Abandoned Factory: a clockwise conveyor ring in the middle, crates (cover) around it. Mirrored randomly per round.
const FACTORY = {
  spawns: [{ x: 0, z: -10.3 }, { x: -9.6, z: 6.6 }, { x: 9.6, z: 6.6 }],
  belts: [
    { x: 0, z: -6, hx: 7.1, hz: 1.1, dx: 1, dz: 0 },
    { x: 6, z: 0, hx: 1.1, hz: 4.9, dx: 0, dz: 1 },
    { x: 0, z: 6, hx: 7.1, hz: 1.1, dx: -1, dz: 0 },
    { x: -6, z: 0, hx: 1.1, hz: 4.9, dx: 0, dz: -1 },
  ],
  // crates near the outer walls sit flush against them (a gap narrower than a knight would only create jittery slivers)
  crates: [
    { x: -10.3, z: -1.5, hx: 1.2, hz: 0.8, h: 1.6, m: 'wood' },
    { x: 10.5, z: 2.0, hx: 1.0, hz: 1.4, h: 1.8, m: 'metal' },
    { x: -10.2, z: -10.2, hx: 1.3, hz: 1.3, h: 2.2, m: 'metal' },
    { x: 10.5, z: -8.6, hx: 1.0, hz: 1.0, h: 1.4, m: 'wood' },
    { x: -3.2, z: 10.4, hx: 1.6, hz: 1.1, h: 1.5, m: 'wood' },
    { x: 3.6, z: 10.5, hx: 1.0, hz: 1.0, h: 1.8, m: 'metal' },
    { x: 4.5, z: -10.6, hx: 0.9, hz: 0.9, h: 1.2, m: 'wood' },
    { x: -5.0, z: -10.6, hx: 1.1, hz: 0.9, h: 1.6, m: 'metal' },
    { x: -1.8, z: 0.9, hx: 1.0, hz: 1.0, h: 1.8, m: 'wood' },
    { x: 2.4, z: -1.6, hx: 0.75, hz: 0.75, h: 1.3, m: 'metal' },
  ],
};

/** Winter Wasteland: random ice patches + rocks + bare trees, all kept clear of the spawn points. */
function buildWinter() {
  const phase = Math.random() * TAU, R = 9;
  const spawns = [0, 1, 2].map((i) => ({ x: r2(Math.sin(phase + i * TAU / 3) * R), z: r2(Math.cos(phase + i * TAU / 3) * R) }));
  const near = (list, x, z, extra) => list.some((o) => Math.hypot(o.x - x, o.z - z) < o.r + extra);
  const ice = [];
  for (let t = 0; t < 300 && ice.length < 4; t++) {
    const r = 2.0 + Math.random() * 1.3, a = Math.random() * TAU, d = 2.5 + Math.random() * 6.5;
    const x = Math.sin(a) * d, z = Math.cos(a) * d;
    if (Math.hypot(x, z) + r > ARENA_R - 1.2) continue;
    if (spawns.some((s) => Math.hypot(s.x - x, s.z - z) < r + 2.2)) continue;   // nobody spawns on ice
    if (near(ice, x, z, r + 0.6)) continue;
    ice.push({ x: r2(x), z: r2(z), r: r2(r) });
  }
  const circles = [];
  const scatter = (n, rMin, rMax, kind) => {
    let placed = 0;
    for (let t = 0; t < 400 && placed < n; t++) {
      const r = rMin + Math.random() * (rMax - rMin), a = Math.random() * TAU, d = 2.6 + Math.random() * 8.2;
      const x = Math.sin(a) * d, z = Math.cos(a) * d;
      if (Math.hypot(x, z) + r > ARENA_R - 1.4) continue;
      if (spawns.some((s) => Math.hypot(s.x - x, s.z - z) < r + 2.6)) continue;
      if (near(ice, x, z, r + 0.3)) continue;                                     // keep obstacles off the ice
      if (near(circles, x, z, r + 1.8)) continue;                                 // always a gap a knight can walk through
      circles.push({ kind, x: r2(x), z: r2(z), r: r2(r), s: r2(Math.random() * TAU) });
      placed++;
    }
  };
  scatter(4, 1.0, 1.5, 'rock');
  scatter(5, 0.45, 0.45, 'tree');   // collider = the trunk
  return { type: 'winter_wasteland', name: 'Winter Wasteland', outerR: ARENA_R, slide: 3.0, ice, circles, spawns };
}

function buildFactory() {
  const g = Math.random() < 0.5 ? 1 : -1, f = Math.random() < 0.5 ? 1 : -1;   // random mirrors
  return {
    type: 'abandoned_factory', name: 'Abandoned Factory', half: 12, beltSpeed: 3.2,
    belts: FACTORY.belts.map((b) => ({ ...b, x: b.x * g, z: b.z * f, dx: b.dx * g, dz: b.dz * f })),
    crates: FACTORY.crates.map((c) => ({ ...c, x: c.x * g, z: c.z * f })),
    spawns: FACTORY.spawns.map((p) => ({ x: p.x * g, z: p.z * f })),
  };
}

/* ---- The Sunken Ruins: central courtyard + dais, four outer quadrants on narrow walkways, water all around ---- */
const RUINS = { courtR: 5, innerR: 7, outerR: 12.8, daisR: 2.4, quadHalf: 0.62, walkHalf: 0.9, firstWarn: 15000, every: 10000, warnFor: 2500 };
const quadAngle = (q) => Math.PI / 4 + q * (Math.PI / 2);   // 0 = SE, 1 = NE, 2 = NW, 3 = SW (as seen on screen)

function buildRuins() {
  const spawns = shuffle([0, 1, 2, 3]).slice(0, 3).map((q) => ({ x: r2(Math.sin(quadAngle(q)) * 10), z: r2(Math.cos(quadAngle(q)) * 10) }));
  return {
    type: 'sunken_ruins', name: 'The Sunken Ruins',
    courtR: RUINS.courtR, innerR: RUINS.innerR, outerR: RUINS.outerR, daisR: RUINS.daisR, quadHalf: RUINS.quadHalf, walkHalf: RUINS.walkHalf,
    sunk: [false, false, false, false], sinking: null, sinkAt: 0, nextWarn: RUINS.firstWarn, spawns,
  };
}

/** Is there stone under this point? (a sunken quadrant takes its walkway down with it) */
function ruinsSolid(map, x, z) {
  const d = Math.hypot(x, z);
  if (d <= map.courtR + EDGE_TOL) return true;
  for (let q = 0; q < 4; q++) {
    if (map.sunk[q]) continue;
    const a = quadAngle(q), s = Math.sin(a), c = Math.cos(a);
    const along = x * s + z * c, across = x * c - z * s;
    if (along >= map.courtR - 0.5 && along <= map.innerR + 0.5 && Math.abs(across) <= map.walkHalf + EDGE_TOL) return true;
    if (d >= map.innerR - EDGE_TOL && d <= map.outerR + EDGE_TOL && Math.acos(clamp(along / d, -1, 1)) <= map.quadHalf + EDGE_TOL / d) return true;
  }
  return false;
}

/* ---- The Siege Battlements: wall-top with open flanks, two tar pools and two catapult pads ---- */
function buildBattlements() {
  const hx = 13, hz = 8;
  const g = Math.random() < 0.5 ? 1 : -1, f = Math.random() < 0.5 ? 1 : -1;   // random mirrors
  const crates = [];
  // flank merlons: solid cover. Everything between them is an open drop.
  for (const side of [-1, 1]) for (const z of [-7, 0, 7]) crates.push({ x: side * (hx - 0.5), z, hx: 0.5, hz: 1.0, h: 1.4 });
  return {
    type: 'battlements', name: 'The Siege Battlements', hx, hz, crates,
    circles: [{ x: -3.5 * g, z: 7.3 * f, r: 0.7 }, { x: 3.5 * g, z: -7.3 * f, r: 0.7 }],   // braziers
    tar: [{ x: -3.5 * g, z: 4.6 * f, r: 2.0 }, { x: 3.5 * g, z: -4.6 * f, r: 2.0 }],
    tarSlow: 0.45,
    pads: [{ x: -9.2, z: 0, r: 1.15, tx: -1.4, tz: 0 }, { x: 9.2, z: 0, r: 1.15, tx: 1.4, tz: 0 }],
    launchDur: 0.9,
    spawns: [{ x: -8.5 * g, z: -4.5 * f }, { x: 8.5 * g, z: 4.5 * f }, { x: -8.5 * g, z: 4.5 * f }],
  };
}
const inTar = (map, x, z) => !!(map && map.tar && map.tar.some((t) => Math.hypot(x - t.x, z - t.z) < t.r));

/** Timed and trigger-based arena mechanics (only runs while the round is being fought). */
function stepArena(room, now) {
  const map = room.map;
  if (!map) return;
  if (map.type === 'sunken_ruins') {
    if (map.sinking !== null && now >= map.sinkAt) {
      const q = map.sinking;
      map.sunk[q] = true;
      map.sinking = null;
      room.fires = room.fires.filter((f) => !hazardAt(map, f.x, f.z));
      io.to(room.code).emit('collapse', { q });
    }
    if (map.sinking === null && now - room.fightAt >= map.nextWarn) {
      map.nextWarn += RUINS.every;
      const standing = [0, 1, 2, 3].filter((q) => !map.sunk[q]);
      if (standing.length) {
        map.sinking = standing[Math.floor(Math.random() * standing.length)];
        map.sinkAt = now + RUINS.warnFor;
        io.to(room.code).emit('tremor', { q: map.sinking, delay: RUINS.warnFor / 1000 });
      }
    }
  }
  if (map.type === 'battlements') {
    for (const p of room.players.values()) {
      const grounded = p.alive && now >= p.airUntil;
      p.mired = grounded && inTar(map, p.x, p.z);
      if (!grounded || now - p.padAt < 1500) continue;
      const i = map.pads.findIndex((pad) => Math.hypot(p.x - pad.x, p.z - pad.z) < pad.r);
      if (i < 0) continue;
      p.padAt = now;
      p.airUntil = now + map.launchDur * 1000 + 150;   // airborne: clears tar, blocks and drops until touchdown
      io.to(room.code).emit('launch', { id: p.id, i, tx: map.pads[i].tx, tz: map.pads[i].tz, dur: map.launchDur });
      if (p.isBot) p.forced = { sx: p.x, sz: p.z, tx: map.pads[i].tx, tz: map.pads[i].tz, t0: now, dur: map.launchDur * 1000 };
    }
  }
}

/** Solid obstacles shared by both new maps: circles (rocks / tree trunks) and axis-aligned boxes (crates). */
function pushOutOfSolids(map, x, z, r) {
  let moved = false;
  for (const c of map.circles || []) {
    const dx = x - c.x, dz = z - c.z, d = Math.hypot(dx, dz), min = c.r + r;
    if (d < min) { if (d < 1e-4) x = c.x + min; else { x = c.x + (dx / d) * min; z = c.z + (dz / d) * min; } moved = true; }
  }
  for (const b of map.crates || []) {
    const qx = clamp(x, b.x - b.hx, b.x + b.hx), qz = clamp(z, b.z - b.hz, b.z + b.hz);
    const dx = x - qx, dz = z - qz, d = Math.hypot(dx, dz);
    if (d < r) {
      if (d > 1e-4) { x = qx + (dx / d) * r; z = qz + (dz / d) * r; }
      else {   // centre ended up inside the crate (huge frame step): leave through the nearest side that is not a wall
        const c = [[b.x + b.hx + r, z], [b.x - b.hx - r, z], [x, b.z + b.hz + r], [x, b.z - b.hz - r]]
          .sort((p, q) => Math.hypot(p[0] - x, p[1] - z) - Math.hypot(q[0] - x, q[1] - z));
        const free = c.find((p) => { if (map.type === 'battlements' && Math.abs(p[0]) > map.hx) return false;   // never shove a knight off the wall
          const f = fitBounds(map, p[0], p[1]); return Math.abs(f.x - p[0]) < 1e-6 && Math.abs(f.z - p[1]) < 1e-6; }) || c[0];
        x = free[0]; z = free[1];
      }
      moved = true;
    }
  }
  return { x, z, moved };
}
function fitBounds(map, x, z) {
  if (map.type === 'winter_wasteland') {
    const m = Math.hypot(x, z), maxR = map.outerR - 0.5;
    if (m > maxR) { x *= maxR / m; z *= maxR / m; }
    return { x, z };
  }
  if (map.type === 'battlements') return { x: clamp(x, -map.hx - 3, map.hx + 3), z: clamp(z, -map.hz + 0.5, map.hz - 0.5) };   // flanks are open
  const lim = map.half - 0.5;
  return { x: clamp(x, -lim, lim), z: clamp(z, -lim, lim) };
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/** Build a fresh map definition. The whole object is sent to clients so both sides share the numbers. */
function buildMap(type) {
  if (type === 'bridge') {
    const m = Math.random() < 0.5 ? 1 : -1; // random mirror so the lone knight is not always on the same side
    return {
      type, name: 'The Stone Bridge',
      rects: [
        { x0: -13, x1: -5, z0: -7, z1: 7 },      // left platform
        { x0: 5, x1: 13, z0: -7, z1: 7 },        // right platform
        { x0: -5, x1: 5, z0: -1.4, z1: 1.4 },    // narrow bridge
      ],
      bound: { hx: 15, hz: 9.5 },                 // outer sanity envelope only (edges kill long before)
      spawns: [{ x: -9.5 * m, z: -3.6 }, { x: -9.5 * m, z: 3.6 }, { x: 9.5 * m, z: 0 }],
    };
  }
  if (type === 'lava_pit') {
    const phase = Math.random() * TAU, R = 8.6;
    return {
      type, name: 'The Lava Pit',
      outerR: ARENA_R, lavaR: 3.8,
      spawns: [0, 1, 2].map((i) => ({ x: r2(Math.sin(phase + i * TAU / 3) * R), z: r2(Math.cos(phase + i * TAU / 3) * R) })),
    };
  }
  if (type === 'winter_wasteland') return buildWinter();
  if (type === 'abandoned_factory') return buildFactory();
  if (type === 'sunken_ruins') return buildRuins();
  if (type === 'battlements') return buildBattlements();
  if (type === 'classic') {   // the plain round arena from the lobby: no hazards, no obstacles
    const phase = Math.random() * TAU, R = BASE.spawnR;
    return {
      type, name: 'Iron Crown Arena', outerR: ARENA_R,
      spawns: [0, 1, 2].map((i) => ({ x: r2(Math.sin(phase + i * TAU / 3) * R), z: r2(Math.cos(phase + i * TAU / 3) * R) })),
    };
  }
  const f = Math.random() < 0.5 ? 1 : -1;
  return {
    type: 'pillar_maze', name: 'The Pillar Maze',
    half: 12, pillarR: 0.95, pillars: MAZE_PILLARS,
    spawns: [{ x: 0, z: -10.3 * f }, { x: -9.6, z: 6.6 * f }, { x: 9.6, z: 6.6 * f }],
  };
}

function pickMapType(prev) {
  const pool = MAP_TYPES.filter((t) => t !== prev); // never the same layout twice in a row
  return pool[Math.floor(Math.random() * pool.length)];
}

/** 'abyss' | 'lava' | 'water' | null — is this point deadly? (bridge: off the stone; lava: inside the pool) */
function hazardAt(map, x, z) {
  if (!map) return null;
  if (map.holes) for (const h of map.holes) if (Math.hypot(x - h.x, z - h.z) < h.r) return 'abyss';   // Earthquake: broken floor
  if (map.type === 'bridge') {
    for (const r of map.rects) {
      if (x >= r.x0 - EDGE_TOL && x <= r.x1 + EDGE_TOL && z >= r.z0 - EDGE_TOL && z <= r.z1 + EDGE_TOL) return null;
    }
    return 'abyss';
  }
  if (map.type === 'lava_pit') return Math.hypot(x, z) < map.lavaR ? 'lava' : null;
  if (map.type === 'sunken_ruins') return ruinsSolid(map, x, z) ? null : 'water';
  if (map.type === 'battlements') return Math.abs(x) > map.hx + EDGE_TOL ? 'abyss' : null;
  return null;
}

/** Keep a knight (radius r) inside the arena walls and out of the pillars. Hazards are NOT blocked. */
function constrain(map, x, z, r, air) {
  if (!map) {
    const m = Math.hypot(x, z), maxR = ARENA_R - 0.5;
    if (m > maxR) { x *= maxR / m; z *= maxR / m; }
    return { x, z };
  }
  if (map.type === 'bridge') {
    return { x: clamp(x, -map.bound.hx, map.bound.hx), z: clamp(z, -map.bound.hz, map.bound.hz) };
  }
  if (map.type === 'lava_pit' || map.type === 'classic') {
    const m = Math.hypot(x, z), maxR = map.outerR - 0.5;
    if (m > maxR) { x *= maxR / m; z *= maxR / m; }
    return { x, z };
  }
  if (map.type === 'sunken_ruins') {
    const m = Math.hypot(x, z), maxR = map.outerR + 3;     // sanity envelope only: the water kills long before
    if (m > maxR) { x *= maxR / m; z *= maxR / m; }
    return { x, z };
  }
  if (map.type === 'winter_wasteland' || map.type === 'abandoned_factory' || map.type === 'battlements') {
    let c = fitBounds(map, x, z);
    if (air) return c;        // airborne (Heroic Leap): sails over rocks, trees and crates
    for (let pass = 0; pass < 3; pass++) {
      const o = pushOutOfSolids(map, c.x, c.z, r);
      c = fitBounds(map, o.x, o.z);
      if (!o.moved) break;
    }
    return c;
  }
  const lim = map.half - 0.5;
  x = clamp(x, -lim, lim); z = clamp(z, -lim, lim);
  if (air) return { x, z };   // airborne (Heroic Leap): sails over the pillars
  const min = map.pillarR + r;
  for (let pass = 0; pass < 3; pass++) {
    let moved = false;
    for (const p of map.pillars) {
      const dx = x - p.x, dz = z - p.z;
      const d = Math.hypot(dx, dz);
      if (d < min) {
        if (d < 1e-4) { x = p.x + min; } else { x = p.x + (dx / d) * min; z = p.z + (dz / d) * min; }
        moved = true;
      }
    }
    x = clamp(x, -lim, lim); z = clamp(z, -lim, lim);
    if (!moved) break;
  }
  return { x, z };
}

/** Shockwave projectiles: 'pillar' (stopped by stone), 'out' (left the arena) or null. */
function projectileBlock(map, x, z) {
  if (!map) return Math.hypot(x, z) > ARENA_R + 1 ? 'out' : null;
  if (map.type === 'pillar_maze') {
    if (Math.abs(x) > map.half + 1 || Math.abs(z) > map.half + 1) return 'out';
    for (const p of map.pillars) if (Math.hypot(x - p.x, z - p.z) < map.pillarR) return 'pillar';
    return null;
  }
  if (map.type === 'winter_wasteland') {
    if (Math.hypot(x, z) > map.outerR + 1) return 'out';
    for (const c of map.circles) if (Math.hypot(x - c.x, z - c.z) < c.r) return 'pillar';
    return null;
  }
  if (map.type === 'abandoned_factory') {
    if (Math.abs(x) > map.half + 1 || Math.abs(z) > map.half + 1) return 'out';
    for (const b of map.crates) if (Math.abs(x - b.x) < b.hx && Math.abs(z - b.z) < b.hz) return 'pillar';
    return null;
  }
  if (map.type === 'battlements') {
    if (Math.abs(x) > map.hx + 3 || Math.abs(z) > map.hz + 0.5) return 'out';
    const stone = map.crates.some((b) => Math.abs(x - b.x) < b.hx && Math.abs(z - b.z) < b.hz);
    return stone || map.circles.some((c) => Math.hypot(x - c.x, z - c.z) < c.r) ? 'pillar' : null;
  }
  if (map.type === 'bridge') return (Math.abs(x) > map.bound.hx + 1.5 || Math.abs(z) > map.bound.hz + 1.5) ? 'out' : null;
  return Math.hypot(x, z) > map.outerR + 1 ? 'out' : null;
}

/** Blink Step: land as far along the line as possible but never inside a hazard. Pillars do not stop the jump. */
function blinkDestination(map, sx, sz, ex, ez, r) {
  for (let i = 0; i <= 16; i++) {
    const k = 1 - i / 16;
    const c = constrain(map, sx + (ex - sx) * k, sz + (ez - sz) * k, r);
    if (!hazardAt(map, c.x, c.z)) return c;
  }
  return { x: sx, z: sz };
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
    map: null,
    mapType: null,
    projectiles: [],
    shots: [], ev: null, mutator: null, orbs: [], orbSeq: 0, orbNext: 0, curse: null,
    fires: [],
    nextId: 1,
    token: 0,
    timeouts: new Set(),
    pending: new Set(),
    returned: new Set(),
    lastDeath: null,
    autoTimer: null,
    mode: 'classic',                   // host toggle: 'classic' (last knight standing) | 'koth' (King of the Hill) | 'potato' (Hot Crown)
    koth: null,
    botsOn: true,                      // host toggle: fill empty slots with bots when the match starts
    wind: null,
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

function newMatchStats() {
  return { totalDamageDealt: 0, damageTaken: 0, hitsSurvived: 0, kills: 0, environmentalDeaths: 0, lavaDeaths: 0, abyssDeaths: 0, dashesUsed: 0 };
}

function makePlayer(id, name, slot) {
  const sp = spawnFor(slot);
  const stats = computeStats({});
  return {
    id, name, slot,
    look: { helm: 0, armor: 0 },
    spawn: sp,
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
    hookAt: 0,                        // Grappling Hook ready time
    active: null,                     // equipped active ability id (Q)
    abilityAt: 0, stunUntil: 0, cryUntil: 0, cryMul: 1, cryDef: 1,
    rerolled: false,                  // legacy flag: true = this pick cannot be rerolled (legendary)
    freeRerolls: 0,                   // the free reroll(s) of the current upgrade pick (1 per pick)
    rerollBank: 0,                    // extra rerolls earned by winning rounds (kept until used)
    mstats: newMatchStats(),
    airUntil: 0,
    lastAttacker: null,
    lastAttackAt: 0,
    dashCharges: stats.dashCharges,   // Twin Stride: stored dashes (fractional while refilling)
    dashStamp: 0,
    swings: 0,                        // Hunter's Javelin counter
    wardReadyAt: 0,                   // Guardian's Aegis
    mired: false,                     // standing in tar
    padAt: 0,                         // last catapult launch
    inputAt: 0,
    hitAt: 0,
    streak: 0,                        // consecutive round wins
    burnUntil: 0, burnBy: null,       // Dragonfire
    boltAt: 0,                        // Storm Crown
    phoenixUsed: false,
    rage: 0, rageUntil: 0,            // Blood Frenzy
    regen: false,                     // Troll Blood active
  };
}

function publicRoom(room) {
  const players = [...room.players.values()]
    .sort((a, b) => a.slot - b.slot)
    .map((p) => ({
      id: p.id, name: p.name, slot: p.slot, score: p.score,
      up: p.up, stats: p.stats, spawn: p.spawn, streak: p.streak, bot: !!p.isBot, look: p.look,
    }));
  return {
    code: room.code,
    hostId: room.hostId,
    bots: room.botsOn,
    mode: room.mode,
    winScore: winScoreOf(room),
    inMatch: room.inMatch,
    phase: room.phase,
    round: room.round,
    map: room.mapType,
    pending: [...room.pending],
    returned: [...room.returned],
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
function joinRoomInternal(socket, room, name, look) {
  let slot = 0;
  const used = new Set([...room.players.values()].map((p) => p.slot));
  while (used.has(slot)) slot++;
  const p = makePlayer(socket.id, name, slot);
  p.look = cleanLook(look);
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

  if (humansOf(room).length === 0) {                       // nobody human left (bots do not keep a room alive)
    clearTimers(room);
    if (room.autoTimer) clearTimeout(room.autoTimer);
    rooms.delete(room.code);
    return;
  }
  if (room.hostId === socket.id) room.hostId = humansOf(room)[0].id;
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
    else if (room.phase === 'over') checkReturn(room);
    return;
  }
  emitRoom(room);
}

/* ------------------------------------------------------------------ */
/* Match flow                                                         */
/* ------------------------------------------------------------------ */
function startMatch(room) {
  if (room.inMatch || (room.players.size < 2 && !room.botsOn)) return;
  if (room.botsOn) addBots(room);
  if (room.players.size < 2) return;
  clearTimers(room);
  room.inMatch = true;
  room.round = 0;
  room.mapType = null;
  room.map = null;
  for (const p of room.players.values()) {
    p.score = 0;
    p.streak = 0;
    p.up = {};
    p.rerollBank = 0; p.freeRerolls = 0;
    p.active = null;
    p.stats = computeStats(p.up, p.active);
    p.mstats = newMatchStats();
  }
  startRound(room);
}

function startRound(room) {
  clearTimers(room);
  room.round++;
  room.phase = 'countdown';
  room.projectiles = [];
  room.fires = [];
  room.shots = [];
  room.ev = null;
  room.curse = null;
  room.orbs = [];
  room.orbNext = Infinity;
  room.pending.clear();
  room.lastDeath = null;
  room.mutator = (room.round >= 2 && Math.random() < MUTATOR_CHANCE) ? MUTATORS[Math.floor(Math.random() * MUTATORS.length)] : null;   // rule-bending round

  // New random arena layout every round, with valid spawn points on safe ground.
  const map = buildMap(pickMapType(room.mapType));
  room.map = map;
  room.mapType = map.type;
  const spawnPts = shuffle(map.spawns.slice());
  room.koth = room.mode === 'koth' ? makeKoth(room, map) : null;
  let spawnIdx = 0;

  const now = Date.now();
  for (const p of room.players.values()) {
    p.stats = computeStats(p.up, p.active);
    if (room.mutator) room.mutator.apply(p.stats);
    const pt = spawnPts[spawnIdx++ % spawnPts.length];
    const sp = { x: r2(pt.x), z: r2(pt.z), rot: r2(Math.atan2(-pt.x, -pt.z)) };
    p.spawn = sp;
    p.x = sp.x; p.z = sp.z; p.rot = sp.rot;
    p.hp = p.stats.maxHp;
    p.alive = true;
    p.burning = false;
    p.offers = null;
    p.lastSlash = 0;
    p.lastDash = 0;
    p.hookAt = 0;
    p.powerUntil = p.hasteUntil = p.shieldUntil = 0; p.shieldHp = 0;
    p.abilityAt = 0; p.stunUntil = 0; p.cryUntil = 0;
    p.ignoreUntil = now + 300;
    p.airUntil = 0;
    p.lastAttacker = null;
    p.lastAttackAt = 0;
    p.winds = 0;
    p.dashCharges = p.stats.dashCharges;
    p.dashStamp = now;
    p.swings = 0;
    p.wardReadyAt = 0;
    p.mired = false;
    p.padAt = 0;
    p.inputAt = 0;
    p.hitAt = 0;
    p.burnUntil = 0;
    p.burnBy = null;
    p.boltAt = 0;
    p.phoenixUsed = false;
    p.rage = 0; p.rageUntil = 0; p.regen = false;
  }
  emitRoom(room);
  room.wind = null;
  for (const p of room.players.values()) { p.kbx = p.kbz = 0; p.forced = null; p.slowUntil = 0; }
  io.to(room.code).emit('roundStart', {
    round: room.round, countdown: COUNTDOWN_MS / 1000, map,
    mode: room.mode,
    mutator: room.mutator ? { id: room.mutator.id, icon: room.mutator.icon, name: room.mutator.name, desc: room.mutator.desc } : null,
    koth: room.koth ? { x: room.koth.x, z: room.koth.z, r: KOTH_ZONE_R, ms: KOTH_ROUND_MS, target: KOTH_TARGET } : null,
  });
  schedule(room, COUNTDOWN_MS, () => {
    room.phase = 'fight';
    room.lastTick = Date.now();
    room.fightAt = room.lastTick;
    room.orbNext = room.fightAt + ORB_FIRST_MS;
    if (room.mode === 'potato') {                                    // Hot Crown: somebody gets the cursed crown
      const alive = [...room.players.values()].filter((q) => q.alive);
      if (alive.length > 1) { const first = alive[Math.floor(Math.random() * alive.length)]; passCurse(room, first, null, room.fightAt, 'start'); room.curse.fuseAt = room.fightAt + CURSE_FIRST_MS; }
    }
    if (room.koth) room.koth.endAt = room.fightAt + KOTH_ROUND_MS;
    io.to(room.code).emit('fight');
    // Map event: most rounds get one surprise somewhere in the middle of the fight.
    if (Math.random() < EVENT_CHANCE) {
      const kinds = room.map.type === 'sunken_ruins' ? ['arrows', 'wind', 'wildfire'] : ['arrows', 'quake', 'wind', 'wildfire'];
      room.ev = { kind: kinds[Math.floor(Math.random() * kinds.length)], at: room.fightAt + EVENT_MIN_MS + Math.random() * (EVENT_MAX_MS - EVENT_MIN_MS), breakAt: 0, spots: null };
    }
  });
}

/** Crown spot: the arena centre, or the nearest ground that is neither deadly nor blocked (lava pit, ruins, pillars...). */
function makeKoth(room, map) {
  let spot = null;
  outer:
  for (let rad = 0; rad <= 9; rad += 1.5) {
    const steps = rad === 0 ? 1 : 12;
    for (let k = 0; k < steps; k++) {
      const a = (k / steps) * TAU, x = Math.sin(a) * rad, z = Math.cos(a) * rad;
      if (hazardAt(map, x, z)) continue;
      // the whole circle's rim must be safe and walkable
      let ok = true;
      for (let j = 0; j < 8 && ok; j++) {
        const b = (j / 8) * TAU, px = x + Math.sin(b) * KOTH_ZONE_R * 0.9, pz = z + Math.cos(b) * KOTH_ZONE_R * 0.9;
        if (hazardAt(map, px, pz)) ok = false;
      }
      const c = constrain(map, x, z, 0.8, false);
      if (!ok || Math.hypot(c.x - x, c.z - z) > 0.05) continue;
      spot = { x: r2(x), z: r2(z) };
      break outer;
    }
  }
  if (!spot) spot = { x: 0, z: 0 };
  return { x: spot.x, z: spot.z, pts: {}, holder: null, contested: false, endAt: 0, respawn: {} };
}

/** Hill rules: tick crown points, respawn the fallen, end the round on the clock or at the target. */
function stepKoth(room, now, dt) {
  const k = room.koth;
  if (!k || room.phase !== 'fight') return;
  // respawns
  for (const p of room.players.values()) {
    if (p.alive) { k.respawn[p.id] = 0; continue; }
    if (!k.respawn[p.id]) { k.respawn[p.id] = now + KOTH_RESPAWN_MS; continue; }
    if (now < k.respawn[p.id]) continue;
    k.respawn[p.id] = 0;
    let sp = p.spawn;
    if (!sp || hazardAt(room.map, sp.x, sp.z)) sp = room.map.spawns.find((q) => !hazardAt(room.map, q.x, q.z)) || { x: k.x, z: k.z };
    p.x = sp.x; p.z = sp.z; p.rot = Math.atan2(k.x - sp.x, k.z - sp.z);
    p.hp = p.stats.maxHp; p.alive = true; p.burning = false; p.burnUntil = 0; p.burnBy = null;
    p.ignoreUntil = now + 400; p.airUntil = 0; p.forced = null; p.kbx = p.kbz = 0; p.slowUntil = 0; p.mired = false; p.stunUntil = 0; p.cryUntil = 0;
    p.winds = 0; p.rage = 0; p.rageUntil = 0;
    p.dashCharges = p.stats.dashCharges; p.dashStamp = now;
    io.to(room.code).emit('respawn', { id: p.id, x: r2(p.x), z: r2(p.z), r: r2(p.rot) });
    io.to(p.id).emit('snap', { x: r2(p.x), z: r2(p.z) });
  }
  // who holds the crown? exactly one knight inside the circle scores; two or more = contested
  const inside = [];
  for (const p of room.players.values()) {
    if (p.alive && Math.hypot(p.x - k.x, p.z - k.z) <= KOTH_ZONE_R + 0.3 * p.stats.size) inside.push(p);
  }
  k.contested = inside.length > 1;
  k.holder = inside.length === 1 ? inside[0].id : null;
  if (k.holder) {
    k.pts[k.holder] = (k.pts[k.holder] || 0) + dt;
    const h = room.players.get(k.holder);
    if (h) h.mstats.crownTime = (h.mstats.crownTime || 0) + dt;
  }
  // end of round
  let best = null, bestPts = -1, tie = false;
  for (const p of room.players.values()) {
    const v = k.pts[p.id] || 0;
    if (v > bestPts + 1e-6) { best = p; bestPts = v; tie = false; }
    else if (Math.abs(v - bestPts) <= 1e-6) tie = true;
  }
  if (bestPts >= KOTH_TARGET || now >= k.endAt) {
    room.lastDeath = null;
    endRound(room, tie || bestPts <= 0 ? null : best);
  }
}

function checkRoundEnd(room) {
  if (room.phase !== 'fight' || room.mode === 'koth') return;   // hill rounds end on the clock / crown points, not on a last survivor
  const alive = [...room.players.values()].filter((p) => p.alive);
  if (alive.length > 1) return;
  endRound(room, alive[0] || null);
}

function pickOffers(count, avoid = [], up = {}) {
  const open = UPGRADE_IDS.filter((id) => (up[id] || 0) < MAX_TIER);       // tier III upgrades are maxed out
  let pool = open.filter((id) => !avoid.includes(id));
  if (pool.length < count) pool = open.length >= count ? open.slice() : UPGRADE_IDS.slice();
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, count);
}

function endRound(room, winner) {
  room.orbs = [];
  room.curse = null;
  room.projectiles = [];
  room.fires = [];
  for (const p of room.players.values()) p.burning = false;
  if (winner) winner.score++;
  for (const p of room.players.values()) p.streak = p === winner ? p.streak + 1 : 0;   // a draw breaks every streak

  const scores = {};
  for (const p of room.players.values()) scores[p.id] = p.score;
  const winnerId = winner ? winner.id : null;

  // Slow-mo finisher: the round was just decided by a final lethal blow / ring-out / lava fall.
  // (Only when a single winner is left and the last death happened right now, not when someone merely disconnected.)
  const ld = room.mode === 'koth' ? null : room.lastDeath;
  const victim = ld ? room.players.get(ld.victimId) : null;
  if (winner && victim && victim.id !== winner.id && Date.now() - ld.at < 500) {
    let lx = victim.x - winner.x, lz = victim.z - winner.z;
    const len = Math.hypot(lx, lz);
    if (len > 0.001) { lx /= len; lz /= len; } else { lx = Math.sin(winner.rot); lz = Math.cos(winner.rot); }
    room.phase = 'finisher';
    io.to(room.code).emit('roundFinisher', {
      winnerId,
      victimId: victim.id,
      x: ld.x, z: ld.z,
      pos: { x: ld.x, z: ld.z },
      kind: ld.kind,                       // melee | proj | thorns | fire | lava | abyss
      lx: r2(lx), lz: r2(lz),              // direction the defeated knight is launched in
      duration: FINISHER_MS / 1000,
      replay: REPLAY_MS / 1000,
    });
    emitRoom(room);
    schedule(room, FINISHER_MS + REPLAY_MS, () => concludeRound(room, winnerId, scores));
    return;
  }
  concludeRound(room, winnerId, scores);
}

/** After the finisher (or immediately when there is none): match over, or the loser-upgrade screen. */
function concludeRound(room, winnerId, scores) {
  room.phase = 'upgrade';
  const winner = winnerId ? room.players.get(winnerId) || null : null;

  if (winner && winner.score >= winScoreOf(room)) {
    matchOver(room, winner, scores);
    return;
  }

  // Self-balancing: the LOSERS choose an upgrade. The winner gets nothing, unless this completes a winning streak.
  const losers = [...room.players.values()].filter((p) => p !== winner);
  if (winner) winner.rerollBank = Math.min(REROLL_BANK_MAX, winner.rerollBank + 1);   // a round win banks a reroll for later picks
  room.pending = new Set(losers.map((p) => p.id));
  for (const l of losers) { l.offers = pickOffers(Math.random() < BONUS_CARD_CHANCE ? 4 : 3, [], l.up); l.rerolled = false; l.freeRerolls = FREE_REROLLS; }   // rolled per player

  let legend = null;
  if (winner && winner.streak >= STREAK_FOR_LEGENDARY) {
    const open = LEGENDARY_IDS.filter((id) => !winner.up[id]);
    if (open.length) {
      legend = winner;
      winner.offers = open;
      winner.rerolled = true;         // legendary relics cannot be rerolled
      winner.streak = 0;              // the next legendary needs a fresh streak
      room.pending.add(winner.id);
    }
  }

  io.to(room.code).emit('roundOver', {
    round: room.round,
    winnerId: winner ? winner.id : null,
    winnerName: winner ? winner.name : null,
    scores,
    rerolls: Object.fromEntries([...room.players.values()].map((p) => [p.id, p.rerollBank])),
    losers: losers.map((l) => l.id),
    legendaryFor: legend ? legend.id : null,
    timeout: UPGRADE_MS / 1000,
  });
  for (const l of losers) io.to(l.id).emit('offers', { offers: l.offers, bonus: l.offers.length > 3, canReroll: true, rr: rerollInfo(l), timeout: UPGRADE_MS / 1000 });
  if (legend) io.to(legend.id).emit('offers', { offers: legend.offers, legendary: true, timeout: UPGRADE_MS / 1000 });
  emitRoom(room);
  botPicks(room);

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
  const evosBefore = p.stats.evos || [];
  p.up[upgradeId] = Math.min(LEGENDARY_IDS.includes(upgradeId) ? 1 : MAX_TIER, (p.up[upgradeId] || 0) + 1);
  if (ACTIVE_IDS.includes(upgradeId)) p.active = upgradeId;      // picking an active ability equips it
  p.stats = computeStats(p.up, p.active);
  for (const id of newEvolutions(evosBefore, p.stats.evos)) io.to(room.code).emit('evolution', { t: p.id, id });
  p.offers = null;
  room.pending.delete(p.id);
  io.to(p.id).emit('picked', { id: upgradeId });
  if (LEGENDARY_IDS.includes(upgradeId)) io.to(room.code).emit('legendary', { t: p.id, id: upgradeId });
  emitRoom(room);
}

function onPicked(room) {
  if (room.phase !== 'upgrade' || room.pending.size > 0) return;
  room.phase = 'transition';
  clearTimers(room);
  schedule(room, 1800, () => startRound(room));
}

/* ------------------------------------------------------------------ */
/* End-of-match MVP titles                                            */
/* ------------------------------------------------------------------ */
/**
 * Every player gets a DISTINCT title. Titles are handed out in priority order, each to the best remaining
 * candidate; "Wind Dancer" (dashes/leaps) is the fallback so nobody is ever left without one.
 */
function assignTitles(players) {
  const left = new Set(players);
  const out = new Map();
  const best = (score) => {
    let b = null, bs = -Infinity;
    for (const p of left) {
      const s = score(p.mstats);
      if (s > bs || (s === bs && b && p.slot < b.slot)) { bs = s; b = p; }
    }
    return b ? { p: b, s: bs } : null;
  };
  const give = (p, title, icon, why) => { out.set(p.id, { title, icon, why }); left.delete(p); };

  let c = best((m) => m.totalDamageDealt);
  if (c && c.s > 0) give(c.p, 'The Butcher', '🪓', 'Dealt the most damage');

  c = best((m) => m.environmentalDeaths);
  if (c && c.s > 0) {
    const m = c.p.mstats;
    if (m.lavaDeaths >= m.abyssDeaths) give(c.p, 'Lava King', '🌋', 'Took the most swims in molten rock');
    else give(c.p, 'Abyss Walker', '🕳️', 'Kept falling off the edge of the world');
  }

  c = best((m) => m.hitsSurvived + m.damageTaken / 10000);
  if (c && c.s >= 1) give(c.p, 'Unkillable Cockroach', '🪳', 'Survived the most hits');

  c = best((m) => m.dashesUsed);
  if (c) give(c.p, 'Wind Dancer', '🍃', 'Dashed and leapt the most');

  // Safety net (more players than titles can never happen with 3 players, but keep it airtight).
  const spare = [['Steadfast Squire', '🛡️'], ['Humble Peasant', '🌾'], ['Wandering Sellsword', '🗡️']];
  for (const p of [...left]) { const f = spare.shift() || ['Knight Errant', '⚔️']; give(p, f[0], f[1], 'Fought bravely'); }
  return out;
}

function buildSummary(room) {
  const list = [...room.players.values()];
  const titles = assignTitles(list);
  return list
    .sort((a, b) => b.score - a.score || a.slot - b.slot)
    .map((p) => {
      const m = p.mstats, t = titles.get(p.id);
      return {
        id: p.id, name: p.name, slot: p.slot, score: p.score,
        title: t.title, icon: t.icon, why: t.why,
        stats: {
          totalDamageDealt: Math.round(m.totalDamageDealt),
          damageTaken: Math.round(m.damageTaken),
          hitsSurvived: m.hitsSurvived,
          kills: m.kills,
          environmentalDeaths: m.environmentalDeaths,
          lavaDeaths: m.lavaDeaths,
          abyssDeaths: m.abyssDeaths,
          dashesUsed: m.dashesUsed,
        },
      };
    });
}

function matchOver(room, winner, scores) {
  room.phase = 'over';
  clearTimers(room);
  room.returned = new Set();
  io.to(room.code).emit('matchOver', {
    winnerId: winner.id, winnerName: winner.name, scores,
    summary: buildSummary(room),
    timeout: MATCH_OVER_MS / 1000,
  });
  emitRoom(room);
  schedule(room, MATCH_OVER_MS, () => backToLobby(room, null));
}

/** The MVP screen stays up until every knight clicked "Play Again / Return to Lobby" (or the timeout hits). */
function checkReturn(room) {
  if (room.phase !== 'over') return;
  if (humansOf(room).every((p) => room.returned.has(p.id))) backToLobby(room, null);
}

function backToLobby(room, message) {
  clearTimers(room);
  removeBots(room);
  room.inMatch = false;
  room.phase = 'lobby';
  room.round = 0;
  room.map = null;
  room.mapType = null;
  room.projectiles = [];
  room.fires = [];
  room.pending.clear();
  room.returned = new Set();
  room.lastDeath = null;
  room.koth = null;
  for (const p of room.players.values()) {
    p.score = 0;
    p.streak = 0;
    p.up = {};
    p.rerollBank = 0; p.freeRerolls = 0;
    p.active = null;
    p.stats = computeStats(p.up, p.active);
    p.mstats = newMatchStats();
    p.airUntil = 0;
    p.hp = p.stats.maxHp;
    p.alive = true;
    p.burning = false;
    p.offers = null;
    const sp = spawnFor(p.slot);
    p.spawn = sp;
    p.x = sp.x; p.z = sp.z; p.rot = sp.rot;
  }
  if (message) io.to(room.code).emit('toast', message);
  emitRoom(room);
}

/* ------------------------------------------------------------------ */
/* Combat                                                             */
/* ------------------------------------------------------------------ */
/** Remember how the latest death happened (feeds the slow-mo finisher) and credit the kill. */
function recordDeath(room, victim, killerId, kind, x, z) {
  room.lastDeath = { victimId: victim.id, killerId: killerId || null, kind, x: r2(x), z: r2(z), at: Date.now() };
  if (killerId && killerId !== victim.id) {
    const k = room.players.get(killerId);
    if (k) k.mstats.kills++;
  }
}

/** Second Wind: a fatal blow leaves the knight on 20% health (limited charges per round). */
function deathSave(room, p) {
  const s = p.stats;
  if (!s.secondWind || (p.winds || 0) >= s.secondWind) return false;
  p.winds = (p.winds || 0) + 1;
  p.hp = Math.max(1, Math.round(s.maxHp * 0.2));
  io.to(room.code).emit('secondWind', { t: p.id, x: r2(p.x), z: r2(p.z) });
  return true;
}

function applyDamage(room, atk, tgt, dmg, dx, dz, kind) {
  if (!tgt.alive) return;
  // Executioner's Axe: bonus damage against wounded foes.
  if (atk && atk.id !== tgt.id && kind !== 'thorns' && atk.stats.exec > 0 && tgt.hp / tgt.stats.maxHp < 0.4) dmg *= atk.stats.execMul;
  // Guardian's Aegis: swallow one direct hit completely (no damage, knockback or chill).
  const now = Date.now();
  if (atk && atk.id !== tgt.id && kind !== 'thorns' && now < atk.cryUntil) dmg *= atk.cryMul;      // War Cry: hit harder
  if (atk && atk.id !== tgt.id && kind !== 'thorns' && now < (atk.powerUntil || 0)) dmg *= ORB_POWER_MUL;   // Power orb
  const direct = !!(atk && atk.id !== tgt.id && (kind === 'melee' || kind === 'proj'));
  let crit = false;
  if (direct && atk.stats.frenzy > 0) {
    if (now > atk.rageUntil) atk.rage = 0;
    dmg *= 1 + atk.stats.frenzyPer * atk.rage;                  // Blood Frenzy: rage built by earlier hits
  }
  if (direct && atk.stats.keen > 0 && Math.random() < atk.stats.critChance) { crit = true; dmg *= atk.stats.critMul; }   // Keen Edge
  if (tgt.stats.aegis > 0 && kind !== 'thorns' && now >= tgt.wardReadyAt) {
    tgt.wardReadyAt = now + tgt.stats.aegisCd * 1000;
    io.to(room.code).emit('ward', { t: tgt.id, x: r2(tgt.x), z: r2(tgt.z) });
    if (tgt.stats.evoStormward && atk && atk.id !== tgt.id && atk.alive) {          // Stormward: the ward answers with lightning
      const ddx = atk.x - tgt.x, ddz = atk.z - tgt.z, dd = Math.hypot(ddx, ddz) || 1;
      io.to(room.code).emit('bolt', { a: tgt.id, t: atk.id, x1: r2(tgt.x), z1: r2(tgt.z), x2: r2(atk.x), z2: r2(atk.z) });
      applyDamage(room, tgt, atk, 9, ddx / dd, ddz / dd, 'bolt');
    }
    return;
  }
  dmg *= tgt.stats.dmgTaken;   // Iron Stance
  if (now < tgt.cryUntil) dmg *= tgt.cryDef;   // War Cry: take less
  if (tgt.shieldHp > 0 && now < tgt.shieldUntil && kind !== 'thorns') {            // Shield orb: soaks damage first
    const soak = Math.min(tgt.shieldHp, dmg);
    tgt.shieldHp -= soak; dmg -= soak;
    io.to(room.code).emit('orbShield', { t: tgt.id, x: r2(tgt.x), z: r2(tgt.z), left: Math.ceil(tgt.shieldHp) });
    if (dmg <= 0.01) return;
  }
  tgt.hitAt = now;
  if (room.curse && atk && room.curse.id === atk.id && atk.id !== tgt.id && kind === 'melee' && now >= room.curse.lockUntil) passCurse(room, tgt, atk, now, 'hit');   // Hot Crown: tag!
  if (direct && atk.stats.frenzy > 0) { atk.rage = Math.min(atk.stats.frenzyMax, atk.rage + 1); atk.rageUntil = now + 4000; }
  const dealt = Math.min(dmg, tgt.hp);
  tgt.hp = Math.max(0, tgt.hp - dmg);

  // match-wide statistics (MVP screen)
  tgt.mstats.damageTaken += dealt;
  if (tgt.hp > 0) tgt.mstats.hitsSurvived++;
  if (atk && atk.id !== tgt.id) {
    atk.mstats.totalDamageDealt += dealt;
    tgt.lastAttacker = atk.id;
    tgt.lastAttackAt = Date.now();
  }

  let heal = 0;
  if (atk && atk.alive && atk.stats.lifesteal > 0 && kind !== 'thorns') {
    heal = dmg * atk.stats.lifesteal * (atk.stats.evoBloodletter && tgt.hp / tgt.stats.maxHp < 0.4 ? 2 : 1);   // Bloodletter
    atk.hp = Math.min(atk.stats.maxHp, atk.hp + heal);
  }

  // Knockback: big knights resist it, Heavy Anchor cuts it (x0.4 per stack), Gust Slash multiplies it (+100% per stack).
  let kb = (kind === 'hook' ? 0 : kind === 'bash' ? atk.stats.bashKb : kind === 'slam' ? atk.stats.slamKb : kind === 'arrow' ? 5 : kind === 'proj' ? 6 : kind === 'horn' ? atk.stats.hornKb : kind === 'bolt' ? 4 : kind === 'nova' ? 14 : BASE.knock) / tgt.stats.size;
  kb *= tgt.stats.kbIn;
  if (atk) kb *= atk.stats.kbOut;
  const frosty = !!(atk && atk.id !== tgt.id && kind !== 'thorns' && atk.stats.frost > 0);
  io.to(room.code).emit('hit', {
    a: atk ? atk.id : null, t: tgt.id,
    d: Math.round(dmg), heal: Math.round(heal),
    x: r2(tgt.x), z: r2(tgt.z),
    kx: r2(dx * kb), kz: r2(dz * kb),
    k: kind, c: crit ? 1 : 0,
    // Frostbite Edge: the victim's client slows itself (sp = slow fraction, sd = seconds)
    sp: frosty ? r2(atk.stats.frostSlow) : 0, sd: frosty ? r2(atk.stats.frostDur) : 0,
  });

  if (frosty) { const on = now < (tgt.slowUntil || 0); tgt.slowK = on ? Math.min(tgt.slowK || 1, 1 - atk.stats.frostSlow) : 1 - atk.stats.frostSlow; tgt.slowUntil = Math.max(tgt.slowUntil || 0, now + atk.stats.frostDur * 1000); }   // tracked for everyone: bots use it, the status icon shows it
  if (tgt.isBot) {                                       // bots have no client to apply the knockback for them
    tgt.kbx = (tgt.kbx || 0) + dx * kb; tgt.kbz = (tgt.kbz || 0) + dz * kb;
  }

  if ((kind === 'melee' || (kind === 'proj' && atk && atk.stats.evoDragonbreath)) && atk && atk.id !== tgt.id && atk.stats.dragonblade) {
    tgt.burnUntil = now + 3000;
    tgt.burnBy = atk.id;
  }

  if (tgt.hp <= 0 && !deathSave(room, tgt)) {
    tgt.alive = false;
    io.to(room.code).emit('kill', { t: tgt.id, a: atk ? atk.id : null, x: r2(tgt.x), z: r2(tgt.z) });
    recordDeath(room, tgt, atk ? atk.id : null, kind, tgt.x, tgt.z);
  }

  // Thorns: reflect part of MELEE damage back to the attacker.
  if (kind === 'melee' && atk && atk.id !== tgt.id && atk.alive && tgt.stats.thorns > 0) {
    const refl = dmg * tgt.stats.thorns * atk.stats.dmgTaken;
    const reflDealt = Math.min(refl, atk.hp);
    atk.hp = Math.max(0, atk.hp - refl);
    tgt.mstats.totalDamageDealt += reflDealt;
    atk.mstats.damageTaken += reflDealt;
    if (atk.hp > 0) atk.mstats.hitsSurvived++;
    io.to(room.code).emit('hit', {
      a: tgt.id, t: atk.id, d: Math.round(refl), heal: 0,
      x: r2(atk.x), z: r2(atk.z), kx: 0, kz: 0, k: 'thorns',
    });
    if (atk.hp <= 0 && !deathSave(room, atk)) {
      atk.alive = false;
      io.to(room.code).emit('kill', { t: atk.id, a: tgt.id, x: r2(atk.x), z: r2(atk.z) });
      recordDeath(room, atk, tgt.id, 'thorns', atk.x, atk.z);
    }
  }
}

function doSlash(room, p, rot) {
  const now = Date.now();
  if (room.phase !== 'fight' || !p.alive || now < p.stunUntil) return;
  const s = p.stats;
  if (now - p.lastSlash < s.attackCd * 1000 * 0.8) return; // cooldown validation (with latency slack)
  p.lastSlash = now;
  p.rot = rot;

  io.to(room.code).emit('slashFx', { id: p.id, rot: r2(rot), reach: r2(s.reach), scale: r2(s.swordScale), cd: r2(s.attackCd), gust: s.gust });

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
  if (s.javelin > 0 && p.alive) {
    p.swings = (p.swings + 1) % JAVELIN_EVERY;
    if (p.swings === 0) {
      room.projectiles.push({
        id: room.nextId++, owner: p.id, javelin: true,
        x: p.x + fx * 1.0, z: p.z + fz * 1.0,
        vx: fx * JAVELIN_SPEED, vz: fz * JAVELIN_SPEED,
        life: JAVELIN_RANGE / JAVELIN_SPEED,
        dmg: s.javelinDmg,
        hit: new Set(),   // pierces: each knight is hit once
      });
    }
  }
  checkRoundEnd(room);
}

/** War Horn: blast every foe around the spot the dash started from. */
function warHorn(room, p, x, z) {
  const s = p.stats;
  io.to(room.code).emit('horn', { id: p.id, x: r2(x), z: r2(z), r: r2(s.hornR) });
  for (const t of room.players.values()) {
    if (t === p || !t.alive) continue;
    const dx = t.x - x, dz = t.z - z, d = Math.hypot(dx, dz);
    if (d > s.hornR + 0.55 * t.stats.size) continue;
    const ux = d > 0.001 ? dx / d : Math.sin(p.rot), uz = d > 0.001 ? dz / d : Math.cos(p.rot);
    applyDamage(room, p, t, s.hornDmg, ux, uz, 'horn');
  }
}

/** Control effects used by the active abilities. */
function stunKnight(room, t, sec) {
  t.stunUntil = Date.now() + sec * 1000;
  io.to(room.code).emit('stun', { t: t.id, d: r2(sec) });
}
function slowKnight(room, t, k, sec) {
  const now = Date.now();
  const on = now < (t.slowUntil || 0);
  t.slowK = on ? Math.min(t.slowK || 1, 1 - k) : 1 - k;
  t.slowUntil = Math.max(t.slowUntil || 0, now + sec * 1000);
  io.to(room.code).emit('slow', { t: t.id, k: r2(k), d: r2(sec) });
}
const wardUp = (t, now) => t.stats.aegis > 0 && now >= t.wardReadyAt;

/** Q: the equipped active ability (Shield Bash / War Cry / Ground Slam). */
function doAbility(room, p, rot) {
  const now = Date.now(), s = p.stats;
  if (room.phase !== 'fight' || !p.alive || !s.abId || now < p.abilityAt || now < p.stunUntil) return;
  if (!isNum(rot)) rot = p.rot;
  p.abilityAt = now + s.abCd * 1000;
  p.rot = rot;
  const fx = Math.sin(rot), fz = Math.cos(rot);
  const base = { id: p.id, k: s.abId, x: r2(p.x), z: r2(p.z), rot: r2(rot), cd: r2(s.abCd) };
  if (s.abId === 'shieldbash') {
    io.to(room.code).emit('ability', Object.assign(base, { r: s.bashReach }));
    for (const t of room.players.values()) {
      if (t === p || !t.alive || now < t.airUntil) continue;
      const dx = t.x - p.x, dz = t.z - p.z, d = Math.hypot(dx, dz);
      if (d > s.bashReach + 0.55 * t.stats.size) continue;
      let ux = fx, uz = fz;
      if (d > 0.001) { ux = dx / d; uz = dz / d; if (Math.acos(clamp(ux * fx + uz * fz, -1, 1)) > 0.85) continue; }
      const warded = wardUp(t, now);
      applyDamage(room, p, t, s.bashDmg, ux, uz, 'bash');
      if (t.alive && !warded) stunKnight(room, t, s.bashStun);
    }
    if (s.evoAegisBash) p.wardReadyAt = 0;
  } else if (s.abId === 'warcry') {
    p.cryUntil = now + s.cryDur * 1000;
    p.cryMul = 1 + s.cryDmg; p.cryDef = s.cryDef;
    io.to(room.code).emit('ability', Object.assign(base, { r: s.crySlowR, dur: s.cryDur }));
    for (const t of room.players.values()) {
      if (t === p || !t.alive) continue;
      if (Math.hypot(t.x - p.x, t.z - p.z) <= s.crySlowR + 0.55 * t.stats.size) slowKnight(room, t, s.crySlow, s.crySlowDur);
    }
    if (s.evoRally) warHorn(room, p, p.x, p.z);
  } else if (s.abId === 'groundslam') {
    io.to(room.code).emit('ability', Object.assign(base, { r: s.slamR }));
    for (const t of room.players.values()) {
      if (t === p || !t.alive || now < t.airUntil) continue;
      const dx = t.x - p.x, dz = t.z - p.z, d = Math.hypot(dx, dz);
      if (d > s.slamR + 0.55 * t.stats.size) continue;
      const ux = d > 0.001 ? dx / d : fx, uz = d > 0.001 ? dz / d : fz;
      const warded = wardUp(t, now);
      applyDamage(room, p, t, s.slamDmg, ux, uz, 'slam');
      if (t.alive && !warded) slowKnight(room, t, s.slamSlow, s.slamSlowDur);
    }
    if (s.slamFire > 0) {                                // Magma Slam: a ring of fire
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * TAU + rot;
        room.fires.push({ id: room.nextId++, owner: p.id, x: p.x + Math.sin(a) * s.slamR * 0.75, z: p.z + Math.cos(a) * s.slamR * 0.75, r: 1.0, dps: s.slamFire, expire: now + 3200 });
      }
    }
  }
  checkRoundEnd(room);
}

function doDash(room, p, rot) {
  const now = Date.now();
  if (room.phase !== 'fight' || !p.alive || now < p.stunUntil) return;
  const s = p.stats;
  if (now < p.airUntil - 250) return;        // no second dash while still mid-leap
  if (now - p.lastDash < 100) return;
  // Dash charges refill one per cooldown. The 0.8 threshold is the same latency slack as before.
  p.dashCharges = Math.min(s.dashCharges, p.dashCharges + (now - p.dashStamp) / (s.dashCd * 1000));
  p.dashStamp = now;
  if (p.dashCharges < 0.8) return;
  p.dashCharges -= 1;
  p.lastDash = now;
  p.mstats.dashesUsed++;
  const ox = p.x, oz = p.z;

  if (s.leap > 0) {
    // Heroic Leap replaces the dash. The client drives the parabolic arc; the server only has to know that this
    // knight is AIRBORNE until the jump ends, so abyss / lava checks are suspended meanwhile (+ small latency slack).
    p.rot = rot;
    p.airUntil = now + s.leapDur * 1000 + 150;
    io.to(room.code).emit('leapFx', { id: p.id, rot: r2(rot), x: r2(p.x), z: r2(p.z), dur: s.leapDur, dist: r2(s.leapDist) });
  } else if (s.blink > 0) {
    const fx = Math.sin(rot), fz = Math.cos(rot);
    const sx = p.x, sz = p.z;
    // Blink ignores pillars on the way, but never lands inside one or in a deadly hazard.
    const dest = blinkDestination(room.map, sx, sz, sx + fx * s.dashDist, sz + fz * s.dashDist, 0.55 * s.size);
    const ex = dest.x, ez = dest.z;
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

  if (s.horn > 0) {
    warHorn(room, p, ox, oz);
    checkRoundEnd(room);
  }
}

function stepProjectiles(room, dt) {
  for (let i = room.projectiles.length - 1; i >= 0; i--) {
    const pr = room.projectiles[i];
    pr.x += pr.vx * dt;
    pr.z += pr.vz * dt;
    pr.life -= dt;
    const block = projectileBlock(room.map, pr.x, pr.z);
    let remove = pr.life <= 0 || !!block;
    if (block === 'pillar') io.to(room.code).emit('projBlock', { x: r2(pr.x), z: r2(pr.z) });
    if (!remove) {
      const spd = Math.hypot(pr.vx, pr.vz) || 1;
      for (const t of room.players.values()) {
        if (!t.alive || t.id === pr.owner || (pr.hit && pr.hit.has(t.id))) continue;
        if (Math.hypot(t.x - pr.x, t.z - pr.z) < 0.75 + 0.5 * t.stats.size) {
          applyDamage(room, room.players.get(pr.owner) || null, t, pr.dmg, pr.vx / spd, pr.vz / spd, 'proj');
          if (pr.hit) { pr.hit.add(t.id); continue; }
          remove = true;
          break;
        }
      }
    }
    if (remove) room.projectiles.splice(i, 1);
  }
}

/** Authoritative ring-out / lava detection for the active layout. */
/* ------------------------------------------------------------------ */
/* Map events (arrow rain / earthquake) and Grappling Hook             */
/* ------------------------------------------------------------------ */
const EVENT_CHANCE = 0.8, EVENT_MIN_MS = 9000, EVENT_MAX_MS = 20000;
const ARROW_WARN_MS = 1400, ARROW_R = 1.5, ARROW_DMG = 12, ARROW_COUNT = 15;
const QUAKE_WARN_MS = 2400, QUAKE_R = 2.1;
const WIND_WARN_MS = 1600, WIND_MS = 5000, WIND_SPEED = 3.6;                  // gale: drifts everyone (applied by each client, like ice and belts)
const WILD_WARN_MS = 1800, WILD_STEPS = 8, WILD_STEP_MS = 500, WILD_ROW = 3.0, WILD_R = 1.7, WILD_DPS = 9, WILD_LIFE_MS = 2200;   // a wall of flames sweeping across

/** A random point of solid, walkable floor (not a hazard, not inside a solid), or null. */
function floorPoint(map, margin = 0) {
  for (let i = 0; i < 80; i++) {
    const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * (ARENA_R - 2 - margin);
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    if (hazardAt(map, x, z)) continue;
    const c = constrain(map, x, z, 0.55);
    if (Math.hypot(c.x - x, c.z - z) > 1e-6) continue;
    return { x: r2(x), z: r2(z) };
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Power orbs: glowing pickups drop into the arena mid-round and the  */
/* knights fight over them.                                           */
/* ------------------------------------------------------------------ */
const ORB_FIRST_MS = 5000, ORB_MIN_MS = 6500, ORB_MAX_MS = 10500, ORB_LIFE_MS = 15000, ORB_MAX = 2, ORB_PICK_R = 1.15;
const ORB_HEAL = 35, ORB_POWER_MUL = 1.6, ORB_POWER_MS = 7000, ORB_HASTE_MUL = 1.4, ORB_HASTE_MS = 6000, ORB_SHIELD_HP = 30, ORB_SHIELD_MS = 9000;
const ORB_BOMB_R = 4.2, ORB_BOMB_DMG = 16;
const ORB_KINDS = [
  { k: 'heal', w: 26 }, { k: 'power', w: 24 }, { k: 'haste', w: 22 }, { k: 'shield', w: 16 }, { k: 'bomb', w: 12 },
];
function rollOrbKind() {
  let t = Math.random() * ORB_KINDS.reduce((a, o) => a + o.w, 0);
  for (const o of ORB_KINDS) { if ((t -= o.w) <= 0) return o.k; }
  return 'heal';
}
function takeOrb(room, p, o, now) {
  const x = r2(o.x), z = r2(o.z);
  io.to(room.code).emit('orbTake', { i: o.id, by: p.id, k: o.k, x, z, v: o.k === 'heal' ? Math.round(Math.min(ORB_HEAL, p.stats.maxHp - p.hp)) : 0 });
  if (o.k === 'heal') p.hp = Math.min(p.stats.maxHp, p.hp + ORB_HEAL);
  else if (o.k === 'power') p.powerUntil = now + ORB_POWER_MS;
  else if (o.k === 'haste') p.hasteUntil = now + ORB_HASTE_MS;
  else if (o.k === 'shield') { p.shieldHp = ORB_SHIELD_HP; p.shieldUntil = now + ORB_SHIELD_MS; }
  else if (o.k === 'bomb') {
    for (const t of room.players.values()) {
      if (t === p || !t.alive) continue;
      const dx = t.x - o.x, dz = t.z - o.z, d = Math.hypot(dx, dz);
      if (d < ORB_BOMB_R + 0.55 * t.stats.size) applyDamage(room, p, t, ORB_BOMB_DMG, d ? dx / d : 1, d ? dz / d : 0, 'nova');
    }
  }
}
function stepOrbs(room, now) {
  if (!room.map) return;
  room.orbs = room.orbs.filter((o) => now < o.expire);
  if (now >= room.orbNext && room.orbs.length < ORB_MAX) {
    for (let tries = 0; tries < 12; tries++) {
      const pt = floorPoint(room.map, 2);
      if (!pt) break;
      if (room.orbs.some((o) => Math.hypot(o.x - pt.x, o.z - pt.z) < 5)) continue;
      room.orbs.push({ id: ++room.orbSeq, k: rollOrbKind(), x: pt.x, z: pt.z, expire: now + ORB_LIFE_MS });
      break;
    }
    room.orbNext = now + ORB_MIN_MS + Math.random() * (ORB_MAX_MS - ORB_MIN_MS);
  }
  for (const o of room.orbs.slice()) {
    let taker = null, bd = Infinity;
    for (const p of room.players.values()) {
      if (!p.alive || now < p.airUntil) continue;                       // flying knights fly over it
      const d = Math.hypot(p.x - o.x, p.z - o.z);
      if (d < ORB_PICK_R + 0.3 * p.stats.size && d < bd) { taker = p; bd = d; }
    }
    if (taker) { room.orbs.splice(room.orbs.indexOf(o), 1); takeOrb(room, taker, o, now); }
  }
}

/* ------------------------------------------------------------------ */
/* Hot Crown mode: one knight carries a cursed, ticking crown. Land a */
/* melee hit on someone to pass it on, or it blows up in your face.   */
/* ------------------------------------------------------------------ */
const CURSE_FIRST_MS = 10000, CURSE_PASS_MS = 8000, CURSE_LOCK_MS = 700, CURSE_SELF_DMG = 32, CURSE_BLAST_R = 3.6, CURSE_BLAST_DMG = 13, CURSE_SPEED = 1.2;
const botSpeedMul = (room, p, now) => (now < (p.hasteUntil || 0) ? ORB_HASTE_MUL : 1) * (room.curse && room.curse.id === p.id ? CURSE_SPEED : 1);
function passCurse(room, to, from, now, why) {
  room.curse = { id: to.id, fuseAt: now + CURSE_PASS_MS, lockUntil: now + CURSE_LOCK_MS };
  io.to(room.code).emit('curseMove', { to: to.id, from: from ? from.id : null, x: r2(to.x), z: r2(to.z), why });
}
function nearestAliveFoe(room, p) {
  let best = null, bd = Infinity;
  for (const t of room.players.values()) {
    if (t === p || !t.alive) continue;
    const d = Math.hypot(t.x - p.x, t.z - p.z);
    if (d < bd) { bd = d; best = t; }
  }
  return best;
}
function stepCurse(room, now) {
  const c = room.curse;
  if (!c) return;
  const holder = room.players.get(c.id);
  if (!holder) { room.curse = null; return; }
  if (!holder.alive) {                                           // the carrier fell (lava, abyss, a blade): it jumps to the nearest knight
    const nx = nearestAliveFoe(room, holder);
    if (nx) passCurse(room, nx, holder, now, 'death'); else room.curse = null;
    return;
  }
  if (now < c.fuseAt) return;
  // BOOM
  io.to(room.code).emit('curseBlast', { t: holder.id, x: r2(holder.x), z: r2(holder.z), r: CURSE_BLAST_R });
  for (const t of room.players.values()) {
    if (t === holder || !t.alive) continue;
    const dx = t.x - holder.x, dz = t.z - holder.z, d = Math.hypot(dx, dz);
    if (d < CURSE_BLAST_R + 0.55 * t.stats.size) applyDamage(room, null, t, CURSE_BLAST_DMG, d ? dx / d : 1, d ? dz / d : 0, 'nova');
  }
  applyDamage(room, null, holder, CURSE_SELF_DMG, 0, 0, 'curse');
  const nx = nearestAliveFoe(room, holder);
  if (nx) passCurse(room, nx, holder, now, 'blast'); else room.curse = null;
}

function stepEvents(room, now) {
  const map = room.map, ev = room.ev;
  if (!map) return;
  // pending arrow impacts
  if (room.shots.length) {
    const due = room.shots.filter((s) => s.at <= now);
    if (due.length) {
      room.shots = room.shots.filter((s) => s.at > now);
      for (const s of due) {
        for (const p of room.players.values()) {
          if (!p.alive) continue;
          const dx = p.x - s.x, dz = p.z - s.z, d = Math.hypot(dx, dz);
          if (d < ARROW_R + 0.4 * p.stats.size) applyDamage(room, null, p, ARROW_DMG, d > 0.01 ? dx / d : 1, d > 0.01 ? dz / d : 0, 'arrow');
        }
      }
    }
  }
  if (!ev) return;
  if (ev.kind === 'arrows' && !ev.fired && now >= ev.at) {
    ev.fired = true;
    const shots = [];
    for (let i = 0; i < ARROW_COUNT; i++) {
      const pt = floorPoint(map);
      if (!pt) continue;
      const d = (ARROW_WARN_MS + i * 170) / 1000;
      shots.push({ x: pt.x, z: pt.z, d: r2(d) });
      room.shots.push({ x: pt.x, z: pt.z, at: now + d * 1000 });
    }
    io.to(room.code).emit('mapEvent', { kind: 'arrows', shots, warn: ARROW_WARN_MS / 1000, r: ARROW_R });
  } else if (ev.kind === 'wind') {
    if (!ev.fired && now >= ev.at) {
      ev.fired = true;
      const a = Math.random() * Math.PI * 2;
      room.wind = { dx: Math.sin(a), dz: Math.cos(a), start: now + WIND_WARN_MS, end: now + WIND_WARN_MS + WIND_MS, speed: WIND_SPEED };
      io.to(room.code).emit('mapEvent', { kind: 'wind', dx: r2(Math.sin(a)), dz: r2(Math.cos(a)), warn: WIND_WARN_MS / 1000, dur: WIND_MS / 1000, speed: WIND_SPEED });
    }
  } else if (ev.kind === 'wildfire') {
    if (!ev.fired && now >= ev.at) {
      ev.fired = true; ev.step = 0; ev.nextAt = now + WILD_WARN_MS; ev.ang = Math.random() * Math.PI * 2;
      io.to(room.code).emit('mapEvent', { kind: 'wildfire', ang: r2(ev.ang), warn: WILD_WARN_MS / 1000, start: -WILD_ROW * (WILD_STEPS - 1) / 2 });
    } else if (ev.fired && ev.step < WILD_STEPS && now >= ev.nextAt) {
      const ux = Math.sin(ev.ang), uz = Math.cos(ev.ang);                       // direction of travel; wx,wz = across it
      const s = -WILD_ROW * (WILD_STEPS - 1) / 2 + ev.step * WILD_ROW;
      for (let l = -10.5; l <= 10.6; l += WILD_ROW) {
        const x = ux * s + uz * l, z = uz * s - ux * l;
        if (hazardAt(map, x, z)) continue;
        const c = constrain(map, x, z, 0.55);
        if (Math.hypot(c.x - x, c.z - z) > 1e-6) continue;
        room.fires.push({ id: room.nextId++, owner: null, x, z, r: WILD_R, dps: WILD_DPS, expire: now + WILD_LIFE_MS });
      }
      ev.step++; ev.nextAt = now + WILD_STEP_MS;
    }
  } else if (ev.kind === 'quake') {
    if (!ev.fired && now >= ev.at) {
      ev.fired = true;
      const spots = [];
      for (let i = 0; i < 2; i++) {
        for (let t = 0; t < 30; t++) {
          const pt = floorPoint(map);
          if (pt && spots.every((s) => Math.hypot(s.x - pt.x, s.z - pt.z) > QUAKE_R * 2.6)) { spots.push({ x: pt.x, z: pt.z, r: QUAKE_R }); break; }
        }
      }
      if (!spots.length) { room.ev = null; return; }
      ev.spots = spots; ev.breakAt = now + QUAKE_WARN_MS;
      io.to(room.code).emit('mapEvent', { kind: 'quake', spots, warn: QUAKE_WARN_MS / 1000 });
    } else if (ev.fired && ev.spots && ev.breakAt && now >= ev.breakAt) {
      map.holes = (map.holes || []).concat(ev.spots);
      room.fires = room.fires.filter((f) => !hazardAt(map, f.x, f.z));
      io.to(room.code).emit('quakeBreak', { holes: ev.spots });
      ev.breakAt = 0;
    }
  }
}

/** Grappling Hook: yank the foe in the aimed direction straight to the thrower. Anything between them is crossed, lava included. */
function doHook(room, p, rot) {
  const now = Date.now(), s = p.stats;
  if (room.phase !== 'fight' || !p.alive || !s.grapple || now < p.hookAt || now < p.stunUntil) return;
  p.rot = rot;
  const fx = Math.sin(rot), fz = Math.cos(rot);
  let best = null, bd = Infinity;
  for (const t of room.players.values()) {
    if (t === p || !t.alive || now < t.airUntil) continue;
    const dx = t.x - p.x, dz = t.z - p.z, fwd = dx * fx + dz * fz, perp = Math.abs(dx * fz - dz * fx);
    if (fwd < 1.5 || fwd > s.hookRange || perp > 0.9 * t.stats.size + 0.45) continue;
    let blocked = false;                                  // walls / pillars / crates stop the chain
    const d = Math.hypot(dx, dz);
    for (let k = 1; k < d / 0.5 && !blocked; k++) blocked = !!projectileBlock(room.map, p.x + (dx / d) * k * 0.5, p.z + (dz / d) * k * 0.5);
    if (!blocked && fwd < bd) { best = t; bd = fwd; }
  }
  p.hookAt = now + s.hookCd * 1000 * (best ? 1 : 0.4);   // a miss recovers faster
  const ev = { a: p.id, t: best ? best.id : null, x1: r2(p.x), z1: r2(p.z), x2: r2(best ? best.x : p.x + fx * s.hookRange * 0.8), z2: r2(best ? best.z : p.z + fz * s.hookRange * 0.8), cd: r2(s.hookCd * (best ? 1 : 0.4)), pull: 0, tx: 0, tz: 0 };
  if (best) {
    const dx = best.x - p.x, dz = best.z - p.z, d = Math.hypot(dx, dz) || 1;
    const stop = 0.55 * p.stats.size + 0.55 * best.stats.size + 0.5;
    const warded = best.stats.aegis > 0 && now >= best.wardReadyAt;
    if (!warded && best.isBot) best.forced = { sx: best.x, sz: best.z, tx: p.x + (dx / d) * stop, tz: p.z + (dz / d) * stop, t0: now, dur: 340 };
    if (!warded) { ev.pull = 1; ev.tx = r2(p.x + (dx / d) * stop); ev.tz = r2(p.z + (dz / d) * stop); }
    io.to(room.code).emit('hook', ev);
    applyDamage(room, p, best, s.hookDmg, -dx / d, -dz / d, 'hook');   // sets lastAttacker: a pulled-in death is credited to the hooker
    return;
  }
  io.to(room.code).emit('hook', ev);
}

function stepHazards(room) {
  const map = room.map;
  if (!map || (!['bridge', 'lava_pit', 'sunken_ruins', 'battlements'].includes(map.type) && !(map.holes && map.holes.length))) return;
  const now = Date.now();
  for (const p of room.players.values()) {
    if (!p.alive) continue;
    if (now < p.airUntil) continue;            // Heroic Leap: airborne knights clear lava / gaps until they land
    const kind = hazardAt(map, p.x, p.z);
    if (!kind) continue;
    p.hp = 0;
    p.alive = false;
    p.burning = false;
    p.mstats.environmentalDeaths++;
    if (kind === 'lava') p.mstats.lavaDeaths++; else p.mstats.abyssDeaths++;
    // knocked in by someone in the last few seconds? they get the kill
    const killer = p.lastAttacker && now - p.lastAttackAt < 4000 ? p.lastAttacker : null;
    io.to(room.code).emit('fall', { t: p.id, x: r2(p.x), z: r2(p.z), k: kind });
    recordDeath(room, p, killer, kind, p.x, p.z);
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
      const fo = room.players.get(owner);
      if (fo && fo.stats.evoDragonDash) { p.burnUntil = now + 3000; p.burnBy = owner; }   // Dragon Dash: the trail ignites foes
      const dmg = best * dt * p.stats.dmgTaken;
      const dealt = Math.min(dmg, p.hp);
      p.hp = Math.max(0, p.hp - dmg);
      p.mstats.damageTaken += dealt;
      const o = room.players.get(owner);
      if (o) o.mstats.totalDamageDealt += dealt;
      if (o && o.alive && o.stats.lifesteal > 0) o.hp = Math.min(o.stats.maxHp, o.hp + dmg * o.stats.lifesteal);
      if (p.hp <= 0 && !deathSave(room, p)) {
        p.alive = false;
        io.to(room.code).emit('kill', { t: p.id, a: owner, x: r2(p.x), z: r2(p.z) });
        recordDeath(room, p, owner, 'fire', p.x, p.z);
      }
    }
  }
}

/** Legendary effects that run over time: Dragonfire burn, Storm Crown lightning, Phoenix rebirth. */

/* ------------------------------------------------------------------ */
/* Bots: server-driven knights that fill empty slots                    */
/* ------------------------------------------------------------------ */
const BOT_NAMES = ['🤖 Clank', '🤖 Rusty', '🤖 Tinplate', '🤖 Gearhart'];
const BOT_BAN = new Set(['blink', 'leap', 'grapple']);     // abilities that need a real client to steer them
const humansOf = (room) => [...room.players.values()].filter((p) => !p.isBot);

function addBots(room) {
  const used = new Set([...room.players.values()].map((p) => p.slot));
  const names = shuffle(BOT_NAMES.slice());
  let n = 1;
  for (let slot = 0; slot < MAX_PLAYERS && room.players.size < MAX_PLAYERS; slot++) {
    if (used.has(slot)) continue;
    const id = `bot-${room.code}-${n}`;
    const b = makePlayer(id, names[(n - 1) % names.length], slot);
    b.isBot = true;
    b.look = { helm: Math.floor(Math.random() * HELM_COUNT), armor: Math.floor(Math.random() * ARMOR_COUNT) };
    b.ai = { strafe: Math.random() < 0.5 ? 1 : -1, flipAt: 0, reactAt: 0, retreatUntil: 0, skill: 0.85 + Math.random() * 0.15 };
    room.players.set(id, b);
    n++;
  }
}
function removeBots(room) {
  for (const [id, p] of [...room.players]) if (p.isBot) room.players.delete(id);
}
function botPickUpgrade(offers, up = {}) {
  const ok = offers.filter((id) => !BOT_BAN.has(id));
  const pool = ok.length ? ok : offers;
  // a card that completes an evolution is the best pick
  const completes = pool.filter((id) => EVOLUTIONS.some((e) => (e.a === id && up[e.b] > 0 && !(up[e.a] > 0)) || (e.b === id && up[e.a] > 0 && !(up[e.b] > 0))));
  const best = completes.length ? completes : pool;
  return best[Math.floor(Math.random() * best.length)];
}
function botPicks(room) {
  for (const id of [...room.pending]) {
    const b = room.players.get(id);
    if (!b || !b.isBot || !b.offers) continue;
    schedule(room, 700 + Math.random() * 1500, () => {
      if (room.phase === 'upgrade' && room.pending.has(id) && b.offers) { applyPick(room, b, botPickUpgrade(b.offers, b.up)); onPicked(room); }
    });
  }
}

/** Would standing here hurt (hazard, fire, incoming arrows, a cracking floor, a sinking platform, a launch pad)? */
function botDanger(room, now, x, z) {
  const map = room.map;
  if (hazardAt(map, x, z)) return true;
  const m = map.type === 'bridge' ? 0.5 : 0.8;                       // keep clear of the edge: a single knock would send a bot over it
  if (hazardAt(map, x + m, z) || hazardAt(map, x - m, z) || hazardAt(map, x, z + m) || hazardAt(map, x, z - m)) return true;
  for (const pad of map.pads || []) if (Math.hypot(x - pad.x, z - pad.z) < pad.r + 0.6) return true;
  for (const f of room.fires) if (Math.hypot(x - f.x, z - f.z) < f.r + 0.7) return true;
  for (const s of room.shots) if (s.at - now < 1900 && Math.hypot(x - s.x, z - s.z) < ARROW_R + 0.8) return true;
  const ev = room.ev;
  if (ev && ev.kind === 'quake' && ev.spots && ev.breakAt) for (const s of ev.spots) if (Math.hypot(x - s.x, z - s.z) < s.r + 0.9) return true;
  if (map.type === 'sunken_ruins' && map.sinking !== null) {
    const d = Math.hypot(x, z);
    if (d >= map.innerR - 0.5) {
      const a = quadAngle(map.sinking), along = x * Math.sin(a) + z * Math.cos(a);
      if (Math.acos(clamp(along / d, -1, 1)) <= map.quadHalf + 0.15) return true;
    }
  }
  return false;
}

function stepBots(room, now, dt) {
  const map = room.map;
  if (!map) return;
  for (const p of room.players.values()) {
    if (!p.isBot || !p.alive) continue;
    if (now < p.stunUntil) continue;                          // stunned bots stand helpless
    const ai = p.ai, s = p.stats;
    const airborne = now < p.airUntil;
    let foe = null, fd = Infinity;
    for (const t of room.players.values()) {
      if (t === p || !t.alive) continue;
      const d = Math.hypot(t.x - p.x, t.z - p.z);
      if (d < fd) { fd = d; foe = t; }
    }
    let nx = p.x, nz = p.z;

    if (p.forced) {                                           // pulled by a hook / thrown by a catapult: a scripted flight
      const f = p.forced, k = clamp((now - f.t0) / f.dur, 0, 1), e = 1 - (1 - k) * (1 - k);
      nx = f.sx + (f.tx - f.sx) * e; nz = f.sz + (f.tz - f.sz) * e;
      if (k >= 1) p.forced = null;
      p.kbx = p.kbz = 0;
    } else if (room.koth && (!foe || (fd > s.reach + 1.5 && Math.hypot(room.koth.x - p.x, room.koth.z - p.z) > KOTH_ZONE_R * 0.6))) {
      // King of the Hill: head for the crown unless a foe is right here
      const k = room.koth, dx = k.x - p.x, dz = k.z - p.z, d = Math.hypot(dx, dz) || 1;
      let hx = dx / d, hz = dz / d;
      if (botDanger(room, now, p.x + hx * 1.2, p.z + hz * 1.2)) {
        let found = null;
        for (const off of [0.7, -0.7, 1.4, -1.4]) {
          const c = Math.cos(off), sn = Math.sin(off), tx = hx * c - hz * sn, tz = hx * sn + hz * c;
          if (!botDanger(room, now, p.x + tx * 1.2, p.z + tz * 1.2)) { found = { x: tx, z: tz }; break; }
        }
        if (found) { hx = found.x; hz = found.z; } else { hx = 0; hz = 0; }
      }
      const slow = (inTar(map, p.x, p.z) ? (map.tarSlow || 1) : 1) * (now < (p.slowUntil || 0) ? p.slowK : 1);
      const spd = s.speed * slow * ai.skill * 0.92 * botSpeedMul(room, p, now);
      nx += hx * spd * dt; nz += hz * spd * dt;
      if (foe) p.rot = Math.atan2(foe.x - p.x, foe.z - p.z); else p.rot = Math.atan2(dx, dz);
    } else if (foe) {
      const dx = foe.x - p.x, dz = foe.z - p.z, ang = Math.atan2(dx, dz);
      const ux = dx / (fd || 1), uz = dz / (fd || 1);
      const reach = s.reach * 1.0;
      if (now >= ai.flipAt) { ai.strafe = Math.random() < 0.5 ? 1 : -1; ai.flipAt = now + 700 + Math.random() * 1100; }
      // desired direction
      let mx = 0, mz = 0;
      let low = p.hp < s.maxHp * 0.3 && foe.hp > p.hp * 1.2 && now >= (ai.braveUntil || 0);
      if (low) {                                                                                  // hurt knights back off for a moment, then fight on
        if (!ai.fleeStart) ai.fleeStart = now;
        if (now - ai.fleeStart > 1500) { ai.braveUntil = now + 5000; ai.fleeStart = 0; low = false; }
      } else ai.fleeStart = 0;
      if (now < ai.retreatUntil || low) { mx = -ux; mz = -uz; }                                   // back off after a swing / when hurting
      else if (fd > reach * 0.9) { mx = ux + -uz * ai.strafe * 0.35; mz = uz + ux * ai.strafe * 0.35; }
      else if (fd < reach * 0.5) { mx = -ux * 0.6 + -uz * ai.strafe * 0.6; mz = -uz * 0.6 + ux * ai.strafe * 0.6; }
      else { mx = -uz * ai.strafe; mz = ux * ai.strafe; }                                         // circle the foe
      if (fd > reach + 2.2 && !low && room.orbs.length) {                                         // nobody to hit right now: grab a nearby orb
        let ob = null, od = 8.5;
        for (const o of room.orbs) { const d = Math.hypot(o.x - p.x, o.z - p.z); if (d < od && (o.k !== 'heal' || p.hp < s.maxHp * 0.85) && !botDanger(room, now, o.x, o.z)) { ob = o; od = d; } }
        if (ob) { mx = (ob.x - p.x) / od; mz = (ob.z - p.z) / od; }
      }
      if (room.curse && room.curse.id !== p.id && !low) {                                           // Hot Crown: keep away from the carrier
        const cp = room.players.get(room.curse.id);
        if (cp && cp.alive) { const cdx = p.x - cp.x, cdz = p.z - cp.z, cd = Math.hypot(cdx, cdz) || 1; if (cd < 5) { mx = cdx / cd + -cdz / cd * ai.strafe * 0.4; mz = cdz / cd + cdx / cd * ai.strafe * 0.4; } }
      }
      let ml = Math.hypot(mx, mz) || 1; mx /= ml; mz /= ml;
      // pick the first safe heading (straight, then fanning out); escape when already standing in danger
      const inDanger = botDanger(room, now, p.x, p.z);
      let best = null;
      for (const off of [0, 0.7, -0.7, 1.4, -1.4, 2.1, -2.1, Math.PI]) {
        const c = Math.cos(off), sn = Math.sin(off);
        const hx = mx * c - mz * sn, hz = mx * sn + mz * c;
        if (!botDanger(room, now, p.x + hx * 1.0, p.z + hz * 1.0) && !botDanger(room, now, p.x + hx * 2.0, p.z + hz * 2.0)) { best = { x: hx, z: hz }; break; }
      }
      if (!best && inDanger) {                                                                     // surrounded: run to the nearest safe-looking spot
        for (let k = 0; k < 16 && !best; k++) { const a = (k / 16) * Math.PI * 2, hx = Math.sin(a), hz = Math.cos(a); if (!botDanger(room, now, p.x + hx * 2.5, p.z + hz * 2.5)) best = { x: hx, z: hz }; }
      }
      if (best) {
        const slow = (inTar(map, p.x, p.z) ? (map.tarSlow || 1) : 1) * (now < (p.slowUntil || 0) ? p.slowK : 1);
        const spd = s.speed * slow * ai.skill * 0.92 * botSpeedMul(room, p, now);
        nx += best.x * spd * dt; nz += best.z * spd * dt;
      }
      // face the foe, swing when in reach
      p.rot = ang;
      if (fd < reach + 0.3 && now >= ai.reactAt && now - p.lastSlash >= s.attackCd * 1000 * (1.05 + Math.random() * 0.4)) {
        doSlash(room, p, ang);
        if (s.abId && now >= p.abilityAt && fd < (s.abId === 'warcry' ? 5 : s.abId === 'groundslam' ? s.slamR : s.bashReach) - 0.2) doAbility(room, p, ang);
        ai.retreatUntil = now + 250 + Math.random() * 250;
        ai.reactAt = now + 150 + Math.random() * 200;
      } else if (fd >= reach + 0.3) ai.reactAt = now + 220 + Math.random() * 200;               // reaction time after closing in
    }

    // outside forces: knockback, belts, gale
    if (!p.forced) {
      p.kbx = (p.kbx || 0) * Math.exp(-dt * 7); p.kbz = (p.kbz || 0) * Math.exp(-dt * 7);
      let ox = p.kbx, oz = p.kbz;
      if (!airborne && map.belts) for (const b of map.belts) if (Math.abs(p.x - b.x) <= b.hx && Math.abs(p.z - b.z) <= b.hz) { ox += b.dx * (map.beltSpeed || 0); oz += b.dz * (map.beltSpeed || 0); break; }
      const w = room.wind;
      if (w && now >= w.start && now < w.end) { const k = (airborne ? 0.4 : 1) * w.speed * clamp((now - w.start) / 500, 0, 1) * clamp((w.end - now) / 400, 0, 1); ox += w.dx * k; oz += w.dz * k; }
      nx += ox * dt; nz += oz * dt;
    }
    // soft collision with other knights
    for (const t of room.players.values()) {
      if (t === p || !t.alive || airborne) continue;
      const dx = nx - t.x, dz = nz - t.z, d = Math.hypot(dx, dz), min = 0.55 * (s.size + t.stats.size);
      if (d < min && d > 0.0001) { nx += (dx / d) * (min - d); nz += (dz / d) * (min - d); }
    }
    const c = constrain(map, nx, nz, 0.55 * s.size, airborne);
    p.x = c.x; p.z = c.z;
  }
}

function stepLegends(room, now, dt) {
  for (const p of room.players.values()) {
    p.regen = false;
    if (!p.alive) continue;

    // Blood Frenzy: the rage fades if you stop landing hits.
    if (p.rage > 0 && now > p.rageUntil) p.rage = 0;
    // Troll Blood: regenerate while nobody is hitting you.
    if (p.stats.troll > 0 && p.hp < p.stats.maxHp && now - p.hitAt >= p.stats.trollDelay && now >= p.burnUntil) {
      p.regen = true;
      p.hp = Math.min(p.stats.maxHp, p.hp + p.stats.trollHps * dt);
    }

    if (now < p.burnUntil) {
      p.burning = true;
      const dmg = 4 * dt * p.stats.dmgTaken;
      const dealt = Math.min(dmg, p.hp);
      p.hp = Math.max(0, p.hp - dmg);
      p.mstats.damageTaken += dealt;
      const src = room.players.get(p.burnBy);
      if (src) src.mstats.totalDamageDealt += dealt;
      if (p.hp <= 0 && !deathSave(room, p)) {
        p.alive = false;
        io.to(room.code).emit('kill', { t: p.id, a: p.burnBy, x: r2(p.x), z: r2(p.z) });
        recordDeath(room, p, p.burnBy, 'fire', p.x, p.z);
        continue;
      }
    }

    if (p.stats.stormcrown && now - room.fightAt >= 3000 && now >= p.boltAt) {
      let best = null, bd = 5.5;
      for (const t of room.players.values()) {
        const d = Math.hypot(t.x - p.x, t.z - p.z);
        if (t !== p && t.alive && d < bd) { best = t; bd = d; }
      }
      if (best) {                       // otherwise the charge stays ready until someone steps in range
        p.boltAt = now + p.stats.boltEvery;
        io.to(room.code).emit('bolt', { a: p.id, t: best.id, x1: r2(p.x), z1: r2(p.z), x2: r2(best.x), z2: r2(best.z) });
        applyDamage(room, p, best, 7, (best.x - p.x) / (bd || 1), (best.z - p.z) / (bd || 1), 'bolt');
      }
    }

    if (p.alive && p.stats.phoenix && !p.phoenixUsed && p.hp < p.stats.maxHp * 0.3) {
      p.phoenixUsed = true;
      p.burnUntil = 0;
      p.hp = Math.min(p.stats.maxHp, p.hp + p.stats.maxHp * p.stats.phoenixHeal);
      io.to(room.code).emit('phoenix', { t: p.id, x: r2(p.x), z: r2(p.z), r: p.stats.phoenixR });
      for (const t of room.players.values()) {
        const dx = t.x - p.x, dz = t.z - p.z, d = Math.hypot(dx, dz);
        if (t !== p && t.alive && d < p.stats.phoenixR + 0.55 * t.stats.size) applyDamage(room, p, t, p.stats.phoenixDmg, d ? dx / d : 1, d ? dz / d : 0, 'nova');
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
      stepBots(room, now, dt);
      stepProjectiles(room, dt);
      stepArena(room, now);
      stepEvents(room, now);
      stepOrbs(room, now);
      stepCurse(room, now);
      stepHazards(room);
      stepFires(room, now, dt);
      stepLegends(room, now, dt);
      stepKoth(room, now, dt);
      checkRoundEnd(room);
    }

    io.to(room.code).emit('state', {
      ps: [...room.players.values()].map((p) => ({
        i: p.id, x: r2(p.x), z: r2(p.z), r: r2(p.rot),
        f: p.stats.phoenix && !p.phoenixUsed ? 1 : 0,
        h: Math.ceil(p.hp), m: p.mired && p.alive ? 1 : 0, a: p.alive ? 1 : 0, b: p.burning ? 1 : 0,
        w: p.alive && p.stats.aegis > 0 && now >= p.wardReadyAt ? 1 : 0,
        j: p.stats.javelin > 0 ? JAVELIN_EVERY - p.swings : 0,   // swings left until the next javelin
        fz: p.alive && p.stats.frenzy > 0 && now <= p.rageUntil ? p.rage : 0,   // Blood Frenzy stacks
        rg: p.regen ? 1 : 0,                                                    // Troll Blood regenerating
        sl: p.alive && now < (p.slowUntil || 0) ? 1 : 0,                        // chilled / slowed
        st: p.alive && now < p.stunUntil ? 1 : 0,                               // stunned
        cr: p.alive && now < p.cryUntil ? 1 : 0,                                // War Cry active
        bp: p.alive && now < (p.powerUntil || 0) ? 1 : 0,                       // Power orb
        bh: p.alive && now < (p.hasteUntil || 0) ? 1 : 0,                       // Haste orb
        bs: p.alive && p.shieldHp > 0 && now < (p.shieldUntil || 0) ? Math.ceil(p.shieldHp) : 0,   // Shield orb HP left
      })),
      pr: room.projectiles.map((p) => ({ i: p.id, x: r2(p.x), z: r2(p.z), r: r2(Math.atan2(p.vx, p.vz)), t: p.javelin ? 1 : 0 })),
      kh: room.koth ? {
        h: room.koth.holder, c: room.koth.contested ? 1 : 0,
        p: Object.fromEntries([...room.players.keys()].map((id) => [id, Math.floor(room.koth.pts[id] || 0)])),
        t: Math.max(0, Math.ceil((room.koth.endAt - now) / 1000)),
        rs: Object.fromEntries(Object.entries(room.koth.respawn).filter(([, v]) => v).map(([id, v]) => [id, Math.max(0, Math.ceil((v - now) / 1000))])),
      } : null,
      ob: room.orbs.map((o) => ({ i: o.id, k: o.k, x: o.x, z: o.z, l: r2((o.expire - now) / 1000) })),
      cs: room.curse ? { i: room.curse.id, f: Math.max(0, Math.ceil((room.curse.fuseAt - now) / 1000)) } : null,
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
    evolutions: EVOLUTIONS,
    maxTier: MAX_TIER,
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
    joinRoomInternal(socket, room, cleanName(data && data.name), data && data.look);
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
    joinRoomInternal(socket, room, cleanName(data && data.name), data && data.look);
    reply({ ok: true, code: room.code, id: socket.id });
  });

  // Customize screen: change helmet / armor while in the lobby (the look is locked during a match).
  socket.on('setLook', (look) => {
    const room = roomOf(socket);
    const p = room && room.players.get(socket.id);
    if (!p || room.inMatch) return;
    p.look = cleanLook(look);
    emitRoom(room);
  });

  socket.on('startMatch', () => {
    const room = roomOf(socket);
    if (!room || room.inMatch || room.hostId !== socket.id) return;
    if (room.players.size < 2 && !room.botsOn) return;
    if (room.autoTimer) { clearTimeout(room.autoTimer); room.autoTimer = null; }
    startMatch(room);
  });

  // Host toggle: fill empty slots with bots when the match starts.
  socket.on('setBots', (on) => {
    const room = roomOf(socket);
    if (!room || room.inMatch || room.hostId !== socket.id) return;
    room.botsOn = !!on;
    emitRoom(room);
  });

  // Host toggle: 'classic' last-knight-standing, or 'koth' King of the Hill.
  socket.on('setMode', (m) => {
    const room = roomOf(socket);
    if (!room || room.inMatch || room.hostId !== socket.id) return;
    room.mode = m === 'koth' ? 'koth' : m === 'potato' ? 'potato' : 'classic';
    emitRoom(room);
  });

  socket.on('leaveRoom', () => removePlayer(socket));

  // "Play Again / Return to Lobby" on the MVP screen. The room goes back to the lobby once everyone clicked.
  socket.on('returnToLobby', () => {
    const room = roomOf(socket);
    if (!room || room.phase !== 'over') return;
    room.returned.add(socket.id);
    emitRoom(room);
    checkReturn(room);
  });

  // Relay of client-owned movement, with light sanity checks.
  socket.on('input', (d) => {
    const room = roomOf(socket);
    if (!room || room.phase !== 'fight' || !d) return;
    const p = room.players.get(socket.id);
    if (!p || !p.alive) return;
    const now = Date.now();
    if (now < p.ignoreUntil || now < p.stunUntil) return;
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
    // Hot tar is enforced here too: a knight who has been wading cannot cover ground faster than the slow allows.
    // (Dashes and fresh knockback are exempt, and the allowance is generous enough to absorb network jitter.)
    const map = room.map;
    if (now >= p.airUntil && now - p.lastDash > 500 && now - p.hitAt > 800 && inTar(map, p.x, p.z) && inTar(map, x, z)) {
      const max = p.stats.speed * map.tarSlow * Math.min(0.5, (now - p.inputAt) / 1000) * 1.5 + 0.25;
      const step = Math.hypot(x - p.x, z - p.z);
      if (step > max) { x = p.x + ((x - p.x) / step) * max; z = p.z + ((z - p.z) / step) * max; }
    }
    p.inputAt = now;
    const c = constrain(room.map, x, z, 0.55 * p.stats.size, now < p.airUntil); // walls + pillars (hazards are deliberately NOT blocked; airborne = no pillars)
    p.x = c.x; p.z = c.z; p.rot = d.r;
  });

  socket.on('slash', (d) => {
    const room = roomOf(socket);
    if (!room || !d || !isNum(d.r)) return;
    const p = room.players.get(socket.id);
    if (p) doSlash(room, p, d.r);
  });

  socket.on('hook', (d) => {
    const room = roomOf(socket);
    if (!room || !d || !isNum(d.r)) return;
    const p = room.players.get(socket.id);
    if (p) doHook(room, p, d.r);
  });

  socket.on('ability', (d) => {
    const room = roomOf(socket);
    if (!room) return;
    const p = room.players.get(socket.id);
    if (p) doAbility(room, p, d && isNum(d.r) ? d.r : p.rot);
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

  // Free reroll: once per upgrade pick, replaces ALL offered cards with a fresh set (avoiding the old ones where possible).
  socket.on('reroll', (cb) => {
    const reply = typeof cb === 'function' ? cb : () => {};
    const room = roomOf(socket);
    if (!room || room.phase !== 'upgrade') return reply({ ok: false });
    const p = room.players.get(socket.id);
    if (!p || !room.pending.has(p.id) || !p.offers || p.rerolled) return reply({ ok: false });
    if (p.freeRerolls > 0) p.freeRerolls--;          // the free one goes first,
    else if (p.rerollBank > 0) p.rerollBank--;       // then rerolls saved from round wins
    else return reply({ ok: false });
    p.offers = pickOffers(p.offers.length, p.offers, p.up);
    socket.emit('offers', { offers: p.offers, bonus: p.offers.length > 3, rerolled: true, canReroll: p.freeRerolls + p.rerollBank > 0, rr: rerollInfo(p), timeout: UPGRADE_MS / 1000 });
    reply({ ok: true });
  });

  socket.on('disconnect', () => removePlayer(socket));
});

server.listen(PORT, () => {
  console.log(`Iron Crown Arena listening on port ${PORT}`);
  console.log(`Public URL: ${process.env.RENDER_EXTERNAL_URL || 'https://valecnastava.onrender.com'}`);
});
