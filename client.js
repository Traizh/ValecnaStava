/* Iron Crown Arena — browser client (Three.js + Socket.io + Web Audio) */
(() => {
'use strict';

/* ====================================================================== */
/* Constants & helpers                                                    */
/* ====================================================================== */
const PUBLIC_URL = 'https://valecnastava.onrender.com'; // deployed game URL used for invite links
const SLOT_HEX = [0x3b82f6, 0xe04848, 0x3fbf5a];
const SLOT_CSS = ['#3b82f6', '#e04848', '#3fbf5a'];
const SLOT_NAME = ['Blue', 'Red', 'Green'];
const ARENA_R = 13;
const NET_HZ = 25;
const DASH_TIME = 0.16;
const LEAP_PEAK = 2.6;        // Heroic Leap: apex height of the jump arc
const SLOWMO_SCALE = 0.25;    // time scale during the round finisher

const C = { WIN_SCORE: 5, ARC_HALF: 1.1, DASH_DIST: 4.4 };
let UPG = [];
const UPG_BY = {};
let EVOS = [];                 // synergy / evolution pairs (sent by the server)
let MAX_TIER = 3;
const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V'];
const evosOf = (id) => EVOS.filter((e) => e.a === id || e.b === id);

const $ = (id) => document.getElementById(id);
const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const rand = (a, b) => a + Math.random() * (b - a);
function lerpAngle(a, b, t) {
  const d = ((((b - a + Math.PI) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) - Math.PI;
  return a + d * t;
}
function tryStore(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { /* ignore */ } return null; }

/* ====================================================================== */
/* Audio (all sounds are synthesized with the Web Audio API)              */
/* ====================================================================== */
const Sfx = (() => {
  let ctx = null, master = null, noiseBuf = null, muted = false;

  function init() {
    if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = muted ? 0 : 0.55;
    master.connect(ctx.destination);
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  function setMuted(m) { muted = m; if (master) master.gain.value = m ? 0 : 0.55; }
  function isMuted() { return muted; }

  function noise({ dur = 0.2, f0 = 1000, f1 = 300, q = 1, vol = 0.4, type = 'bandpass', delay = 0 }) {
    if (!ctx || muted) return;
    const t = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = type; f.Q.value = q;
    f.frequency.setValueAtTime(f0, t);
    f.frequency.exponentialRampToValueAtTime(Math.max(30, f1), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f); f.connect(g); g.connect(master);
    src.start(t); src.stop(t + dur + 0.05);
  }
  function tone({ f0 = 440, f1 = null, dur = 0.2, type = 'sine', vol = 0.25, delay = 0 }) {
    if (!ctx || muted) return;
    const t = ctx.currentTime + delay;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    if (f1) o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(master);
    o.start(t); o.stop(t + dur + 0.05);
  }

  return {
    init, setMuted, isMuted,
    slash() { noise({ dur: 0.2, f0: 700, f1: 2800, q: 0.9, vol: 0.35 }); },
    hit(heavy) {
      noise({ dur: 0.22, f0: 2200, f1: 180, type: 'lowpass', q: 0.7, vol: heavy ? 0.7 : 0.5 });
      tone({ f0: 160, f1: 45, dur: 0.22, vol: heavy ? 0.6 : 0.4 });
      tone({ f0: 1100, f1: 760, dur: 0.12, type: 'square', vol: 0.07 });
      tone({ f0: 1650, f1: 1200, dur: 0.1, type: 'triangle', vol: 0.06 });
    },
    javelin() {
      noise({ dur: 0.32, f0: 2600, f1: 600, q: 1.6, vol: 0.3 });
      tone({ f0: 520, f1: 190, dur: 0.2, type: 'triangle', vol: 0.14 });
    },
    // Power orbs: sparkle when one drops, a rising chime when taken, a boom for the bomb.
    orbSpawn() { [988, 1319].forEach((f, i) => tone({ f0: f, dur: 0.25, type: 'sine', vol: 0.09, delay: i * 0.1 })); },
    orbTake(k) {
      if (k === 'bomb') { tone({ f0: 120, f1: 40, dur: 0.45, type: 'sawtooth', vol: 0.3 }); noise({ dur: 0.4, f0: 2400, f1: 200, type: 'lowpass', q: 1, vol: 0.4 }); return; }
      const base = { heal: 523, power: 392, haste: 784, shield: 440 }[k] || 523;
      [1, 1.26, 1.5, 2].forEach((m, i) => tone({ f0: base * m, dur: 0.2, type: 'triangle', vol: 0.16, delay: i * 0.055 }));
    },
    // Hot Crown: tick-tick for the last seconds, a dark bell when the crown changes hands, a boom when it blows.
    fuse(n) { tone({ f0: 900 + (3 - n) * 220, dur: 0.09, type: 'square', vol: 0.12 }); },
    curse() { tone({ f0: 196, f1: 98, dur: 0.5, type: 'sawtooth', vol: 0.2 }); tone({ f0: 740, f1: 560, dur: 0.4, type: 'sine', vol: 0.1, delay: 0.05 }); },
    curseBlast() { tone({ f0: 110, f1: 32, dur: 0.6, type: 'sawtooth', vol: 0.34 }); noise({ dur: 0.5, f0: 3000, f1: 150, type: 'lowpass', q: 1, vol: 0.5 }); },
    ward() {
      tone({ f0: 1320, f1: 1280, dur: 0.45, type: 'sine', vol: 0.22 });
      tone({ f0: 1980, f1: 1900, dur: 0.35, type: 'triangle', vol: 0.1, delay: 0.02 });
    },
    horn() {
      tone({ f0: 196, f1: 220, dur: 0.5, type: 'sawtooth', vol: 0.16 });
      tone({ f0: 294, f1: 330, dur: 0.45, type: 'sawtooth', vol: 0.1, delay: 0.03 });
    },
    tremor() {
      noise({ dur: 2.4, f0: 180, f1: 60, type: 'lowpass', q: 1.2, vol: 0.55 });
      [0, 0.45, 0.9, 1.35, 1.8].forEach((d) => tone({ f0: 58, f1: 36, dur: 0.4, type: 'sine', vol: 0.3, delay: d }));
    },
    collapse() {
      noise({ dur: 1.6, f0: 900, f1: 50, type: 'lowpass', q: 0.8, vol: 0.7 });
      tone({ f0: 110, f1: 28, dur: 1.2, type: 'triangle', vol: 0.4 });
      for (let i = 0; i < 7; i++) noise({ dur: 0.12, f0: 1500 + Math.random() * 1500, f1: 300, q: 2, vol: 0.22, delay: 0.1 + i * 0.13 });
      noise({ dur: 1.1, f0: 3200, f1: 500, type: 'bandpass', q: 0.7, vol: 0.4, delay: 0.7 });
    },
    // Splash, then a few gurgling bubbles as the knight goes under.
    splash() {
      noise({ dur: 0.7, f0: 3800, f1: 400, type: 'bandpass', q: 0.6, vol: 0.55, delay: 0.3 });
      tone({ f0: 220, f1: 60, dur: 0.35, vol: 0.35, delay: 0.3 });
      for (let i = 0; i < 7; i++) tone({ f0: 180 + Math.random() * 160, f1: 520 + Math.random() * 300, dur: 0.09, type: 'sine', vol: 0.12, delay: 0.7 + i * 0.13 });
    },
    catapult() {
      tone({ f0: 90, f1: 260, dur: 0.14, type: 'sawtooth', vol: 0.25 });
      noise({ dur: 0.1, f0: 1800, f1: 300, q: 3, vol: 0.45 });
      tone({ f0: 420, f1: 130, dur: 0.35, type: 'square', vol: 0.07, delay: 0.1 });
      noise({ dur: 0.6, f0: 300, f1: 2600, q: 0.8, vol: 0.3, delay: 0.08 });
    },
    tar() {
      noise({ dur: 0.45, f0: 5200, f1: 2600, type: 'highpass', q: 0.7, vol: 0.12 });
      tone({ f0: 90 + Math.random() * 60, f1: 190, dur: 0.12, type: 'sine', vol: 0.12, delay: Math.random() * 0.2 });
    },
    synergyHint() { [880, 1320].forEach((f, i) => tone({ f0: f, dur: 0.14, type: 'sine', vol: 0.07, delay: i * 0.07 })); },
    legendary() {
      [392, 523, 659, 784, 1047, 1319].forEach((f, i) => tone({ f0: f, dur: 0.7, type: 'triangle', vol: 0.2, delay: i * 0.09 }));
      noise({ dur: 1.4, f0: 5000, f1: 2000, type: 'bandpass', q: 3, vol: 0.1, delay: 0.3 });
    },
    zap() {
      noise({ dur: 0.18, f0: 7000, f1: 900, type: 'highpass', q: 0.7, vol: 0.4 });
      tone({ f0: 1800, f1: 90, dur: 0.22, type: 'sawtooth', vol: 0.16 });
      noise({ dur: 0.7, f0: 400, f1: 50, type: 'lowpass', vol: 0.35, delay: 0.08 });
    },
    phoenix() {
      tone({ f0: 500, f1: 1500, dur: 0.35, type: 'sawtooth', vol: 0.12 });
      tone({ f0: 1500, f1: 800, dur: 0.5, type: 'triangle', vol: 0.12, delay: 0.3 });
      noise({ dur: 1.1, f0: 300, f1: 2800, q: 0.6, vol: 0.45 });
    },
    thorns() { tone({ f0: 1400, f1: 400, dur: 0.14, type: 'square', vol: 0.1 }); },
    // Keen Edge critical hit: bright blade ring + crunchy impact.
    crit() {
      tone({ f0: 1760, f1: 2640, dur: 0.22, type: 'triangle', vol: 0.18 });
      tone({ f0: 2349, dur: 0.4, type: 'sine', vol: 0.1, delay: 0.03 });
      noise({ dur: 0.12, f0: 5200, f1: 1800, type: 'bandpass', q: 2, vol: 0.25 });
      tone({ f0: 160, f1: 60, dur: 0.18, type: 'sawtooth', vol: 0.18 });
    },
    // Round mutator reveal: a dark swell and a bell.
    mutator() {
      tone({ f0: 70, f1: 140, dur: 0.9, type: 'sawtooth', vol: 0.16 });
      noise({ dur: 0.8, f0: 200, f1: 1800, q: 1, vol: 0.14 });
      tone({ f0: 659, dur: 0.7, type: 'sine', vol: 0.12, delay: 0.5 });
      tone({ f0: 988, dur: 0.9, type: 'sine', vol: 0.09, delay: 0.55 });
    },
    // Gale, wildfire warning and kill-cam sweep
    wind() {
      noise({ dur: 5.6, f0: 350, f1: 1000, q: 0.5, vol: 0.2 });
      noise({ dur: 4.5, f0: 900, f1: 400, q: 0.7, vol: 0.12, delay: 1.2 });
    },
    fireWarn() {
      tone({ f0: 130, f1: 55, dur: 1.2, type: 'sawtooth', vol: 0.2 });
      noise({ dur: 1.8, f0: 700, f1: 160, type: 'lowpass', q: 1, vol: 0.4 });
      for (let i = 0; i < 8; i++) noise({ dur: 0.05, f0: 3000 + Math.random() * 2500, f1: 1500, q: 3, vol: 0.12, delay: 0.3 + i * 0.17 });
    },
    replay() {
      noise({ dur: 0.55, f0: 250, f1: 3500, q: 1.5, vol: 0.28 });
      tone({ f0: 1200, f1: 200, dur: 0.45, type: 'square', vol: 0.05 });
    },
    // Grappling Hook: chain whoosh and a metallic bite.
    hook() {
      noise({ dur: 0.22, f0: 900, f1: 3200, q: 1.2, vol: 0.25 });
      for (let i = 0; i < 6; i++) tone({ f0: 1800 + i * 90, f1: 1200, dur: 0.04, type: 'square', vol: 0.05, delay: i * 0.025 });
    },
    hookHit() {
      tone({ f0: 260, f1: 90, dur: 0.18, type: 'sawtooth', vol: 0.25 });
      tone({ f0: 1500, f1: 900, dur: 0.12, type: 'square', vol: 0.1 });
      noise({ dur: 0.1, f0: 4000, f1: 1500, type: 'bandpass', q: 3, vol: 0.2 });
    },
    // Arrow rain: a rising warning horn and a hail of thunks.
    volley() {
      tone({ f0: 196, f1: 294, dur: 0.7, type: 'sawtooth', vol: 0.16 });
      tone({ f0: 294, f1: 392, dur: 0.9, type: 'sawtooth', vol: 0.12, delay: 0.5 });
      noise({ dur: 1.4, f0: 600, f1: 4200, q: 0.8, vol: 0.14, delay: 0.3 });
    },
    arrowHit() {
      noise({ dur: 0.07, f0: 3200, f1: 900, type: 'bandpass', q: 2, vol: 0.18 });
      tone({ f0: 210, f1: 90, dur: 0.08, type: 'triangle', vol: 0.16 });
    },
    // Blood Frenzy: a growl that rises with every stack.
    rage(n) {
      const b = 90 + n * 18;
      tone({ f0: b, f1: b * 1.6, dur: 0.26, type: 'sawtooth', vol: 0.12 });
      tone({ f0: b * 2, f1: b * 3, dur: 0.2, type: 'square', vol: 0.05, delay: 0.04 });
    },
    dash() { noise({ dur: 0.26, f0: 350, f1: 1900, q: 0.6, vol: 0.3 }); },
    // Shield Bash: a metallic clang with a heavy thud.
    bash() {
      tone({ f0: 150, f1: 55, dur: 0.25, type: 'sawtooth', vol: 0.3 });
      tone({ f0: 1250, f1: 800, dur: 0.18, type: 'square', vol: 0.1 });
      noise({ dur: 0.16, f0: 3000, f1: 500, type: 'bandpass', q: 2, vol: 0.4 });
    },
    // War Cry: a low rising roar.
    cry() {
      tone({ f0: 110, f1: 190, dur: 0.7, type: 'sawtooth', vol: 0.22 });
      tone({ f0: 165, f1: 285, dur: 0.65, type: 'sawtooth', vol: 0.12, delay: 0.04 });
      noise({ dur: 0.7, f0: 500, f1: 1200, q: 0.8, vol: 0.2 });
    },
    // Ground Slam: deep boom and a rumble of rubble.
    slam() {
      tone({ f0: 100, f1: 28, dur: 0.6, type: 'sine', vol: 0.5 });
      noise({ dur: 0.5, f0: 700, f1: 60, type: 'lowpass', q: 0.8, vol: 0.6 });
      for (let i = 0; i < 5; i++) noise({ dur: 0.1, f0: 1500 + Math.random() * 1500, f1: 300, q: 2, vol: 0.18, delay: 0.1 + i * 0.07 });
    },
    stun() { [0, 1, 2].forEach((i) => tone({ f0: 1400 - i * 200, f1: 900 - i * 100, dur: 0.1, type: 'triangle', vol: 0.12, delay: i * 0.08 })); },
    blink() {
      tone({ f0: 1100, f1: 160, dur: 0.32, type: 'sawtooth', vol: 0.12 });
      noise({ dur: 0.35, f0: 3000, f1: 400, type: 'highpass', q: 0.5, vol: 0.2 });
    },
    shock() {
      tone({ f0: 260, f1: 950, dur: 0.26, type: 'sawtooth', vol: 0.14 });
      noise({ dur: 0.2, f0: 1200, f1: 3500, q: 1.2, vol: 0.2 });
    },
    death() {
      tone({ f0: 320, f1: 50, dur: 0.7, type: 'sawtooth', vol: 0.2 });
      noise({ dur: 0.5, f0: 900, f1: 80, type: 'lowpass', vol: 0.45 });
    },
    beep(high) { tone({ f0: high ? 880 : 520, dur: high ? 0.4 : 0.16, type: 'triangle', vol: 0.28 }); },
    pick() { [440, 554, 659, 880].forEach((f, i) => tone({ f0: f, dur: 0.18, type: 'triangle', vol: 0.22, delay: i * 0.08 })); },
    win() { [523, 659, 784, 1047].forEach((f, i) => tone({ f0: f, dur: 0.3, type: 'triangle', vol: 0.25, delay: i * 0.12 })); },
    lose() { [392, 330, 262, 196].forEach((f, i) => tone({ f0: f, dur: 0.34, type: 'sawtooth', vol: 0.1, delay: i * 0.14 })); },
    click() { tone({ f0: 700, f1: 500, dur: 0.06, type: 'square', vol: 0.08 }); },
    clink() {
      tone({ f0: 1900, f1: 950, dur: 0.09, type: 'square', vol: 0.07 });
      noise({ dur: 0.12, f0: 3500, f1: 900, type: 'bandpass', q: 2, vol: 0.18 });
    },
    // Ring-out: long descending wail + wind, then a faint, distant thud far below.
    fall() {
      tone({ f0: 760, f1: 70, dur: 1.15, type: 'sine', vol: 0.22 });
      tone({ f0: 520, f1: 55, dur: 1.15, type: 'triangle', vol: 0.12, delay: 0.05 });
      noise({ dur: 1.1, f0: 2600, f1: 160, type: 'lowpass', q: 0.6, vol: 0.4 });
      tone({ f0: 95, f1: 32, dur: 0.55, type: 'sine', vol: 0.3, delay: 1.25 });
      noise({ dur: 0.4, f0: 500, f1: 60, type: 'lowpass', vol: 0.2, delay: 1.25 });
    },
    // Lava: hiss + crackling pops + low bubbling.
    sizzle() {
      noise({ dur: 1.6, f0: 6500, f1: 3200, type: 'highpass', q: 0.6, vol: 0.32 });
      for (let i = 0; i < 12; i++) {
        noise({ dur: 0.07 + Math.random() * 0.06, f0: 2000 + Math.random() * 5000, f1: 900 + Math.random() * 2500, type: 'bandpass', q: 3, vol: 0.2, delay: i * 0.1 + Math.random() * 0.06 });
      }
      tone({ f0: 130, f1: 55, dur: 0.9, type: 'sawtooth', vol: 0.12 });
      tone({ f0: 70, f1: 45, dur: 1.2, type: 'sine', vol: 0.18, delay: 0.1 });
    },
    // Heroic Leap: rising whoosh on take-off, heavy thud on landing.
    leap() {
      noise({ dur: 0.45, f0: 300, f1: 2400, q: 0.7, vol: 0.3 });
      tone({ f0: 180, f1: 520, dur: 0.3, type: 'triangle', vol: 0.1 });
    },
    land() {
      tone({ f0: 120, f1: 42, dur: 0.3, type: 'sine', vol: 0.32 });
      noise({ dur: 0.2, f0: 900, f1: 120, type: 'lowpass', vol: 0.3 });
    },
    // Slow-mo finisher: a deep, resonant bass impact + gong (inharmonic partials, long decay) + metallic shimmer.
    gong() {
      if (!ctx || muted) return;
      tone({ f0: 95, f1: 34, dur: 1.9, type: 'sine', vol: 0.55 });                 // sub-bass impact
      noise({ dur: 0.45, f0: 500, f1: 45, type: 'lowpass', q: 0.8, vol: 0.55 });  // thump
      [[55, 0.30, 3.4], [82.4, 0.20, 3.0], [110.5, 0.16, 2.8], [164.8, 0.10, 2.3], [247.5, 0.07, 1.8], [331, 0.05, 1.4]]
        .forEach(([f, v, d], i) => {
          tone({ f0: f * 1.004, dur: d, type: 'sine', vol: v, delay: 0.02 + i * 0.012 });
          tone({ f0: f * 0.996, dur: d * 0.9, type: 'sine', vol: v * 0.7, delay: 0.03 + i * 0.012 });   // slight detune = beating "wobble"
        });
      noise({ dur: 2.0, f0: 3800, f1: 1800, type: 'bandpass', q: 4, vol: 0.07, delay: 0.05 });
    },
  };
})();
['pointerdown', 'keydown'].forEach((ev) => window.addEventListener(ev, () => Sfx.init(), { passive: true }));

/* ====================================================================== */
/* Three.js scene                                                         */
/* ====================================================================== */
const canvas = $('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0e0a08);
scene.fog = new THREE.Fog(0x0e0a08, 48, 120);

const camera = new THREE.PerspectiveCamera(45, 1, 0.5, 300);

/* ---- lights ---- */
const hemi = new THREE.HemisphereLight(0x8c97c4, 0x3a2a20, 0.6);
scene.add(hemi);
const key = new THREE.DirectionalLight(0xffc98f, 0.75);
key.position.set(-10, 26, 12);
key.castShadow = true;
key.shadow.mapSize.set(2048, 2048);
Object.assign(key.shadow.camera, { left: -22, right: 22, top: 22, bottom: -22, near: 1, far: 70 });
key.shadow.bias = -0.0006;
scene.add(key);

/* ---- procedural textures ---- */
function makeStoneTexture(repeatX, repeatZ = repeatX) {
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const g = c.getContext('2d');
  g.fillStyle = '#2b2622';
  g.fillRect(0, 0, 512, 512);
  const n = 8, s = 512 / n;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const v = 92 + Math.floor(Math.random() * 38);
      g.fillStyle = `rgb(${v + 10},${v + 4},${v - 6})`;
      g.fillRect(x * s + 3, y * s + 3, s - 6, s - 6);
      for (let k = 0; k < 40; k++) {
        g.fillStyle = `rgba(0,0,0,${Math.random() * 0.14})`;
        g.fillRect(x * s + Math.random() * s, y * s + Math.random() * s, 2 + Math.random() * 4, 2 + Math.random() * 4);
      }
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeatX, repeatZ);
  t.anisotropy = 4;
  return t;
}
// Textures are cached across rounds (re-used by every rebuilt arena, never disposed).
const texCache = {};
function stoneTex(rx, rz = rx) {
  const k = `${rx.toFixed(2)}x${rz.toFixed(2)}`;
  return texCache[k] || (texCache[k] = makeStoneTexture(rx, rz));
}
function lavaTexture() {
  if (texCache.lava) return texCache.lava;
  const S2 = 256, c = document.createElement('canvas');
  c.width = c.height = S2;
  const g = c.getContext('2d');
  g.fillStyle = '#9a2205';
  g.fillRect(0, 0, S2, S2);
  const blob = (x, y, r, inner, outer) => {
    for (const ox of [-S2, 0, S2]) for (const oy of [-S2, 0, S2]) {   // wrap so the texture tiles seamlessly
      const gr = g.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r);
      gr.addColorStop(0, inner); gr.addColorStop(1, outer);
      g.fillStyle = gr; g.fillRect(x + ox - r, y + oy - r, r * 2, r * 2);
    }
  };
  for (let i = 0; i < 70; i++) blob(Math.random() * S2, Math.random() * S2, rand(18, 46), 'rgba(255,210,70,0.75)', 'rgba(255,120,20,0)');
  for (let i = 0; i < 38; i++) blob(Math.random() * S2, Math.random() * S2, rand(14, 34), 'rgba(40,8,0,0.65)', 'rgba(40,8,0,0)');
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(2, 2);
  return (texCache.lava = t);
}
function mistTexture() {
  if (texCache.mist) return texCache.mist;
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  const gr = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  gr.addColorStop(0, 'rgba(255,255,255,0.9)'); gr.addColorStop(0.5, 'rgba(255,255,255,0.35)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 256, 256);
  return (texCache.mist = new THREE.CanvasTexture(c));
}

/* ====================================================================== */
/* Arena builder — rebuilt from scratch at the start of every round       */
/* ====================================================================== */
// Point lights live in a fixed pool (never added/removed) so swapping maps does not force
// every material in the scene to recompile. Slots 0-5 = torches, slot 6 = lava glow.
const LIGHT_N = 7;
const lightPool = [];
for (let i = 0; i < LIGHT_N; i++) {
  const l = new THREE.PointLight(0xff8a2a, 0, 30, 1.5);
  l.position.set(0, -60, 0);
  scene.add(l);
  lightPool.push(l);
}
const LOBBY_MAP = { type: 'lobby', name: 'Iron Crown Arena' };
const ENV = {
  lobby:       { bg: 0x0e0a08, fog: [48, 120], sky: 0x8c97c4, ground: 0x3a2a20, hemi: 0.6 },
  bridge:      { bg: 0x05070d, fog: [46, 110], sky: 0x6f84c4, ground: 0x1a2030, hemi: 0.55 },
  lava_pit:    { bg: 0x120705, fog: [48, 120], sky: 0x9a7a6a, ground: 0x3a1a10, hemi: 0.5 },
  pillar_maze: { bg: 0x0e0a08, fog: [48, 120], sky: 0x8c97c4, ground: 0x3a2a20, hemi: 0.6 },
  sunken_ruins: { bg: 0x041014, fog: [42, 105], sky: 0x7ab8b0, ground: 0x0e3a3a, hemi: 0.6, key: 0xbfe0d0, keyI: 0.6 },
  battlements:  { bg: 0x1a0c0a, fog: [50, 125], sky: 0xa08070, ground: 0x3a1c10, hemi: 0.6, key: 0xffb07a, keyI: 0.75 },
  winter_wasteland:  { bg: 0xa9bfd2, fog: [36, 95], sky: 0xe6f2ff, ground: 0x9fb4c8, hemi: 0.7, key: 0xeaf3ff, keyI: 0.8 },
  abandoned_factory: { bg: 0x06080b, fog: [44, 105], sky: 0x8497b0, ground: 0x1c2026, hemi: 0.5, key: 0xcdd8e8, keyI: 0.55 },
};
const TAU = Math.PI * 2;
let arenaGroup = null;
const arena = { type: null, torches: [], flames: [], anim: [] };

function disposeArena() {
  if (arenaGroup) {
    scene.remove(arenaGroup);
    arenaGroup.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.isInstancedMesh && o.dispose) o.dispose();
      if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose()); // cached textures stay alive
    });
    arenaGroup = null;
  }
  arena.torches.length = 0; arena.flames.length = 0; arena.anim.length = 0;
  arena.quads = null; arena.pads = null;
  lightPool.forEach((l) => { l.intensity = 0; l.position.set(0, -60, 0); l.color.setHex(0xff8a2a); l.distance = 30; l.decay = 1.5; });
}

function put(mesh, x, y, z, cast = true, recv = true) {
  mesh.position.set(x, y, z);
  mesh.castShadow = cast; mesh.receiveShadow = recv;
  arenaGroup.add(mesh);
  return mesh;
}
function std(opts) { return new THREE.MeshStandardMaterial(opts); }
function jitterGeo(g, amt, skipAboveY) {
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    if (y > skipAboveY) continue;
    const h = (a) => { const s = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719 + a) * 43758.5453; return s - Math.floor(s) - 0.5; }; // position-hash so seams stay closed
    p.setXYZ(i, x + h(0) * amt, y + h(1) * amt * 0.8, z + h(2) * amt);
  }
  p.needsUpdate = true;
}

function addFlame(x, y, z, scaleK = 1) {
  const f1 = new THREE.Mesh(new THREE.ConeGeometry(0.22 * scaleK, 0.75 * scaleK, 6), new THREE.MeshBasicMaterial({ color: 0xff9a2a }));
  const f2 = new THREE.Mesh(new THREE.ConeGeometry(0.11 * scaleK, 0.45 * scaleK, 5), new THREE.MeshBasicMaterial({ color: 0xffe08a }));
  f1.position.set(x, y, z); f2.position.set(x, y - 0.1 * scaleK, z);
  arenaGroup.add(f1, f2);
  arena.flames.push({ f1, f2, seed: Math.random() * 10 });
}
function addTorchLight(idx, x, y, z, base = 1.5) {
  const l = lightPool[idx];
  l.position.set(x, y, z);
  arena.torches.push({ light: l, seed: Math.random() * 10, base });
}
/** Free-standing torch: stone plinth, iron post, cup and flame (+ optional pooled point light). */
function standTorch(x, y0, z, lightIdx, h = 2.1) {
  const stone = std({ color: 0x77706a, roughness: 0.95 });
  const metal = std({ color: 0x2c2c30, roughness: 0.5, metalness: 0.7 });
  put(new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.4, 0.8), stone), x, y0 + 0.2, z);
  put(new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.15, h, 6), metal), x, y0 + 0.4 + h / 2, z);
  put(new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.15, 0.4, 7), metal), x, y0 + 0.4 + h + 0.1, z, false, false);
  addFlame(x, y0 + 0.4 + h + 0.55, z);
  if (lightIdx >= 0) addTorchLight(lightIdx, x, y0 + h + 1.2, z);
}
function addSpawnMarkers(pts) {
  pts.forEach(({ slot, x, z }) => {
    const m = new THREE.Mesh(
      new THREE.RingGeometry(0.9, 1.25, 24).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: SLOT_HEX[slot], transparent: true, opacity: 0.55 })
    );
    m.position.set(x, 0.03, z);
    arenaGroup.add(m);
    // a marker on a ruins quadrant has to sink with it
    if (arena.quads && Math.hypot(x, z) > 7) arena.quads[Math.floor(((Math.atan2(x, z) + TAU) % TAU) / (TAU / 4))].g.add(m);
  });
}
function lobbySpawnPts() {
  return [0, 1, 2].map((slot) => {
    const a = slot * (TAU / 3) + Math.PI;
    return { slot, x: Math.sin(a) * 8, z: Math.cos(a) * 8 };
  });
}

/* ---- Lobby / menu: the classic round arena ---- */
function buildClassic() {
  const sideMat = std({ color: 0x4a443d, roughness: 0.95 });
  const topMat = std({ map: stoneTex(3), roughness: 0.9, metalness: 0.02 });
  put(new THREE.Mesh(new THREE.CylinderGeometry(ARENA_R + 1, ARENA_R + 1.2, 0.8, 48), [sideMat, topMat, sideMat]), 0, -0.4, 0, false, true);

  const outer = new THREE.Mesh(new THREE.PlaneGeometry(260, 260), std({ map: stoneTex(40), color: 0x58524b, roughness: 1 }));
  outer.rotation.x = -Math.PI / 2;
  put(outer, 0, -0.8, 0, false, true);

  const ringMat = std({ color: 0x9c7a2e, roughness: 0.5, metalness: 0.5, emissive: 0x2a1c05 });
  [[4.6, 5.0], [ARENA_R - 0.5, ARENA_R - 0.15]].forEach(([a, b]) => {
    put(new THREE.Mesh(new THREE.RingGeometry(a, b, 64).rotateX(-Math.PI / 2), ringMat), 0, 0.02, 0, false, true);
  });

  const wallMat = std({ map: stoneTex(1), color: 0x8a837a, roughness: 0.95 });
  const segs = 40;
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * TAU, rad = ARENA_R + 1.6;
    const w = put(new THREE.Mesh(new THREE.BoxGeometry(2.3, 2.6, 1.3), wallMat), Math.sin(a) * rad, 0.5, Math.cos(a) * rad);
    w.rotation.y = a;
    if (i % 2 === 0) {
      const m = put(new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.9, 1.3), wallMat), Math.sin(a) * rad, 2.2, Math.cos(a) * rad, true, false);
      m.rotation.y = a;
    }
  }

  const pillarMat = std({ map: stoneTex(1), color: 0xa39b90, roughness: 0.9 });
  const metal = std({ color: 0x2c2c30, roughness: 0.5, metalness: 0.7 });
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU + Math.PI / 6;
    const px = Math.sin(a), pz = Math.cos(a), R = ARENA_R + 2.3;
    const g = new THREE.Group();
    g.position.set(px * R, 0, pz * R);
    g.rotation.y = a;
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.85, 1.0, 6.4, 8), pillarMat);
    shaft.position.y = 2.4; shaft.castShadow = true; shaft.receiveShadow = true;
    const base = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.7, 2.4), pillarMat);
    base.position.y = -0.1; base.castShadow = true;
    const cap = new THREE.Mesh(new THREE.BoxGeometry(2.3, 0.8, 2.3), pillarMat);
    cap.position.y = 5.9; cap.castShadow = true;
    const bracket = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.18, 0.7), metal);
    bracket.position.set(0, 3.4, -1.1);
    const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.14, 0.4, 6), metal);
    cup.position.set(0, 3.7, -1.4);
    g.add(shaft, base, cap, bracket, cup);
    arenaGroup.add(g);
    addFlame(px * R + Math.sin(a) * 0 - px * 1.4, 4.15, pz * R - pz * 1.4);
    addTorchLight(i, px * (R - 1.6), 4.3, pz * (R - 1.6));
  }
}

/* ---- Map 1: The Stone Bridge ---- */
function buildBridge(map) {
  const sideMat = std({ color: 0x4a443d, roughness: 0.95 });
  const rockMat = std({ color: 0x37322d, roughness: 1, flatShading: true });
  const trimMat = std({ color: 0x7a7266, roughness: 0.8 });
  const topFor = (w, d) => std({ map: stoneTex(Math.max(0.5, w / 9.5), Math.max(0.5, d / 9.5)), roughness: 0.9 });
  const makeRock = (w, d, h, bottomK) => {
    const g = new THREE.CylinderGeometry(1, bottomK, h, 4, 3);
    g.rotateY(Math.PI / 4);
    g.scale(w / Math.SQRT2, 1, d / Math.SQRT2);
    jitterGeo(g, 0.55, h / 2 - 0.01);
    return g;
  };

  map.rects.forEach((r, idx) => {
    const w = r.x1 - r.x0, d = r.z1 - r.z0, cx = (r.x0 + r.x1) / 2, cz = (r.z0 + r.z1) / 2;
    const isBridge = idx === 2;
    const th = isBridge ? 0.8 : 1.0, top = isBridge ? -0.02 : 0;
    const topMat = topFor(w, d);
    put(new THREE.Mesh(new THREE.BoxGeometry(w, th, d), [sideMat, sideMat, topMat, sideMat, sideMat, sideMat]), cx, top - th / 2, cz, true, true);
    // hanging rock mass below, so the platforms read as floating islands
    const rh = isBridge ? 2.6 : 7.5;
    const rock = put(new THREE.Mesh(makeRock(isBridge ? w * 0.7 : w * 0.95, isBridge ? d * 1.05 : d * 0.95, rh, isBridge ? 0.5 : 0.22), rockMat),
      cx, top - th - rh / 2 + 0.05, cz, true, false);
    rock.rotation.y = 0;
    if (isBridge) {
      [-1, 1].forEach((sd) => put(new THREE.Mesh(new THREE.BoxGeometry(w, 0.2, 0.22), trimMat), cx, 0.09, cz + sd * (d / 2 - 0.11)));
    } else {
      // stone trim on the outer edges
      const sx = cx < 0 ? -1 : 1;
      put(new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.2, d), trimMat), cx + sx * (w / 2 - 0.14), 0.09, cz);
      [-1, 1].forEach((sd) => put(new THREE.Mesh(new THREE.BoxGeometry(w, 0.2, 0.28), trimMat), cx, 0.09, cz + sd * (d / 2 - 0.14)));
    }
  });

  // torches along the platform edges
  let li = 0;
  [[-12.2, -6.3], [-12.2, 6.3], [12.2, -6.3], [12.2, 6.3], [-12.4, 0], [12.4, 0]].forEach(([x, z]) => standTorch(x, 0, z, li++, 2.0));

  // abyss: dark void plane + drifting mist layers + floating rubble
  const voidMesh = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), new THREE.MeshBasicMaterial({ color: 0x020308 }));
  voidMesh.rotation.x = -Math.PI / 2;
  put(voidMesh, 0, -34, 0, false, false);
  const mists = [];
  [[-6, 0x33405e, 0.5, 110], [-11, 0x222c45, 0.45, 130], [-17, 0x151b2e, 0.55, 150]].forEach(([y, col, op, size], i) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshBasicMaterial({ map: mistTexture(), color: col, transparent: true, opacity: op, depthWrite: false }));
    m.rotation.x = -Math.PI / 2;
    put(m, 0, y, 0, false, false);
    mists.push({ m, base: op, seed: i * 2.3 });
  });
  const debris = [];
  const dMat = std({ color: 0x3d3731, roughness: 1, flatShading: true });
  for (let i = 0; i < 9; i++) {
    const side = i % 2 ? 1 : -1;
    const mesh = put(new THREE.Mesh(new THREE.DodecahedronGeometry(rand(0.4, 1.3), 0), dMat), side * rand(2, 20), rand(-12, -3), rand(-14, 14), false, false);
    debris.push({ mesh, y0: mesh.position.y, seed: Math.random() * 10, spin: rand(0.1, 0.4) });
  }
  arena.anim.push((t) => {
    mists.forEach(({ m, base, seed }) => { m.rotation.z = t * 0.01 + seed; m.material.opacity = base * (0.85 + 0.15 * Math.sin(t * 0.5 + seed)); });
    debris.forEach(({ mesh, y0, seed, spin }) => { mesh.position.y = y0 + Math.sin(t * 0.6 + seed) * 0.5; mesh.rotation.x = t * spin; mesh.rotation.y = t * spin * 0.7; });
  });
}

/* ---- Map 2: The Lava Pit ---- */
function buildLavaPit(map) {
  const R = ARENA_R + 1, lavaR = map.lavaR;
  const sideMat = std({ color: 0x3a2f2a, roughness: 0.95, emissive: 0x200800, emissiveIntensity: 0.6 });
  const topMat = std({ map: stoneTex(1 / 9.5), roughness: 0.9 });

  // floor = disc with a circular hole in the middle (extruded, so the pit has real walls)
  const shape = new THREE.Shape();
  shape.absarc(0, 0, R, 0, TAU, false);
  const hole = new THREE.Path();
  hole.absarc(0, 0, lavaR, 0, TAU, true);
  shape.holes.push(hole);
  const fg = new THREE.ExtrudeGeometry(shape, { depth: 1.6, bevelEnabled: false, curveSegments: 64 });
  fg.rotateX(-Math.PI / 2);
  fg.translate(0, -1.6, 0);
  put(new THREE.Mesh(fg, [topMat, sideMat]), 0, 0, 0, false, true);

  const outer = new THREE.Mesh(new THREE.PlaneGeometry(260, 260), std({ map: stoneTex(40), color: 0x4a3a32, roughness: 1 }));
  outer.rotation.x = -Math.PI / 2;
  put(outer, 0, -1.7, 0, false, true);

  // lava surface
  const lt = lavaTexture();
  const lavaMat = std({ color: 0xff6a1a, map: lt, emissive: 0xff4a10, emissiveMap: lt, emissiveIntensity: 1.4, roughness: 0.6 });
  const lava = new THREE.Mesh(new THREE.CircleGeometry(lavaR + 0.15, 56).rotateX(-Math.PI / 2), lavaMat);
  put(lava, 0, -0.55, 0, false, true);
  // glowing, scorched rim
  put(new THREE.Mesh(new THREE.RingGeometry(lavaR - 0.02, lavaR + 0.55, 56).rotateX(-Math.PI / 2),
    std({ color: 0x2a1a10, emissive: 0xff3a08, emissiveIntensity: 0.55, roughness: 0.9 })), 0, 0.02, 0, false, true);
  // decorative gold ring near the wall
  put(new THREE.Mesh(new THREE.RingGeometry(ARENA_R - 0.5, ARENA_R - 0.15, 64).rotateX(-Math.PI / 2),
    std({ color: 0x9c7a2e, roughness: 0.5, metalness: 0.5, emissive: 0x2a1c05 })), 0, 0.02, 0, false, true);

  // low perimeter wall
  const wallMat = std({ map: stoneTex(1), color: 0x8a837a, roughness: 0.95 });
  const segs = 44, wr = ARENA_R + 0.55;
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * TAU;
    const w = put(new THREE.Mesh(new THREE.BoxGeometry(2.05, 1.25, 0.9), wallMat), Math.sin(a) * wr, 0.62, Math.cos(a) * wr);
    w.rotation.y = a;
    if (i % 2 === 0) {
      const m = put(new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.4, 0.9), wallMat), Math.sin(a) * wr, 1.45, Math.cos(a) * wr, true, false);
      m.rotation.y = a;
    }
  }
  // torches standing on the wall
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU + Math.PI / 6;
    standTorch(Math.sin(a) * wr, 1.25, Math.cos(a) * wr, i, 1.7);
  }

  // lava glow + embers
  const light = lightPool[6];
  light.color.setHex(0xff5a1a); light.distance = 28; light.decay = 1.4;
  addTorchLight(6, 0, 1.8, 0, 2.6);
  arena.anim.push((t, dt) => {
    lt.offset.set(t * 0.018, t * 0.012);
    lavaMat.emissiveIntensity = 1.3 + Math.sin(t * 2.3) * 0.2 + Math.sin(t * 5.1) * 0.1;
    if (Math.random() < dt * 45) {
      const a = Math.random() * TAU, rr = Math.sqrt(Math.random()) * (lavaR - 0.3);
      emit(Math.sin(a) * rr, 0.1, Math.cos(a) * rr, rand(-0.4, 0.4), rand(1.8, 3.4), rand(-0.4, 0.4), Math.random() < 0.5 ? 0xff7a22 : 0xffc04a, rand(1.6, 2.6), 0.6);
    }
  });
}

/* ---- Map 3: Pillar Maze ---- */
function buildPillarMaze(map) {
  const H = map.half, S2 = H * 2 + 2;
  const sideMat = std({ color: 0x4a443d, roughness: 0.95 });
  const topMat = std({ map: stoneTex(S2 / 9.5), roughness: 0.9, metalness: 0.02 });
  put(new THREE.Mesh(new THREE.BoxGeometry(S2, 0.8, S2), [sideMat, sideMat, topMat, sideMat, sideMat, sideMat]), 0, -0.4, 0, false, true);

  const outer = new THREE.Mesh(new THREE.PlaneGeometry(260, 260), std({ map: stoneTex(40), color: 0x58524b, roughness: 1 }));
  outer.rotation.x = -Math.PI / 2;
  put(outer, 0, -0.8, 0, false, true);

  // perimeter walls with merlons
  const wh = 2.4, wt = 1.3, wc = H + 0.65;
  const wallLong = std({ map: stoneTex(S2 / 4, 0.6), color: 0x8a837a, roughness: 0.95 });
  const merMat = std({ map: stoneTex(1), color: 0x8a837a, roughness: 0.95 });
  [[0, -wc, S2 + wt, wt], [0, wc, S2 + wt, wt], [-wc, 0, wt, S2 - wt], [wc, 0, wt, S2 - wt]].forEach(([x, z, w, d]) => {
    put(new THREE.Mesh(new THREE.BoxGeometry(w, wh, d), wallLong), x, wh / 2, z);
    const along = w > d, len = along ? w : d, n = Math.floor(len / 2.2);
    for (let i = 0; i < n; i++) {
      const o = -len / 2 + (i + 0.5) * (len / n);
      put(new THREE.Mesh(new THREE.BoxGeometry(along ? 1.1 : wt, 0.7, along ? wt : 1.1), merMat), along ? o : x, wh + 0.35, along ? z : o, true, false);
    }
  });

  // torches on the walls
  let li = 0;
  [[-wc, -6], [-wc, 6], [wc, -6], [wc, 6], [-6, -wc], [6, -wc]].forEach(([x, z]) => {
    standTorch(x, wh, z, li, 1.5);
    // pull the light slightly towards the arena so it actually lights the pillars
    lightPool[li].position.set(x * 0.9, wh + 2.4, z * 0.9);
    li++;
  });

  // the pillars: low-poly, tall, shadow-casting
  const pr = map.pillarR;
  const stone = std({ map: stoneTex(1), color: 0xa39b90, roughness: 0.9, flatShading: true });
  const shaftGeo = new THREE.CylinderGeometry(pr * 0.88, pr * 1.02, 3.0, 8);
  const baseGeo = new THREE.BoxGeometry(pr * 2.15, 0.45, pr * 2.15);
  const capGeo = new THREE.BoxGeometry(pr * 2.05, 0.4, pr * 2.05);
  map.pillars.forEach((p) => {
    const g = new THREE.Group();
    g.position.set(p.x, 0, p.z);
    const base = new THREE.Mesh(baseGeo, stone); base.position.y = 0.225; base.rotation.y = Math.PI / 8;
    const shaft = new THREE.Mesh(shaftGeo, stone); shaft.position.y = 0.45 + 1.5; shaft.rotation.y = Math.PI / 8;
    const cap = new THREE.Mesh(capGeo, stone); cap.position.y = 0.45 + 3.0 + 0.2; cap.rotation.y = Math.PI / 8;
    [base, shaft, cap].forEach((m) => { m.castShadow = true; m.receiveShadow = true; g.add(m); });
    arenaGroup.add(g);
  });
}

/* ---- shared helpers for the two newer arenas (mirror of the server's collision code) ---- */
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
  if (map.type === 'battlements') return { x: clamp(x, -map.hx - 3, map.hx + 3), z: clamp(z, -map.hz + 0.5, map.hz - 0.5) };
  const lim = map.half - 0.5;
  return { x: clamp(x, -lim, lim), z: clamp(z, -lim, lim) };
}
/** Winter Wasteland: is this point on an ice patch? */
function iceAt(map, x, z) {
  if (!map || !map.ice) return false;
  for (const p of map.ice) if (Math.hypot(x - p.x, z - p.z) < p.r) return true;
  return false;
}
/** Abandoned Factory: the conveyor belt under this point (or null). */
function beltAt(map, x, z) {
  if (!map || !map.belts) return null;
  for (const b of map.belts) if (Math.abs(x - b.x) <= b.hx && Math.abs(z - b.z) <= b.hz) return b;
  return null;
}

/* ---- small canvas-texture helpers (cached, never disposed — same as the stone / lava textures) ---- */
function canvasTex(w, h, draw, rx = 1, rz = rx) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(rx, rz);
  t.anisotropy = 4;
  return t;
}
function cachedTex(key, mk) { return texCache[key] || (texCache[key] = mk()); }

function snowTex(rx, rz = rx) {
  return cachedTex(`snow${rx.toFixed(2)}x${rz.toFixed(2)}`, () => canvasTex(256, 256, (g, w, h) => {
    g.fillStyle = '#e4edf6'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 26; i++) {                       // soft drifts
      const x = Math.random() * w, y = Math.random() * h, r = rand(20, 60);
      for (const ox of [-w, 0, w]) for (const oy of [-h, 0, h]) {
        const gr = g.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r);
        gr.addColorStop(0, 'rgba(255,255,255,0.55)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
        g.fillStyle = gr; g.fillRect(x + ox - r, y + oy - r, r * 2, r * 2);
      }
    }
    for (let i = 0; i < 700; i++) { g.fillStyle = `rgba(120,150,190,${Math.random() * 0.14})`; g.fillRect(Math.random() * w, Math.random() * h, 1 + Math.random() * 2, 1 + Math.random() * 2); }
  }, rx, rz));
}
function iceTex() {
  return cachedTex('ice', () => canvasTex(256, 256, (g, w, h) => {
    const gr = g.createLinearGradient(0, 0, w, h);
    gr.addColorStop(0, '#cdf1ff'); gr.addColorStop(0.5, '#9ad4f0'); gr.addColorStop(1, '#bfe8fb');
    g.fillStyle = gr; g.fillRect(0, 0, w, h);
    g.lineCap = 'round';
    g.strokeStyle = 'rgba(255,255,255,0.5)'; g.lineWidth = 1.4;           // hairline cracks
    for (let i = 0; i < 16; i++) {
      let x = Math.random() * w, y = Math.random() * h; g.beginPath(); g.moveTo(x, y);
      for (let k = 0; k < 4; k++) { x += rand(-34, 34); y += rand(-34, 34); g.lineTo(x, y); }
      g.stroke();
    }
    g.strokeStyle = 'rgba(255,255,255,0.22)'; g.lineWidth = 14;           // glossy streaks
    for (let i = 0; i < 3; i++) { const o = rand(-40, 220); g.beginPath(); g.moveTo(o, 0); g.lineTo(o + 120, h); g.stroke(); }
  }, 1, 1));
}
function plateTex(rx, rz = rx) {
  return cachedTex(`plate${rx.toFixed(2)}x${rz.toFixed(2)}`, () => canvasTex(256, 256, (g, w, h) => {
    g.fillStyle = '#1b1e23'; g.fillRect(0, 0, w, h);
    const s = w / 2;
    for (let iy = 0; iy < 2; iy++) for (let ix = 0; ix < 2; ix++) {
      const v = 38 + Math.floor(Math.random() * 14);
      g.fillStyle = `rgb(${v},${v + 3},${v + 9})`; g.fillRect(ix * s + 3, iy * s + 3, s - 6, s - 6);
      g.fillStyle = 'rgba(160,170,185,0.5)';
      for (const [px, py] of [[12, 12], [s - 12, 12], [12, s - 12], [s - 12, s - 12]]) { g.beginPath(); g.arc(ix * s + px, iy * s + py, 2.4, 0, TAU); g.fill(); }
    }
    for (let i = 0; i < 14; i++) { g.fillStyle = `rgba(0,0,0,${0.15 + Math.random() * 0.2})`; g.beginPath(); g.arc(Math.random() * w, Math.random() * h, rand(6, 20), 0, TAU); g.fill(); }  // oil stains
    for (let i = 0; i < 8; i++) { g.fillStyle = 'rgba(120,64,28,0.14)'; g.beginPath(); g.arc(Math.random() * w, Math.random() * h, rand(5, 16), 0, TAU); g.fill(); }              // rust
    g.strokeStyle = 'rgba(190,200,215,0.09)'; g.lineWidth = 1;
    for (let i = 0; i < 40; i++) { const x = Math.random() * w, y = Math.random() * h; g.beginPath(); g.moveTo(x, y); g.lineTo(x + rand(-30, 30), y + rand(-30, 30)); g.stroke(); }
  }, rx, rz));
}
function woodTex() {
  return cachedTex('wood', () => canvasTex(128, 128, (g, w, h) => {
    g.fillStyle = '#8c5d2e'; g.fillRect(0, 0, w, h);
    for (let y = 0; y < h; y += 16) { const v = Math.floor(Math.random() * 22); g.fillStyle = `rgb(${128 + v},${86 + v},${44 + v})`; g.fillRect(0, y + 1, w, 14); }
    g.fillStyle = '#5a3818'; g.fillRect(0, 0, w, 11); g.fillRect(0, h - 11, w, 11); g.fillRect(0, 0, 11, h); g.fillRect(w - 11, 0, 11, h);   // frame
    g.strokeStyle = '#5a3818'; g.lineWidth = 9; g.beginPath(); g.moveTo(8, 8); g.lineTo(w - 8, h - 8); g.stroke();                         // diagonal brace
    g.fillStyle = '#2a2a2a'; for (const [x, y] of [[5, 5], [w - 5, 5], [5, h - 5], [w - 5, h - 5]]) g.fillRect(x - 1.5, y - 1.5, 3, 3);
  }, 1, 1));
}
function metalCrateTex() {
  return cachedTex('metalCrate', () => canvasTex(128, 128, (g, w, h) => {
    g.fillStyle = '#56646d'; g.fillRect(0, 0, w, h);
    g.fillStyle = 'rgba(0,0,0,0.18)'; for (let x = 14; x < w - 12; x += 12) g.fillRect(x, 12, 4, h - 24);   // corrugation
    g.fillStyle = '#2e3a41'; g.fillRect(0, 0, w, 10); g.fillRect(0, h - 10, w, 10); g.fillRect(0, 0, 10, h); g.fillRect(w - 10, 0, 10, h);
    g.fillStyle = '#c99a1e'; g.fillRect(14, h / 2 - 7, w - 28, 14);                                          // yellow label band
    g.fillStyle = '#1b1b1b'; for (let x = 18; x < w - 24; x += 18) { g.beginPath(); g.moveTo(x, h / 2 + 7); g.lineTo(x + 8, h / 2 - 7); g.lineTo(x + 14, h / 2 - 7); g.lineTo(x + 6, h / 2 + 7); g.fill(); }
    g.fillStyle = 'rgba(150,80,30,0.25)'; for (let i = 0; i < 6; i++) { g.beginPath(); g.arc(Math.random() * w, Math.random() * h, rand(4, 12), 0, TAU); g.fill(); }
    g.fillStyle = 'rgba(200,210,220,0.6)'; for (const [x, y] of [[5, 5], [w - 5, 5], [5, h - 5], [w - 5, h - 5]]) { g.beginPath(); g.arc(x, y, 2, 0, TAU); g.fill(); }
  }, 1, 1));
}
function beltTex(repeat) {
  return cachedTex(`belt${repeat}`, () => canvasTex(256, 256, (g, w, h) => {
    g.fillStyle = '#15171b'; g.fillRect(0, 0, w, h);
    g.fillStyle = 'rgba(255,255,255,0.04)'; for (let y = 0; y < h; y += 8) g.fillRect(0, y, w, 2);
    g.fillStyle = '#f2b824';                                                                                  // chevron pointing +u (belt direction)
    g.beginPath(); g.moveTo(34, 40); g.lineTo(104, 40); g.lineTo(200, 128); g.lineTo(104, 216); g.lineTo(34, 216); g.lineTo(130, 128); g.closePath(); g.fill();
  }, repeat, 1));
}

/** Merge many small geometries (same material) into one draw call. */
function mergeGeos(list) {
  const parts = list.map((g) => (g.index ? g.toNonIndexed() : g));
  let n = 0; parts.forEach((g) => { n += g.attributes.position.count; });
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3);
  let o = 0;
  parts.forEach((g) => { pos.set(g.attributes.position.array, o * 3); nor.set(g.attributes.normal.array, o * 3); o += g.attributes.position.count; });
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  list.forEach((g) => g.dispose()); parts.forEach((g) => g.dispose());
  return out;
}

/* ---- Map 4: Winter Wasteland ---- */
function buildWinter(map) {
  const R = map.outerR;
  const snowMat = std({ map: snowTex(R / 3), roughness: 0.95 });
  const sideMat = std({ color: 0xb9cbdc, roughness: 1 });
  put(new THREE.Mesh(new THREE.CylinderGeometry(R + 1, R + 1.2, 0.8, 56), [sideMat, snowMat, sideMat]), 0, -0.4, 0, false, true);
  const outer = new THREE.Mesh(new THREE.PlaneGeometry(300, 300), std({ map: snowTex(50), color: 0xc9d8e6, roughness: 1 }));
  outer.rotation.x = -Math.PI / 2;
  put(outer, 0, -0.8, 0, false, true);

  // boulder + snow-cap ring that fences the arena in (two instanced meshes = two draw calls)
  const RIM = 34;
  const rim = new THREE.InstancedMesh(new THREE.DodecahedronGeometry(1, 0), std({ color: 0x69727e, roughness: 1, flatShading: true }), RIM);
  const caps = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 8, 5), std({ color: 0xf2f7fc, roughness: 0.95 }), RIM);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), eu = new THREE.Euler(), v3 = new THREE.Vector3(), s3 = new THREE.Vector3();
  for (let i = 0; i < RIM; i++) {
    const a = (i / RIM) * TAU + rand(-0.05, 0.05), d = R + 1.7 + rand(0, 1.2), sc = rand(1.1, 2.2);
    const x = Math.sin(a) * d, z = Math.cos(a) * d;
    v3.set(x, sc * 0.35, z); s3.set(sc, sc * rand(0.6, 1), sc * rand(0.9, 1.3));
    q.setFromEuler(eu.set(rand(0, 3), rand(0, TAU), rand(0, 0.5))); m4.compose(v3, q, s3); rim.setMatrixAt(i, m4);
    v3.set(x, sc * 0.9, z); s3.set(sc * 0.95, sc * 0.4, sc * 0.95); q.identity(); m4.compose(v3, q, s3); caps.setMatrixAt(i, m4);
  }
  [rim, caps].forEach((m) => { m.frustumCulled = false; m.receiveShadow = true; arenaGroup.add(m); });

  // ice patches: glossy, slightly translucent discs with a pale rim
  const iceMat = std({ map: iceTex(), color: 0xd6f1ff, roughness: 0.06, metalness: 0.25, emissive: 0x1d4e70, emissiveIntensity: 0.35,
    transparent: true, opacity: 0.93, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  const edgeMat = new THREE.MeshBasicMaterial({ color: 0xeafbff, transparent: true, opacity: 0.55 });
  map.ice.forEach((p) => {
    put(new THREE.Mesh(new THREE.CircleGeometry(p.r, 36).rotateX(-Math.PI / 2), iceMat), p.x, 0.02, p.z, false, true);
    put(new THREE.Mesh(new THREE.RingGeometry(p.r - 0.14, p.r + 0.04, 36).rotateX(-Math.PI / 2), edgeMat), p.x, 0.035, p.z, false, false);
  });
  arena.anim.push((t) => { iceMat.emissiveIntensity = 0.35 + Math.sin(t * 1.6) * 0.12; });

  // obstacles: rocks (snow-capped) and bare, leafless trees. Colliders = the circles in map.circles.
  const rockMat = std({ color: 0x77808c, roughness: 0.95, flatShading: true });
  const capMat = std({ color: 0xf4f9ff, roughness: 0.9, flatShading: true });
  const barkMat = std({ color: 0x4a3b30, roughness: 1, flatShading: true });
  const snowBase = std({ color: 0xf2f7fc, roughness: 0.95 });
  map.circles.forEach((c) => {
    if (c.kind === 'rock') {
      const rock = put(new THREE.Mesh(new THREE.DodecahedronGeometry(1, 0), rockMat), c.x, c.r * 0.5, c.z);
      rock.scale.set(c.r, c.r * 0.85, c.r * 1.05); rock.rotation.set(0.2, c.s, 0.1);
      const cap = put(new THREE.Mesh(new THREE.DodecahedronGeometry(1, 0), capMat), c.x, c.r * 1.08, c.z, false, true);
      cap.scale.set(c.r * 0.72, c.r * 0.3, c.r * 0.72); cap.rotation.y = c.s;
      const small = put(new THREE.Mesh(new THREE.DodecahedronGeometry(1, 0), rockMat), c.x + Math.cos(c.s) * c.r * 0.75, c.r * 0.22, c.z + Math.sin(c.s) * c.r * 0.75);
      small.scale.setScalar(c.r * 0.42); small.rotation.set(c.s, 0.5, 0);
    } else {
      const h = 3.2 + ((c.s * 7.31) % 1) * 1.3;
      const parts = [new THREE.CylinderGeometry(0.1, 0.27, h, 7).translate(0, h / 2, 0)];
      const mb = new THREE.Matrix4(), mt = new THREE.Matrix4(), qq = new THREE.Quaternion(), ee = new THREE.Euler(), one = new THREE.Vector3(1, 1, 1);
      for (let i = 0; i < 7; i++) {
        const y = h * (0.34 + i * 0.09), len = h * 0.46 * (1 - (y / h) * 0.55), az = c.s + i * 2.4, tilt = 0.75 + (i % 3) * 0.12;
        qq.setFromEuler(ee.set(tilt, az, 0, 'YXZ')); mb.compose(v3.set(0, y, 0), qq, one);
        parts.push(new THREE.CylinderGeometry(0.02, 0.06, len, 5).translate(0, len / 2, 0).applyMatrix4(mb));
        if (i % 2 === 0) {       // a twig forking off the branch
          const tl = len * 0.5;
          qq.setFromEuler(ee.set(0, 0, i % 4 === 0 ? 0.85 : -0.85)); mt.compose(v3.set(0, len * 0.62, 0), qq, one);
          parts.push(new THREE.CylinderGeometry(0.012, 0.035, tl, 4).translate(0, tl / 2, 0).applyMatrix4(mt.premultiply(mb)));
        }
      }
      const tree = put(new THREE.Mesh(mergeGeos(parts), barkMat), c.x, 0, c.z, true, false);
      tree.rotation.y = 0;
      const mound = put(new THREE.Mesh(new THREE.SphereGeometry(1, 8, 5), snowBase), c.x, 0.05, c.z, false, true);
      mound.scale.set(0.8, 0.22, 0.8);
    }
  });

  // gentle snowfall: one Points object, ~260 flakes recycled around the arena
  const N = 260, fp = new Float32Array(N * 3), fs = new Float32Array(N), fph = new Float32Array(N);
  for (let i = 0; i < N; i++) { fp[i * 3] = rand(-22, 22); fp[i * 3 + 1] = rand(0, 16); fp[i * 3 + 2] = rand(-22, 22); fs[i] = rand(0.9, 1.9); fph[i] = rand(0, TAU); }
  const fg = new THREE.BufferGeometry();
  fg.setAttribute('position', new THREE.BufferAttribute(fp, 3));
  const flakes = new THREE.Points(fg, new THREE.PointsMaterial({ color: 0xffffff, size: 0.17, transparent: true, opacity: 0.85, depthWrite: false }));
  flakes.frustumCulled = false;
  arenaGroup.add(flakes);
  arena.anim.push((t, dt) => {
    for (let i = 0; i < N; i++) {
      const i3 = i * 3;
      fp[i3 + 1] -= fs[i] * dt;
      fp[i3] += (Math.sin(t * 0.7 + fph[i]) * 0.35 + 0.45) * dt;
      if (fp[i3 + 1] < 0) { fp[i3 + 1] = 16; fp[i3] = rand(-22, 22); fp[i3 + 2] = rand(-22, 22); }
      if (fp[i3] > 22) fp[i3] = -22;
    }
    fg.attributes.position.needsUpdate = true;
  });
}

/* ---- Map 5: Abandoned Factory ---- */
function buildFactory(map) {
  const H = map.half, S2 = H * 2 + 2;
  const sideMat = std({ color: 0x2a2e34, roughness: 0.8, metalness: 0.4 });
  const floorMat = std({ map: plateTex(S2 / 7), color: 0xc3ccd6, roughness: 0.5, metalness: 0.35 });
  put(new THREE.Mesh(new THREE.BoxGeometry(S2, 0.8, S2), [sideMat, sideMat, floorMat, sideMat, sideMat, sideMat]), 0, -0.4, 0, false, true);
  const outer = new THREE.Mesh(new THREE.PlaneGeometry(260, 260), std({ map: plateTex(40), color: 0x4a5058, roughness: 1 }));
  outer.rotation.x = -Math.PI / 2;
  put(outer, 0, -0.8, 0, false, true);

  // painted safety outline around the conveyor ring
  const paint = std({ color: 0xb8901e, roughness: 0.8 });
  [[0, -8, 16.3, 0.14], [0, 8, 16.3, 0.14], [-8, 0, 0.14, 16.3], [8, 0, 0.14, 16.3]].forEach(([x, z, w, d]) =>
    put(new THREE.Mesh(new THREE.BoxGeometry(w, 0.02, d), paint), x, 0.012, z, false, true));

  // perimeter walls (low, so the tilted camera still sees the near edge), columns, pipes, tall back wall with dim windows
  const wh = 2.6, wt = 1.0, wc = H + 0.5;
  const wallMat = std({ map: plateTex(S2 / 5, 0.7), color: 0x9aa3ad, roughness: 0.6, metalness: 0.3 });
  const colMat = std({ color: 0x2b3036, roughness: 0.7, metalness: 0.5 });
  const pipeMat = std({ color: 0x6b4a32, roughness: 0.6, metalness: 0.6 });
  [[0, -wc, S2 + wt, wt], [0, wc, S2 + wt, wt], [-wc, 0, wt, S2 - wt], [wc, 0, wt, S2 - wt]].forEach(([x, z, w, d]) => {
    put(new THREE.Mesh(new THREE.BoxGeometry(w, wh, d), wallMat), x, wh / 2, z);
    const along = w > d, sx = Math.sign(x) || 0, sz = Math.sign(z) || 0;
    for (const o of [-9, -3, 3, 9]) {
      put(new THREE.Mesh(new THREE.BoxGeometry(0.8, wh + 0.5, 0.8), colMat), along ? o : x - sx * 0.4, (wh + 0.5) / 2, along ? z - sz * 0.4 : o);
    }
    const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.17, S2 - 1, 8), pipeMat);
    if (along) pipe.rotation.z = Math.PI / 2; else pipe.rotation.x = Math.PI / 2;
    put(pipe, along ? 0 : x - sx * 0.6, 1.7, along ? z - sz * 0.6 : 0, false, false);
  });
  put(new THREE.Mesh(new THREE.BoxGeometry(S2 + 1, 2.4, 0.6), wallMat), 0, wh + 1.2, -wc - 0.1);
  const winMat = new THREE.MeshBasicMaterial({ color: 0x2c4058 });
  for (let i = -3; i <= 3; i++) put(new THREE.Mesh(new THREE.PlaneGeometry(1.8, 0.9), winMat), i * 3.4, wh + 1.3, -wc + 0.22, false, false);

  // hanging lamps (pooled point lights, one of them faulty)
  const lampShade = std({ color: 0x20242a, roughness: 0.6, metalness: 0.6 });
  const bulbMat = new THREE.MeshBasicMaterial({ color: 0xffe2a8 });
  [[-6.5, -6.5], [6.5, -6.5], [-6.5, 6.5], [6.5, 6.5]].forEach(([x, z], i) => {
    put(new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 1.6, 4), lampShade), x, 5.9, z, false, false);
    put(new THREE.Mesh(new THREE.ConeGeometry(0.55, 0.4, 10, 1, true), lampShade), x, 5.0, z, false, false).material.side = THREE.DoubleSide;
    put(new THREE.Mesh(new THREE.SphereGeometry(0.17, 8, 6), bulbMat), x, 4.88, z, false, false);
    addTorchLight(i, x, 4.7, z, 2.1);
    lightPool[i].color.setHex(0xffd9a0);
  });
  arena.anim.push((t) => { lightPool[2].intensity *= (Math.sin(t * 41) * Math.sin(t * 13) > 0.8 ? 0.25 : 1); });

  // conveyor belts: dark rubber with scrolling yellow chevrons that point in the push direction
  const steel = std({ color: 0x30353b, roughness: 0.5, metalness: 0.6 });
  const rail = std({ color: 0xd2a21c, roughness: 0.6 });
  const scrollers = [];
  map.belts.forEach((b) => {
    const alongX = b.dx !== 0, len = (alongX ? b.hx : b.hz) * 2, wid = (alongX ? b.hz : b.hx) * 2;
    put(new THREE.Mesh(new THREE.BoxGeometry(b.hx * 2 + 0.3, 0.16, b.hz * 2 + 0.3), steel), b.x, 0.08, b.z, false, true);
    const rep = Math.max(2, Math.round(len / wid));
    const tex = beltTex(rep);
    const surf = new THREE.Mesh(new THREE.PlaneGeometry(len, wid).rotateX(-Math.PI / 2), std({ map: tex, emissive: 0x3a2a04, emissiveMap: tex, emissiveIntensity: 0.9, roughness: 0.8 }));
    surf.rotation.y = Math.atan2(-b.dz, b.dx);                       // local +x -> belt direction
    put(surf, b.x, 0.172, b.z, false, true);
    if (!scrollers.some((s) => s.tex === tex)) scrollers.push({ tex, tile: len / rep });
    // yellow rail on the outer edge only (the inner edges open into the next belt of the ring)
    const sd = alongX ? Math.sign(b.z) || 1 : Math.sign(b.x) || 1;
    put(new THREE.Mesh(new THREE.BoxGeometry(alongX ? len : 0.16, 0.14, alongX ? 0.16 : len), rail),
      b.x + (alongX ? 0 : sd * (b.hx + 0.04)), 0.2, b.z + (alongX ? sd * (b.hz + 0.04) : 0), false, true);
  });
  arena.anim.push((t) => { scrollers.forEach(({ tex, tile }) => { tex.offset.x = -((t * map.beltSpeed) / tile) % 1; }); });

  // crates (colliders = map.crates, axis-aligned boxes). Wood and metal, varying sizes; tall ones carry a small crate on top.
  const woodMat = std({ map: woodTex(), roughness: 0.9 });
  const metalMat = std({ map: metalCrateTex(), roughness: 0.55, metalness: 0.4 });
  map.crates.forEach((c) => {
    const w = c.hx * 2, d = c.hz * 2, mat = c.m === 'wood' ? woodMat : metalMat;
    put(new THREE.Mesh(new THREE.BoxGeometry(w, c.h, d), mat), c.x, c.h / 2, c.z);
    if (c.h >= 1.8) put(new THREE.Mesh(new THREE.BoxGeometry(w * 0.5, 0.7, d * 0.5), c.m === 'wood' ? metalMat : woodMat), c.x + w * 0.12, c.h + 0.35, c.z - d * 0.1);
  });
}

/* ---- Map 6: The Sunken Ruins ---- */
const quadAngle = (q) => Math.PI / 4 + q * (Math.PI / 2);   // 0 = SE, 1 = NE, 2 = NW, 3 = SW
const QUAD_NAME = ['south-east', 'north-east', 'north-west', 'south-west'];
const WATER_Y = -2.6;

function mossTex() {
  return cachedTex('moss', () => canvasTex(256, 256, (g, w, h) => {
    g.fillStyle = '#26281f'; g.fillRect(0, 0, w, h);
    const s = w / 4;
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
      const v = 82 + Math.floor(Math.random() * 34), off = y % 2 ? s / 2 : 0;
      g.fillStyle = `rgb(${v},${v + 5},${v - 4})`;
      for (const ox of [-w, 0]) g.fillRect(x * s + off + ox + 3, y * s + 3, s - 6, s - 6);
    }
    for (let i = 0; i < 260; i++) {   // moss clumps
      g.fillStyle = `rgba(${46 + Math.random() * 30},${100 + Math.random() * 50},${40 + Math.random() * 20},${0.12 + Math.random() * 0.3})`;
      g.beginPath(); g.arc(Math.random() * w, Math.random() * h, rand(2, 11), 0, TAU); g.fill();
    }
  }, 1 / 6, 1 / 6));
}
function waterTex() {
  return cachedTex('water', () => canvasTex(256, 256, (g, w, h) => {
    g.fillStyle = '#05333c'; g.fillRect(0, 0, w, h);
    g.lineCap = 'round';
    for (let i = 0; i < 90; i++) {
      const x = Math.random() * w, y = Math.random() * h, r = rand(8, 30);
      g.strokeStyle = `rgba(70,${200 + Math.random() * 55},${200 + Math.random() * 40},${0.12 + Math.random() * 0.3})`;
      g.lineWidth = rand(1, 3);
      for (const ox of [-w, 0, w]) for (const oy of [-h, 0, h]) { g.beginPath(); g.arc(x + ox, y + oy, r, 0.2, 2.2); g.stroke(); }
    }
  }, 7, 7));
}

function buildRuins(map) {
  const stoneTop = std({ map: mossTex(), roughness: 0.95 });
  const stoneSide = std({ color: 0x3c4236, roughness: 1, flatShading: true });
  const blockMat = std({ color: 0x66705a, roughness: 1, flatShading: true });
  const mossMat = std({ color: 0x3f6a34, roughness: 1, flatShading: true });
  const block = (w, h, d, x, y, z, rot, mat = blockMat) => {
    const geo = new THREE.BoxGeometry(w, h, d, 2, 1, 2);
    jitterGeo(geo, 0.12, Infinity);
    const m = put(new THREE.Mesh(geo, mat), x, y, z);
    m.rotation.y = rot;
    return m;
  };
  const slab = (pts, depth) => {   // extruded stone slab from [x, z] world points, top face at y = 0
    const shape = new THREE.Shape(pts.map(([x, z]) => new THREE.Vector2(x, -z)));
    const geo = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false });
    geo.rotateX(-Math.PI / 2);
    geo.translate(0, -depth, 0);
    return put(new THREE.Mesh(geo, [stoneTop, stoneSide]), 0, 0, 0);
  };
  const polar = (r, a) => [Math.sin(a) * r, Math.cos(a) * r];

  // central courtyard (never sinks), its pier and the raised dais
  slab(Array.from({ length: 48 }, (_, i) => polar(map.courtR, (i / 48) * TAU)), 1.4);
  put(new THREE.Mesh(new THREE.CylinderGeometry(map.courtR * 0.75, map.courtR * 0.55, 8, 10), stoneSide), 0, -5.4, 0, false, false);
  put(new THREE.Mesh(new THREE.CylinderGeometry(map.daisR, map.daisR + 0.5, 0.36, 24), [stoneSide, stoneTop, stoneSide]), 0, 0.17, 0, false, true);
  put(new THREE.Mesh(new THREE.RingGeometry(map.daisR - 0.55, map.daisR - 0.3, 32).rotateX(-Math.PI / 2),
    std({ color: 0x1c5c58, emissive: 0x23d6c0, emissiveIntensity: 0.7 })), 0, 0.36, 0, false, false);
  // broken pillar stumps around the courtyard rim (flat enough to walk past)
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TAU, [x, z] = polar(map.courtR - 0.3, a);
    block(0.55, 0.18, 0.4, x, 0.06, z, a, i % 3 ? blockMat : mossMat);
  }

  // the four outer quadrants: everything for one quadrant lives in one group so it can shake and sink as a unit
  const root = arenaGroup;
  const quads = [];
  for (let q = 0; q < 4; q++) {
    const g = new THREE.Group();
    root.add(g);
    arenaGroup = g;                       // put() / addFlame() now build into this quadrant
    const a = quadAngle(q), half = map.quadHalf, N = 12;
    const pts = [];
    for (let i = 0; i <= N; i++) pts.push(polar(map.outerR, a - half + (2 * half * i) / N));
    for (let i = N; i >= 0; i--) pts.push(polar(map.innerR, a - half + (2 * half * i) / N));
    slab(pts, 1.1);
    // walkway
    const mid = (map.courtR + map.innerR) / 2, [wx, wz] = polar(mid, a);
    const walk = put(new THREE.Mesh(new THREE.BoxGeometry(map.walkHalf * 2, 0.4, map.innerR - map.courtR + 0.5),
      [stoneSide, stoneSide, std({ map: mossTex(), color: 0xbfc4a8, roughness: 0.95 }), stoneSide, stoneSide, stoneSide]), wx, -0.215, wz);
    walk.rotation.y = a;
    // crumbling edge blocks and piers
    for (let i = 0; i < 9; i++) {
      const aa = a - half + (2 * half * (i + 0.5)) / 9;
      const [x, z] = polar(map.outerR - 0.25, aa);
      if (i !== 4) block(rand(0.5, 0.9), rand(0.1, 0.22), rand(0.35, 0.55), x, 0.05, z, aa, Math.random() < 0.35 ? mossMat : blockMat);
    }
    [-0.55, 0.55].forEach((k) => {
      const [x, z] = polar((map.innerR + map.outerR) / 2, a + k * half);
      block(1.7, 6, 1.7, x, -4.1, z, a, stoneSide);
    });
    // torch on its own little column just outside the playable stone
    const [tx, tz] = polar(map.outerR + 0.8, a);
    block(0.9, 3.6, 0.9, tx, -1.8, tz, a, stoneSide);
    standTorch(tx, 0, tz, q, 1.5);
    lightPool[q].position.set(tx * 0.88, 2.8, tz * 0.88);
    quads.push({ g, torch: arena.torches[arena.torches.length - 1], mode: 'idle', t: 0, vy: 0, a });
  }
  arenaGroup = root;
  arena.quads = quads;

  // glowing water far below, a second shimmering layer and drifting teal mist
  const wt = waterTex();
  const water = new THREE.Mesh(new THREE.PlaneGeometry(220, 220).rotateX(-Math.PI / 2),
    std({ map: wt, color: 0x4aa8a8, emissive: 0x1fd0c0, emissiveMap: wt, emissiveIntensity: 0.55, roughness: 0.25, metalness: 0.4 }));
  put(water, 0, WATER_Y, 0, false, true);
  const mist = new THREE.Mesh(new THREE.PlaneGeometry(60, 60).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ map: mistTexture(), color: 0x1a9c96, transparent: true, opacity: 0.28, blending: THREE.AdditiveBlending, depthWrite: false }));
  put(mist, 0, WATER_Y + 0.5, 0, false, false);

  // two courtyard braziers-of-light and a teal glow rising from the deep
  [[-3.6, 0], [3.6, 0]].forEach(([x, z], i) => {
    put(new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.12, 0.2, 7), stoneSide), x, 0.1, z);
    addFlame(x, 0.45, z, 0.6);
    addTorchLight(4 + i, x, 2.2, z, 0.8);
  });
  const glow = lightPool[6];
  glow.color.setHex(0x22d8c8); glow.distance = 34; glow.decay = 1.2;
  addTorchLight(6, 0, -1.2, 0, 2.2);

  arena.anim.push((t, dt) => {
    wt.offset.set(t * 0.012, t * 0.007);
    mist.rotation.y = t * 0.03;
    quads.forEach((qd) => {
      if (qd.mode === 'idle' || qd.mode === 'gone') return;
      qd.t += dt;
      const [cx, cz] = polar(10, qd.a);
      if (qd.mode === 'warn') {
        const k = Math.min(1, qd.t / 2);
        qd.g.position.set(Math.sin(qd.t * 47) * 0.1 * k, Math.sin(qd.t * 33) * 0.06 * k, Math.cos(qd.t * 41) * 0.1 * k);
        if (Math.random() < dt * 25) emit(cx + rand(-2.5, 2.5), 0.15, cz + rand(-2.5, 2.5), rand(-0.5, 0.5), rand(0.5, 2), rand(-0.5, 0.5), 0x9a9a80, 0.6);
        if (qd.t > 3.2) { qd.mode = 'idle'; qd.g.position.set(0, 0, 0); }   // the round ended before it fell
      } else {
        qd.vy -= 7 * dt;
        qd.g.position.y += qd.vy * dt;
        qd.g.position.x = Math.sin(qd.t * 31) * 0.08;
        qd.g.rotation.x = Math.cos(qd.a) * Math.min(0.07, qd.t * 0.06);     // tips outwards as it goes
        qd.g.rotation.z = -Math.sin(qd.a) * Math.min(0.07, qd.t * 0.06);
        if (qd.t < 1.6 && Math.random() < dt * 60) emit(cx + rand(-3, 3), WATER_Y + 0.1, cz + rand(-3, 3), rand(-1.5, 1.5), rand(3, 7), rand(-1.5, 1.5), Math.random() < 0.5 ? 0x9ff4ee : 0x3fc0c0, rand(0.5, 1.1), 11, WATER_Y);
        if (qd.g.position.y < -9) { qd.mode = 'gone'; qd.g.visible = false; }
      }
    });
  });
}
function warnQuad(q) {
  const qd = arena.quads && arena.quads[q];
  if (qd && qd.mode === 'idle') { qd.mode = 'warn'; qd.t = 0; }
}
function sinkQuad(q) {
  const qd = arena.quads && arena.quads[q];
  if (!qd || qd.mode === 'sink' || qd.mode === 'gone') return;
  qd.mode = 'sink'; qd.t = 0; qd.vy = -0.6;
  if (qd.torch) { qd.torch.base = 0; qd.torch.light.intensity = 0; arena.torches.splice(arena.torches.indexOf(qd.torch), 1); }
}

/* ---- Map 7: The Siege Battlements ---- */
function buildBattlements(map) {
  const { hx, hz } = map;
  const W = hx * 2, D = hz * 2;
  const sideMat = std({ map: stoneTex(4, 3), color: 0x6c6459, roughness: 1 });
  const topMat = std({ map: stoneTex(W / 9.5, D / 9.5), roughness: 0.9 });
  const wallMat = std({ map: stoneTex(1), color: 0x948b7e, roughness: 0.95 });
  const iron = std({ color: 0x25262b, roughness: 0.45, metalness: 0.8 });
  const wood = std({ map: woodTex(), roughness: 0.85 });
  const box = (w, h, d, x, y, z, mat = wallMat, cast = true) => put(new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat), x, y, z, cast, true);

  // the wall itself: a huge stone mass whose top is the fighting floor
  put(new THREE.Mesh(new THREE.BoxGeometry(W, 14, D), [sideMat, sideMat, topMat, sideMat, sideMat, sideMat]), 0, -7, 0, false, true);
  // parapets along the long edges: tall at the back, low at the front so they never hide the fight
  [[-1, 1.7], [1, 0.7]].forEach(([sd, h]) => {
    box(W, h * 0.6, 0.6, 0, h * 0.3, sd * (hz + 0.3));
    for (let x = -hx + 1; x <= hx - 1; x += 2.4) box(1.2, h * 0.5, 0.6, x, h * 0.85, sd * (hz + 0.3));
  });
  // flank merlons (the colliders) and a warning stripe along each open drop
  map.crates.forEach((c) => {
    box(c.hx * 2, c.h, c.hz * 2, c.x, c.h / 2, c.z);
    box(c.hx * 2 + 0.15, 0.2, c.hz * 2 + 0.15, c.x, c.h + 0.1, c.z);
  });
  const danger = std({ color: 0x9a2a1c, roughness: 0.8, emissive: 0x3a0c05 });
  for (const side of [-1, 1]) for (const z of [-3.5, 3.5]) put(new THREE.Mesh(new THREE.PlaneGeometry(0.25, 5).rotateX(-Math.PI / 2), danger), side * (hx - 0.2), 0.015, z, false, true);

  // tar pools with bubbles
  const tarMat = std({ color: 0x0b0806, roughness: 0.08, metalness: 0.6, emissive: 0x1a0a02 });
  const lip = std({ color: 0x1c130c, roughness: 0.7 });
  const bubbles = [];
  map.tar.forEach((p) => {
    put(new THREE.Mesh(new THREE.CircleGeometry(p.r, 36).rotateX(-Math.PI / 2), tarMat), p.x, 0.02, p.z, false, true);
    put(new THREE.Mesh(new THREE.RingGeometry(p.r - 0.12, p.r + 0.14, 36).rotateX(-Math.PI / 2), lip), p.x, 0.03, p.z, false, true);
    for (let i = 0; i < 7; i++) {
      const m = put(new THREE.Mesh(new THREE.SphereGeometry(0.16, 8, 6), tarMat), p.x, 0, p.z, false, false);
      bubbles.push({ m, p, seed: Math.random(), speed: rand(0.45, 0.9) });
    }
  });
  // coal braziers
  const coal = std({ color: 0x2a0c04, emissive: 0xff5512, emissiveIntensity: 1.2, roughness: 0.9, flatShading: true });
  map.circles.forEach((c, i) => {
    for (let l = 0; l < 3; l++) {
      const a = (l / 3) * TAU;
      box(0.1, 0.8, 0.1, c.x + Math.sin(a) * 0.4, 0.4, c.z + Math.cos(a) * 0.4, iron);
    }
    put(new THREE.Mesh(new THREE.CylinderGeometry(c.r, c.r * 0.6, 0.4, 10), iron), c.x, 0.95, c.z);
    for (let k = 0; k < 6; k++) put(new THREE.Mesh(new THREE.DodecahedronGeometry(0.18, 0), coal), c.x + rand(-0.35, 0.35), 1.18, c.z + rand(-0.35, 0.35), false, false);
    addFlame(c.x, 1.6, c.z, 0.9);
    addTorchLight(4 + i, c.x, 2.4, c.z, 1.7);
  });

  // catapult pads: iron coils, a hinged plank deck and an arrow pointing at the landing spot
  const gold = std({ color: 0xd9a826, emissive: 0x4a3606, roughness: 0.5 });
  const pads = map.pads.map((p) => {
    const dir = Math.sign(p.tx - p.x) || 1;
    box(2.3, 0.14, 2.3, p.x, 0.07, p.z, iron);
    for (const [ox, oz] of [[-0.7, -0.7], [-0.7, 0.7], [0.7, -0.7], [0.7, 0.7]]) {
      for (let k = 0; k < 3; k++) put(new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.05, 6, 12).rotateX(Math.PI / 2), iron), p.x + ox, 0.18 + k * 0.08, p.z + oz, false, false);
    }
    const root = arenaGroup, deck = new THREE.Group();
    deck.position.set(p.x - dir * 1.05, 0.42, p.z);          // hinge on the far side from the target
    root.add(deck);
    arenaGroup = deck;
    box(2.1, 0.16, 2.1, dir * 1.05, 0, 0, wood);
    [-1, 1].forEach((sd) => { const arm = box(0.9, 0.03, 0.2, dir * 1.2, 0.1, sd * 0.28, gold, false); arm.rotation.y = sd * dir * 0.7; });
    arenaGroup = root;
    return { deck, dir, t: 9 };
  });
  arena.pads = pads;

  // corner torches
  [[-hx + 0.5, -hz - 0.3], [hx - 0.5, -hz - 0.3], [-hx + 0.5, hz + 0.3], [hx - 0.5, hz + 0.3]].forEach(([x, z], i) => standTorch(x, 0.4, z, i, 1.6));

  // far below: dark ground, and the siege camps burning in the distance
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(400, 400).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x0b0806 }));
  put(ground, 0, -26, 0, false, false);
  const fires = [];
  for (let i = 0; i < 16; i++) {
    const side = i % 2 ? 1 : -1, size = rand(4, 11);
    const x = side * rand(19, 48), z = rand(-55, 22), y = rand(-22, -9);
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: mistTexture(), color: i % 3 ? 0xff5a14 : 0xffa030, transparent: true, opacity: 0.7, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
    sp.position.set(x, y, z); sp.scale.set(size, size, 1);
    arenaGroup.add(sp);
    fires.push({ sp, size, x, y, z, seed: Math.random() * 10 });
  }
  const glow = lightPool[6];
  glow.color.setHex(0xff4a10); glow.distance = 60; glow.decay = 1.2;
  addTorchLight(6, 0, 5, -hz - 14, 1.6);

  arena.anim.push((t, dt) => {
    bubbles.forEach((b) => {
      const k = (t * b.speed + b.seed) % 1;
      if (k < b.speed * dt * 1.5) b.at = null;
      if (!b.at) { const a = Math.random() * TAU, d = Math.sqrt(Math.random()) * (b.p.r - 0.35); b.at = [b.p.x + Math.sin(a) * d, b.p.z + Math.cos(a) * d]; }
      b.m.position.set(b.at[0], 0.02, b.at[1]);
      b.m.scale.set(0.3 + k, 0.2 + k * 0.7, 0.3 + k);
    });
    coal.emissiveIntensity = 1.1 + Math.sin(t * 5) * 0.25;
    pads.forEach((p) => {
      p.t += dt;
      const kick = p.t < 0.12 ? p.t / 0.12 : Math.max(0, 1 - (p.t - 0.12) / 0.6);   // snap up, ease back down
      p.deck.rotation.z = p.dir * kick * 0.85;
    });
    fires.forEach((f) => {
      const k = 1 + Math.sin(t * 5 + f.seed) * 0.12 + Math.sin(t * 13 + f.seed) * 0.06;
      f.sp.scale.set(f.size * k, f.size * k, 1);
      if (Math.random() < dt * 0.8) emit(f.x, f.y, f.z, rand(-0.5, 0.5), rand(1, 3), rand(-0.5, 0.5), 0xff8a2a, 2, -1, -30);
    });
  });
}
function firePad(i) { if (arena.pads && arena.pads[i]) arena.pads[i].t = 0; }
const inTar = (map, x, z) => !!(map && map.tar && map.tar.some((t) => Math.hypot(x - t.x, z - t.z) < t.r));
/** Cosmetic height of the floor (only the ruins' dais is raised; physics stay flat). */
function groundHeight(map, x, z) {
  if (!map || map.type !== 'sunken_ruins') return 0;
  return 0.35 * clamp((map.daisR + 0.5 - Math.hypot(x, z)) / 0.5, 0, 1);
}

function buildArena(map, spawnPts) {
  disposeArena();
  arenaGroup = new THREE.Group();
  scene.add(arenaGroup);
  arena.type = map.type;

  const env = ENV[map.type] || ENV.lobby;   // 'classic' shares the lobby's look
  scene.background.setHex(env.bg);
  scene.fog.color.setHex(env.bg);
  scene.fog.near = env.fog[0]; scene.fog.far = env.fog[1];
  hemi.color.setHex(env.sky); hemi.groundColor.setHex(env.ground); hemi.intensity = env.hemi;
  key.color.setHex(env.key || 0xffc98f); key.intensity = env.keyI || 0.75;   // winter / factory tint the sun, the others keep the warm default

  if (map.type === 'bridge') buildBridge(map);
  else if (map.type === 'lava_pit') buildLavaPit(map);
  else if (map.type === 'pillar_maze') buildPillarMaze(map);
  else if (map.type === 'winter_wasteland') buildWinter(map);
  else if (map.type === 'abandoned_factory') buildFactory(map);
  else if (map.type === 'sunken_ruins') buildRuins(map);
  else if (map.type === 'battlements') buildBattlements(map);
  else buildClassic();

  addSpawnMarkers(spawnPts || lobbySpawnPts());
}

function updateArena(t, dt) {
  arena.torches.forEach(({ light, seed, base }) => {
    light.intensity = base - 0.05 + Math.sin(t * 9 + seed) * 0.18 + Math.sin(t * 23 + seed * 2) * 0.12;
  });
  arena.flames.forEach(({ f1, f2, seed }) => {
    const k = 1 + Math.sin(t * 11 + seed) * 0.18 + Math.sin(t * 29 + seed) * 0.1;
    f1.scale.set(1 / k, k, 1 / k);
    f2.scale.set(1 / k, k * 1.1, 1 / k);
  });
  arena.anim.forEach((fn) => fn(t, dt));
}

/** Mirror of the server's constrain(): walls + pillars. Hazards (abyss / lava) are deliberately NOT blocked. */
function constrainPos(map, x, z, r, air) {
  if (!map) {
    const m = Math.hypot(x, z), maxR = ARENA_R - 0.5;
    if (m > maxR) { x *= maxR / m; z *= maxR / m; }
    return { x, z };
  }
  if (map.type === 'bridge') return { x: clamp(x, -map.bound.hx, map.bound.hx), z: clamp(z, -map.bound.hz, map.bound.hz) };
  if (map.type === 'lava_pit' || map.type === 'classic') {
    const m = Math.hypot(x, z), maxR = map.outerR - 0.5;
    if (m > maxR) { x *= maxR / m; z *= maxR / m; }
    return { x, z };
  }
  if (map.type === 'sunken_ruins') {
    const m = Math.hypot(x, z), maxR = map.outerR + 3;
    if (m > maxR) { x *= maxR / m; z *= maxR / m; }
    return { x, z };
  }
  if (map.type === 'winter_wasteland' || map.type === 'abandoned_factory' || map.type === 'battlements') {
    let c = fitBounds(map, x, z);
    if (air) return c;        // Heroic Leap: sail over rocks, trees and crates
    for (let pass = 0; pass < 3; pass++) {
      const o = pushOutOfSolids(map, c.x, c.z, r);
      c = fitBounds(map, o.x, o.z);
      if (!o.moved) break;
    }
    return c;
  }
  const lim = map.half - 0.5, min = map.pillarR + r;
  x = clamp(x, -lim, lim); z = clamp(z, -lim, lim);
  if (air) return { x, z };   // Heroic Leap: sail over the pillars
  for (let pass = 0; pass < 3; pass++) {
    let moved = false;
    for (const p of map.pillars) {
      const dx = x - p.x, dz = z - p.z, d = Math.hypot(dx, dz);
      if (d < min) {
        if (d < 1e-4) x = p.x + min; else { x = p.x + (dx / d) * min; z = p.z + (dz / d) * min; }
        moved = true;
      }
    }
    x = clamp(x, -lim, lim); z = clamp(z, -lim, lim);
    if (!moved) break;
  }
  return { x, z };
}

/* ====================================================================== */
/* Particles (sparks, dust, embers) — one Points object, ring buffer      */
/* ====================================================================== */
const PN = 800;
const pPos = new Float32Array(PN * 3), pCol = new Float32Array(PN * 3), pBase = new Float32Array(PN * 3);
const pVel = new Float32Array(PN * 3), pLife = new Float32Array(PN), pMax = new Float32Array(PN), pGrav = new Float32Array(PN).fill(9), pFloor = new Float32Array(PN).fill(0.05);
for (let i = 0; i < PN; i++) pPos[i * 3 + 1] = -999;
const pGeo = new THREE.BufferGeometry();
pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
pGeo.setAttribute('color', new THREE.BufferAttribute(pCol, 3));
const points = new THREE.Points(pGeo, new THREE.PointsMaterial({
  size: 0.6, vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
}));
points.frustumCulled = false;
scene.add(points);
let pCur = 0;
const tmpCol = new THREE.Color();

function emit(x, y, z, vx, vy, vz, hex, life, grav = 9, floor = 0.05) {
  const i = pCur; pCur = (pCur + 1) % PN;
  tmpCol.setHex(hex);
  pPos[i * 3] = x; pPos[i * 3 + 1] = y; pPos[i * 3 + 2] = z;
  pVel[i * 3] = vx; pVel[i * 3 + 1] = vy; pVel[i * 3 + 2] = vz;
  pBase[i * 3] = tmpCol.r; pBase[i * 3 + 1] = tmpCol.g; pBase[i * 3 + 2] = tmpCol.b;
  pLife[i] = pMax[i] = life;
  pGrav[i] = grav;
  pFloor[i] = floor;
}
function burst(x, y, z, hex, n, speed, up = 3, life = 0.6, dirx = 0, dirz = 0) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2;
    const s = rand(0.3, 1) * speed;
    emit(x, y, z, Math.cos(a) * s + dirx * speed * 0.5, rand(0.2, 1) * up, Math.sin(a) * s + dirz * speed * 0.5, hex, life * rand(0.6, 1.2));
  }
}
function updateParticles(dt) {
  for (let i = 0; i < PN; i++) {
    if (pLife[i] <= 0) continue;
    pLife[i] -= dt;
    const i3 = i * 3;
    if (pLife[i] <= 0) { pPos[i3 + 1] = -999; pCol[i3] = pCol[i3 + 1] = pCol[i3 + 2] = 0; continue; }
    pVel[i3 + 1] -= pGrav[i] * dt;
    pPos[i3] += pVel[i3] * dt; pPos[i3 + 1] += pVel[i3 + 1] * dt; pPos[i3 + 2] += pVel[i3 + 2] * dt;
    if (pPos[i3 + 1] < pFloor[i]) { pPos[i3 + 1] = pFloor[i]; pVel[i3 + 1] *= -0.3; pVel[i3] *= 0.7; pVel[i3 + 2] *= 0.7; }
    const f = pLife[i] / pMax[i];
    pCol[i3] = pBase[i3] * f; pCol[i3 + 1] = pBase[i3 + 1] * f; pCol[i3 + 2] = pBase[i3 + 2] * f;
  }
  pGeo.attributes.position.needsUpdate = true;
  pGeo.attributes.color.needsUpdate = true;
}

/* ====================================================================== */
/* Knights                                                                */
/* ====================================================================== */
/* ---- cosmetic looks: helmet + armor (purely visual; the server only validates the indices) ---- */
const HELMS = [
  { id: 'visor',   name: 'Visored Helm',     icon: '🪖' },
  { id: 'plume',   name: 'Plumed Helm',      icon: '🪶' },
  { id: 'horned',  name: 'Horned Helm',      icon: '🐂' },
  { id: 'winged',  name: 'Winged Helm',      icon: '🦅' },
  { id: 'spartan', name: 'Crested Helm',     icon: '🏛️' },
  { id: 'crown',   name: 'Crowned Bascinet', icon: '👑' },
];
const ARMORS = [
  { id: 'plate',    name: 'Steel Plate',    icon: '🛡️' },
  { id: 'gilded',   name: 'Royal Gilded',   icon: '✨' },
  { id: 'obsidian', name: 'Obsidian',       icon: '🌑' },
  { id: 'mail',     name: 'Chainmail',      icon: '⛓️' },
  { id: 'fur',      name: 'Barbarian Furs', icon: '🐻' },
];
function normLook(l) {
  const o = l && typeof l === 'object' ? l : {};
  const pick = (v, n) => (Number.isInteger(v) && v >= 0 && v < n ? v : 0);
  return { helm: pick(o.helm, HELMS.length), armor: pick(o.armor, ARMORS.length) };
}
let mailTex = null;
function mailTexture() {
  if (mailTex) return mailTex;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = '#6f7a88'; g.fillRect(0, 0, 128, 128);
  g.lineWidth = 1.6;
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
    const ox = (y % 2) * 4;
    g.strokeStyle = (x + y) % 3 ? 'rgba(210,220,235,0.75)' : 'rgba(40,46,56,0.8)';
    g.beginPath(); g.arc(x * 8 + ox + 4, y * 8 + 4, 3.3, 0, Math.PI * 2); g.stroke();
  }
  mailTex = new THREE.CanvasTexture(c);
  mailTex.wrapS = mailTex.wrapT = THREE.RepeatWrapping;
  mailTex.repeat.set(1.5, 1.5);
  return mailTex;
}

/** (Re)builds everything that depends on the chosen helmet / armor. `k` is a buildKnight() result or a Knight. */
function applyLook(k, look) {
  look = normLook(look);
  k.look = look;
  while (k.cosm.children.length) {                       // drop the previous look
    const c = k.cosm.children[0];
    k.cosm.remove(c);
    c.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
  }
  k.cosmMats.forEach((m) => { const i = k.bodyMats.indexOf(m); if (i >= 0) k.bodyMats.splice(i, 1); m.dispose(); });
  k.cosmMats.length = 0;

  const C = k.slotColor;
  const add = (geo, col, opts = {}, tint = true) => {
    const m = new THREE.MeshStandardMaterial(Object.assign({ color: col, roughness: 0.55, metalness: 0.25 }, opts));
    if (tint) k.bodyMats.push(m);                         // tinted materials flash when the knight is hit
    k.cosmMats.push(m);
    const mesh = new THREE.Mesh(geo, m);
    mesh.castShadow = true;
    k.cosm.add(mesh);
    return mesh;
  };
  const at = (mesh, x, y, z) => { mesh.position.set(x, y, z); return mesh; };
  const steel = 0xb9bdc6, gold = 0xd8b04c;
  const glow = (col, i = 0.9) => ({ emissive: col, emissiveIntensity: i, roughness: 0.4 });

  /* ---------- armor ---------- */
  const A = ARMORS[look.armor].id;
  let chestCol = C, chestOpt = {}, plateCol = steel, plateOpt = { metalness: 0.6, roughness: 0.35 };
  let padCol = C, padOpt = {}, padK = [1, 1, 1], armCol = steel, armOpt = {};
  if (A === 'gilded')   { plateCol = gold; plateOpt = { metalness: 0.85, roughness: 0.28 }; padCol = gold; padOpt = { metalness: 0.85, roughness: 0.3 }; armCol = 0xc8a24a; armOpt = { metalness: 0.8 }; }
  if (A === 'obsidian') { chestCol = 0x24252d; chestOpt = { metalness: 0.7, roughness: 0.35 }; plateCol = 0x3a3c48; plateOpt = { metalness: 0.8, roughness: 0.3 }; padCol = 0x1c1d24; padOpt = { metalness: 0.7 }; armCol = 0x2c2e38; armOpt = { metalness: 0.7 }; }
  if (A === 'mail')     { chestCol = 0xaab4c2; chestOpt = { map: mailTexture(), metalness: 0.55, roughness: 0.5 }; plateCol = null; padCol = 0x6b4a2a; padOpt = { metalness: 0.05, roughness: 0.9 }; armCol = 0xaab4c2; armOpt = { map: mailTexture(), metalness: 0.55, roughness: 0.5 }; }
  if (A === 'fur')      { chestCol = 0x6f4a2c; chestOpt = { metalness: 0.02, roughness: 0.95 }; plateCol = 0xe3d9bd; plateOpt = { metalness: 0.05, roughness: 0.8 }; padCol = 0xd9d1bb; padOpt = { metalness: 0, roughness: 1 }; padK = [1.25, 1.35, 1.15]; armCol = 0x6f4a2c; armOpt = { metalness: 0.02, roughness: 0.95 }; }

  at(add(new THREE.BoxGeometry(0.96, 0.82, 0.55), chestCol, chestOpt), 0, 1.13, 0);
  if (plateCol !== null) {
    const pl = add(new THREE.BoxGeometry(A === 'fur' ? 0.34 : 0.6, A === 'fur' ? 0.34 : 0.55, 0.12), plateCol, plateOpt);
    at(pl, 0, A === 'fur' ? 1.2 : 1.15, 0.3);
  }
  [1, -1].forEach((sd) => {
    const pad = add(new THREE.BoxGeometry(0.36, 0.24, 0.52), padCol, padOpt);
    pad.scale.set(padK[0], padK[1], padK[2]);
    at(pad, sd * 0.66, 1.46, 0);
  });
  at(add(new THREE.BoxGeometry(0.24, 0.6, 0.26), armCol, armOpt), 0.66, 1.15, 0);
  // the sword arm's forearm lives on the sword pivot: restyle it to match
  const fm = k.forearm.material;
  fm.color.setHex(armCol); fm.metalness = armOpt.metalness !== undefined ? armOpt.metalness : 0.25; fm.roughness = armOpt.roughness !== undefined ? armOpt.roughness : 0.55;
  fm.map = armOpt.map || null; fm.needsUpdate = true;

  if (A === 'gilded') {
    [1, -1].forEach((sd) => {
      at(add(new THREE.BoxGeometry(0.05, 0.82, 0.58), gold, { metalness: 0.85, roughness: 0.3 }, false), sd * 0.49, 1.13, 0);
      const sp = add(new THREE.ConeGeometry(0.07, 0.26, 5), gold, { metalness: 0.85, roughness: 0.3 }, false);
      at(sp, sd * 0.66, 1.72, 0);
    });
    at(add(new THREE.BoxGeometry(0.98, 0.05, 0.58), gold, { metalness: 0.85, roughness: 0.3 }, false), 0, 1.53, 0);
    at(add(new THREE.BoxGeometry(0.13, 0.13, 0.05), C, glow(C, 0.7), false), 0, 1.15, 0.37);   // gem in the breastplate
  }
  if (A === 'obsidian') {
    at(add(new THREE.BoxGeometry(0.08, 0.6, 0.05), C, glow(C, 1.0), false), 0, 1.15, 0.37);     // glowing rune strip
    [1, -1].forEach((sd) => {
      at(add(new THREE.BoxGeometry(0.38, 0.05, 0.54), C, glow(C, 0.9), false), sd * 0.66, 1.6, 0);
      at(add(new THREE.BoxGeometry(0.05, 0.5, 0.05), C, glow(C, 0.7), false), sd * 0.36, 1.13, 0.3);
    });
  }
  if (A === 'mail') {
    at(add(new THREE.BoxGeometry(0.58, 0.8, 0.08), C, { roughness: 0.9, metalness: 0.02 }), 0, 1.02, 0.31);   // tabard in the player's colour
    at(add(new THREE.BoxGeometry(0.62, 0.1, 0.58), steel, { metalness: 0.7, roughness: 0.35 }), 0, 1.58, 0);  // gorget
  }
  if (A === 'fur') {
    for (let i = 0; i < 8; i++) {                                                                              // fur mantle
      const a = (i / 8) * Math.PI * 2;
      const f = add(new THREE.BoxGeometry(0.24, 0.18, 0.24), 0xe9e2d0, { metalness: 0, roughness: 1 });
      at(f, Math.sin(a) * 0.4, 1.6 + (i % 2) * 0.03, Math.cos(a) * 0.32);
      f.rotation.set(0.2 * Math.sin(a * 3), a, 0.15 * Math.cos(a * 2));
    }
    [1.32, 1.12].forEach((y) => at(add(new THREE.BoxGeometry(0.7, 0.07, 0.04), C, { roughness: 0.8 }, false), 0, y, 0.29));   // war paint
  }

  /* ---------- helmet ---------- */
  const H = HELMS[look.helm].id;
  const dkC = new THREE.Color(C).multiplyScalar(0.6).getHex();
  if (H === 'crown') {                                    // bare face under a gold crown
    at(add(new THREE.BoxGeometry(0.54, 0.54, 0.54), 0xe0b48a, { metalness: 0, roughness: 0.85 }), 0, 1.8, 0);
    at(add(new THREE.BoxGeometry(0.57, 0.15, 0.57), 0x4a2f1a, { metalness: 0, roughness: 1 }), 0, 1.99, 0);        // hair
    at(add(new THREE.BoxGeometry(0.4, 0.2, 0.1), 0x4a2f1a, { metalness: 0, roughness: 1 }), 0, 1.58, 0.27);          // beard
    [-1, 1].forEach((sd) => at(add(new THREE.BoxGeometry(0.07, 0.07, 0.04), 0x0a0a0c, {}, false), sd * 0.13, 1.83, 0.28));
    at(add(new THREE.BoxGeometry(0.6, 0.1, 0.6), gold, { metalness: 0.85, roughness: 0.28 }, false), 0, 2.12, 0);
    [[-0.26, -0.26], [0.26, -0.26], [-0.26, 0.26], [0.26, 0.26], [0, 0.27], [0, -0.27]].forEach(([x, z]) =>
      at(add(new THREE.BoxGeometry(0.09, 0.2, 0.09), gold, { metalness: 0.85, roughness: 0.28 }, false), x, 2.27, z));
    at(add(new THREE.BoxGeometry(0.1, 0.1, 0.04), C, glow(C, 0.9), false), 0, 2.13, 0.31);
  } else {
    at(add(new THREE.BoxGeometry(0.54, 0.54, 0.54), steel, { metalness: 0.65, roughness: 0.35 }), 0, 1.8, 0);
    at(add(new THREE.BoxGeometry(0.42, 0.08, 0.06), 0x0a0a0c, {}, false), 0, 1.82, 0.28);   // visor slit
    if (H === 'visor') {
      at(add(new THREE.BoxGeometry(0.1, 0.32, 0.56), C), 0, 2.17, 0);                       // the classic fore-aft crest
    } else if (H === 'plume') {
      at(add(new THREE.BoxGeometry(0.14, 0.08, 0.4), steel, { metalness: 0.7 }), 0, 2.1, 0);
      [[2.22, 0.06, 0.2, 0.34], [2.34, -0.1, 0.2, 0.34], [2.4, -0.28, 0.18, 0.3], [2.38, -0.46, 0.15, 0.26], [2.3, -0.6, 0.12, 0.2]].forEach(([y, z, h, d], i) => {
        const b = add(new THREE.BoxGeometry(0.12 - i * 0.008, h, d), i % 2 ? dkC : C, { roughness: 0.9, metalness: 0 });
        at(b, 0, y, z); b.rotation.x = 0.12 * i;
      });
    } else if (H === 'horned') {
      at(add(new THREE.BoxGeometry(0.58, 0.08, 0.58), C, { metalness: 0.4 }), 0, 1.99, 0);
      [1, -1].forEach((sd) => {
        const base = add(new THREE.ConeGeometry(0.11, 0.46, 7), 0xe8dfc4, { metalness: 0.05, roughness: 0.7 }, false);
        at(base, sd * 0.4, 2.08, 0); base.rotation.z = -sd * 1.15;
        const tip = add(new THREE.ConeGeometry(0.075, 0.38, 7), 0xf3ecd8, { metalness: 0.05, roughness: 0.7 }, false);
        at(tip, sd * 0.66, 2.3, 0); tip.rotation.z = -sd * 0.35;
      });
    } else if (H === 'winged') {
      at(add(new THREE.BoxGeometry(0.08, 0.22, 0.1), C), 0, 2.13, 0.2);
      [1, -1].forEach((sd) => {
        for (let i = 0; i < 4; i++) {
          const f = add(new THREE.BoxGeometry(0.04, 0.1, 0.46 - i * 0.05), i === 3 ? C : 0xf4f1e6, { metalness: 0.05, roughness: 0.8 }, false);
          at(f, sd * (0.33 + i * 0.07), 1.98 + i * 0.11, -0.02 - i * 0.07);
          f.rotation.z = -sd * (0.55 + i * 0.22);
        }
      });
    } else if (H === 'spartan') {
      at(add(new THREE.BoxGeometry(0.14, 0.12, 0.22), steel, { metalness: 0.7 }), 0, 2.1, 0);
      at(add(new THREE.BoxGeometry(0.92, 0.3, 0.14), C, { roughness: 0.9, metalness: 0 }), 0, 2.26, 0);   // transverse horsehair crest
      at(add(new THREE.BoxGeometry(0.92, 0.07, 0.16), dkC, { roughness: 0.9, metalness: 0 }), 0, 2.43, 0);
      [1, -1].forEach((sd) => at(add(new THREE.BoxGeometry(0.06, 0.32, 0.3), steel, { metalness: 0.7 }), sd * 0.3, 1.7, 0.1));   // cheek guards
      at(add(new THREE.BoxGeometry(0.06, 0.32, 0.06), steel, { metalness: 0.7 }), 0, 1.78, 0.3);                                // nose guard
    }
  }
}

function buildKnight(color, look) {
  const group = new THREE.Group();
  const bodyMats = [];
  const mk = (geo, col, opts = {}, tint = true) => {
    const m = new THREE.MeshStandardMaterial(Object.assign({ color: col, roughness: 0.55, metalness: 0.25 }, opts));
    if (tint) bodyMats.push(m);
    const mesh = new THREE.Mesh(geo, m);
    mesh.castShadow = true;
    return mesh;
  };
  const steel = 0xb9bdc6, dark = 0x3a3e48;

  const hipL = new THREE.Group(), hipR = new THREE.Group();
  hipL.position.set(0.22, 0.72, 0); hipR.position.set(-0.22, 0.72, 0);
  const legL = mk(new THREE.BoxGeometry(0.3, 0.72, 0.34), dark); legL.position.y = -0.36;
  const legR = mk(new THREE.BoxGeometry(0.3, 0.72, 0.34), dark); legR.position.y = -0.36;
  const bootL = mk(new THREE.BoxGeometry(0.34, 0.18, 0.46), 0x2a2a30); bootL.position.set(0, -0.68, 0.05);
  const bootR = bootL.clone();
  hipL.add(legL, bootL); hipR.add(legR, bootR);

  const torso = new THREE.Group();
  torso.position.y = 0;
  const belt = mk(new THREE.BoxGeometry(1.0, 0.14, 0.58), 0x5a3f22); belt.position.y = 0.76;
  // shield on the left arm (world +x) — always in the player's colour so knights stay easy to tell apart
  const shield = mk(new THREE.BoxGeometry(0.12, 0.85, 0.62), color); shield.position.set(0.8, 1.08, 0.12);
  const rim = mk(new THREE.BoxGeometry(0.16, 0.92, 0.7), 0x8d8f98, { metalness: 0.7 }); rim.position.set(0.77, 1.08, 0.12); rim.scale.set(0.7, 1, 1);
  const cosm = new THREE.Group();                         // chest / plates / pauldrons / helmet: rebuilt by applyLook()
  torso.add(belt, rim, shield, cosm);

  // sword arm (character's right = world -x)
  const swordPivot = new THREE.Group();
  swordPivot.position.set(-0.66, 1.25, 0.1);
  const forearm = mk(new THREE.BoxGeometry(0.24, 0.24, 0.62), steel); forearm.position.z = 0.22;
  const sword = new THREE.Group();
  sword.position.z = 0.42;
  const hilt = mk(new THREE.BoxGeometry(0.1, 0.1, 0.34), 0x5a3f22, {}, false);
  const guard = mk(new THREE.BoxGeometry(0.5, 0.1, 0.1), 0xc8a24a, { metalness: 0.7 }, false); guard.position.z = 0.2;
  const blade = mk(new THREE.BoxGeometry(0.14, 0.05, 1.55), 0xe6e9f0, { metalness: 0.85, roughness: 0.2, emissive: 0x222a38 }, false);
  blade.position.z = 1.0;
  const tip = mk(new THREE.BoxGeometry(0.08, 0.04, 0.2), 0xe6e9f0, { metalness: 0.85, roughness: 0.2 }, false); tip.position.z = 1.86;
  sword.add(hilt, guard, blade, tip);
  swordPivot.add(forearm, sword);

  group.add(hipL, hipR, torso, swordPivot);
  group.rotation.order = 'YXZ';
  const k = { group, bodyMats, hipL, hipR, torso, swordPivot, sword, forearm, cosm, cosmMats: [], slotColor: color, look: null };
  applyLook(k, look);
  return k;
}

/* ---- status icons above the head (burning, chill, stun, war cry, ward, rage, regen, tar) ---- */
function makeStatus() {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 56;
  const tex = new THREE.CanvasTexture(c);
  const spr = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
  spr.scale.set(3.4, 0.74, 1);
  spr.position.y = 4.05;
  spr.renderOrder = 11;
  spr.visible = false;
  return { c, g: c.getContext('2d'), tex, spr, key: '' };
}
const STATUS_FONT = '26px "Segoe UI Emoji","Apple Color Emoji","Noto Color Emoji",sans-serif';
function drawStatus(st, items) {
  const { g, c, tex } = st;
  g.clearRect(0, 0, c.width, c.height);
  const cell = 46, total = items.length * cell;
  let x = (c.width - total) / 2 + cell / 2;
  g.textAlign = 'center'; g.textBaseline = 'middle';
  items.forEach((it) => {
    g.fillStyle = 'rgba(10,6,4,0.82)';
    g.beginPath(); g.arc(x, 28, 20, 0, TAU); g.fill();
    g.lineWidth = 3; g.strokeStyle = it.c; g.stroke();
    g.font = STATUS_FONT; g.fillStyle = '#fff';
    g.fillText(it.e, x, 30);
    if (it.n) {
      g.font = '900 16px Cinzel, Georgia, serif';
      g.lineWidth = 4; g.strokeStyle = '#000'; g.strokeText(String(it.n), x + 14, 44);
      g.fillStyle = '#ffe27a'; g.fillText(String(it.n), x + 14, 44);
    }
    x += cell;
  });
  tex.needsUpdate = true;
}

function makeTag() {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 72;
  const tex = new THREE.CanvasTexture(c);
  const spr = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
  spr.scale.set(3.4, 0.96, 1);
  spr.position.y = 3.2;
  spr.renderOrder = 10;
  return { c, g: c.getContext('2d'), tex, spr };
}

/* ---- Legendary regalia (worn on the knight) ---- */
const glowMat = (color, opacity = 0.9) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });

/** Pulsing double ring on the ground under a legendary knight. */
function legendAura(color, radius) {
  const aura = new THREE.Group();
  const a = new THREE.Mesh(new THREE.RingGeometry(radius - 0.12, radius, 40).rotateX(-Math.PI / 2), glowMat(color, 0.8));
  const b = new THREE.Mesh(new THREE.RingGeometry(radius - 0.42, radius - 0.34, 6).rotateX(-Math.PI / 2), glowMat(color, 0.55));
  a.position.y = 0.07; b.position.y = 0.08;
  aura.add(a, b);
  return { aura, tick(t, alive) { aura.visible = alive; b.rotation.y = t * 1.8; a.material.opacity = 0.55 + Math.sin(t * 4) * 0.3; } };
}


/* ---- Battle perks (Keen Edge / Blood Frenzy / Troll Blood): visible gear + effects, not counted as legendary ---- */
const PERK_STAT = { keen: 'keen', frenzy: 'frenzy', trollblood: 'troll', grapple: 'grapple' };
const PERK_BUILD = {
  /* Grappling Hook: a coiled chain with an iron hook on the hip. */
  grapple(k) {
    const g = new THREE.Group();
    const iron = new THREE.MeshStandardMaterial({ color: 0x8a8f99, metalness: 0.9, roughness: 0.35 });
    const coil = new THREE.Mesh(new THREE.TorusGeometry(0.17, 0.045, 6, 14), iron);
    coil.position.set(0.55, 0.62, -0.18); coil.rotation.y = Math.PI / 2;
    const coil2 = coil.clone(); coil2.position.x += 0.0; coil2.position.y -= 0.1; coil2.scale.setScalar(0.85);
    const hook = new THREE.Mesh(new THREE.TorusGeometry(0.12, 0.04, 6, 10, Math.PI * 1.4), iron);
    hook.position.set(0.58, 0.32, -0.18); hook.rotation.y = Math.PI / 2;
    const tip = new THREE.Mesh(new THREE.ConeGeometry(0.06, 0.2, 5), iron);
    tip.position.set(0.58, 0.46, -0.1); tip.rotation.x = 0.6;
    g.add(coil, coil2, hook, tip);
    return { g, parent: k.group, tick(t) { hook.rotation.z = Math.sin(t * 2 + k.slot) * 0.06; } };
  },
  /* Keen Edge: the blade burns with a golden edge and throws glints; flares white on a critical hit. */
  keen(k) {
    const g = new THREE.Group();
    const edge = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.06, 1.62), glowMat(0xffd24a, 0.4));
    edge.position.z = 1.0;
    const tipGlow = new THREE.Mesh(new THREE.OctahedronGeometry(0.16), glowMat(0xfff3b8, 0.8));
    tipGlow.position.z = 1.9;
    g.add(edge, tipGlow);
    const p = new THREE.Vector3();
    return {
      g, parent: k.sword,
      tick(t, dt) {
        k.critFlash = Math.max(0, k.critFlash - dt);
        edge.material.opacity = 0.32 + Math.sin(t * 5) * 0.1 + k.critFlash * 1.4;
        tipGlow.scale.setScalar(0.7 + Math.sin(t * 7) * 0.2 + k.critFlash * 5);
        tipGlow.rotation.y = t * 3;
        if (k.alive && Math.random() < dt * (3 + k.critFlash * 60)) {
          p.set(0, 0.08, rand(0.4, 1.95)); k.sword.localToWorld(p);
          emit(p.x, p.y, p.z, rand(-0.4, 0.4), rand(0.3, 1.1), rand(-0.4, 0.4), Math.random() < 0.5 ? 0xfff2b0 : 0xffc43a, 0.4, 0);
        }
      },
    };
  },
  /* Blood Frenzy: a red aura and ground ring that swell with every stack; embers pour off at high rage. */
  frenzy(k) {
    const g = new THREE.Group();
    const auraMat = glowMat(0xff2a18, 0);
    const aura = new THREE.Mesh(new THREE.SphereGeometry(1.1, 16, 12), auraMat);
    aura.position.y = 1.1; aura.scale.set(1, 1.35, 1);
    const ringMat = glowMat(0xff3a1a, 0);
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.8, 1.0, 32).rotateX(-Math.PI / 2), ringMat);
    ring.position.y = 0.08;
    const spikes = new THREE.Group();
    for (let i = 0; i < 6; i++) {
      const s = new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.4, 4), glowMat(0xff5a2a, 0.0));
      const a = (i / 6) * TAU; s.position.set(Math.cos(a) * 0.9, 0.3, Math.sin(a) * 0.9); s.rotation.set(0, 0, 0);
      spikes.add(s);
    }
    g.add(aura, ring, spikes);
    let shown = 0;
    return {
      g, parent: k.group,
      tick(t, dt) {
        const n = k.rage || 0;
        shown = lerp(shown, n, 1 - Math.exp(-dt * 8));
        const pulse = 0.8 + Math.sin(t * (6 + n * 2.2)) * 0.2;
        auraMat.opacity = shown * 0.055 * pulse * (k.alive ? 1 : 0);
        aura.scale.set(1 + shown * 0.05, 1.35 + shown * 0.07, 1 + shown * 0.05);
        ringMat.opacity = (shown > 0.05 ? 0.25 + shown * 0.1 : 0) * pulse;
        ring.scale.setScalar(1 + shown * 0.07); ring.rotation.y = t * 2;
        spikes.rotation.y = -t * (1 + shown * 0.5);
        spikes.children.forEach((s) => { s.material.opacity = Math.min(0.9, shown * 0.2); s.scale.y = 0.6 + shown * 0.35 + Math.sin(t * 9 + s.position.x * 3) * 0.2; });
        if (k.alive && n > 0 && Math.random() < dt * (6 + n * 9)) {
          const a = Math.random() * TAU, r = rand(0.2, 0.8);
          emit(k.pos.x + Math.cos(a) * r, rand(0.3, 1.2), k.pos.z + Math.sin(a) * r, rand(-0.4, 0.4), rand(1.2, 2.8) + n * 0.3, rand(-0.4, 0.4), Math.random() < 0.5 ? 0xff3a1a : 0xff9a2a, rand(0.5, 0.9), -1);
        }
      },
    };
  },
  /* Troll Blood: a mantle of leaves circles the waist; while regenerating it glows green and sheds healing motes. */
  trollblood(k) {
    const g = new THREE.Group();
    const leaves = new THREE.Group();
    const leafMat = new THREE.MeshStandardMaterial({ color: 0x3f9a46, emissive: 0x145a1c, roughness: 0.8 });
    for (let i = 0; i < 7; i++) {
      const l = new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.38, 4), leafMat);
      const a = (i / 7) * TAU; l.position.set(Math.cos(a) * 0.78, 0.55 + (i % 2) * 0.12, Math.sin(a) * 0.78);
      l.rotation.set(Math.sin(a) * 0.9, 0, -Math.cos(a) * 0.9);
      leaves.add(l);
    }
    const auraMat = glowMat(0x4af06a, 0);
    const aura = new THREE.Mesh(new THREE.SphereGeometry(1.1, 16, 12), auraMat);
    aura.position.y = 1.1; aura.scale.set(1, 1.35, 1);
    const ringMat = glowMat(0x6fff8a, 0);
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.85, 1.0, 32).rotateX(-Math.PI / 2), ringMat);
    ring.position.y = 0.08;
    g.add(leaves, aura, ring);
    let glow = 0;
    return {
      g, parent: k.group,
      tick(t, dt) {
        glow = lerp(glow, k.regen && k.alive ? 1 : 0, 1 - Math.exp(-dt * 6));
        leaves.rotation.y = t * (0.5 + glow * 1.5);
        leafMat.emissiveIntensity = 0.5 + glow * 1.4;
        auraMat.opacity = glow * 0.1 * (0.8 + Math.sin(t * 5) * 0.2);
        ringMat.opacity = glow * 0.5; ring.scale.setScalar(1 + ((t * 0.8) % 1) * 0.35);
        if (k.alive && glow > 0.5 && Math.random() < dt * 16) {
          const a = Math.random() * TAU, r = rand(0.2, 0.9);
          emit(k.pos.x + Math.cos(a) * r, rand(0.1, 0.8), k.pos.z + Math.sin(a) * r, rand(-0.2, 0.2), rand(1.0, 2.2), rand(-0.2, 0.2), Math.random() < 0.6 ? 0x6fff8a : 0xd8ffc0, rand(0.6, 1.0), -0.5);
        }
      },
    };
  },
};

const LEGEND_BUILD = {
  /* A huge burning blade: glowing edge, dragon horns on the guard, flames licking along it. */
  dragonblade(k) {
    const g = new THREE.Group(), ring = legendAura(0xff4a10, 1.15);
    const edge = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.07, 1.75), glowMat(0xff5a10, 0.75));
    edge.position.z = 1.1;
    const core = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.1, 1.9), glowMat(0xffd24a, 0.95));
    core.position.z = 1.15;
    const point = new THREE.Mesh(new THREE.ConeGeometry(0.2, 0.5, 4).rotateX(Math.PI / 2), glowMat(0xff8a1a));
    point.position.z = 2.25;
    g.add(edge, core, point);
    [-1, 1].forEach((sd) => {
      const horn = new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.55, 5), new THREE.MeshStandardMaterial({ color: 0x5a0d08, emissive: 0x8a1a08, roughness: 0.5 }));
      horn.position.set(sd * 0.34, 0, 0.36); horn.rotation.set(Math.PI / 2, 0, -sd * 0.6);
      g.add(horn);
    });
    const flames = [];
    for (let i = 0; i < 6; i++) {
      const f = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.55, 5), glowMat(i % 2 ? 0xffa020 : 0xff4a10, 0.8));
      f.position.set(0, 0.2, 0.55 + i * 0.3);
      g.add(f); flames.push(f);
    }
    const tip = new THREE.Vector3();
    k.group.add(ring.aura);   // the ring sits on the knight, the fire on the sword (see drop)
    return {
      g, parent: k.sword, aura: ring.aura,
      drop() { k.group.remove(ring.aura); ring.aura.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); }); },
      tick(t, dt) {
        ring.tick(t, k.alive);
        flames.forEach((f, i) => { const s = 0.7 + Math.sin(t * 17 + i * 1.9) * 0.4; f.scale.set(1, s, 1); f.position.y = 0.1 + s * 0.2; });
        edge.material.opacity = 0.6 + Math.sin(t * 9) * 0.2;
        if (k.alive && Math.random() < dt * 30) {
          tip.set(0, 0.1, rand(0.7, 2.2)); k.sword.localToWorld(tip);
          emit(tip.x, tip.y, tip.z, rand(-0.4, 0.4), rand(0.8, 2.2), rand(-0.4, 0.4), Math.random() < 0.5 ? 0xff6a12 : 0xffd24a, 0.55, -1);
        }
      },
    };
  },

  /* A golden crown floating over the helm and three crackling orbs circling the knight. */
  stormcrown(k) {
    const g = new THREE.Group(), ring = legendAura(0x6fb8ff, 1.35);
    const gold = new THREE.MeshStandardMaterial({ color: 0xffcc3a, metalness: 0.85, roughness: 0.25, emissive: 0x7a5200 });
    const crown = new THREE.Group();
    crown.add(new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.34, 0.2, 16, 1, true), gold));
    crown.children[0].material.side = THREE.DoubleSide;
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * TAU;
      const spike = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.36, 4), gold);
      spike.position.set(Math.sin(a) * 0.38, 0.26, Math.cos(a) * 0.38);
      const gem = new THREE.Mesh(new THREE.OctahedronGeometry(0.07, 0), glowMat(0x9fe0ff));
      gem.position.set(Math.sin(a) * 0.38, 0.5, Math.cos(a) * 0.38);
      crown.add(spike, gem);
    }
    const orbit = new THREE.Group(), orbs = [];
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * TAU;
      const orb = new THREE.Group();
      orb.add(new THREE.Mesh(new THREE.IcosahedronGeometry(0.15, 0), glowMat(0xffffff)), new THREE.Mesh(new THREE.IcosahedronGeometry(0.3, 1), glowMat(0x3f8cff, 0.5)));
      orb.position.set(Math.sin(a) * 1.25, 0, Math.cos(a) * 1.25);
      orbit.add(orb); orbs.push(orb);
    }
    g.add(crown, orbit, ring.aura);
    return {
      g, parent: k.group, aura: ring.aura,
      tick(t, dt) {
        ring.tick(t, k.alive);
        crown.visible = orbit.visible = k.alive;
        crown.position.y = 2.55 + Math.sin(t * 2.4) * 0.07; crown.rotation.y = t * 0.9;
        orbit.position.y = 1.35; orbit.rotation.y = t * 2.6;
        orbs.forEach((o, i) => { o.position.y = Math.sin(t * 4 + i * 2.1) * 0.35; o.rotation.set(t * 6, t * 5, 0); });
        if (k.alive && Math.random() < dt * 14) {
          const a = Math.random() * TAU;
          emit(k.pos.x + Math.sin(a) * 1.2, rand(0.8, 2), k.pos.z + Math.cos(a) * 1.2, rand(-2, 2), rand(-1, 2), rand(-2, 2), 0x9fd4ff, 0.22, 0);
        }
      },
    };
  },

  /* Two big wings of fire on the back; they blaze while the rebirth is ready and smoulder once spent. */
  phoenix(k) {
    const g = new THREE.Group(), ring = legendAura(0xffa020, 0.95);
    const wings = [-1, 1].map((sd) => {
      const wing = new THREE.Group();
      wing.position.set(sd * 0.28, 1.42, -0.36);
      for (let i = 0; i < 7; i++) {
        const len = 1.75 - Math.abs(i - 1.5) * 0.17;
        const geo = new THREE.ConeGeometry(0.19, len, 4).translate(0, len / 2, 0);
        const feather = new THREE.Mesh(geo, glowMat(i < 2 ? 0xffe066 : i < 5 ? 0xff8a1a : 0xe0300c, 0.85));
        feather.scale.z = 0.2;
        feather.rotation.z = -sd * (0.35 + i * 0.29);     // fan out from up to down
        feather.position.z = -i * 0.012;
        wing.add(feather);
      }
      g.add(wing);
      return { wing, sd };
    });
    g.add(ring.aura);
    return {
      g, parent: k.group, aura: ring.aura,
      tick(t, dt) {
        ring.tick(t, k.alive);
        const flap = Math.sin(t * (k.air ? 14 : 3 + Math.min(k.spd, 8) * 0.7)) * (k.air ? 0.6 : 0.28);
        const power = k.phoenixReady ? 1 : 0.35;
        wings.forEach(({ wing, sd }) => {
          wing.visible = k.alive;
          wing.rotation.y = sd * (0.35 + flap);
          wing.children.forEach((f, i) => { f.material.opacity = power * (0.75 + Math.sin(t * 8 + i) * 0.15); });
        });
        if (k.alive && Math.random() < dt * 22 * power) {
          const sd = Math.random() < 0.5 ? 1 : -1, back = -0.5, out = sd * rand(0.4, 1.6);
          emit(k.pos.x + Math.cos(k.rot) * out + Math.sin(k.rot) * back, rand(1.2, 2.6), k.pos.z - Math.sin(k.rot) * out + Math.cos(k.rot) * back,
            rand(-0.3, 0.3), rand(-0.2, 1), rand(-0.3, 0.3), Math.random() < 0.5 ? 0xff6a12 : 0xffd24a, 0.6, 1);
        }
      },
    };
  },
};

class Knight {
  constructor(p) {
    this.id = p.id; this.slot = p.slot; this.name = p.name;
    const k = buildKnight(SLOT_HEX[p.slot], p.look);
    Object.assign(this, k);
    scene.add(this.group);
    this.tag = makeTag();
    this.group.add(this.tag.spr);
    this.statusFx = makeStatus();
    this.group.add(this.statusFx.spr);
    this.sl = false; this.stun = false; this.cry = false; this.bp = false; this.bh = false; this.bs = 0; this.cursed = false; this.fuse = 0;

    this.pos = new THREE.Vector3(p.spawn.x, 0, p.spawn.z);
    this.target = this.pos.clone();
    this.rot = p.spawn.rot; this.targetRot = this.rot;
    this.lastX = this.pos.x; this.lastZ = this.pos.z;
    this.hp = 100; this.maxHp = 100; this.alive = true;
    this.size = 1; this.targetSize = 1; this.swordScale = 1; this.targetSword = 1;
    this.slashT = -1; this.slashDur = 0.25;
    this.flash = 0; this.burning = false;
    this.walk = 0; this.spd = 0; this.fall = 0; this.dirty = true;
    this.fallKind = null; this.fallT = 0; this.fallY = 0; this.fallVy = 0;
    this.isLocal = false;
    this.swordPivot.rotation.set(-1.0, -0.2, 0);
    this.air = null;        // Heroic Leap airtime state { t, dur }
    this.launch = null;     // finisher launch (slow-mo knock-away) { x,y,z,vx,vy,vz,rot,spin }
    this.anchorN = 0; this.anchorFx = null;
    this.ward = false; this.wardMesh = null;
    this.stanceFx = null; this.fleetFx = null;
    this.mired = false; this.tarT = 0;
    this.legend = {}; this.phoenixReady = false;
    this.perks = {}; this.rage = 0; this.regen = false; this.critFlash = 0;
  }
  setInfo(p) { this.name = p.name; this.dirty = true; }
  /** Helmet / armor changed in the lobby's Customize screen. */
  setLook(l) {
    const n = normLook(l);
    if (this.look && this.look.helm === n.helm && this.look.armor === n.armor) return;
    applyLook(this, n);
  }
  setStats(st) {
    this.maxHp = st.maxHp; this.targetSize = st.size; this.targetSword = st.swordScale; this.dirty = true;
    this.setAnchor(st.anchor || 0);
    this.setGear(st);
    this.setLegends(st);
    this.setPerks(st);
  }
  /** Keen Edge / Blood Frenzy / Troll Blood gear and auras. */
  setPerks(st) {
    for (const id of Object.keys(PERK_BUILD)) {
      const want = !!st[PERK_STAT[id]], have = this.perks[id];
      if (want && !have) {
        const fx = PERK_BUILD[id](this);
        fx.parent.add(fx.g);
        this.perks[id] = fx;
      } else if (!want && have) {
        have.parent.remove(have.g);
        have.g.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
        delete this.perks[id];
      }
    }
  }
  /** Build or remove the legendary regalia to match the stats. */
  setLegends(st) {
    let changed = false;
    for (const id of Object.keys(LEGEND_BUILD)) {
      const want = !!st[id], have = this.legend[id];
      if (want && !have) {
        const fx = LEGEND_BUILD[id](this);
        fx.parent.add(fx.g);
        this.legend[id] = fx;
        changed = true;
      } else if (!want && have) {
        have.parent.remove(have.g);
        if (have.drop) have.drop();
        have.g.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
        delete this.legend[id];
        changed = true;
      }
    }
    if (changed) this.dirty = true;
  }
  /** Iron Stance: iron greaves. Fleet Footwork: little wings on the boots. */
  setGear(st) {
    const toggle = (key, on, make) => {
      if (on && !this[key]) {
        this[key] = [this.hipL, this.hipR].map((hip, i) => { const m = make(i ? -1 : 1); hip.add(m); return m; });
      } else if (!on && this[key]) {
        this[key].forEach((m) => { m.parent.remove(m); m.geometry.dispose(); m.material.dispose(); });
        this[key] = null;
      }
    };
    toggle('stanceFx', st.ironStance > 0, () => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.36, 0.44), new THREE.MeshStandardMaterial({ color: 0x6f7480, metalness: 0.85, roughness: 0.35 }));
      m.position.set(0, -0.44, 0.02); m.castShadow = true;
      return m;
    });
    toggle('fleetFx', st.fleet > 0, (side) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.2, 0.42), new THREE.MeshStandardMaterial({ color: 0xf4f0e0, emissive: 0x6a6040, roughness: 0.6 }));
      m.position.set(side * 0.21, -0.55, -0.14); m.rotation.x = 0.5;
      return m;
    });
  }
  /** Guardian's Aegis: a shimmering bubble while the ward is ready. */
  setWard(on) {
    this.ward = on;
    if (on && !this.wardMesh) {
      this.wardMesh = new THREE.Mesh(new THREE.SphereGeometry(1.3, 20, 14), new THREE.MeshBasicMaterial({
        color: 0x8fd8ff, transparent: true, opacity: 0.2, blending: THREE.AdditiveBlending, depthWrite: false,
      }));
      this.wardMesh.position.y = 1.15;
      this.group.add(this.wardMesh);
    }
    if (this.wardMesh) this.wardMesh.visible = on && this.alive && !this.fallKind;
  }
  /** Heavy Anchor: dark iron shackles around the ankles, orbiting weights and a faint black aura. */
  setAnchor(n) {
    if (n === this.anchorN) return;
    this.anchorN = n;
    if (this.anchorFx) {
      this.group.remove(this.anchorFx.g);
      this.anchorFx.g.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
      this.anchorFx = null;
    }
    if (!n) return;
    const g = new THREE.Group();
    const iron = new THREE.MeshStandardMaterial({ color: 0x16181d, metalness: 0.9, roughness: 0.38 });
    const rim = 0.78 + 0.07 * Math.min(n, 4);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(rim, 0.09, 8, 24), iron);
    ring.rotation.x = Math.PI / 2; ring.position.y = 0.14;
    const ring2 = new THREE.Mesh(new THREE.TorusGeometry(rim * 0.86, 0.06, 8, 24), iron);
    ring2.rotation.x = Math.PI / 2; ring2.position.y = 0.46;
    const weights = new THREE.Group();
    for (let i = 0; i < 3; i++) {
      const w = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.3, 0.26), iron);
      const a = (i / 3) * Math.PI * 2;
      w.position.set(Math.cos(a) * rim, 0.3, Math.sin(a) * rim);
      w.rotation.set(0.5, a, 0.3);
      weights.add(w);
    }
    const auraMat = new THREE.MeshBasicMaterial({ color: 0x07080c, transparent: true, opacity: 0.17, depthWrite: false });
    const aura = new THREE.Mesh(new THREE.SphereGeometry(1.15, 16, 12), auraMat);
    aura.position.y = 1.05; aura.scale.set(1, 1.3, 1);
    g.add(ring, ring2, weights, aura);
    this.group.add(g);
    this.anchorFx = { g, weights, aura, auraMat, ring, ring2 };
  }
  startLeap(dur, peak = LEAP_PEAK) { this.air = { t: 0, dur: Math.max(0.2, dur || 0.7), peak }; this.slashT = -1; }
  /** Finisher: knock the defeated knight away (dir = unit vector, pos = world position, runs on slowed-down time). */
  launchNow(lx, lz) {
    this.launch = { x: 0, y: 0, z: 0, vx: lx * 24, vy: 16, vz: lz * 24, rot: 0, spin: 9 };
  }
  setHp(h) { if (h !== this.hp) { this.hp = h; this.dirty = true; } }
  snapTo(x, z, rot) {
    this.pos.set(x, 0, z); this.target.set(x, 0, z);
    this.lastX = x; this.lastZ = z;
    if (rot !== undefined) { this.rot = rot; this.targetRot = rot; }
  }
  startFall(kind) {
    if (this.fallKind) return;
    this.air = null; this.launch = null;
    for (const id in this.legend) { const aura = this.legend[id].aura; if (aura) aura.visible = false; }
    for (const id in this.perks) this.perks[id].g.visible = false;
    if (this.wardMesh) this.wardMesh.visible = false;
    this.fallKind = kind; this.fallT = 0; this.fallY = 0; this.fallVy = kind === 'abyss' || kind === 'water' ? -1 : 0;
    this.splashed = false; this.mired = false;
  }
  resetFall() {
    this.fallKind = null; this.fallT = 0; this.fallY = 0; this.fallVy = 0;
    this.group.visible = true;
    for (const id in this.perks) this.perks[id].g.visible = true;
    this.rage = 0; this.regen = false; this.critFlash = 0;
    this.group.rotation.z = 0;
    this.launch = null; this.air = null;
  }
  updateFall(dt) {
    const g = this.group;
    this.fallT += dt;
    this.tag.spr.visible = false;
    this.statusFx.spr.visible = false;
    g.position.x = this.pos.x; g.position.z = this.pos.z;
    g.rotation.y = this.rot;
    if (this.fallKind === 'abyss') {
      this.fallVy -= 26 * dt;
      this.fallY += this.fallVy * dt;
      g.position.y = this.fallY;
      g.rotation.x = -this.fallT * 3.2;
      g.rotation.z = this.fallT * 1.7;
      g.scale.setScalar(this.size * Math.max(0.4, 1 - this.fallT * 0.3));
      if (this.fallY < -48) g.visible = false;
    } else if (this.fallKind === 'water') {
      // drop to the surface, splash, then go under slowly
      if (!this.splashed) {
        this.fallVy -= 22 * dt;
        if (this.fallY < WATER_Y && this.fallVy < 0) {
          this.splashed = true; this.fallVy = -0.9;
          for (let i = 0; i < 40; i++) { const a = Math.random() * TAU, v = rand(1, 4); emit(this.pos.x, WATER_Y + 0.1, this.pos.z, Math.sin(a) * v, rand(3, 8), Math.cos(a) * v, i % 3 ? 0x9ff4ee : 0xffffff, rand(0.5, 1), 13, WATER_Y); }
        }
      } else if (Math.random() < 0.3) {
        emit(this.pos.x + rand(-0.4, 0.4), WATER_Y + 0.1, this.pos.z + rand(-0.4, 0.4), 0, rand(0.4, 1.2), 0, 0x9ff4ee, 0.5, 1, WATER_Y);
      }
      this.fallY += this.fallVy * dt;
      g.position.y = this.fallY;
      g.rotation.x = -Math.min(this.fallT, 1.2) * 1.1;
      g.scale.setScalar(this.size);
      if (this.fallY < WATER_Y - 2.4) g.visible = false;
    } else {
      // lava: sink, tilt back and glow while burning up
      const sink = Math.min(this.fallT * 1.5, 2.8);
      g.position.y = -sink;
      g.rotation.x = -Math.min(this.fallT, 1) * 0.6;
      g.scale.setScalar(this.size);
      this.bodyMats.forEach((m) => { m.emissive.setHex(0xff6a10); m.emissiveIntensity = 1.2; });
      if (this.fallT < 1.8 && Math.random() < 0.8) {
        emit(this.pos.x + rand(-0.5, 0.5), rand(0.1, 0.8), this.pos.z + rand(-0.5, 0.5), rand(-0.5, 0.5), rand(2, 4.5), rand(-0.5, 0.5), Math.random() < 0.5 ? 0xff8a2a : 0x6a5a50, rand(0.6, 1.2), 1.5);
      }
      if (this.fallT > 2.3) g.visible = false;
    }
  }
  /** Status icons above the head: only redraws when the set of statuses changes. */
  updateStatus() {
    const st = this.statusFx, items = [];
    if (this.alive && !this.fallKind) {
      if (this.stun) items.push({ e: '💫', c: '#ffe14a' });
      if (this.burning) items.push({ e: '🔥', c: '#ff7a2a' });
      if (this.sl) items.push({ e: '🧊', c: '#7fd8ff' });
      if (this.cry) items.push({ e: '📣', c: '#ff5a3a' });
      if (this.cursed) items.push({ e: '💣', c: '#ff3a3a', n: this.fuse });
      if (this.bp) items.push({ e: '💪', c: '#ff7a3a' });
      if (this.bh) items.push({ e: '💨', c: '#ffd84a' });
      if (this.bs > 0) items.push({ e: '🔰', c: '#6fc8ff', n: this.bs });
      if (this.ward) items.push({ e: '💠', c: '#8fd8ff' });
      if (this.rage > 0) items.push({ e: '😤', c: '#ff4a3a', n: this.rage });
      if (this.regen) items.push({ e: '🌿', c: '#6fff8a' });
      if (this.mired) items.push({ e: '🛢️', c: '#b0a090' });
    }
    const key = items.map((i) => i.e + (i.n || '')).join('|');
    if (key !== st.key) { st.key = key; if (items.length) drawStatus(st, items); }
    st.spr.visible = items.length > 0;
  }
  startSlash(cd) { this.slashT = 0; this.slashDur = clamp((cd || 0.5) * 0.7, 0.12, 0.26); }
  drawTag() {
    const { g, c, tex } = this.tag;
    g.clearRect(0, 0, c.width, c.height);
    g.textAlign = 'center';
    g.font = '900 28px Cinzel, Georgia, serif';
    g.lineWidth = 6; g.strokeStyle = '#000';
    const legendary = Object.keys(this.legend).length > 0;
    const label = legendary ? `★ ${this.name} ★` : this.name;
    g.strokeText(label, 128, 28, 250);
    g.fillStyle = legendary ? '#ffd65a' : '#fff';
    g.fillText(label, 128, 28, 250);
    const ratio = clamp(this.hp / this.maxHp, 0, 1);
    g.fillStyle = '#000'; g.fillRect(36, 40, 184, 18);
    g.fillStyle = ratio > 0.5 ? '#43c25a' : ratio > 0.25 ? '#e0b82e' : '#d9402f';
    g.fillRect(39, 43, 178 * ratio, 12);
    g.strokeStyle = SLOT_CSS[this.slot]; g.lineWidth = 2; g.strokeRect(36, 40, 184, 18);
    tex.needsUpdate = true;
    this.dirty = false;
  }
  update(dt) {
    if (!this.isLocal) {
      this.pos.lerp(this.target, 1 - Math.exp(-dt * 16));
      this.rot = lerpAngle(this.rot, this.targetRot, 1 - Math.exp(-dt * 14));
    }
    const moved = Math.hypot(this.pos.x - this.lastX, this.pos.z - this.lastZ);
    this.lastX = this.pos.x; this.lastZ = this.pos.z;
    this.spd = lerp(this.spd, moved / Math.max(dt, 0.001), 0.2);

    this.size = lerp(this.size, this.targetSize, 1 - Math.exp(-dt * 6));
    this.swordScale = lerp(this.swordScale, this.targetSword, 1 - Math.exp(-dt * 6));
    this.fall = lerp(this.fall, this.alive ? 0 : 1, 1 - Math.exp(-dt * 7));
    if (this.fallKind) { this.updateFall(dt); return; }

    // Heroic Leap: parabolic jump arc on the Y axis
    let ay = 0, lean = 0;
    if (this.air) {
      this.air.t += dt;
      const p = clamp(this.air.t / this.air.dur, 0, 1);
      ay = 4 * this.air.peak * p * (1 - p);
      lean = 0.5 * (1 - 2 * p);
      if (Math.random() < 0.8) emit(this.pos.x + rand(-0.3, 0.3), ay + 0.2, this.pos.z + rand(-0.3, 0.3), rand(-0.6, 0.6), rand(-0.5, 0.8), rand(-0.6, 0.6), 0xe6edf5, 0.4, 1);
      if (p >= 1) { this.air = null; ay = 0; leapLand(this); }
    }
    // Finisher launch (physically integrated on the slowed-down clock)
    let lx = 0, ly = 0, lz = 0;
    const ln = this.launch;
    if (ln) {
      ln.vy -= 16 * dt;
      ln.x += ln.vx * dt; ln.y += ln.vy * dt; ln.z += ln.vz * dt;
      if (ln.y < 0) { ln.y = 0; ln.vy *= -0.35; ln.vx *= 0.6; ln.vz *= 0.6; ln.spin *= 0.5; if (Math.abs(ln.vy) < 1.2) ln.vy = 0; }
      ln.rot += ln.spin * dt;
      lx = ln.x; ly = ln.y; lz = ln.z;
      if (Math.random() < 0.7) emit(this.pos.x + lx, ly + 1, this.pos.z + lz, rand(-1, 1), rand(0, 2), rand(-1, 1), Math.random() < 0.5 ? 0xffc040 : 0xff4a30, 0.5, 4);
    }
    this.group.position.set(this.pos.x + lx, 0.32 * this.fall * this.size + ay + ly + groundHeight(S.map, this.pos.x, this.pos.z), this.pos.z + lz);
    // wading through hot tar: sizzle and smoke
    this.tarT -= dt;
    if (this.mired && this.alive) {
      if (this.tarT <= 0) { Sfx.tar(); this.tarT = 0.45; }
      if (Math.random() < dt * 20) emit(this.pos.x + rand(-0.4, 0.4), 0.15, this.pos.z + rand(-0.4, 0.4), rand(-0.3, 0.3), rand(0.8, 1.8), rand(-0.3, 0.3), Math.random() < 0.3 ? 0xff8a2a : 0x7a6a60, 0.7, -0.5);
    }
    this.group.scale.setScalar(this.size);
    this.group.rotation.y = this.rot;
    this.group.rotation.x = -this.fall * 1.45 + lean;
    this.group.rotation.z = ln ? ln.rot : 0;
    this.sword.scale.setScalar(this.swordScale);
    if (this.anchorFx) {
      const t = performance.now() * 0.001, a = this.anchorFx;
      a.weights.rotation.y = -t * 0.9;
      a.auraMat.opacity = 0.15 + Math.sin(t * 2.2) * 0.04;
      a.ring.rotation.z = Math.sin(t * 1.3) * 0.04;
    }

    // walk cycle
    const mv = clamp(this.spd / 4, 0, 1.4) * (this.alive ? 1 : 0);
    this.walk += this.spd * dt * 2.1;
    this.hipL.rotation.x = Math.sin(this.walk) * 0.75 * mv;
    this.hipR.rotation.x = -Math.sin(this.walk) * 0.75 * mv;
    this.torso.position.y = Math.abs(Math.sin(this.walk)) * 0.07 * mv;

    // sword animation
    if (this.slashT >= 0) {
      this.slashT += dt;
      const k = clamp(this.slashT / this.slashDur, 0, 1);
      const e = 1 - Math.pow(1 - k, 2);
      this.swordPivot.rotation.set(-0.12, lerp(-1.35, 1.35, e), 0);
      if (this.slashT > this.slashDur + 0.06) this.slashT = -1;
    } else {
      const s = 1 - Math.exp(-dt * 12);
      const idle = Math.sin(this.walk * 0.5) * 0.05;
      this.swordPivot.rotation.x = lerp(this.swordPivot.rotation.x, -1.0 + idle, s);
      this.swordPivot.rotation.y = lerp(this.swordPivot.rotation.y, -0.2, s);
    }

    // hit flash / burn tint
    this.flash = Math.max(0, this.flash - dt);
    const glow = this.flash > 0 ? this.flash / 0.2 * 0.9 : this.burning ? 0.35 + Math.sin(performance.now() * 0.02) * 0.15 : 0;
    const col = this.flash > 0 ? 0xff3322 : 0xff6a10;
    this.bodyMats.forEach((m) => { m.emissive.setHex(col); m.emissiveIntensity = glow; });
    if (this.burning && this.alive && Math.random() < 0.6) {
      emit(this.pos.x + rand(-0.4, 0.4), rand(0.5, 1.8), this.pos.z + rand(-0.4, 0.4), rand(-0.4, 0.4), rand(1.5, 3), rand(-0.4, 0.4), 0xff8a2a, 0.5);
    }

    for (const id in this.legend) this.legend[id].tick(performance.now() * 0.001, dt);
    for (const id in this.perks) this.perks[id].tick(performance.now() * 0.001, dt);
    this.tag.spr.visible = this.alive;
    this.updateStatus();
    if (this.dirty) this.drawTag();
  }
  dispose() {
    scene.remove(this.group);
    this.tag.tex.dispose();
    this.statusFx.tex.dispose();
  }
}

/* ====================================================================== */
/* Visual effects: slash arcs, projectiles, fire zones                    */
/* ====================================================================== */
const fxList = [];
const arcGeo = new THREE.RingGeometry(0.4, 1, 28, 1, -1.1, 2.2).rotateX(-Math.PI / 2);
const arcEdgeGeo = new THREE.RingGeometry(0.92, 1, 28, 1, -1.1, 2.2).rotateX(-Math.PI / 2);
let arcGeoHalf = 1.1;

function ensureArcGeo() {
  if (Math.abs(arcGeoHalf - C.ARC_HALF) < 1e-6) return;
  arcGeoHalf = C.ARC_HALF;
  const a = new THREE.RingGeometry(0.4, 1, 28, 1, -C.ARC_HALF, C.ARC_HALF * 2).rotateX(-Math.PI / 2);
  const b = new THREE.RingGeometry(0.92, 1, 28, 1, -C.ARC_HALF, C.ARC_HALF * 2).rotateX(-Math.PI / 2);
  arcGeo.copy(a); arcEdgeGeo.copy(b);
}

function addArc(x, z, rot, reach, slot, dur, gust = 0, dragon = 0) {
  const grp = new THREE.Group();
  const col = dragon ? new THREE.Color(0xff6a12) : new THREE.Color(SLOT_HEX[slot]).lerp(new THREE.Color(0xffffff), 0.55);
  if (dragon) {
    for (let i = 0; i < 26; i++) {
      const a = rot + rand(-C.ARC_HALF, C.ARC_HALF), rr = reach * rand(0.5, 1.05);
      emit(x + Math.sin(a) * rr, rand(0.6, 1.3), z + Math.cos(a) * rr, Math.sin(a) * rand(0.5, 2.5), rand(1, 3.5), Math.cos(a) * rand(0.5, 2.5), i % 3 ? 0xff6a12 : 0xffd24a, rand(0.35, 0.7), -1);
    }
  }
  const mk = (geo, op) => new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
    color: col, transparent: true, opacity: op, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
  }));
  const m1 = mk(arcGeo, 0.55), m2 = mk(arcEdgeGeo, 0.95);
  grp.add(m1, m2);
  // Gust Slash: two pale, counter-rotating wind ribbons around the normal arc
  const wind = [];
  if (gust > 0) {
    [0.8, 1.14].forEach((sc, i) => {
      const w = new THREE.Mesh(arcEdgeGeo, new THREE.MeshBasicMaterial({
        color: i ? 0xbff5e0 : 0xe8fff8, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
      }));
      w.scale.set(sc, 1, sc); w.position.y = i ? 0.22 : -0.18;
      grp.add(w); wind.push({ w, dir: i ? -1 : 1 });
    });
  }
  grp.position.set(x, 0.9, z);
  grp.scale.set(reach, 1, reach);
  scene.add(grp);
  const base = rot - Math.PI / 2;
  grp.rotation.y = base - 0.7;
  fxList.push({
    life: dur, max: dur,
    tick(dt) {
      this.life -= dt;
      const k = clamp(1 - this.life / this.max, 0, 1);
      grp.rotation.y = base - 0.7 + 1.4 * k;
      m1.material.opacity = 0.55 * (1 - k);
      m2.material.opacity = 0.95 * (1 - k);
      wind.forEach(({ w, dir }) => { w.rotation.y = dir * k * 1.1; w.material.opacity = 0.75 * (1 - k) * Math.min(1, k * 7); });
      return this.life > 0;
    },
    dispose() { scene.remove(grp); m1.material.dispose(); m2.material.dispose(); wind.forEach(({ w }) => w.material.dispose()); },
  });
  // sparks along the arc edge
  for (let i = 0; i < 6; i++) {
    const a = rot + rand(-C.ARC_HALF, C.ARC_HALF);
    emit(x + Math.sin(a) * reach, 0.9, z + Math.cos(a) * reach, Math.sin(a) * 2, rand(0.5, 2), Math.cos(a) * 2, 0xffe6a8, 0.35);
  }
  // wind swirl: air streaks spiralling tangentially around the knight
  if (gust > 0) {
    for (let i = 0; i < 10 + gust * 6; i++) {
      const a = rot + rand(-C.ARC_HALF, C.ARC_HALF), rr = reach * rand(0.45, 1.05);
      const tx = Math.cos(a), tz = -Math.sin(a);   // tangent direction
      emit(x + Math.sin(a) * rr, rand(0.4, 1.6), z + Math.cos(a) * rr,
        tx * rand(3, 6) + Math.sin(a) * 2.5, rand(0.2, 1.4), tz * rand(3, 6) + Math.cos(a) * 2.5,
        Math.random() < 0.5 ? 0xe8fff6 : 0x9fe8d0, rand(0.35, 0.6), 0.6);
    }
  }
}

const hornRingGeo = new THREE.RingGeometry(0.82, 1, 40).rotateX(-Math.PI / 2);
function addShockRing(x, z, radius, color = 0xffd27a) {
  const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  const ring = new THREE.Mesh(hornRingGeo, mat);
  ring.position.set(x, 0.35, z);
  ring.scale.setScalar(0.2);
  scene.add(ring);
  fxList.push({
    life: 0.35, max: 0.35,
    tick(dt) {
      this.life -= dt;
      const k = clamp(1 - this.life / this.max, 0, 1);
      const sc = 0.2 + (radius - 0.2) * (1 - (1 - k) * (1 - k));
      ring.scale.set(sc, 1, sc);
      mat.opacity = 0.9 * (1 - k);
      return this.life > 0;
    },
    dispose() { scene.remove(ring); mat.dispose(); },
  });
}

/** Jagged lightning from the crown to the victim. */
function addBolt(x1, z1, x2, z2) {
  const grp = new THREE.Group();
  const mat = new THREE.MeshBasicMaterial({ color: 0xcfe8ff, transparent: true, opacity: 1, blending: THREE.AdditiveBlending, depthWrite: false });
  const N = 7, geos = [];
  let prev = new THREE.Vector3(x1, 2.7, z1);
  for (let i = 1; i <= N; i++) {
    const k = i / N, j = i === N ? 0 : 0.45;
    const next = new THREE.Vector3(lerp(x1, x2, k) + rand(-j, j), lerp(2.7, 1.1, k) + rand(-j, j), lerp(z1, z2, k) + rand(-j, j));
    const len = Math.hypot(next.x - prev.x, next.y - prev.y, next.z - prev.z);
    const geo = new THREE.BoxGeometry(0.11, 0.11, len);
    const seg = new THREE.Mesh(geo, mat);
    seg.position.set((prev.x + next.x) / 2, (prev.y + next.y) / 2, (prev.z + next.z) / 2);
    seg.lookAt(next.x, next.y, next.z);
    grp.add(seg); geos.push(geo);
    prev = next;
  }
  scene.add(grp);
  fxList.push({
    life: 0.28,
    tick(dt) { this.life -= dt; mat.opacity = Math.max(0, this.life / 0.28) * (Math.random() < 0.3 ? 0.4 : 1); return this.life > 0; },
    dispose() { scene.remove(grp); mat.dispose(); geos.forEach((g) => g.dispose()); },
  });
}

const projMeshes = new Map();
const fireMeshes = new Map();
const orbMeshes = new Map();
const ORB_COL = { heal: 0x5fe07c, power: 0xff5a3a, haste: 0xffd84a, shield: 0x6fc8ff, bomb: 0xb04aff };
const ORB_ICON = { heal: '💚', power: '💪', haste: '💨', shield: '🔰', bomb: '💥' };
const ORB_NAME = { heal: 'HEAL', power: 'POWER', haste: 'HASTE', shield: 'SHIELD', bomb: 'BOMB' };
/** A floating glowing orb over a ring on the floor, with a faint pillar of light so it can be spotted across the arena. */
function makeOrbMesh(kind) {
  const col = ORB_COL[kind] || 0xffffff;
  const grp = new THREE.Group();
  const ball = new THREE.Mesh(new THREE.SphereGeometry(0.42, 16, 12), new THREE.MeshBasicMaterial({ color: col }));
  const halo = new THREE.Mesh(new THREE.SphereGeometry(0.7, 14, 10), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.25, depthWrite: false }));
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.85, 1.1, 28).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.8, side: THREE.DoubleSide, depthWrite: false }));
  ring.position.y = 0.05;
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.5, 6, 10, 1, true), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false }));
  beam.position.y = 3;
  ball.position.y = halo.position.y = 1.25;
  grp.add(ball, halo, ring, beam);
  grp.userData = { ball, halo, ring, beam };
  return { mesh: grp, kind, life: 15, seed: 0 };
}
const projGeo = new THREE.RingGeometry(0.45, 1, 16, 1, -1.0, 2.0).rotateX(-Math.PI / 2);
const javShaftGeo = new THREE.CylinderGeometry(0.06, 0.06, 1.7, 6).rotateZ(-Math.PI / 2);
const javTipGeo = new THREE.ConeGeometry(0.17, 0.5, 6).rotateZ(-Math.PI / 2);
function makeJavelinMesh() {
  const g = new THREE.Group();
  const shaft = new THREE.Mesh(javShaftGeo, new THREE.MeshBasicMaterial({ color: 0x9a6a34 }));
  const tip = new THREE.Mesh(javTipGeo, new THREE.MeshBasicMaterial({ color: 0xffe6a8 }));
  tip.position.x = 1.05;
  g.add(shaft, tip);
  return g;
}
function makeProjMesh() {
  const g = new THREE.Group();
  const mat = new THREE.MeshBasicMaterial({ color: 0x7fe0ff, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  [0.55, 0.85, 1.15].forEach((y) => {
    const m = new THREE.Mesh(projGeo, mat);
    m.position.y = y - 0.55; m.scale.set(1 + (1 - y) * 0.3, 1, 1 + (1 - y) * 0.3);
    g.add(m);
  });
  const core = new THREE.Mesh(new THREE.IcosahedronGeometry(0.28, 0), new THREE.MeshBasicMaterial({ color: 0xffffff }));
  core.position.set(0, 0.3, 0.2);
  g.add(core);
  return g;
}
const fireGeo = new THREE.CircleGeometry(1, 16).rotateX(-Math.PI / 2);
const flameGeo = new THREE.ConeGeometry(0.28, 0.9, 5);
function makeFireMesh() {
  const g = new THREE.Group();
  const base = new THREE.Mesh(fireGeo, new THREE.MeshBasicMaterial({ color: 0xff5a10, transparent: true, opacity: 0.45, blending: THREE.AdditiveBlending, depthWrite: false }));
  base.position.y = 0.05;
  g.add(base);
  g.userData.base = base;
  g.userData.flames = [];
  for (let i = 0; i < 3; i++) {
    const f = new THREE.Mesh(flameGeo, new THREE.MeshBasicMaterial({ color: i === 0 ? 0xffd25a : 0xff8a2a, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false }));
    const a = (i / 3) * Math.PI * 2;
    f.position.set(Math.cos(a) * 0.45, 0.4, Math.sin(a) * 0.45);
    g.add(f);
    g.userData.flames.push(f);
  }
  return g;
}

/* ====================================================================== */
/* Game state                                                             */
/* ====================================================================== */
const S = {
  me: null,
  room: null,
  mode: 'menu',       // menu | lobby | match
  phase: 'lobby',
  knights: new Map(),
  stats: null,
  keys: {},
  mouse: { x: 0, y: 0, down: false, lastMove: 0 },
  mouseWorld: null,
  shake: 0,
  time: 0,
  overlayEnd: 0,
  overlayTotal: 1,
  banner: null,
  map: null,           // active arena layout (sent by the server every round)
  cards: {},          // HUD card refs by player id
  picked: false,
  timeScale: 1,       // global simulation speed (slow-mo finisher)
  slow: null,         // { until, scale } while the finisher slow-mo runs
  finisher: null,     // { x, z } camera focus during the finisher
  zoom: 1,            // camera distance multiplier (smoothed)
};
const L = { x: 0, z: 0, rot: 0, kx: 0, kz: 0, vx: 0, vz: 0, bx: 0, bz: 0, slide: 0, slowUntil: 0, slowK: 1, dashT: 0, leapT: 0, dx: 0, dz: 0, nextSlash: 0, dashCharges: 1, dashStamp: 0, lastDash: 0, javIn: 0, flight: 0, lastSend: 0, hookAt: 0, hookDur: 6000, pull: null, abAt: 0, abDur: 1000, stunUntil: 0 };
const socket = io(window.SERVER_URL || undefined);
// Know our own id as soon as we connect, so 'room' events that race ahead of the join ack are not dropped.
socket.on('connect', () => { S.me = socket.id; });

/* ====================================================================== */
/* Network: events from the server                                        */
/* ====================================================================== */
socket.on('defs', (d) => {
  UPG = d.upgrades || [];
  UPG.forEach((u) => { UPG_BY[u.id] = u; });
  EVOS = d.evolutions || [];
  MAX_TIER = d.maxTier || 3;
  C.WIN_SCORE = d.WIN_SCORE; C.ARC_HALF = d.ARC_HALF; C.DASH_DIST = d.DASH_DIST;
  S.stats = S.stats || d.BASE_STATS;
  ensureArcGeo();
  $('winScore').textContent = C.WIN_SCORE;
});

socket.on('room', (r) => {
  if (!S.me || !r) return;
  S.room = r;
  const me = r.players.find((p) => p.id === S.me);
  if (!me) return;
  S.stats = me.stats;
  syncKnights();
  if (r.inMatch) {
    if (S.mode !== 'match') setMode('match');
    if (S.phase === 'over') updateMvpWait();
  } else {
    S.phase = 'lobby';
    setMode('lobby');
    endFinisher();
    hideOverlay(); hideBanner();
    S.map = null;
    clearKoth();
    if (arena.type !== 'lobby') buildArena(LOBBY_MAP, null);
    r.players.forEach((p) => {
      const k = S.knights.get(p.id);
      if (k) { k.resetFall(); k.alive = true; k.fall = 0; k.hp = p.stats.maxHp; k.burning = false; k.mired = false; k.setWard(false); k.snapTo(p.spawn.x, p.spawn.z, p.spawn.rot); k.dirty = true; }
    });
    clearWorldFx();
  }
  renderLobby();
  renderHud();
});

socket.on('toast', (m) => toast(m));

socket.on('roundStart', (d) => {
  stopKillCam(); rec.length = 0; S.replayDone = false; S.wind = null;
  S.phase = 'countdown';
  S.picked = false;
  endFinisher();
  hideOverlay();
  clearWorldFx();
  const r = S.room;
  // New round = new arena: tear down the previous layout and build the one the server picked.
  if (d.map) {
    S.map = d.map;
    buildArena(d.map, r ? r.players.map((p) => ({ slot: p.slot, x: p.spawn.x, z: p.spawn.z })) : null);
    showMapBanner(d.round, d.map);
  }
  if (r) {
    r.players.forEach((p) => {
      const k = S.knights.get(p.id);
      if (!k) return;
      k.resetFall();
      k.alive = true; k.fall = 0; k.burning = false; k.mired = false; k.setWard(false);
      k.setStats(p.stats); k.hp = p.stats.maxHp; k.dirty = true;
      k.size = k.targetSize; k.swordScale = k.targetSword;
      k.snapTo(p.spawn.x, p.spawn.z, p.spawn.rot);
      if (p.id === S.me) { L.x = p.spawn.x; L.z = p.spawn.z; L.rot = p.spawn.rot; L.kx = L.kz = 0; L.vx = L.vz = L.bx = L.bz = 0; L.slide = 0; L.slowUntil = 0; L.slowK = 1; L.dashT = 0; L.leapT = 0; L.nextSlash = 0; L.hookAt = 0; L.abAt = 0; L.stunUntil = 0; L.pull = null; L.dashCharges = p.stats.dashCharges || 1; L.dashStamp = performance.now(); L.lastDash = 0; L.javIn = p.stats.javelin > 0 ? 3 : 0; }
    });
  }
  if (d.koth) { buildKoth(d.koth); announce(`ROUND ${d.round} — KING OF THE HILL`, 'Hold the crown circle alone to score · fallen knights respawn'); } else clearKoth();
  $('roundNum').textContent = d.round;
  showMutator(d.mutator);
  // 3..2..1 countdown
  let n = d.countdown;
  const tick = () => {
    if (S.phase !== 'countdown') return;
    if (n > 0) { showBanner(String(n), true); Sfx.beep(false); n--; setTimeout(tick, 1000); }
  };
  tick();
});

socket.on('fight', () => {
  S.phase = 'fight';
  showBanner('FIGHT!', true);
  Sfx.beep(true);
  setTimeout(() => { if (S.phase === 'fight') hideBanner(); }, 900);
});

socket.on('roundOver', (d) => {
  showMutator(null);
  stopKillCam();
  S.wind = null;
  S.phase = 'upgrade';
  S.picked = false;
  endFinisher();
  hideBanner();
  S.mouse.down = false;
  const iWon = d.winnerId === S.me;
  if (iWon) Sfx.win(); else Sfx.lose();
  $('ovTitle').textContent = iWon ? 'You Won the Round!' : (d.winnerId ? `${d.winnerName} won the round` : 'Draw — every knight has fallen!');
  $('ovSub').textContent = iWon
    ? 'Waiting for opponents to choose upgrades...'
    : 'Choose a power-up to even the odds.';
  if (!iWon && d.legendaryFor) $('ovSub').textContent += ' The winner is on a streak and claims a LEGENDARY.';
  if (iWon && d.rerolls && d.rerolls[S.me]) $('ovSub').textContent += ` 🎲 +1 reroll saved (${d.rerolls[S.me]} banked) for your next upgrade pick.`;
  $('cards').innerHTML = '';
  $('waiting').textContent = '';
  $('timerWrap').classList.remove('hidden');
  S.overlayTotal = d.timeout * 1000;
  S.overlayEnd = performance.now() + S.overlayTotal;
  $('overlay').classList.remove('hidden');
});

socket.on('offers', (d) => {
  const wrap = $('cards');
  wrap.innerHTML = '';
  S.picked = false;
  if (d.rerolled) $('ovSub').textContent = S.ovBase || '';
  else S.ovBase = $('ovSub').textContent;
  const rr = $('btnReroll');
  rr.classList.toggle('hidden', !d.canReroll);
  rr.disabled = false;
  if (d.rr) {
    const f = d.rr.free, b = d.rr.bank;
    rr.textContent = '🎲 Reroll all cards · ' + [f ? f + ' free' : '', b ? b + ' saved' : ''].filter(Boolean).join(' + ');
    rr.title = 'Every round win saves one extra reroll (max 5). The free one is used first.';
  }
  rr.onclick = () => {
    if (S.picked) return;
    rr.disabled = true;
    Sfx.click();
    socket.emit('reroll', (res) => { if (!res || !res.ok) rr.classList.add('hidden'); });
  };
  if (d.legendary) {
    $('ovTitle').textContent = '★ LEGENDARY ★';
    $('ovSub').textContent = '3 wins in a row! Claim your relic.';
    Sfx.legendary();
  }
  if (d.bonus) $('ovSub').textContent += ' Lucky: a bonus card this time! Pick one.';
  d.offers.forEach((id, i) => {
    const u = UPG_BY[id];
    if (!u) return;
    const owned = (S.room && S.room.players.find((p) => p.id === S.me)?.up[id]) || 0;
    const el = document.createElement('div');
    const bonus = d.bonus && i === d.offers.length - 1;   // the extra, fourth card
    el.className = d.legendary ? 'card legendary' : bonus ? 'card bonus' : 'card';
    el.innerHTML = '<div class="ic"></div><div class="nm"></div><div class="ds"></div><div class="tier"></div><div class="fx"></div><div class="syn"></div><div class="st"></div>';
    el.querySelector('.ic').textContent = u.icon;
    el.querySelector('.nm').textContent = u.name;
    el.querySelector('.ds').textContent = u.desc;
    const next = Math.min(MAX_TIER, owned + 1);
    // --- tiers: I / II / III pips and what the next level changes ("Knockback −60% → −84%")
    if (!u.legendary && u.tiers && u.tiers.length) {
      const tr = el.querySelector('.tier');
      for (let t = 1; t <= MAX_TIER; t++) {
        const pip = document.createElement('span');
        pip.className = 'pip' + (t <= owned ? ' have' : t === next ? ' next' : '');
        pip.textContent = ROMAN[t];
        tr.appendChild(pip);
      }
      const fx = el.querySelector('.fx');
      if (owned) {
        const a = document.createElement('div'); a.className = 'from'; a.textContent = u.tiers[owned - 1];
        const ar = document.createElement('div'); ar.className = 'arr'; ar.textContent = '▼';
        const b = document.createElement('div'); b.className = 'to'; b.textContent = u.tiers[next - 1];
        fx.append(a, ar, b);
      } else {
        const b = document.createElement('div'); b.className = 'to'; b.textContent = u.tiers[0];
        fx.append(b);
      }
    }
    // --- synergies: highlight cards that complete an evolution with what you already own
    const syn = el.querySelector('.syn');
    const mine = (S.room && S.room.players.find((q) => q.id === S.me)?.up) || {};
    const lines = [];
    evosOf(id).forEach((e) => {
      const partner = e.a === id ? e.b : e.a, pu = UPG_BY[partner];
      if (!pu) return;
      const hasPartner = (mine[partner] || 0) > 0;
      if (hasPartner && !owned) lines.push({ kind: 'complete', e, pu });
      else if (hasPartner && owned) lines.push({ kind: 'active', e, pu });
      else lines.push({ kind: 'hint', e, pu });
    });
    lines.sort((x, y) => ['complete', 'active', 'hint'].indexOf(x.kind) - ['complete', 'active', 'hint'].indexOf(y.kind));
    if (lines.some((l) => l.kind === 'complete')) {
      el.classList.add('synergy');
      const rb = document.createElement('div'); rb.className = 'ribbon'; rb.textContent = '✨ EVOLUTION'; el.appendChild(rb);
      Sfx.synergyHint && Sfx.synergyHint();
    }
    lines.slice(0, 2).forEach((l) => {
      const row = document.createElement('div');
      row.className = 'sl ' + l.kind;
      row.textContent = l.kind === 'complete' ? `+ ${l.pu.icon} ${l.pu.name} → ${l.e.icon} ${l.e.name}`
        : l.kind === 'active' ? `✔ ${l.e.icon} ${l.e.name} active`
        : `Synergy: ${l.pu.icon} ${l.pu.name} → ${l.e.icon} ${l.e.name}`;
      row.title = l.e.desc;
      syn.appendChild(row);
    });
    if (u.active) {
      el.classList.add('activeCard');
      const cur = ((S.room && S.room.players.find((q) => q.id === S.me)) || {}).stats;
      const eq = cur && cur.abId && UPG_BY[cur.abId];
      const row = document.createElement('div'); row.className = 'sl active';
      row.textContent = eq && eq.id !== id ? `⚡ Equips on pick — replaces ${eq.icon} ${eq.name} (you keep its tiers)` : '⚡ ACTIVE ability — press Q in battle';
      syn.appendChild(row);
    }
    if (lines.length) el.title = lines.map((l) => `${l.e.icon} ${l.e.name}: ${l.e.desc}`).join('\n');
    el.querySelector('.st').textContent = u.legendary ? 'LEGENDARY' : owned >= MAX_TIER ? `TIER ${ROMAN[MAX_TIER]} · MAX` : owned ? `TIER ${ROMAN[owned]} → ${ROMAN[next]}` : 'NEW · TIER I';
    if (u.active) el.querySelector('.st').textContent = `⚡ Q · ${el.querySelector('.st').textContent}`;
    if (bonus) el.querySelector('.st').textContent = `🍀 BONUS · ${el.querySelector('.st').textContent}`;
    el.addEventListener('click', () => {
      if (S.picked) return;
      S.picked = true;
      $('btnReroll').classList.add('hidden');
      Sfx.pick();
      el.classList.add('picked');
      [...wrap.children].forEach((c) => { if (c !== el) c.classList.add('faded'); });
      socket.emit('pick', id, (res) => { if (!res || !res.ok) { S.picked = false; el.classList.remove('picked'); [...wrap.children].forEach((c) => c.classList.remove('faded')); } });
      $('ovSub').textContent = `${u.name} chosen! Waiting for the others...`;
    });
    wrap.appendChild(el);
  });
});

socket.on('evolution', (d) => {
  const e = EVOS.find((x) => x.id === d.id);
  if (!e) return;
  const k = S.knights.get(d.t);
  toast(`✨ ${d.t === S.me ? 'You' : (k ? k.name : 'A knight')} evolved: ${e.icon} ${e.name} — ${e.desc}`);
  if (d.t === S.me) Sfx.legendary();
});

socket.on('matchOver', (d) => {
  S.phase = 'over';
  hideBanner();
  endFinisher();
  const iWon = d.winnerId === S.me;
  if (iWon) Sfx.win(); else Sfx.lose();
  $('overlay').classList.add('hidden');
  renderMvp(d);
  $('mvp').classList.remove('hidden');
});

socket.on('state', (m) => {
  if (!S.room) return;
  for (const s of m.ps) {
    const k = S.knights.get(s.i);
    if (!k) continue;
    k.setHp(s.h);
    k.alive = !!s.a;
    k.burning = !!s.b;
    k.setWard(!!s.w);
    k.phoenixReady = !!s.f;
    k.regen = !!s.rg;
    k.sl = !!s.sl; k.stun = !!s.st; k.cry = !!s.cr; k.bp = !!s.bp; k.bh = !!s.bh; k.bs = s.bs || 0;
    if (s.i === S.me) L.hasteMul = s.bh ? 1.4 : (m.cs && m.cs.i === s.i ? 1.2 : 1);
    k.cursed = !!(m.cs && m.cs.i === s.i); k.fuse = k.cursed ? m.cs.f : 0;
    if ((s.fz || 0) > k.rage && k.perks.frenzy) { Sfx.rage(s.fz); burst(k.pos.x, 1.2, k.pos.z, 0xff3a1a, 10 + s.fz * 3, 4, 4, 0.5); }
    k.rage = s.fz || 0;
    if (s.i !== S.me) k.mired = !!s.m;
    if (s.i === S.me) L.javIn = s.j || 0;
    if (s.i !== S.me) { k.target.set(s.x, 0, s.z); k.targetRot = s.r; }
    const c = S.cards[s.i];
    if (c) updateCardHp(c, k);
  }
  if (m.kh && KOTH.on) { KOTH.holder = m.kh.h; KOTH.contested = !!m.kh.c; renderKothHud(m.kh); }
  // projectiles
  const seenP = new Set();
  for (const p of m.pr) {
    seenP.add(p.i);
    let o = projMeshes.get(p.i);
    if (!o) {
      const mesh = p.t ? makeJavelinMesh() : makeProjMesh();
      if (p.t) Sfx.javelin();
      mesh.position.set(p.x, 0.8, p.z);
      scene.add(mesh);
      o = { mesh, tx: p.x, tz: p.z, trail: p.t ? 0xffd27a : 0x7fe0ff };
      projMeshes.set(p.i, o);
    }
    o.tx = p.x; o.tz = p.z;
    o.mesh.rotation.y = p.r - Math.PI / 2;
  }
  for (const [id, o] of projMeshes) if (!seenP.has(id)) { scene.remove(o.mesh); projMeshes.delete(id); }
  // power orbs
  const seenO = new Set();
  for (const ob of (m.ob || [])) {
    seenO.add(ob.i);
    let o = orbMeshes.get(ob.i);
    if (!o) {
      o = makeOrbMesh(ob.k);
      o.mesh.position.set(ob.x, 0, ob.z);
      scene.add(o.mesh);
      o.seed = Math.random() * 10;
      orbMeshes.set(ob.i, o);
      Sfx.orbSpawn();
      burst(ob.x, 1.2, ob.z, ORB_COL[ob.k], 18, 3, 5, 0.7);
    }
    o.life = ob.l;
  }
  for (const [id, o] of orbMeshes) if (!seenO.has(id)) { scene.remove(o.mesh); orbMeshes.delete(id); }
  // fire
  const seenF = new Set();
  for (const f of m.fr) {
    seenF.add(f.i);
    let o = fireMeshes.get(f.i);
    if (!o) {
      const mesh = makeFireMesh();
      mesh.position.set(f.x, 0, f.z);
      scene.add(mesh);
      o = { mesh, seed: Math.random() * 10 };
      fireMeshes.set(f.i, o);
    }
    o.life = f.l;
  }
  for (const [id, o] of fireMeshes) if (!seenF.has(id)) { scene.remove(o.mesh); fireMeshes.delete(id); }
});

socket.on('slashFx', (d) => {
  const k = S.knights.get(d.id);
  if (!k) return;
  if (d.id === S.me) return; // already played locally (prediction)
  k.targetRot = d.rot;
  k.startSlash(d.cd);
  addArc(k.pos.x, k.pos.z, d.rot, d.reach, k.slot, clamp(d.cd * 0.7, 0.12, 0.26) + 0.05, d.gust || 0,
    S.room && S.room.players.find((q) => q.id === d.id)?.stats.dragonblade);
  Sfx.slash();
  const sp = S.room && S.room.players.find((q) => q.id === d.id);
  if (sp && sp.stats.shock > 0) Sfx.shock();
});

socket.on('dashFx', (d) => {
  if (d.id === S.me) return;
  const k = S.knights.get(d.id);
  if (k) dashDust(k.pos.x, k.pos.z, d.rot);
  Sfx.dash();
});

socket.on('blink', (d) => {
  const k = S.knights.get(d.id);
  const col = k ? SLOT_HEX[k.slot] : 0xff8a2a;
  burst(d.sx, 1.0, d.sz, 0xff8a2a, 26, 4, 3, 0.7);
  burst(d.sx, 1.0, d.sz, col, 14, 3, 3, 0.6);
  burst(d.ex, 1.0, d.ez, 0xffd27a, 26, 4, 3, 0.7);
  burst(d.ex, 1.0, d.ez, col, 14, 3, 3, 0.6);
  if (d.id === S.me) { L.x = d.ex; L.z = d.ez; L.dashT = 0; }
  else if (k) k.snapTo(d.ex, d.ez);
  Sfx.blink();
});

// Heroic Leap: another knight takes off (our own leap is predicted locally in tryDash).
socket.on('leapFx', (d) => {
  if (d.id === S.me) return;
  const k = S.knights.get(d.id);
  if (k) { k.startLeap(d.dur); dashDust(k.pos.x, k.pos.z, d.rot); }
  Sfx.leap();
});

// Slow-mo finisher: the round was just decided. ~0.6 s of bullet-time, then the server sends roundOver / matchOver.
socket.on('roundFinisher', (d) => {
  S.phase = 'finisher';
  S.mouse.down = false;
  hideBanner();
  const now = performance.now();
  S.slow = { until: now + (d.duration || 0.6) * 1000, scale: SLOWMO_SCALE };
  S.finisher = { x: d.x, z: d.z };
  if (d.replay) S.pendingReplay = { startAt: now + (d.duration || 0.6) * 1000, ms: d.replay * 1000, victimId: d.victimId, winnerId: d.winnerId };
  $('slowmo').classList.add('on');
  // golden + red spark burst at the point of impact
  burst(d.x, 1.3, d.z, 0xffd24a, 70, 11, 8, 1.3);
  burst(d.x, 1.3, d.z, 0xff3a2a, 50, 9, 7, 1.2);
  burst(d.x, 1.3, d.z, 0xffffff, 16, 7, 6, 0.8);
  const v = S.knights.get(d.victimId);
  if (v) {
    if (d.kind === 'abyss' || d.kind === 'water') { if (v.fallKind) v.fallVy = 9; }             // tossed upward before the plunge
    else if (d.kind === 'lava') burst(d.x, 0.4, d.z, 0xff6a1a, 30, 6, 10, 1.1);
    else v.launchNow(d.lx, d.lz);                                          // knocked away in slow motion
  }
  Sfx.gong();
  S.shake = Math.max(S.shake, 1.7);
  showBanner('FINISH!', true);
});

socket.on('hit', (h) => {
  const tk = S.knights.get(h.t);
  const heavy = h.d >= 20;
  const col = h.k === 'thorns' ? 0x8ef07a : h.k === 'proj' ? 0x7fe0ff : 0xffc860;
  const mag = Math.hypot(h.kx, h.kz) || 1;
  burst(h.x, 1.2, h.z, col, h.k === 'thorns' ? 12 : 22, 6, 4, 0.55, h.kx / mag, h.kz / mag);
  burst(h.x, 1.2, h.z, 0xffffff, 6, 4, 3, 0.3, h.kx / mag, h.kz / mag);
  if (tk) tk.flash = 0.2;
  if (h.k === 'thorns') Sfx.thorns(); else Sfx.hit(heavy);
  if (h.c) {                                         // Keen Edge critical hit
    burst(h.x, 1.4, h.z, 0xfff0a0, 34, 9, 6, 0.6, h.kx / mag, h.kz / mag);
    burst(h.x, 1.4, h.z, 0xffffff, 14, 6, 5, 0.4);
    Sfx.crit();
    S.shake = Math.max(S.shake, 0.7);
    const ak = h.a && S.knights.get(h.a);
    if (ak) ak.critFlash = 0.35;
  }

  const mine = h.t === S.me;
  floatText(h.x, 2.3, h.z, h.c ? `CRIT -${h.d}` : `-${h.d}`, mine ? 'me' : (h.c ? 'crit' : h.k === 'thorns' ? 'thorns' : h.k === 'proj' ? 'proj' : 'hit'));
  if (h.heal > 0 && h.a) {
    const ak = S.knights.get(h.a);
    if (ak) { floatText(ak.pos.x, 2.6, ak.pos.z, `+${h.heal}`, 'heal'); burst(ak.pos.x, 1.2, ak.pos.z, 0xff4a5a, 8, 2, 3, 0.6); }
  }
  if (h.sp > 0) {
    burst(h.x, 1.0, h.z, 0x9fe8ff, 12, 3, 3, 0.6);
    if (mine) {                                       // Frostbite Edge: keep the stronger slow if one is already running
      const nowT = performance.now(), cur = nowT < L.slowUntil ? L.slowK : 1;
      L.slowK = Math.min(cur, 1 - h.sp); L.slowUntil = Math.max(L.slowUntil, nowT + h.sd * 1000);
    }
  }
  if (mine) {
    L.kx += h.kx; L.kz += h.kz;
    S.shake = Math.max(S.shake, heavy ? 1.1 : 0.7);
  } else if (h.a === S.me) {
    S.shake = Math.max(S.shake, 0.45);
  } else {
    S.shake = Math.max(S.shake, 0.18);
  }
});

socket.on('kill', (d) => {
  burst(d.x, 1.2, d.z, 0xffa030, 50, 8, 6, 0.9);
  burst(d.x, 1.2, d.z, 0xffffff, 16, 6, 5, 0.5);
  Sfx.death();
  S.shake = Math.max(S.shake, d.t === S.me ? 1.4 : 0.8);
});

// Ring-out over the abyss or a swim in the lava: authoritative death from the server.
socket.on('fall', (d) => {
  const k = S.knights.get(d.t);
  if (k) k.startFall(d.k);
  if (d.k === 'water') {
    burst(d.x, 0.2, d.z, 0x9aa08a, 16, 3, 2, 0.6);
    Sfx.splash();
    S.shake = Math.max(S.shake, d.t === S.me ? 0.9 : 0.35);
  } else if (d.k === 'lava') {
    burst(d.x, 0.2, d.z, 0xff6a1a, 46, 5, 7, 1.0);
    burst(d.x, 0.4, d.z, 0xffd27a, 18, 3, 8, 0.8);
    Sfx.sizzle();
    S.shake = Math.max(S.shake, d.t === S.me ? 1.0 : 0.5);
  } else {
    burst(d.x, 0.2, d.z, 0xb7a98a, 18, 3, 2, 0.6);
    Sfx.fall();
    S.shake = Math.max(S.shake, d.t === S.me ? 0.9 : 0.35);
  }
});

// Second Wind: a killing blow was survived.
socket.on('secondWind', (d) => {
  burst(d.x, 1.1, d.z, 0xfff1a8, 40, 7, 6, 0.9);
  burst(d.x, 1.1, d.z, 0x8ef07a, 16, 4, 5, 0.7);
  floatText(d.x, 2.8, d.z, 'SECOND WIND!', 'heal');
  Sfx.pick();
  S.shake = Math.max(S.shake, d.t === S.me ? 0.8 : 0.3);
});

// Guardian's Aegis swallowed a hit.
socket.on('ward', (d) => {
  burst(d.x, 1.3, d.z, 0x8fd8ff, 28, 6, 4, 0.6);
  floatText(d.x, 2.8, d.z, 'BLOCKED!', 'ward');
  Sfx.ward();
  S.shake = Math.max(S.shake, d.t === S.me ? 0.5 : 0.2);
});

// War Horn: an expanding ring where the dash started.
socket.on('horn', (d) => {
  addShockRing(d.x, d.z, d.r);
  Sfx.horn();
});

// Legendary upgrades.
socket.on('legendary', (d) => {
  const p = S.room && S.room.players.find((q) => q.id === d.t);
  const u = UPG_BY[d.id];
  if (p && u) toast(`${u.icon} ${p.name} claimed a LEGENDARY: ${u.name}!`);
});
socket.on('bolt', (d) => {
  addBolt(d.x1, d.z1, d.x2, d.z2);
  burst(d.x2, 1.2, d.z2, 0x9fd4ff, 22, 6, 5, 0.45);
  Sfx.zap();
  S.shake = Math.max(S.shake, d.t === S.me ? 0.7 : 0.25);
});
socket.on('curseMove', (d) => {
  const to = S.knights.get(d.to);
  const nm = (id) => (id === S.me ? 'You' : (S.knights.get(id) || {}).name || 'A knight');
  addShockRing(d.x, d.z, 1.8, 0xb04aff);
  burst(d.x, 1.4, d.z, 0xb04aff, 30, 5, 6, 0.8);
  Sfx.curse();
  const title = d.to === S.me ? '💣 YOU HOLD THE CURSED CROWN!' : `💣 ${String(nm(d.to)).toUpperCase()} IS CURSED`;
  announce(title, d.to === S.me ? 'Hit someone to pass it on before the fuse runs out!' : 'Stay away — or hit them first when the crown comes your way');
  if (to && d.why === 'hit') S.shake = Math.max(S.shake, d.to === S.me || d.from === S.me ? 0.6 : 0.25);
});
socket.on('curseBlast', (d) => {
  addShockRing(d.x, d.z, d.r, 0xff3a2a); addShockRing(d.x, d.z, d.r * 0.6, 0xffd24a);
  burst(d.x, 1.2, d.z, 0xff4a2a, 60, 8, 8, 1);
  burst(d.x, 1.2, d.z, 0xb04aff, 30, 5, 9, 0.9);
  floatText(d.x, 3, d.z, 'BOOM!', 'hit');
  Sfx.curseBlast();
  S.shake = Math.max(S.shake, 1.1);
});
socket.on('orbTake', (d) => {
  const col = ORB_COL[d.k] || 0xffffff;
  Sfx.orbTake(d.k);
  const k = S.knights.get(d.by);
  const who = k ? k.name || '' : '';
  if (d.k === 'bomb') {
    addShockRing(d.x, d.z, 4.2, col); addShockRing(d.x, d.z, 2.6, 0xffffff);
    burst(d.x, 1, d.z, col, 50, 8, 7, 0.9);
    S.shake = Math.max(S.shake, 0.9);
  } else {
    burst(d.x, 1.2, d.z, col, 34, 5, 7, 0.8);
    addShockRing(d.x, d.z, 1.8, col);
  }
  floatText(d.x, 2.6, d.z, d.k === 'heal' ? `+${d.v} HP` : `${ORB_ICON[d.k]} ${ORB_NAME[d.k]}`, d.k === 'heal' ? 'heal' : 'hit');
  if (d.by === S.me) announce(`${ORB_ICON[d.k]} ${ORB_NAME[d.k]} ORB`, { heal: 'Health restored', power: '+60% damage for 7 seconds', haste: '+40% speed for 6 seconds', shield: 'Absorbs the next 30 damage', bomb: 'Foes nearby are blasted away!' }[d.k]);
});
socket.on('orbShield', (d) => {
  addShockRing(d.x, d.z, 1.3, 0x6fc8ff);
  burst(d.x, 1.2, d.z, 0x6fc8ff, 10, 3, 3, 0.4);
  Sfx.ward();
});
socket.on('phoenix', (d) => {
  addShockRing(d.x, d.z, d.r, 0xff7a1a);
  addShockRing(d.x, d.z, d.r * 0.65, 0xffd24a);
  burst(d.x, 1.2, d.z, 0xff6a12, 60, 8, 8, 1.1);
  burst(d.x, 1.2, d.z, 0xffd24a, 30, 5, 10, 0.9);
  floatText(d.x, 3, d.z, 'REBORN!', 'hit');
  Sfx.phoenix();
  S.shake = Math.max(S.shake, 1.0);
});

// Sunken Ruins: warning, then the quadrant goes under.
socket.on('tremor', (d) => {
  warnQuad(d.q);
  announce('TREMOR!', `The ${QUAD_NAME[d.q]} platform is about to sink`);
  Sfx.tremor();
  S.shake = Math.max(S.shake, 1.2);
});
socket.on('collapse', (d) => {
  if (S.map && S.map.sunk) S.map.sunk[d.q] = true;
  sinkQuad(d.q);
  announce('COLLAPSE!', `The ${QUAD_NAME[d.q]} platform has sunk`);
  Sfx.collapse();
  S.shake = Math.max(S.shake, 1.8);
});

// Siege Battlements: a catapult pad throws a knight towards the middle.
socket.on('launch', (d) => {
  firePad(d.i);
  Sfx.catapult();
  const k = S.knights.get(d.id);
  if (!k) return;
  dashDust(k.pos.x, k.pos.z, Math.atan2(d.tx - k.pos.x, d.tz - k.pos.z));
  k.startLeap(d.dur, 4.2);
  if (d.id === S.me) {                        // we own our movement, so fly the arc here
    const dx = d.tx - L.x, dz = d.tz - L.z, len = Math.hypot(dx, dz) || 1;
    L.dx = dx / len; L.dz = dz / len; L.flight = len / d.dur; L.leapT = d.dur; L.dashT = 0; L.kx = L.kz = 0;
    S.shake = Math.max(S.shake, 0.6);
  }
});

// A Shockwave Slash or javelin smashed into a pillar / rock / tree / crate.
socket.on('projBlock', (d) => {
  burst(d.x, 0.9, d.z, 0xcfc6b6, 14, 4, 3, 0.4);
  burst(d.x, 0.9, d.z, 0x7fe0ff, 8, 3, 2, 0.3);
  Sfx.clink();
});

// Active abilities (Q): Shield Bash / War Cry / Ground Slam, plus the stun / slow they inflict.
socket.on('ability', (d) => {
  const k = S.knights.get(d.id), mine = d.id === S.me;
  if (mine) { L.abAt = performance.now() + d.cd * 1000; L.abDur = d.cd * 1000; }
  if (k) k.startSlash(0.3);
  if (d.k === 'shieldbash') {
    if (k && !mine) k.rot = d.rot;
    addArc(d.x, d.z, d.rot, d.r, k ? k.slot : 0, 0.3);
    addShockRing(d.x + Math.sin(d.rot) * 1.6, d.z + Math.cos(d.rot) * 1.6, 1.8, 0xcfe8ff);
    burst(d.x + Math.sin(d.rot) * 1.8, 1.0, d.z + Math.cos(d.rot) * 1.8, 0xe6edf5, 22, 6, 3, 0.45, Math.sin(d.rot), Math.cos(d.rot));
    Sfx.bash();
    if (mine) { L.dx = Math.sin(d.rot); L.dz = Math.cos(d.rot); L.dashT = 0.09; S.shake = Math.max(S.shake, 0.6); }   // the lunge: we own our movement
  } else if (d.k === 'warcry') {
    addShockRing(d.x, d.z, d.r, 0xff6a3a);
    addShockRing(d.x, d.z, d.r * 0.6, 0xffc060);
    burst(d.x, 1.4, d.z, 0xff5a2a, 40, 7, 4, 0.8);
    floatText(d.x, 3.2, d.z, 'WAR CRY!', 'crit');
    Sfx.cry();
    S.shake = Math.max(S.shake, mine ? 0.7 : 0.3);
  } else if (d.k === 'groundslam') {
    addShockRing(d.x, d.z, d.r, 0xffd27a);
    addShockRing(d.x, d.z, d.r * 0.55, 0xb08a4a);
    for (let i = 0; i < 32; i++) {
      const a = (i / 32) * TAU, v = rand(3, 7);
      emit(d.x + Math.sin(a) * 0.6, 0.2, d.z + Math.cos(a) * 0.6, Math.sin(a) * v, rand(1, 3.5), Math.cos(a) * v, i % 2 ? 0xb7a98a : 0x8a7a66, rand(0.5, 0.9), 9);
    }
    Sfx.slam();
    S.shake = Math.max(S.shake, mine ? 1.4 : 0.8);
  }
});
socket.on('stun', (d) => {
  const k = S.knights.get(d.t);
  if (d.t === S.me) { L.stunUntil = performance.now() + d.d * 1000; L.dashT = 0; L.leapT = 0; }
  if (k) for (let i = 0; i < 8; i++) emit(k.pos.x + rand(-0.4, 0.4), 2.2, k.pos.z + rand(-0.4, 0.4), rand(-1.5, 1.5), rand(0.5, 2), rand(-1.5, 1.5), 0xffe14a, 0.5, 2);
  Sfx.stun();
});
socket.on('slow', (d) => {
  if (d.t !== S.me) return;
  const nowT = performance.now(), cur = nowT < L.slowUntil ? L.slowK : 1;
  L.slowK = Math.min(cur, 1 - d.k); L.slowUntil = Math.max(L.slowUntil, nowT + d.d * 1000);
});

socket.on('respawn', (d) => {
  const k = S.knights.get(d.id);
  if (!k) return;
  k.resetFall(); k.alive = true; k.fall = 0; k.burning = false; k.mired = false; k.setWard(false);
  k.hp = k.maxHp; k.dirty = true;
  k.snapTo(d.x, d.z, d.r);
  if (d.id === S.me) { L.x = d.x; L.z = d.z; L.rot = d.r; L.kx = L.kz = 0; L.vx = L.vz = L.bx = L.bz = 0; L.slide = 0; L.dashT = 0; L.leapT = 0; L.pull = null; L.stunUntil = 0; }
  burst(d.x, 0.6, d.z, 0xffe9a0, 26, 5, 5, 0.8);
  Sfx.beep(true);
});
socket.on('snap', (d) => { L.x = d.x; L.z = d.z; L.kx = L.kz = 0; L.vx = L.vz = L.bx = L.bz = 0; });
socket.on('connect_error', () => toast('Connection problem — retrying...'));
socket.on('disconnect', () => {
  toast('Disconnected from server.');
  resetToMenu();
});

/* ====================================================================== */
/* Knights sync / world cleanup                                           */
/* ====================================================================== */
function syncKnights() {
  const r = S.room;
  const ids = new Set(r.players.map((p) => p.id));
  r.players.forEach((p) => {
    let k = S.knights.get(p.id);
    if (!k) {
      k = new Knight(p);
      S.knights.set(p.id, k);
      k.size = k.targetSize = p.stats.size;
    }
    k.slot = p.slot;
    k.isLocal = p.id === S.me;
    k.setInfo(p);
    k.setLook(p.look);
    k.setStats(p.stats);
  });
  for (const [id, k] of S.knights) if (!ids.has(id)) { k.dispose(); S.knights.delete(id); }
}

function clearWorldFx() {
  for (const [, o] of projMeshes) scene.remove(o.mesh);
  projMeshes.clear();
  for (const [, o] of fireMeshes) scene.remove(o.mesh);
  fireMeshes.clear();
  for (const [, o] of orbMeshes) scene.remove(o.mesh);
  orbMeshes.clear();
}

/** Heroic Leap touchdown: dust ring + thud. */
function leapLand(k) {
  for (let i = 0; i < 18; i++) {
    const a = Math.random() * TAU, sp = rand(2, 5);
    emit(k.pos.x + Math.sin(a) * 0.4, 0.15, k.pos.z + Math.cos(a) * 0.4, Math.sin(a) * sp, rand(0.4, 1.8), Math.cos(a) * sp, 0xb7a98a, 0.5);
  }
  Sfx.land();
  if (k.isLocal) S.shake = Math.max(S.shake, 0.35);
}

function dashDust(x, z, rot) {
  for (let i = 0; i < 14; i++) {
    emit(x + rand(-0.3, 0.3), 0.2, z + rand(-0.3, 0.3), -Math.sin(rot) * rand(1, 4) + rand(-1, 1), rand(0.3, 1.6), -Math.cos(rot) * rand(1, 4) + rand(-1, 1), 0xb7a98a, 0.5);
  }
}

/* ====================================================================== */
/* UI: menu, lobby, HUD, overlays                                         */
/* ====================================================================== */
function setMode(m) {
  S.mode = m;
  if (m === 'match' && document.activeElement && document.activeElement.blur) document.activeElement.blur(); // Space must not re-trigger a focused button
  if (m === 'match') S.customizing = false;
  applyPanels();
}

/** Which centre panel is visible: menu, lobby or the Customize screen (reachable from both menus). */
function applyPanels() {
  const custom = !!S.customizing && (S.mode === 'menu' || S.mode === 'lobby');
  $('menu').classList.toggle('hidden', S.mode !== 'menu' || custom);
  $('lobby').classList.toggle('hidden', S.mode !== 'lobby' || custom);
  $('customize').classList.toggle('hidden', !custom);
  $('hud').classList.toggle('hidden', S.mode !== 'match');
}

function resetToMenu() {
  for (const [, k] of S.knights) k.dispose();
  S.knights.clear();
  S.room = null;
  S.map = null;
  if (arena.type !== 'lobby') buildArena(LOBBY_MAP, null);
  clearWorldFx();
  endFinisher();
  hideOverlay(); hideBanner();
  setMode('menu');
}

let toastTimer = null;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 3200);
}
function showBanner(txt, pop) {
  const b = $('banner');
  b.textContent = txt;
  b.classList.remove('hidden', 'pop');
  if (pop) { void b.offsetWidth; b.classList.add('pop'); }
}
function hideBanner() { $('banner').classList.add('hidden'); }
function hideOverlay() { $('overlay').classList.add('hidden'); $('mvp').classList.add('hidden'); }

const MAP_HINTS = {
  bridge: 'Knock your foes off the edge — a fall is fatal',
  sunken_ruins: 'Leaving stone is fatal · outer platforms start sinking after 15s',
  battlements: 'Open flanks are deadly · tar slows you · pads launch you',
  classic: 'No traps, no cover — just steel',
  lava_pit: 'The lava burns instantly — keep your footing',
  pillar_maze: 'Pillars stop slashes and javelins · Blink passes through',
  winter_wasteland: 'Ice patches make you slide · rocks and trees block slashes and javelins',
  abandoned_factory: 'Conveyor belts drag you along · crates block slashes and javelins',
};
const winTarget = () => (S.room && S.room.winScore) || C.WIN_SCORE;
/** Round mutator: a banner under the map banner plus a badge that stays up for the whole round. */
function showMutator(m) {
  const badge = $('mutBadge'), b = $('mutBanner');
  if (!m) { badge.classList.add('hidden'); b.classList.remove('show'); return; }
  badge.textContent = `${m.icon} ${m.name}`;
  badge.title = m.desc;
  badge.classList.remove('hidden');
  $('mutTitle').textContent = `${m.icon} MUTATOR: ${m.name.toUpperCase()}`;
  $('mutHint').textContent = m.desc;
  b.classList.remove('show');
  void b.offsetWidth;
  b.classList.add('show');
  setTimeout(() => Sfx.mutator(), 250);
}
function showMapBanner(round, map) {
  announce(`ROUND ${round} — ${String(map.name).toUpperCase()}`, MAP_HINTS[map.type] || '');
}
function announce(title, hint) {
  const b = $('mapBanner');
  if (!b) return;
  $('mapBannerTitle').textContent = title;
  $('mapBannerHint').textContent = hint;
  b.classList.remove('show');
  void b.offsetWidth; // restart the CSS animation
  b.classList.add('show');
}

function floatText(x, y, z, text, cls) {
  const v = new THREE.Vector3(x, y, z).project(camera);
  if (v.z > 1) return;
  const el = document.createElement('div');
  el.className = `ftxt ${cls}`;
  el.textContent = text;
  el.style.left = `${((v.x + 1) / 2) * window.innerWidth}px`;
  el.style.top = `${((1 - v.y) / 2) * window.innerHeight}px`;
  $('floaters').appendChild(el);
  setTimeout(() => el.remove(), 950);
}

function renderLobby() {
  const r = S.room;
  if (!r) return;
  $('roomCode').textContent = r.code;
  const ul = $('lobbyPlayers');
  ul.innerHTML = '';
  for (let i = 0; i < 3; i++) {
    const p = r.players.find((q) => q.slot === i);
    const li = document.createElement('li');
    li.style.setProperty('--c', SLOT_CSS[i]);
    const nm = document.createElement('span');
    if (p) {
      nm.textContent = p.name;
      li.appendChild(nm);
      const tag = document.createElement('span');
      tag.className = 'tag';
      tag.textContent = [p.id === r.hostId ? 'HOST' : '', p.id === S.me ? 'YOU' : ''].filter(Boolean).join(' · ');
      li.appendChild(tag);
    } else {
      li.className = 'empty';
      nm.textContent = `Waiting for ${SLOT_NAME[i]} knight...`;
      li.appendChild(nm);
    }
    ul.appendChild(li);
  }
  const isHost = r.hostId === S.me;
  $('btnStart').classList.toggle('hidden', !isHost);
  const bots = !!r.bots, full = r.players.length >= 3;
  $('btnStart').disabled = r.players.length < 2 && !bots;
  const bb = $('btnBots');
  bb.classList.toggle('hidden', full);                                     // a full room has no empty slot to fill
  bb.textContent = `🤖 Bots: ${bots ? 'ON' : 'OFF'}${isHost ? '' : ' (host decides)'}`;
  bb.classList.toggle('botsOn', bots);
  bb.classList.toggle('ghost', !bots);
  bb.disabled = !isHost;
  const mb = $('btnMode'), koth = r.mode === 'koth', potato = r.mode === 'potato';
  mb.textContent = `${koth ? '👑 Mode: King of the Hill' : potato ? '💣 Mode: Hot Crown' : '⚔ Mode: Last Knight Standing'}${isHost ? '' : ' (host decides)'}`;
  mb.title = potato ? 'One knight carries a cursed crown with a ticking fuse. Land a melee hit on someone to pass it on — or it blows up on you.' : '';
  mb.classList.toggle('botsOn', koth || potato);
  mb.classList.toggle('ghost', !koth && !potato);
  mb.disabled = !isHost;
  $('winScore').textContent = winTarget();
  $('lobbyMsg').textContent = full
    ? 'Room full — the match begins...'
    : isHost
      ? (bots
        ? (r.players.length < 2 ? 'Start now: bots will fill the empty slots. Or share the code for friends.' : 'Start now: bots fill the empty slot, or wait for a third knight.')
        : (r.players.length < 2 ? 'Share the code. You need at least 2 knights (or turn bots on).' : 'Start now, or wait for a third knight.'))
      : (bots ? 'Waiting for the host to start — empty slots will be filled by bots.' : 'Waiting for the host to start the match...');
}

function renderHud() {
  const r = S.room;
  if (!r) return;
  const box = $('hudPlayers');
  box.innerHTML = '';
  S.cards = {};
  r.players.forEach((p) => {
    const el = document.createElement('div');
    el.className = 'pcard';
    el.style.setProperty('--c', SLOT_CSS[p.slot]);
    const top = document.createElement('div'); top.className = 'top';
    const nm = document.createElement('span'); nm.textContent = p.name;
    if (p.id === S.me) { const me = document.createElement('span'); me.className = 'me'; me.textContent = 'YOU'; nm.appendChild(me); }
    const pips = document.createElement('span'); pips.className = 'pips';
    let s = ''; for (let i = 0; i < winTarget(); i++) s += i < p.score ? '★' : '☆';
    pips.textContent = s;
    if (p.streak > 0) { const f = document.createElement('span'); f.className = 'streak'; f.textContent = `🔥${p.streak}/3`; f.title = 'Win 3 rounds in a row to claim a legendary'; nm.appendChild(f); }
    top.append(nm, pips);
    const bar = document.createElement('div'); bar.className = 'hpbar';
    const fill = document.createElement('i'); const txt = document.createElement('span');
    bar.append(fill, txt);
    const ug = document.createElement('div'); ug.className = 'upgs';
    Object.keys(p.up).forEach((id) => {
      const u = UPG_BY[id]; if (!u || !p.up[id]) return;
      const b = document.createElement('span'); b.className = u.legendary ? 'upg legend' : 'upg'; b.title = `${u.name} — ${u.desc}`;
      b.textContent = u.icon;
      if (u.active) { b.classList.add(p.stats && p.stats.abId === id ? 'abEq' : 'abOff'); b.title += p.stats && p.stats.abId === id ? '\n(equipped — Q)' : '\n(not equipped)'; }
      if (!u.legendary) { const c = document.createElement('b'); c.textContent = ROMAN[Math.min(MAX_TIER, p.up[id])]; b.appendChild(c); if (u.tiers && u.tiers[p.up[id] - 1]) b.title += `\nTier ${ROMAN[p.up[id]]}: ${u.tiers[Math.min(MAX_TIER, p.up[id]) - 1]}`; }
      ug.appendChild(b);
    });
    ((p.stats && p.stats.evos) || []).forEach((eid) => {           // unlocked evolutions
      const e = EVOS.find((x) => x.id === eid); if (!e) return;
      const b = document.createElement('span'); b.className = 'upg evo'; b.title = `Evolution: ${e.name} — ${e.desc}`;
      b.textContent = e.icon;
      ug.appendChild(b);
    });
    el.append(top, bar, ug);
    box.appendChild(el);
    S.cards[p.id] = { el, bar, fill, txt };
    const k = S.knights.get(p.id);
    if (k) updateCardHp(S.cards[p.id], k);
  });
  $('roundNum').textContent = r.round || 1;
  // pending-picker status for waiting players
  if (S.phase === 'upgrade' && r.pending.length) {
    const names = r.pending.map((id) => (r.players.find((p) => p.id === id) || {}).name).filter(Boolean);
    $('waiting').textContent = `Still choosing: ${names.join(', ')}`;
  } else if (S.phase === 'upgrade') {
    $('waiting').textContent = '';
  }
}

function updateCardHp(c, k) {
  const ratio = clamp(k.hp / k.maxHp, 0, 1);
  c.fill.style.width = `${ratio * 100}%`;
  c.txt.textContent = k.alive ? `${Math.max(0, Math.ceil(k.hp))} / ${k.maxHp}` : 'FALLEN';
  c.bar.classList.toggle('mid', ratio <= 0.5 && ratio > 0.25);
  c.bar.classList.toggle('low', ratio <= 0.25);
  c.el.classList.toggle('dead', !k.alive);
}

/* ---- slow-mo finisher end ---- */
function endFinisher() {
  S.slow = null;
  S.finisher = null;
  const v = $('slowmo');
  if (v) v.classList.remove('on');
  if (S.phase === 'finisher') hideBanner();
}

/* ---- End-of-match MVP screen ---- */
// Which stat is "the" highlight for each title (gets a gold outline on the card).
const TITLE_KEY = {
  'The Butcher': 'totalDamageDealt', 'Lava King': 'environmentalDeaths', 'Abyss Walker': 'environmentalDeaths',
  'Unkillable Cockroach': 'hitsSurvived', 'Wind Dancer': 'dashesUsed',
};
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
function renderMvp(d) {
  const iWon = d.winnerId === S.me;
  $('mvpTitle').textContent = iWon ? 'VICTORY!' : `${d.winnerName} takes the crown!`;
  const wrap = $('mvpCards');
  wrap.innerHTML = '';
  (d.summary || []).forEach((p, i) => {
    const champ = p.id === d.winnerId;
    const card = el('div', `mvp-card${champ ? ' champ' : ''}`);
    card.style.setProperty('--c', SLOT_CSS[p.slot] || '#999');
    card.style.animationDelay = `${0.1 + i * 0.16}s`;

    const head = el('div', 'mvp-head');
    if (champ) head.appendChild(el('span', 'mvp-crown', '👑'));
    const nm = el('span', 'mvp-name', p.name);
    head.appendChild(nm);
    if (p.id === S.me) head.appendChild(el('span', 'mvp-you', 'YOU'));
    card.appendChild(head);

    const score = el('div', 'mvp-score');
    score.appendChild(el('b', '', String(p.score)));
    score.appendChild(document.createTextNode(p.score === 1 ? ' round win' : ' round wins'));
    card.appendChild(score);

    const ttl = el('div', 'mvp-ttl');
    ttl.appendChild(el('span', 'mvp-ttl-ic', p.icon));
    const tt = el('div', 'mvp-ttl-tx');
    tt.appendChild(el('div', 'mvp-ttl-name', p.title));
    tt.appendChild(el('div', 'mvp-ttl-why', p.why));
    ttl.appendChild(tt);
    card.appendChild(ttl);

    const st = p.stats || {};
    const key = TITLE_KEY[p.title];
    const rows = [
      ['totalDamageDealt', 'Damage dealt', String(st.totalDamageDealt || 0)],
      ['hitsSurvived', 'Hits survived', String(st.hitsSurvived || 0)],
      ['kills', 'Kills', String(st.kills || 0)],
      ['environmentalDeaths', 'Lava / abyss falls', `${st.lavaDeaths || 0} / ${st.abyssDeaths || 0}`],
      ['dashesUsed', 'Dashes & leaps', String(st.dashesUsed || 0)],
    ];
    const list = el('div', 'mvp-stats');
    rows.forEach(([k, label, val]) => {
      const row = el('div', `mvp-row${k === key ? ' key' : ''}`);
      row.appendChild(el('span', '', label));
      row.appendChild(el('b', '', val));
      list.appendChild(row);
    });
    card.appendChild(list);
    wrap.appendChild(card);
  });
  const btn = $('btnPlayAgain');
  btn.disabled = false;
  btn.textContent = 'Play Again · Return to Lobby';
  $('mvpWait').textContent = '';
  updateMvpWait();
}
function updateMvpWait() {
  const r = S.room;
  if (!r || $('mvp').classList.contains('hidden')) return;
  const n = r.returned ? r.returned.length : 0;
  const mine = r.returned && r.returned.includes(S.me);
  $('mvpWait').textContent = mine
    ? `Waiting for the other knights… (${n}/${r.players.length} ready)`
    : (n ? `${n}/${r.players.length} knights ready for the next match` : '');
}

/* ---- Customize: look storage, 3D preview, tabs ---- */
const LOOK_KEY = 'ica_look';
function loadLook() { try { return normLook(JSON.parse(tryStore(LOOK_KEY) || '{}')); } catch (e) { return normLook({}); } }
S.look = loadLook();
S.customizing = false;
function saveLook() {
  tryStore(LOOK_KEY, JSON.stringify(S.look));
  if (S.room && !S.room.inMatch) socket.emit('setLook', S.look);     // in a lobby: everybody sees the change at once
}

// A second, tiny renderer shows the knight in its own transparent canvas inside the Customize panel.
const LV = { ready: false, renderer: null, scene: null, camera: null, knight: null, rotY: 0.7, dragging: false, lastDrag: 0, w: 0, h: 0 };
function lookPreviewInit() {
  if (LV.ready) return;
  const cv = $('lookCanvas');
  LV.renderer = new THREE.WebGLRenderer({ canvas: cv, antialias: true, alpha: true });
  LV.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  LV.renderer.setClearColor(0x000000, 0);
  LV.renderer.shadowMap.enabled = true;
  LV.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  LV.scene = new THREE.Scene();
  LV.camera = new THREE.PerspectiveCamera(32, 1, 0.1, 60);
  LV.camera.position.set(0, 1.7, 6.0);
  LV.camera.lookAt(0, 1.2, 0);
  LV.scene.add(new THREE.HemisphereLight(0xcfd8ff, 0x3a2a20, 0.9));
  const keyL = new THREE.DirectionalLight(0xffd9a8, 1.15);
  keyL.position.set(3.5, 6, 4.5); keyL.castShadow = true;
  keyL.shadow.mapSize.set(1024, 1024);
  Object.assign(keyL.shadow.camera, { left: -3, right: 3, top: 3, bottom: -3, near: 1, far: 20 });
  LV.scene.add(keyL);
  const rim = new THREE.DirectionalLight(0x7aa0ff, 0.7); rim.position.set(-4, 3, -4); LV.scene.add(rim);
  const ped = new THREE.Mesh(new THREE.CylinderGeometry(1.45, 1.6, 0.18, 40), new THREE.MeshStandardMaterial({ color: 0x4a443d, roughness: 0.95 }));
  ped.position.y = -0.09; ped.receiveShadow = true; LV.scene.add(ped);
  const ring = new THREE.Mesh(new THREE.RingGeometry(1.25, 1.36, 48).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xd9b45a }));
  ring.position.y = 0.005; LV.scene.add(ring);
  // drag to rotate
  cv.addEventListener('pointerdown', (e) => { LV.dragging = true; LV.lastX = e.clientX; try { cv.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ } });
  cv.addEventListener('pointermove', (e) => { if (!LV.dragging) return; LV.rotY += (e.clientX - LV.lastX) * 0.012; LV.lastX = e.clientX; LV.lastDrag = performance.now(); });
  const end = () => { LV.dragging = false; LV.lastDrag = performance.now(); };
  cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
  LV.ready = true;
}
function lookPreviewBuild() {
  if (LV.knight) {
    LV.scene.remove(LV.knight.group);
    LV.knight.group.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose()); });
  }
  const me = S.room && S.room.players.find((p) => p.id === S.me);
  const k = buildKnight(SLOT_HEX[me ? me.slot : 0], S.look);       // your lobby colour, or blue in the main menu
  k.swordPivot.rotation.set(-1.0, -0.2, 0);
  k.group.traverse((o) => { if (o.isMesh) { o.castShadow = true; } });
  LV.scene.add(k.group);
  LV.knight = k;
}
function lookPreviewFrame(now, rdt) {
  if (!S.customizing || !LV.ready || !LV.knight) return;
  const cv = $('lookCanvas');
  if (cv.clientWidth && (cv.clientWidth !== LV.w || cv.clientHeight !== LV.h)) {
    LV.w = cv.clientWidth; LV.h = cv.clientHeight;
    LV.renderer.setSize(LV.w, LV.h, false);
    LV.camera.aspect = LV.w / LV.h; LV.camera.updateProjectionMatrix();
  }
  if (!LV.dragging && now - LV.lastDrag > 1500) LV.rotY += rdt * 0.6;   // slow turntable when idle
  const k = LV.knight, t = now * 0.001;
  k.group.rotation.y = LV.rotY;
  k.torso.position.y = Math.sin(t * 2) * 0.015;                          // breathing
  k.swordPivot.rotation.x = -1.0 + Math.sin(t * 1.6) * 0.05;
  LV.renderer.render(LV.scene, LV.camera);
}
function setLookPart(part) {
  S.look = normLook(Object.assign({}, S.look, part));
  saveLook();
  if (LV.knight) applyLook(LV.knight, S.look);
  renderLookUI();
}
function renderLookUI() {
  const chips = (id, list, key) => {
    const box = $(id);
    box.innerHTML = '';
    list.forEach((it, i) => {
      const b = document.createElement('button');
      b.className = 'chip' + (S.look[key] === i ? ' sel' : '');
      b.title = it.name;
      const ic = document.createElement('span'); ic.className = 'ic'; ic.textContent = it.icon;
      const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = it.name;
      b.append(ic, nm);
      b.onclick = () => { Sfx.init(); Sfx.click(); setLookPart({ [key]: i }); };
      box.appendChild(b);
    });
  };
  chips('helmChips', HELMS, 'helm');
  chips('armorChips', ARMORS, 'armor');
  $('helmName').textContent = HELMS[S.look.helm].name;
  $('armorName').textContent = ARMORS[S.look.armor].name;
}
function showCustomize(on) {
  if (on && S.mode !== 'menu' && S.mode !== 'lobby') return;
  S.customizing = !!on;
  applyPanels();
  if (on) {
    lookPreviewInit();
    lookPreviewBuild();
    renderLookUI();
    LV.w = LV.h = 0;               // force a resize on the next frame (the canvas was hidden until now)
  }
}
// The Play / Customize tabs exist in the main menu, the lobby and the Customize screen itself.
document.querySelectorAll('.tab-play').forEach((b) => { b.onclick = () => { Sfx.init(); Sfx.click(); showCustomize(false); }; });
document.querySelectorAll('.tab-custom').forEach((b) => { b.onclick = () => { Sfx.init(); Sfx.click(); showCustomize(true); }; });
$('btnLookDone').onclick = () => { Sfx.click(); showCustomize(false); };
$('btnLookRandom').onclick = () => {
  Sfx.init(); Sfx.click();
  setLookPart({ helm: Math.floor(Math.random() * HELMS.length), armor: Math.floor(Math.random() * ARMORS.length) });
};
window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && S.customizing) showCustomize(false); });

/* ---- menu / lobby buttons ---- */
const nameInput = $('name');
nameInput.value = tryStore('ica_name') || '';
const qRoom = new URLSearchParams(location.search).get('room');
if (qRoom) $('code').value = qRoom.toUpperCase().slice(0, 4);

function getName() {
  const n = nameInput.value.trim().slice(0, 14);
  tryStore('ica_name', n);
  return n || 'Knight';
}
function afterEnter(res) {
  if (!res || !res.ok) { $('menuErr').textContent = (res && res.error) || 'Something went wrong.'; return; }
  $('menuErr').textContent = '';
  S.me = res.id;
}
$('btnCreate').onclick = () => {
  Sfx.init(); Sfx.click();
  socket.emit('createRoom', { name: getName(), look: S.look }, afterEnter);
};
$('btnJoin').onclick = () => {
  Sfx.init(); Sfx.click();
  const code = $('code').value.trim().toUpperCase();
  if (code.length !== 4) { $('menuErr').textContent = 'Enter the 4-letter room code.'; return; }
  socket.emit('joinRoom', { name: getName(), code, look: S.look }, afterEnter);
};
$('code').addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z]/g, ''); });
$('code').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('btnJoin').click(); });
nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') ($('code').value ? $('btnJoin') : $('btnCreate')).click(); });

$('btnPlayAgain').onclick = () => {
  Sfx.click();
  $('btnPlayAgain').disabled = true;
  $('btnPlayAgain').textContent = 'Ready!';
  socket.emit('returnToLobby');
};
$('btnMvpLeave').onclick = () => { Sfx.click(); socket.emit('leaveRoom'); resetToMenu(); };
$('btnStart').onclick = () => { Sfx.click(); socket.emit('startMatch'); };
$('btnMode').onclick = () => { Sfx.click(); socket.emit('setMode', { classic: 'koth', koth: 'potato', potato: 'classic' }[(S.room && S.room.mode) || 'classic'] || 'classic'); };
$('btnBots').onclick = () => { Sfx.click(); socket.emit('setBots', !(S.room && S.room.bots)); };
$('btnLeave').onclick = () => { Sfx.click(); socket.emit('leaveRoom'); resetToMenu(); };
$('btnLeaveMatch').onclick = () => { Sfx.click(); socket.emit('leaveRoom'); resetToMenu(); };
$('btnCopy').onclick = () => {
  const local = /^(localhost|127\.|192\.168\.)/.test(location.hostname);
  const base = local ? location.origin : PUBLIC_URL; // deployed link on Render, local origin when testing
  const url = `${base}/?room=${S.room ? S.room.code : ''}`;
  const done = () => toast('Invite link copied!');
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(done, () => toast(url));
  else toast(url);
};
$('mute').onclick = toggleMute;
function toggleMute() {
  Sfx.setMuted(!Sfx.isMuted());
  $('mute').textContent = Sfx.isMuted() ? '🔇' : '🔊';
}

/* ====================================================================== */
/* Input                                                                  */
/* ====================================================================== */
const typing = () => document.activeElement && document.activeElement.tagName === 'INPUT';
const GAME_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'ShiftLeft', 'ShiftRight']);

window.addEventListener('keydown', (e) => {
  if (typing()) return;
  if (e.code === 'KeyM') { toggleMute(); return; }
  if (S.replay && (e.code === 'Space' || e.code === 'Enter' || e.code === 'Escape')) { e.preventDefault(); stopKillCam(); return; }
  if (S.mode !== 'match') return;
  if (GAME_KEYS.has(e.code)) e.preventDefault();
  if (e.repeat) return;
  S.keys[e.code] = true;
  if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') tryDash(null);
  if (e.code === 'KeyE') tryHook();
  if (e.code === 'KeyQ') tryAbility();
});
window.addEventListener('keyup', (e) => { S.keys[e.code] = false; });
window.addEventListener('blur', () => { S.keys = {}; S.mouse.down = false; });

window.addEventListener('mousemove', (e) => {
  S.mouse.x = e.clientX; S.mouse.y = e.clientY; S.mouse.lastMove = performance.now();
});
window.addEventListener('mousedown', (e) => {
  if (S.replay) { stopKillCam(); return; }
  if (S.mode !== 'match' || e.target.closest('button, .card, input')) return;
  S.mouse.x = e.clientX; S.mouse.y = e.clientY; S.mouse.lastMove = performance.now();
  updateMouseWorld();
  if (e.button === 0) { S.mouse.down = true; trySlash(true); }
  else if (e.button === 2) { e.preventDefault(); tryDash(mouseAngle()); }
});
window.addEventListener('mouseup', (e) => { if (e.button === 0) S.mouse.down = false; });
window.addEventListener('contextmenu', (e) => { if (S.mode === 'match') e.preventDefault(); });

const ray = new THREE.Raycaster();
const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -1);
const ndc = new THREE.Vector2();
const hitPt = new THREE.Vector3();
function updateMouseWorld() {
  ndc.set((S.mouse.x / window.innerWidth) * 2 - 1, -(S.mouse.y / window.innerHeight) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  S.mouseWorld = ray.ray.intersectPlane(plane, hitPt) ? { x: hitPt.x, z: hitPt.z } : null;
}
function mouseAngle() {
  if (!S.mouseWorld) return L.rot;
  return Math.atan2(S.mouseWorld.x - L.x, S.mouseWorld.z - L.z);
}
function moveVector() {
  const k = S.keys;
  let ix = 0, iz = 0;
  if (k.KeyW || k.ArrowUp) iz -= 1;
  if (k.KeyS || k.ArrowDown) iz += 1;
  if (k.KeyA || k.ArrowLeft) ix -= 1;
  if (k.KeyD || k.ArrowRight) ix += 1;
  const len = Math.hypot(ix, iz);
  return len > 0 ? { x: ix / len, z: iz / len, len } : { x: 0, z: 0, len: 0 };
}

function localKnight() { return S.knights.get(S.me); }
function canAct() {
  const k = localKnight();
  return S.mode === 'match' && S.phase === 'fight' && k && k.alive && performance.now() >= L.stunUntil;   // a stunned knight cannot act
}

function trySlash(fromMouse) {
  if (!canAct()) return;
  const now = performance.now();
  if (now < L.nextSlash) return;
  const st = S.stats, k = localKnight();
  L.nextSlash = now + st.attackCd * 1000;
  if (fromMouse && S.mouseWorld) L.rot = mouseAngle();
  k.rot = L.rot;
  k.startSlash(st.attackCd);
  addArc(L.x, L.z, L.rot, st.reach, k.slot, clamp(st.attackCd * 0.7, 0.12, 0.26) + 0.05, st.gust || 0, st.dragonblade);
  Sfx.slash();
  if (st.shock > 0) Sfx.shock();
  socket.emit('slash', { r: L.rot });
}

/** Mirror of the server's dash charges: one refills per cooldown, up to the maximum. */
function refillDash(now) {
  const max = S.stats.dashCharges || 1;
  L.dashCharges = Math.min(max, L.dashCharges + (now - L.dashStamp) / (S.stats.dashCd * 1000));
  L.dashStamp = now;
}


/* ====================================================================== */
/* Grappling Hook + map events (arrow rain / earthquake)                  */
/* ====================================================================== */
const ironMat = () => new THREE.MeshStandardMaterial({ color: 0x8a8f99, metalness: 0.9, roughness: 0.35 });
/** The chain flies out, bites, and (if it pulled) stays taut to the dragged foe. */
function addHookFx(d) {
  const o = S.knights.get(d.a), v = d.t ? S.knights.get(d.t) : null;
  const mat = ironMat();
  const chain = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.09, 1), mat);
  const head = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.6, 5).rotateX(Math.PI / 2), mat);
  scene.add(chain, head);
  const ext = 0.14, tot = d.pull ? 0.5 : 0.4;
  const O = new THREE.Vector3(), H = new THREE.Vector3(), T = new THREE.Vector3(), tmp = new THREE.Vector3();
  let burstDone = false;
  fxList.push({
    life: tot, max: tot,
    tick(dt) {
      this.life -= dt;
      const age = tot - this.life;
      O.set(o ? o.pos.x : d.x1, 1.3, o ? o.pos.z : d.z1);
      T.set(d.x2, 1.1, d.z2);
      if (age < ext) H.lerpVectors(O, T, age / ext);
      else if (d.pull && v) H.set(v.pos.x, 1.1, v.pos.z);
      else H.lerpVectors(T, O, clamp((age - ext) / (tot - ext), 0, 1));
      if (age >= ext && d.t && !burstDone) { burstDone = true; burst(d.x2, 1.2, d.z2, 0xd8dde6, 14, 5, 3, 0.4); Sfx.hookHit(); }
      const len = Math.max(0.05, O.distanceTo(H));
      chain.position.copy(O).lerp(H, 0.5);
      chain.scale.set(1, 1, len);
      chain.lookAt(H);
      head.position.copy(H);
      tmp.copy(H).multiplyScalar(2).sub(O);
      head.lookAt(tmp);
      return this.life > 0;
    },
    dispose() { scene.remove(chain, head); chain.geometry.dispose(); head.geometry.dispose(); mat.dispose(); },
  });
}

function holeTex() {
  return cachedTex('quakeHole', () => canvasTex(256, 256, (g, w, h) => {
    const gr = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
    gr.addColorStop(0, '#000'); gr.addColorStop(0.72, '#050407'); gr.addColorStop(0.9, '#2a1a10'); gr.addColorStop(1, 'rgba(40,24,14,0)');
    g.fillStyle = gr; g.fillRect(0, 0, w, h);
    g.strokeStyle = 'rgba(0,0,0,0.9)'; g.lineWidth = 3;
    for (let i = 0; i < 12; i++) { const a = (i / 12) * TAU + Math.random() * 0.3; let x = w / 2 + Math.cos(a) * w * 0.4, y = h / 2 + Math.sin(a) * h * 0.4; g.beginPath(); g.moveTo(x, y); for (let k = 0; k < 4; k++) { x += Math.cos(a) * 9 + rand(-7, 7); y += Math.sin(a) * 9 + rand(-7, 7); g.lineTo(x, y); } g.stroke(); }
  }, 1, 1));
}

let lastArrowSfx = 0;
/** Arrow rain: red warning circles, then arrows hammer down one after another. */
function addArrowRain(d) {
  if (!arenaGroup) return;
  const r = d.r;
  const discGeo = new THREE.CircleGeometry(r, 24).rotateX(-Math.PI / 2);
  const ringGeo = new THREE.RingGeometry(r - 0.14, r, 28).rotateX(-Math.PI / 2);
  const shaftGeo = new THREE.CylinderGeometry(0.045, 0.045, 1.8, 5), tipGeo = new THREE.ConeGeometry(0.11, 0.32, 6).rotateX(Math.PI), fletchGeo = new THREE.BoxGeometry(0.22, 0.3, 0.02);
  const wood = new THREE.MeshStandardMaterial({ color: 0x7a5530, roughness: 0.9 }), steel = ironMat(), feather = new THREE.MeshBasicMaterial({ color: 0xe8e0d0 });
  const shots = d.shots.map((s) => {
    const dm = new THREE.MeshBasicMaterial({ color: 0xff2a1a, transparent: true, opacity: 0.1, depthWrite: false });
    const rm = new THREE.MeshBasicMaterial({ color: 0xff5a30, transparent: true, opacity: 0.6, depthWrite: false });
    const disc = new THREE.Mesh(discGeo, dm), ring = new THREE.Mesh(ringGeo, rm);
    disc.position.set(s.x, 0.05, s.z); ring.position.set(s.x, 0.06, s.z);
    const arrow = new THREE.Group();
    const shaft = new THREE.Mesh(shaftGeo, wood); shaft.position.y = 1.2;
    const tip = new THREE.Mesh(tipGeo, steel); tip.position.y = 0.15;
    const f1 = new THREE.Mesh(fletchGeo, feather); f1.position.y = 2.0;
    const f2 = f1.clone(); f2.rotation.y = Math.PI / 2;
    arrow.add(shaft, tip, f1, f2); arrow.position.set(s.x, 40, s.z); arrow.visible = false;
    arenaGroup.add(disc, ring, arrow);
    return { s, disc, ring, arrow, dm, rm, done: false };
  });
  let t0 = null;
  arena.anim.push((t) => {
    if (t0 === null) t0 = t;
    const age = t - t0;
    shots.forEach((o) => {
      if (o.done) return;
      const left = o.s.d - age;
      if (left > 0) {
        const k = clamp(1 - left / (d.warn + 1.5), 0, 1);
        o.dm.opacity = 0.08 + 0.2 * k; o.rm.opacity = 0.4 + 0.4 * Math.abs(Math.sin(age * (6 + 10 * k)));
        if (left < 0.4) { o.arrow.visible = true; o.arrow.position.y = (left / 0.4) * 26; }
      } else {
        o.done = true;
        o.disc.visible = o.ring.visible = o.arrow.visible = false;
        burst(o.s.x, 0.4, o.s.z, 0xd9b27a, 12, 5, 5, 0.5);
        burst(o.s.x, 0.4, o.s.z, 0xffffff, 4, 3, 3, 0.3);
        if (performance.now() - lastArrowSfx > 70) { lastArrowSfx = performance.now(); Sfx.arrowHit(); }
        const lk = localKnight();
        if (lk && Math.hypot(lk.pos.x - o.s.x, lk.pos.z - o.s.z) < 4) S.shake = Math.max(S.shake, 0.25);
      }
    });
  });
}

/** Earthquake: shaking cracked warning circles; later the floor really breaks (see addQuakeHoles). */
function addQuakeWarn(d) {
  if (!arenaGroup) return;
  const tex = holeTex();
  const warns = d.spots.map((s) => {
    const dm = new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0.0, depthWrite: false });
    const disc = new THREE.Mesh(new THREE.CircleGeometry(s.r, 28).rotateX(-Math.PI / 2), dm);
    const rm = new THREE.MeshBasicMaterial({ color: 0xff8a2a, transparent: true, opacity: 0.6, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    const ring = new THREE.Mesh(new THREE.RingGeometry(s.r - 0.18, s.r, 32).rotateX(-Math.PI / 2), rm);
    disc.position.set(s.x, 0.045, s.z); ring.position.set(s.x, 0.055, s.z);
    arenaGroup.add(disc, ring);
    return { s, disc, ring, dm, rm };
  });
  arena.quakeWarn = warns;
  let t0 = null;
  arena.anim.push((t, dt) => {
    if (t0 === null) t0 = t;
    const age = t - t0, k = clamp(age / d.warn, 0, 1);
    warns.forEach((w) => {
      if (!w.disc.visible) return;
      w.dm.opacity = 0.65 * k;
      w.rm.opacity = 0.3 + 0.5 * Math.abs(Math.sin(age * (5 + 12 * k)));
      w.ring.scale.setScalar(1 + Math.sin(age * 30) * 0.015 * k);
      if (Math.random() < dt * (10 + 50 * k)) { const a = Math.random() * TAU, rr = Math.random() * w.s.r; emit(w.s.x + Math.cos(a) * rr, 0.1, w.s.z + Math.sin(a) * rr, rand(-0.5, 0.5), rand(1, 3), rand(-0.5, 0.5), Math.random() < 0.5 ? 0xb4a58a : 0x6e6354, rand(0.5, 0.9), 7); }
    });
    if (age < d.warn + 0.2) S.shake = Math.max(S.shake, 0.3 + 0.7 * k);
  });
}
function addQuakeHoles(holes) {
  if (!arenaGroup) return;
  (arena.quakeWarn || []).forEach((w) => { w.disc.visible = false; w.ring.visible = false; });
  arena.quakeWarn = null;
  const tex = holeTex();
  holes.forEach((s) => {
    const disc = new THREE.Mesh(new THREE.CircleGeometry(s.r, 32).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: tex, color: 0xffffff, transparent: true, depthWrite: false }));
    disc.position.set(s.x, 0.05, s.z);
    const inner = new THREE.Mesh(new THREE.CircleGeometry(s.r * 0.86, 28).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x000000 }));
    inner.position.set(s.x, 0.055, s.z);
    const rm = new THREE.MeshBasicMaterial({ color: 0xff7a1a, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    const rim = new THREE.Mesh(new THREE.RingGeometry(s.r * 0.84, s.r * 0.92, 32).rotateX(-Math.PI / 2), rm);
    rim.position.set(s.x, 0.06, s.z);
    arenaGroup.add(disc, inner, rim);
    for (let i = 0; i < 4; i++) {                                 // jagged teeth around the edge
      const a = (i / 4) * TAU + 0.4, c = new THREE.Mesh(new THREE.ConeGeometry(0.18, 0.5, 4), new THREE.MeshStandardMaterial({ color: 0x5a5249, roughness: 1, flatShading: true }));
      c.position.set(s.x + Math.cos(a) * s.r * 0.97, 0.15, s.z + Math.sin(a) * s.r * 0.97); c.rotation.set(rand(-0.4, 0.4), rand(0, 3), rand(-0.4, 0.4));
      arenaGroup.add(c);
    }
    burst(s.x, 0.3, s.z, 0x8a7a66, 40, 7, 9, 1.0);
    burst(s.x, 0.3, s.z, 0xff8a2a, 22, 5, 7, 0.8);
    arena.anim.push((t, dt) => {
      rm.opacity = 0.55 + Math.sin(t * 3 + s.x) * 0.2;
      if (Math.random() < dt * 5) emit(s.x + rand(-s.r, s.r) * 0.7, 0.1, s.z + rand(-s.r, s.r) * 0.7, rand(-0.2, 0.2), rand(0.8, 1.8), rand(-0.2, 0.2), 0xff6a1a, rand(0.6, 1.1), -0.3);
    });
  });
}

socket.on('hook', (d) => {
  addHookFx(d);
  Sfx.hook();
  const k = S.knights.get(d.a);
  if (k) { k.rot = Math.atan2(d.x2 - d.x1, d.z2 - d.z1); k.startSlash(0.3); }
  if (d.a === S.me) { L.hookAt = performance.now() + d.cd * 1000; L.hookDur = d.cd * 1000; }
  if (d.pull && d.t === S.me) {                    // we own our movement: fly through the air towards the hooker
    L.pull = { sx: L.x, sz: L.z, tx: d.tx, tz: d.tz, t: 0, dur: 0.34 };
    L.kx = L.kz = 0; L.dashT = 0;
    S.shake = Math.max(S.shake, 0.8);
  }
});
socket.on('mapEvent', (d) => {
  if (d.kind === 'arrows') {
    addArrowRain(d);
    announce('ARROW RAIN!', 'Arrows fall from the sky — keep moving');
    Sfx.volley();
  } else if (d.kind === 'wind') {
    const now = performance.now();
    S.wind = { dx: d.dx, dz: d.dz, start: now + d.warn * 1000, end: now + (d.warn + d.dur) * 1000, speed: d.speed };
    $('windArrow').style.transform = `rotate(${Math.atan2(d.dz, d.dx) * 180 / Math.PI}deg)`;   // screen: +x is right, +z is down
    announce('GALE!', 'A strong wind pushes everyone — mind the edge');
    Sfx.wind();
  } else if (d.kind === 'wildfire') {
    addWildfireWarn(d);
    announce('WILDFIRE!', 'A wall of flames sweeps the arena — run!');
    Sfx.fireWarn();
  } else if (d.kind === 'quake') {
    addQuakeWarn(d);
    announce('EARTHQUAKE!', 'The floor is about to break — get off the cracks');
    Sfx.tremor();
  }
});
socket.on('quakeBreak', (d) => {
  addQuakeHoles(d.holes);
  announce('THE FLOOR BREAKS!', 'The holes are bottomless');
  Sfx.collapse();
  S.shake = Math.max(S.shake, 1.8);
});

function tryAbility() {
  if (!canAct() || !S.stats || !S.stats.abId) return;
  const now = performance.now();
  if (now < L.abAt) return;
  L.abAt = now + 300; L.abDur = 300;               // optimistic lock until the server answers
  updateMouseWorld();
  const a = S.mouseWorld ? mouseAngle() : L.rot;
  L.rot = a;
  socket.emit('ability', { r: a });
}

function tryHook() {
  if (!canAct() || !S.stats || !S.stats.grapple) return;
  const now = performance.now();
  if (now < L.hookAt) return;
  L.hookAt = now + 400;                            // optimistic lock until the server answers
  L.hookDur = 400;
  updateMouseWorld();
  const a = S.mouseWorld ? mouseAngle() : L.rot;
  L.rot = a;
  socket.emit('hook', { r: a });
}


/* ====================================================================== */
/* Kill-cam: every frame of the last seconds is recorded; after the       */
/* slow-mo finisher it is replayed from an orbiting low camera            */
/* ====================================================================== */
const REC_KEEP = 2600, REPLAY_FOOT = 1800, REPLAY_SPEED = 0.55;
const rec = [];
function recordFrame(now) {
  const d = new Map();
  S.knights.forEach((k, id) => {
    const g = k.group, sp = k.swordPivot;
    d.set(id, [g.position.x, g.position.y, g.position.z, g.rotation.x, g.rotation.y, g.rotation.z, g.scale.x,
      sp.rotation.x, sp.rotation.y, sp.rotation.z, k.hipL.rotation.x, k.hipR.rotation.x, k.torso.rotation.x, k.torso.rotation.z, k.torso.position.y, g.visible ? 1 : 0]);
  });
  rec.push({ t: now, d });
  while (rec.length && now - rec[0].t > REC_KEEP) rec.shift();
}
function applyRec(a, b, k) {
  S.knights.forEach((kn, id) => {
    const A = a.d.get(id);
    if (!A) return;
    const B = b.d.get(id) || A, v = (i) => A[i] + (B[i] - A[i]) * k;
    const g = kn.group;
    g.position.set(v(0), v(1), v(2));
    g.rotation.set(v(3), lerpAngle(A[4], B[4], k), v(5));
    g.scale.setScalar(v(6));
    kn.swordPivot.rotation.set(v(7), v(8), v(9));
    kn.hipL.rotation.x = v(10); kn.hipR.rotation.x = v(11);
    kn.torso.rotation.x = v(12); kn.torso.rotation.z = v(13); kn.torso.position.y = v(14);
    g.visible = (k < 0.5 ? A[15] : B[15]) > 0.5;
  });
}
function startKillCam(pr) {
  S.pendingReplay = null;
  if (rec.length < 8 || S.mode !== 'match') return;
  const now = performance.now(), end = rec[rec.length - 1].t, start = Math.max(rec[0].t, end - REPLAY_FOOT);
  const total = Math.min(pr.ms - 100, (end - start) / REPLAY_SPEED);
  const vk = S.knights.get(pr.victimId), wk = S.knights.get(pr.winnerId);
  const base = vk && wk ? Math.atan2(wk.pos.x - vk.pos.x, wk.pos.z - vk.pos.z) + Math.PI / 2 : 0;
  S.replay = { start, end, t0: now, total, speed: (end - start) / total, base, victim: pr.victimId, winner: pr.winnerId, idx: 0 };
  S.replayDone = true;
  hideBanner();
  $('slowmo').classList.remove('on');
  $('killcam').classList.add('on');
  Sfx.replay();
}
function stopKillCam() {
  S.pendingReplay = null;
  if (!S.replay) return;
  S.replay = null;
  $('killcam').classList.remove('on');
  if (rec.length) { const l = rec[rec.length - 1]; applyRec(l, l, 0); }   // back to the real end state (a fallen knight stays gone)
}
function stepReplay(now) {
  const R = S.replay;
  const el = now - R.t0;
  if (el >= R.total) { stopKillCam(); return; }
  const ph = R.start + el * R.speed;
  let i = Math.min(R.idx, rec.length - 2);
  while (i > 0 && rec[i].t > ph) i--;
  while (i < rec.length - 2 && rec[i + 1].t <= ph) i++;
  R.idx = i;
  const a = rec[i], b = rec[i + 1] || a;
  applyRec(a, b, b.t > a.t ? clamp((ph - a.t) / (b.t - a.t), 0, 1) : 0);
}
const replayFocus = new THREE.Vector3();
function replayCamera() {
  const R = S.replay, p = clamp((performance.now() - R.t0) / R.total, 0, 1);
  const vk = S.knights.get(R.victim), wk = S.knights.get(R.winner);
  replayFocus.set(0, 1.1, 0);
  let n = 0;
  [vk, wk].forEach((k) => { if (k) { replayFocus.x += k.group.position.x; replayFocus.z += k.group.position.z; n++; } });
  if (n) { replayFocus.x /= n; replayFocus.z /= n; }
  const ang = R.base + p * 1.4, r = 11 - 4 * p;
  camPos.set(replayFocus.x + Math.sin(ang) * r, 3.4 + 1.6 * (1 - p), replayFocus.z + Math.cos(ang) * r);
  camLook.set(replayFocus.x, 1.2, replayFocus.z);
  camera.position.copy(camPos);
  camera.lookAt(camLook);
}

/* ---- Gale (wind) ---- */
function updateWind(dt, now) {
  const w = S.wind, hud = $('windHud');
  if (!w) { if (hud) hud.classList.add('hidden'); return; }
  if (now > w.end) { S.wind = null; hud.classList.add('hidden'); return; }
  hud.classList.remove('hidden');
  hud.classList.toggle('warn', now < w.start);
  if (now < w.start) return;
  const n = dt * 70;
  for (let i = 0, c = Math.floor(n) + (Math.random() < n % 1 ? 1 : 0); i < c; i++) {
    const side = rand(-17, 17), up = -17 + rand(0, 4), y = rand(0.2, 3.2), sp = rand(16, 26);
    const leaf = Math.random() < 0.12;
    emit(w.dx * up + w.dz * side, y, w.dz * up - w.dx * side, w.dx * sp, leaf ? rand(0.5, 2) : rand(-0.2, 0.3), w.dz * sp, leaf ? (Math.random() < 0.5 ? 0x7a9a4a : 0x9a7a4a) : 0xdfe8ee, leaf ? 1.8 : 1.3, leaf ? 0 : 0);
  }
}
/** Wildfire warning: a glowing line where the wall of flames will start. */
function addWildfireWarn(d) {
  if (!arenaGroup) return;
  const ux = Math.sin(d.ang), uz = Math.cos(d.ang);
  const cx = ux * d.start, cz = uz * d.start;
  const m = new THREE.MeshBasicMaterial({ color: 0xff5a14, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false });
  const bar = new THREE.Mesh(new THREE.BoxGeometry(24, 0.06, 1.2), m);
  bar.position.set(cx, 0.06, cz); bar.rotation.y = d.ang;
  const arrow = new THREE.Mesh(new THREE.ConeGeometry(0.9, 2.2, 3).rotateX(Math.PI / 2), m);   // chevron showing the travel direction
  arrow.position.set(cx + ux * 2.6, 0.08, cz + uz * 2.6); arrow.rotation.y = d.ang; arrow.scale.y = 0.05;
  arenaGroup.add(bar, arrow);
  let t0 = null;
  arena.anim.push((t, dt) => {
    if (t0 === null) t0 = t;
    const age = t - t0;
    if (age > d.warn + 0.6) { bar.visible = arrow.visible = false; return; }
    m.opacity = 0.25 + 0.35 * Math.abs(Math.sin(age * (4 + age * 4)));
    if (Math.random() < dt * 40) { const l = rand(-12, 12); emit(cx + uz * l, 0.1, cz - ux * l, ux * rand(0.5, 2), rand(1.5, 3.5), uz * rand(0.5, 2), Math.random() < 0.5 ? 0xff7a22 : 0xffc040, rand(0.6, 1.1), -0.5); }
  });
}

function tryDash(angle) {
  if (!canAct()) return;
  const now = performance.now();
  refillDash(now);
  if (L.dashCharges < 1 || now - L.lastDash < 220 || L.dashT > 0 || L.leapT > 0) return;
  const st = S.stats;
  L.dashCharges -= 1;
  L.lastDash = now;
  let a = angle;
  if (a === null || a === undefined) {
    const mv = moveVector();
    a = mv.len > 0 ? Math.atan2(mv.x, mv.z) : L.rot;
  }
  if (st.leap > 0) {
    // Heroic Leap: parabolic jump forward. Airborne = safe from lava / abyss until we land (server mirrors this).
    L.flight = st.leapDist / st.leapDur;
    L.leapT = st.leapDur; L.dx = Math.sin(a); L.dz = Math.cos(a);
    const k = localKnight();
    if (k) { k.rot = a; L.rot = a; k.startLeap(st.leapDur); }
    dashDust(L.x, L.z, a);
    Sfx.leap();
    socket.emit('dash', { r: a });
  } else if (st.blink > 0) {
    socket.emit('dash', { r: a });          // server teleports us and lays the fire trail
  } else {
    L.dashT = DASH_TIME; L.dx = Math.sin(a); L.dz = Math.cos(a);
    dashDust(L.x, L.z, a);
    Sfx.dash();
    socket.emit('dash', { r: a });
  }
}

/* ====================================================================== */
/* Per-frame local simulation                                             */
/* ====================================================================== */
function updateLocal(dt, nowMs) {
  const k = localKnight();
  if (!k) return;
  k.isLocal = true;
  if (S.mode !== 'match') return; // lobby: knights simply stand at their spawn points
  if (!(S.phase === 'fight' && k.alive)) {
    k.mired = false;
    // keep local sim glued to the knight when not controlling (e.g. spawn / dead)
    if (S.mode === 'match' && !k.alive) { L.x = k.pos.x; L.z = k.pos.z; }
    k.pos.set(L.x, 0, L.z); k.rot = L.rot;
    L.kx *= Math.exp(-dt * 7); L.kz *= Math.exp(-dt * 7);
    return;
  }
  const st = S.stats;
  const stunned = nowMs < L.stunUntil;
  const mv = stunned ? { x: 0, z: 0, len: 0 } : moveVector();
  updateMouseWorld();

  // facing: cursor if the mouse was moved recently, otherwise movement direction
  let want = null;
  if (S.mouseWorld && nowMs - S.mouse.lastMove < 2000) want = mouseAngle();
  else if (mv.len > 0) want = Math.atan2(mv.x, mv.z);
  if (want !== null) L.rot = lerpAngle(L.rot, want, 1 - Math.exp(-dt * 16 * (st.turnMul || 1)));   // Fleet Footwork turns faster

  if (!stunned && (S.keys.Space || S.mouse.down)) trySlash(S.mouse.down);

  const slowK = nowMs < L.slowUntil ? L.slowK : 1;   // Frostbite Edge: chilled by an enemy hit
  let vx, vz, free = false;                          // free = steering allowed (not mid-dash / mid-leap)
  if (L.leapT > 0) {
    L.leapT -= dt;                                  // Heroic Leap / catapult: committed straight-line flight (steering locked)
    const sp = L.flight;
    vx = L.dx * sp; vz = L.dz * sp;
  } else if (L.dashT > 0) {
    L.dashT -= dt;
    const sp = C.DASH_DIST / DASH_TIME;
    vx = L.dx * sp; vz = L.dz * sp;
    if (Math.random() < 0.7) emit(L.x, 0.3, L.z, rand(-1, 1), rand(0.5, 1.5), rand(-1, 1), 0xcdbd90, 0.35);
  } else {
    free = true;
    const hm = L.hasteMul || 1;                      // Haste orb / Hot Crown carrier
    vx = mv.x * st.speed * slowK * hm; vz = mv.z * st.speed * slowK * hm;
  }
  // hot tar: heavy slow, no sliding (dashes and flights carry you through)
  k.mired = L.leapT <= 0 && inTar(S.map, L.x, L.z);
  if (free && k.mired) { vx *= S.map.tarSlow; vz *= S.map.tarSlow; }

  // --- map mechanics (the local client owns its own movement, so friction and belts live here) ---
  const airborne = L.leapT > 0;
  const map = S.map;
  const onIce = !airborne && iceAt(map, L.x, L.z);
  if (free) {
    if (onIce) L.slide = 0.45;                       // stay in "slippery" mode briefly after leaving the ice
    if (L.slide > 0) {
      L.slide -= dt;
      const rate = onIce ? ((map && map.slide) || 3) * (st.turnMul || 1) : 14;   // low rate = slow to steer / stop = slides
      const f = 1 - Math.exp(-dt * rate);
      L.vx += (vx - L.vx) * f; L.vz += (vz - L.vz) * f;
      vx = L.vx; vz = L.vz;
      if (onIce && Math.hypot(vx, vz) > 2.5 && Math.random() < 0.3) emit(L.x + rand(-0.3, 0.3), 0.1, L.z + rand(-0.3, 0.3), rand(-0.6, 0.6), rand(0.4, 1.2), rand(-0.6, 0.6), 0xe4f7ff, 0.4, 3);
    } else { L.vx = vx; L.vz = vz; }                 // normal ground: instant response, exactly like before
  } else {                                           // dash / leap: committed; keep a run-speed worth of momentum for the landing
    const m = Math.hypot(vx, vz) || 1, c = Math.min(1, st.speed / m);
    L.vx = vx * c; L.vz = vz * c;
    if (onIce) L.slide = 0.45;
  }
  if (slowK < 1 && Math.random() < 0.12) emit(L.x + rand(-0.4, 0.4), rand(0.4, 1.6), L.z + rand(-0.4, 0.4), rand(-0.3, 0.3), rand(0, 0.8), rand(-0.3, 0.3), 0x9fe8ff, 0.5, 1);
  const kd = onIce ? 3 : 7;                          // knockback also slides further on ice
  L.kx *= Math.exp(-dt * kd); L.kz *= Math.exp(-dt * kd);
  // conveyor belts: smoothly accelerate towards the belt velocity, ease off when stepping away
  const belt = airborne ? null : beltAt(map, L.x, L.z);
  const bs = belt ? (map.beltSpeed || 0) : 0;
  const bf = 1 - Math.exp(-dt * (belt ? 9 : 5));
  L.bx += ((belt ? belt.dx * bs : 0) - L.bx) * bf;
  L.bz += ((belt ? belt.dz * bs : 0) - L.bz) * bf;
  L.x += (vx + L.kx + L.bx) * dt;
  L.z += (vz + L.kz + L.bz) * dt;
  if (S.wind && nowMs >= S.wind.start && nowMs < S.wind.end && !L.pull) {       // Gale: everyone drifts downwind (half as much while airborne)
    const wk = (airborne ? 0.4 : 1) * S.wind.speed * clamp((nowMs - S.wind.start) / 500, 0, 1) * clamp((S.wind.end - nowMs) / 400, 0, 1);
    L.x += S.wind.dx * wk * dt; L.z += S.wind.dz * wk * dt;
  }

  // soft collision with other knights (airborne = we fly over them)
  const rs = 0.55 * k.size;
  for (const [id, o] of S.knights) {
    if (airborne || id === S.me || !o.alive) continue;
    const dx = L.x - o.pos.x, dz = L.z - o.pos.z;
    const d = Math.hypot(dx, dz), min = rs + 0.55 * o.size;
    if (d < min && d > 0.0001) { L.x += (dx / d) * (min - d); L.z += (dz / d) * (min - d); }
  }
  if (L.pull) {                                      // Grappling Hook: dragged towards the hooker, straight over whatever lies between
    const pl = L.pull; pl.t += dt;
    const kk = Math.min(1, pl.t / pl.dur), e = 1 - (1 - kk) * (1 - kk);
    L.x = pl.sx + (pl.tx - pl.sx) * e; L.z = pl.sz + (pl.tz - pl.sz) * e;
    L.kx = L.kz = 0;
    if (kk >= 1) L.pull = null;
  }
  const cc = constrainPos(S.map, L.x, L.z, rs, airborne); // walls + pillars; the bridge edge and the lava are NOT blocked
  L.x = cc.x; L.z = cc.z;

  k.pos.set(L.x, 0, L.z);
  k.rot = L.rot;

  // network: send our position/rotation at ~25 Hz
  if (nowMs - L.lastSend >= 1000 / NET_HZ) {
    L.lastSend = nowMs;
    socket.volatile.emit('input', { x: Math.round(L.x * 1000) / 1000, z: Math.round(L.z * 1000) / 1000, r: Math.round(L.rot * 1000) / 1000 });
  }
}

/* ====================================================================== */
/* Camera, resize, main loop                                              */
/* ====================================================================== */
const camPos = new THREE.Vector3(0, 25, 21);
const camLook = new THREE.Vector3();

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

function updateCamera(dt) {
  if (S.replay) { replayCamera(); return; }
  const aspect = camera.aspect;
  const k = Math.max(1, 1.5 / aspect);
  let tx = 0, tz = 0;
  const fin = S.finisher;
  S.zoom = lerp(S.zoom, fin ? 0.66 : 1, 1 - Math.exp(-dt * (fin ? 7 : 4)));   // finisher: smooth zoom towards the clash
  if (S.mode === 'match') {
    const lk = localKnight();
    if (fin) { tx = fin.x * 0.9; tz = fin.z * 0.9; }
    else if (lk) { tx = lk.pos.x * 0.25; tz = lk.pos.z * 0.25; }
    camPos.lerp(new THREE.Vector3(tx, 25 * k * S.zoom, 21 * k * S.zoom + tz), 1 - Math.exp(-dt * (fin ? 7 : 4)));
  } else {
    // slow cinematic orbit behind the menu / lobby
    const a = S.time * 0.12;
    camPos.lerp(new THREE.Vector3(Math.sin(a) * 30, 19, Math.cos(a) * 30), 1 - Math.exp(-dt * 2));
  }
  camLook.lerp(new THREE.Vector3(tx, 0, tz), 1 - Math.exp(-dt * 6));
  S.shake *= Math.exp(-dt * 9);
  const sh = S.shake;
  camera.position.set(camPos.x + (Math.random() - 0.5) * sh * 0.9, camPos.y + (Math.random() - 0.5) * sh * 0.9, camPos.z + (Math.random() - 0.5) * sh * 0.9);
  camera.lookAt(camLook);
}

function updateFx(dt) {
  for (let i = fxList.length - 1; i >= 0; i--) {
    if (!fxList[i].tick(dt)) { fxList[i].dispose(); fxList.splice(i, 1); }
  }
  for (const [, o] of projMeshes) {
    o.mesh.position.x = lerp(o.mesh.position.x, o.tx, 1 - Math.exp(-dt * 24));
    o.mesh.position.z = lerp(o.mesh.position.z, o.tz, 1 - Math.exp(-dt * 24));
    o.mesh.position.y = 0.8;
    if (Math.random() < 0.7) emit(o.mesh.position.x, 0.8, o.mesh.position.z, rand(-1, 1), rand(0, 1.2), rand(-1, 1), o.trail, 0.35);
  }
  for (const [, o] of orbMeshes) {
    const t = S.time, u = o.mesh.userData;
    const blink = o.life < 3.5 ? (Math.sin(t * 16) > 0 ? 1 : 0.25) : 1;      // about to vanish: blinks
    u.ball.position.y = 1.25 + Math.sin(t * 2.6 + o.seed) * 0.18;
    u.halo.position.y = u.ball.position.y;
    u.ball.material.opacity = blink; u.ball.material.transparent = blink < 1;
    u.halo.material.opacity = 0.25 * blink; u.beam.material.opacity = 0.16 * blink; u.ring.material.opacity = 0.8 * blink;
    u.ring.rotation.y = t * 1.4;
    u.ring.scale.setScalar(1 + 0.06 * Math.sin(t * 4 + o.seed));
    if (Math.random() < 0.25) emit(o.mesh.position.x + rand(-0.5, 0.5), 0.2, o.mesh.position.z + rand(-0.5, 0.5), 0, rand(0.8, 1.8), 0, ORB_COL[o.kind], 0.8, -1);
  }
  for (const [, o] of fireMeshes) {
    const t = S.time;
    const fade = clamp(o.life / 0.8, 0, 1);
    o.mesh.userData.base.material.opacity = 0.45 * fade;
    o.mesh.userData.flames.forEach((f, i) => {
      const k = (0.7 + 0.5 * Math.sin(t * 12 + o.seed + i * 2.1)) * fade;
      f.scale.set(1, Math.max(0.05, k), 1);
      f.position.y = 0.4 * Math.max(0.05, k);
      f.material.opacity = 0.8 * fade;
    });
    if (Math.random() < 0.08) emit(o.mesh.position.x + rand(-0.6, 0.6), 0.4, o.mesh.position.z + rand(-0.6, 0.6), rand(-0.3, 0.3), rand(1.5, 3), rand(-0.3, 0.3), 0xff9a3a, 0.7);
  }
}

function updateHudDynamic(nowMs) {
  if (S.mode !== 'match' || !S.stats) return;
  const a = clamp(1 - (L.nextSlash - nowMs) / (S.stats.attackCd * 1000), 0, 1);
  refillDash(nowMs);
  const max = S.stats.dashCharges || 1;
  const d = L.dashCharges >= max ? 1 : L.dashCharges % 1;   // progress towards the next charge
  const ca = $('cdAttack'), cd = $('cdDash');
  $('dashLbl').textContent = (S.stats.leap > 0 ? 'LEAP' : 'DASH') + (max > 1 ? ` ×${Math.floor(L.dashCharges)}` : '');
  $('atkLbl').textContent = S.stats.javelin > 0 && L.javIn ? `SLASH · 🔱${L.javIn}` : 'SLASH';
  ca.style.width = `${a * 100}%`; ca.classList.toggle('cool', a < 1);
  const ab = $('abBox');
  if (ab) {
    const has = !!S.stats.abId, u = has ? UPG_BY[S.stats.abId] : null;
    ab.classList.toggle('hidden', !has); $('ctlAb').classList.toggle('hidden', !has);
    if (has && u) {
      $('abLbl').textContent = `${u.icon} ${u.name.toUpperCase()}`;
      const ap = clamp(1 - (L.abAt - nowMs) / (L.abDur || 1000), 0, 1);
      $('cdAb').style.width = `${ap * 100}%`; $('cdAb').classList.toggle('cool', ap < 1);
    }
  }
  const hb = $('hookBox');
  if (hb) {
    const has = S.stats.grapple > 0;
    hb.classList.toggle('hidden', !has); $('ctlHook').classList.toggle('hidden', !has);
    if (has) { const hp = clamp(1 - (L.hookAt - nowMs) / (L.hookDur || 6000), 0, 1); $('cdHook').style.width = `${hp * 100}%`; $('cdHook').classList.toggle('cool', hp < 1); }
  }
  cd.style.width = `${d * 100}%`; cd.classList.toggle('cool', L.dashCharges < 1);
  if (!$('overlay').classList.contains('hidden') && !$('timerWrap').classList.contains('hidden')) {
    const left = clamp((S.overlayEnd - nowMs) / S.overlayTotal, 0, 1);
    $('timerBar').style.width = `${left * 100}%`;
  }
}

let last = performance.now();

/* ------------------------------------------------------------------ */
/* King of the Hill: the crown, its floor ring and the hill HUD        */
/* ------------------------------------------------------------------ */
const KOTH = { group: null, ring: null, ringMat: null, glow: null, crown: null, beam: null, r: 2.4, holder: null, contested: false, on: false, x: 0, z: 0, target: 45, ms: 75000 };
function clearKoth() {
  if (KOTH.group) {
    scene.remove(KOTH.group);
    KOTH.group.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
  }
  KOTH.group = null; KOTH.on = false; KOTH.holder = null; KOTH.contested = false;
  const h = $('kothHud'); if (h) h.classList.add('hidden');
}
function buildKoth(d) {
  clearKoth();
  const g = new THREE.Group();
  g.position.set(d.x, 0, d.z);
  KOTH.x = d.x; KOTH.z = d.z; KOTH.r = d.r; KOTH.target = d.target; KOTH.ms = d.ms;
  const ringMat = new THREE.MeshBasicMaterial({ color: 0xffd24a, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false });
  const ring = new THREE.Mesh(new THREE.RingGeometry(d.r - 0.18, d.r, 56), ringMat);
  ring.rotation.x = -Math.PI / 2; ring.position.y = 0.06;
  const discMat = new THREE.MeshBasicMaterial({ color: 0xffd24a, transparent: true, opacity: 0.1, side: THREE.DoubleSide, depthWrite: false });
  const disc = new THREE.Mesh(new THREE.CircleGeometry(d.r - 0.18, 48), discMat);
  disc.rotation.x = -Math.PI / 2; disc.position.y = 0.05;
  // low-poly crown on a short stone pedestal
  const ped = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.7, 0.35, 8), new THREE.MeshStandardMaterial({ color: 0x6b655a, flatShading: true, roughness: 0.9 }));
  ped.position.y = 0.18;
  const goldMat = new THREE.MeshStandardMaterial({ color: 0xffc933, emissive: 0x8a5a00, emissiveIntensity: 0.9, metalness: 0.7, roughness: 0.35, flatShading: true });
  const crown = new THREE.Group();
  const band = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.34, 0.28, 8, 1, true), goldMat);
  band.material.side = THREE.DoubleSide;
  crown.add(band);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    const spike = new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.34, 4), goldMat);
    spike.position.set(Math.sin(a) * 0.4, 0.3, Math.cos(a) * 0.4);
    crown.add(spike);
    const gem = new THREE.Mesh(new THREE.OctahedronGeometry(0.06), new THREE.MeshBasicMaterial({ color: i % 2 ? 0xff4a4a : 0x4aa8ff }));
    gem.position.set(Math.sin(a) * 0.42, 0.02, Math.cos(a) * 0.42);
    crown.add(gem);
  }
  crown.position.y = 1.25;
  const beamMat = new THREE.MeshBasicMaterial({ color: 0xffd24a, transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide });
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.9, 7, 14, 1, true), beamMat);
  beam.position.y = 3.6;
  g.add(disc, ring, ped, crown, beam);
  scene.add(g);
  Object.assign(KOTH, { group: g, ring, ringMat, discMat, beamMat, crown, beam, on: true });
}
function kothColor() {
  if (KOTH.contested) return 0xff3a3a;
  if (KOTH.holder && S.room) { const p = S.room.players.find((q) => q.id === KOTH.holder); if (p) return SLOT_HEX[p.slot]; }
  return 0xffd24a;
}
/** Hot Crown: the carrier smokes and sparks, faster as the fuse runs down; everyone hears the last-seconds ticking. */
let lastFuseBeep = -1;
function updateCurse(dt) {
  let carrier = null;
  S.knights.forEach((k) => { if (k.cursed && k.alive) carrier = k; });
  if (!carrier) { lastFuseBeep = -1; return; }
  const urgent = carrier.fuse <= 3;
  if (Math.random() < (urgent ? 0.9 : 0.35)) emit(carrier.pos.x + rand(-0.4, 0.4), rand(0.6, 2.2), carrier.pos.z + rand(-0.4, 0.4), rand(-0.5, 0.5), rand(1.5, 3.5), rand(-0.5, 0.5), urgent ? 0xff3a2a : 0xb04aff, 0.6, 0);
  if (carrier.fuse <= 3 && carrier.fuse !== lastFuseBeep) { lastFuseBeep = carrier.fuse; Sfx.fuse(carrier.fuse); }
}
function updateKoth(dt, t) {
  if (!KOTH.on || !KOTH.group) return;
  KOTH.crown.rotation.y += dt * 1.6;
  KOTH.crown.position.y = 1.25 + Math.sin(t * 2.2) * 0.12;
  const col = kothColor();
  const pulse = 0.5 + 0.5 * Math.sin(t * (KOTH.contested ? 9 : 3));
  KOTH.ringMat.color.setHex(col); KOTH.discMat.color.setHex(col); KOTH.beamMat.color.setHex(col);
  KOTH.ringMat.opacity = 0.45 + pulse * 0.3;
  KOTH.discMat.opacity = KOTH.holder ? 0.16 : 0.09;
  KOTH.beamMat.opacity = KOTH.holder ? 0.24 : 0.12;
  if (KOTH.holder && Math.random() < dt * 14) burst(KOTH.x + (Math.random() - 0.5) * 1.6, 0.4, KOTH.z + (Math.random() - 0.5) * 1.6, col, 1, 1.2, 2.5, 0.7);
}
function renderKothHud(kh) {
  const el = $('kothHud');
  if (!el || !KOTH.on) return;
  el.classList.remove('hidden');
  $('kothTime').textContent = `${Math.floor(kh.t / 60)}:${String(kh.t % 60).padStart(2, '0')}`;
  const wrap = $('kothBars');
  const players = (S.room ? S.room.players : []).slice().sort((a, b) => a.slot - b.slot);
  if (wrap.childElementCount !== players.length) {
    wrap.innerHTML = '';
    players.forEach((p) => {
      const row = document.createElement('div'); row.className = 'kbar'; row.dataset.id = p.id;
      row.innerHTML = '<span class="kn"></span><span class="kt"><i></i></span><b></b>';
      wrap.appendChild(row);
    });
  }
  players.forEach((p) => {
    const row = wrap.querySelector(`[data-id="${p.id}"]`);
    if (!row) return;
    const pts = (kh.p && kh.p[p.id]) || 0;
    row.querySelector('.kn').textContent = p.name + (p.id === S.me ? ' ★' : '');
    row.querySelector('i').style.width = `${Math.min(100, (pts / KOTH.target) * 100)}%`;
    row.querySelector('i').style.background = `#${SLOT_HEX[p.slot].toString(16).padStart(6, '0')}`;
    row.querySelector('b').textContent = pts;
    row.classList.toggle('holding', kh.h === p.id);
  });
  const st = $('kothStatus');
  if (S.phase !== 'fight') st.textContent = '';
  else if (kh.c) st.textContent = '⚔ CONTESTED — nobody scores!';
  else if (kh.h) { const h = players.find((p) => p.id === kh.h); st.textContent = kh.h === S.me ? '👑 You hold the crown!' : `👑 ${h ? h.name : '?'} holds the crown`; }
  else st.textContent = 'Seize the crown!';
  const mine = kh.rs && kh.rs[S.me];
  $('kothRespawn').textContent = mine ? `Rising again in ${mine}…` : '';
  $('kothRespawn').classList.toggle('hidden', !mine);
}

function frame(now) {
  requestAnimationFrame(frame);
  const rdt = Math.min(0.05, (now - last) / 1000);   // real frame time (camera, UI)
  last = now;
  if (S.slow && now >= S.slow.until) endFinisher();
  const wantScale = S.slow ? S.slow.scale : 1;        // bullet-time: ease quickly into ~0.25x, ease back out afterwards
  S.timeScale = lerp(S.timeScale, wantScale, 1 - Math.exp(-rdt * (wantScale < 1 ? 45 : 10)));
  if (Math.abs(S.timeScale - 1) < 0.01) S.timeScale = 1;
  const dt = rdt * S.timeScale;                       // game time: knights, particles, fx, arena
  S.time += dt;
  if (S.pendingReplay && now >= S.pendingReplay.startAt) startKillCam(S.pendingReplay);
  if (S.replay) stepReplay(now);                      // kill-cam: knights are driven by the recording
  else {
    updateLocal(dt, now);
    S.knights.forEach((k) => k.update(dt));
    if (S.mode === 'match' && !S.replayDone && (S.phase === 'fight' || S.phase === 'finisher')) recordFrame(now);
  }
  updateWind(dt, now);
  updateCurse(dt);
  updateFx(dt);
  updateParticles(dt);
  updateArena(S.time, dt);
  updateKoth(dt, S.time);
  updateCamera(rdt);
  updateHudDynamic(now);
  renderer.render(scene, camera);
  lookPreviewFrame(now, rdt);
}
requestAnimationFrame(frame);

buildArena(LOBBY_MAP, null);
setMode('menu');
})();
