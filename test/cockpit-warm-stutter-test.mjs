// First-frame and steady-state stutter guards for the six active aircraft.
//
// 1. The per-frame instrument/pose hot paths (F27 gauges, SR-71 cockpit pose)
//    allocate no Three.js math objects once warm — measured, not assumed.
// 2. The C172 canvas gauge atlas repaints only cells whose readout moved and
//    skips the GPU upload entirely on a parked cockpit.
// 3. City-tile GPU uploads are budgeted per frame: at most two heavy tiles,
//    nearest first, and terrain photo uploads are ordered by camera distance.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as THREE from 'three';
import { isa } from '../src/atmosphere.js';
import { ivsiPose } from '../src/sr71ivsi.js';
import { altimeterPose, SR71_ALTIMETER_CLIPS } from '../src/sr71altimeter.js';
import { installDomShims } from './_ac-node.mjs';

// --- shared allocation counter: same approach as test/helpers/camera-frameperf.mjs ---
const counts = { Vector3: 0, Quaternion: 0, Euler: 0, Matrix4: 0, Color: 0 };
const countingThree = { ...THREE };
for (const name of Object.keys(counts)) countingThree[name] = class extends THREE[name] { constructor(...a) { super(...a); counts[name]++; } };
const reset = () => { for (const k of Object.keys(counts)) counts[k] = 0; };
const total = () => Object.values(counts).reduce((a, b) => a + b, 0);
const loadModule = (path, deps, names) => {
  const body = readFileSync(new URL(path, import.meta.url), 'utf8').replace(/^import .*;\n/gm, '').replaceAll('export ', '');
  return vm.runInNewContext('(function(){' + body + '\nreturn {' + names.join(',') + '};\n})()', deps, { filename: path });
};

// 1a. F27 instrument state + gauge fractions: zero allocations per frame.
const f27 = loadModule('../src/f27instruments.js', { THREE: countingThree, isa }, ['f27InstrumentState', 'f27GaugeFractions', 'createF27Instruments']);
const fdm = {
  quat: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), .1), pos: { y: 1000 }, vel: { x: 60, y: 1 },
  out: { ias: 120, T: 250, nz: 1.2 }, flaps: 20, trim: .2, rudderTrim: 0, aileronTrim: 0, fuel: 2000, gearPos: 1, gearDown: true,
  pneumatic: 2800, surfN: { el: .1, ail: -.1, rud: .2 }, noseSteeringAngle: () => .1,
  engines: [{ rpm: 12000, egt: 650, ff: .08 }, { rpm: 11000, egt: 600, ff: .07 }],
};
const feed = { groundM: 900, selectedHeadingDeg: 180, nav: [{ valid: true, gsValid: true, cdi: -.2, gs: .1, courseDeg: 90, dmeNm: 12, toFrom: 1, bearingDeg: 95 }], electrical: { dcVolts: 28, gen1Amps: 100 }, chronoSeconds1: 60 };
f27.f27InstrumentState(fdm, feed, 0); f27.f27GaugeFractions(f27.f27InstrumentState(fdm, feed, 0));
reset();
for (let i = 0; i < 600; i++) f27.f27GaugeFractions(f27.f27InstrumentState(fdm, feed, i / 60));
assert.equal(total(), 0, `F27 gauge hot path allocations: ${JSON.stringify(counts)}`);

// 1b. SR-71 cockpit pose (incl. analog layer): zero allocations per frame.
const sr71 = loadModule('../src/sr71cockpit.js', { THREE: countingThree, ivsiPose, altimeterPose, SR71_ALTIMETER_CLIPS, gateInactiveCockpitSpots: () => {} }, ['cockpitPose', 'analogPose', 'bindCockpitClips', 'SR71_COCKPIT_CLIPS', 'SR71_ANALOG_CLIPS']);
const sfdm = {
  quat: new THREE.Quaternion(), pos: { y: 85432 * .3048 }, vel: { y: 1 }, out: { M: 3.0, T: 230, nz: 2.5, alpha: .05, beta: -.03, eas: 300 },
  fuel: 18000, cgx: -2.6, trim: .3, engines: [{ dry: .8, ab: .5, ff: 2, spike: .7 }, { dry: .75, ab: 0, ff: 1.5, spike: .6 }],
};
sr71.cockpitPose(sfdm, 0);
reset();
for (let i = 0; i < 600; i++) sr71.cockpitPose(sfdm, i / 60);
assert.equal(total(), 0, `SR-71 pose hot path allocations: ${JSON.stringify(counts)}`);

// 2. C172 gauge atlas: dirty-cell repaints, no upload when nothing moved.
installDomShims();
globalThis.createImageBitmap = async () => ({ width: 1, height: 1, close() {} });
// terrain-worker.js builds its mask canvas at import time; node has no OffscreenCanvas.
globalThis.OffscreenCanvas = class {
  constructor(width, height) { this.width = width; this.height = height; }
  getContext() { return new Proxy(function () {}, { get: (t, k) => (k === 'canvas' ? this : k === 'measureText' ? () => ({ width: 10 }) : /Gradient|Pattern/.test(k) ? () => ({ addColorStop() {} }) : k === 'getImageData' || k === 'createImageData' ? (w, h) => ({ data: new Uint8ClampedArray(4 * (w || 1) * (h || 1)), width: w, height: h }) : this.__fn?.(k)), set: () => true, apply: () => this }); }
};
const { C172Gauges, GAUGES } = await import('../src/c172gauges.js');
const g = new C172Gauges();
assert.equal(g.draws, 1, 'constructor paints the whole atlas once');
const state = { ias: 0, alt: 0, pitch: 0, bank: 0, hdg: 0, vs: 0, beta: 0, rpm: 2400 };
g.update(.2, state, 'cockpit');
assert.equal(g.draws, 2, 'first cockpit frame repaints');
// VSI/turn/ball/rpm ease toward their targets; the cockpit settles and then
// stops repainting (and re-uploading) entirely.
for (let i = 0; i < 60; i++) g.update(.2, state, 'cockpit');
const settled = g.draws;
const version = g.texture.version;
g.update(.2, state, 'cockpit'); g.update(.2, state, 'cockpit');
assert.equal(g.draws, settled, 'a parked cockpit repaints nothing');
assert.equal(g.texture.version, version, 'no GPU upload when no cell changed');
g.update(.2, state, 'chase');
assert.equal(g.draws, settled, 'hidden gauges never repaint');
// One moved needle repaints exactly one cell.
const cellBefore = g.sig.slice();
g.update(.2, { ...state, ias: 95 }, 'cockpit');
const changed = g.sig.map((s, i) => s !== cellBefore[i] ? i : -1).filter(i => i >= 0);
assert.deepEqual(changed, [0], `exactly the airspeed cell re-signatured (${changed})`);
assert.equal(g.draws, settled + 1, 'single-cell repaint pass');
let steady = 0, last = g.draws;
for (let i = 0; i < 40; i++) { g.update(.2, { ...state, ias: 95 }, 'cockpit'); if (g.draws === last) steady++; last = g.draws; }
assert.ok(steady >= 38, `static cockpit settles: ${steady}/40 frames without repaint`);

// 3a. Buildings: heavy city tiles are capped at two visible promotions per frame.
const { Buildings } = await import('../src/buildings.js');
const MB = 2 ** 20;
const tileOf = (key, dist, verts) => {
  const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(verts * 3), 3));
  const mesh = new THREE.Mesh(geo); mesh.visible = false;
  return { key, dist, mesh, sited: true, uploaded: false, state: 'ready' };
};
const mkBuildings = () => {
  const b = Object.create(Buildings.prototype);
  return Object.assign(b, { tiles: new Map(), atlases: new Map(), texQ: [], stats: {}, uploadBudget: 1e9, renderer: null, mesh: null });
};
const hb = mkBuildings();
for (let i = 0; i < 4; i++) hb.tiles.set('h' + i, tileOf('h' + i, i, 2e6)); // 24 MB each
hb._uploads();
assert.equal([...hb.tiles.values()].filter(t => t.mesh.visible).length, 2, 'at most two heavy tiles per frame');
hb._uploads();
assert.equal([...hb.tiles.values()].filter(t => t.mesh.visible).length, 4, 'the queue drains over subsequent frames');
const sb = mkBuildings();
for (let i = 0; i < 6; i++) sb.tiles.set('s' + i, tileOf('s' + i, i, 100000)); // 1.2 MB each
sb._uploads();
assert.equal([...sb.tiles.values()].filter(t => t.mesh.visible).length, 6, 'small tiles still share one frame');

// 3b. Terrain: photo uploads are processed nearest-to-camera first.
const { Terrain } = await import('../src/terrain.js');
const tr = Object.create(Terrain.prototype);
Object.assign(tr, { uploadQ: [], photoFades: new Set(), now: 0, renderer: { initTexture() {} }, texBytes: 0, texCap: 1e9, loadBoost: false });
const mkTile = (key, d) => ({ key, d, queued: true, disposed: false, built: true, tex: null, prevTex: null, prevTexBytes: 0, mesh: null, pendingTex: { image: { width: 256, height: 256 } }, pendingMask: null });
for (const [key, d] of [['far', 9000], ['near', 100], ['mid', 3000]]) tr.uploadQ.push(mkTile(key, d));
tr.uploadTextures(1e6, 1, 1e9);
assert.equal(tr.uploadQ.length, 0, 'queue drained');
assert.equal(tr.uploadQ_order ?? 'n/a', 'n/a', 'no residue');
for (const [key, d] of [['far', 9000], ['near', 100], ['mid', 3000]]) tr.uploadQ.push(mkTile(key, d));
// pendingTex objects are per-tile; the tile is dequeued before initTexture runs.
const texKey = new Map(tr.uploadQ.map(t => [t.pendingTex, t.key]));
const processed = [];
tr.renderer.initTexture = (tex) => processed.push(texKey.get(tex));
tr.uploadTextures(1e6, 1, 1e9);
assert.deepEqual(processed, ['near', 'mid', 'far'], 'uploads ordered by distance to camera');

// 4. The SR-71 visual keeps the analog clips eligible when full-detail assets load.
const sr71visual = readFileSync(new URL('../src/sr71visual.js', import.meta.url), 'utf8');
assert.match(sr71visual, /\.\.\.SR71_ANALOG_CLIPS/, 'ACTIVE_CLIPS retains the analog gauge clips');
console.log('cockpit-warm-stutter-test ok: zero-allocation gauge/pose hot paths, dirty-cell atlas, heavy-tile upload cap, distance-ordered terrain uploads');
