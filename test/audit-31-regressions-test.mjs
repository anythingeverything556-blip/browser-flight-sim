// Regression tests for the 31-bug Earthwing 6-domain audit (H2, H4, M1-M12, L1-L15).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';
import { HornetDisplays } from '../src/f18c-displays.js';
import { HornetModel } from '../src/f18c.js';
import { HornetReheat } from '../src/f18c-reheat.js';
import { IL76Displays } from '../src/il76displays.js';
import { IL76Model } from '../src/il76.js';
import { SF50Model } from '../src/sf50.js';
import { F27Model } from '../src/f27.js';
import { C172Model } from '../src/c172.js';
import { DamageEngine, aircraftDamageSpec } from '../src/damage-engine.js';
import { Wreck } from '../src/crash.js';
import { analyzeImpact } from '../src/crash-engine.js';
import { takeoffTrimFor } from '../src/autotrim.js';
import { AircraftSystems } from '../src/systems.js';
import { WorldShadows } from '../src/shadows.js';
import { FlightLogbook } from '../src/logbook.js';
import { F27SampleAudio } from '../src/f27audio.js';
import { snapStep } from '../functions/api/traffic.js';
import viteConfig from '../vite.config.js';

let fails = 0;
function check(name, fn) {
  try { fn(); console.log('PASS', name); }
  catch (err) { fails++; console.error('FAIL', name, err.stack || err.message); }
}

// Affine 2D canvas recorder for display geometry/text truth tests.
function makeRecorder() {
  let m = [1, 0, 0, 1, 0, 0], path = [];
  const stack = [], strokes = [], texts = [];
  const pt = (x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  const ctx = {
    strokes, texts, fillStyle: '#000', strokeStyle: '#000', lineWidth: 1, font: '', textAlign: 'left', textBaseline: 'alphabetic',
    setTransform(...a) { m = a; },
    save() { stack.push({ m: [...m], fill: this.fillStyle, stroke: this.strokeStyle }); },
    restore() { const s = stack.pop(); if (s) { m = s.m; this.fillStyle = s.fill; this.strokeStyle = s.stroke; } },
    translate(x, y) { const p = pt(x, y); m[4] = p[0]; m[5] = p[1]; },
    rotate(a) { const c = Math.cos(a), s = Math.sin(a), [a0, b, c0, d] = m; m[0] = a0 * c + c0 * s; m[1] = b * c + d * s; m[2] = c0 * c - a0 * s; m[3] = d * c - b * s; },
    beginPath() { path = []; },
    moveTo(x, y) { path.push(pt(x, y)); },
    lineTo(x, y) { path.push(pt(x, y)); },
    arc() {},
    rect() {},
    roundRect() {},
    clip() {},
    fillRect() {},
    strokeRect() {},
    fill() {},
    stroke() { strokes.push({ style: this.strokeStyle, points: [...path] }); },
    fillText(text, x, y) { texts.push({ text: String(text), p: pt(x, y), angle: Math.atan2(m[1], m[0]) }); },
    measureText(s) { return { width: String(s).length * 8 }; },
    createLinearGradient() { return { addColorStop() {} }; },
  };
  return { width: 512, height: 512, getContext: () => ctx, ctx };
}

// H2: F/A-18C ADI bank sign — positive bank (right wing down) must tilt horizon left-up / right-down (slope dy/dx > 0 -> wait: in canvas y increases downward, so right-down means right y > left y? NO: right wing down makes the world horizon tilt counter-clockwise: left side goes DOWN (+y) or UP (-y)? Let's verify against IL-76 PFD!).
check('H2: F/A-18C ADI horizon bank sign matches IL-76 PFD convention', () => {
  const prevDoc = globalThis.document;
  const canvases = [];
  globalThis.document = {
    createElement: () => { const c = makeRecorder(); canvases.push(c); return c; },
  };
  try {
    // Reference slope from IL-76 PFD at +30 deg bank (right wing down)
    const il = new IL76Displays({ scale: 1 });
    const bankDeg = 30, bankRad = bankDeg * Math.PI / 180;
    il.drawPFD({ pitch: 0, bank: bankDeg, hdg: 90, ias: 250, altFt: 10000, vsFpm: 0 });
    const ilHoriz = il.pfd.ctx.strokes.find((s) => s.points.length === 2 && Math.hypot(s.points[1][0] - s.points[0][0], s.points[1][1] - s.points[0][1]) > 500);
    assert.ok(ilHoriz, 'IL-76 horizon stroke found');
    const ilSlope = (ilHoriz.points[1][1] - ilHoriz.points[0][1]) / (ilHoriz.points[1][0] - ilHoriz.points[0][0]);

    // F/A-18C ADI at +30 deg bank (right wing down)
    const cockpitRoot = new THREE.Group();
    const mfdLeft = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial());
    mfdLeft.name = 'MFD_Left';
    cockpitRoot.add(mfdLeft);
    const hd = new HornetDisplays(cockpitRoot);
    const fdm = new HornetModel();
    fdm.reset(new THREE.Vector3(0, 3000, 0), 90, 150, false, 0, { gearDown: false });
    fdm.quat.setFromAxisAngle(new THREE.Vector3(1, 0, 0), bankRad);
    hd.update(fdm, 0.2, 0.8, 0, true);
    const adiCtx = canvases[canvases.length - 1].ctx;
    const hHoriz = adiCtx.strokes.find((s) => s.points.length === 2 && Math.hypot(s.points[1][0] - s.points[0][0], s.points[1][1] - s.points[0][1]) > 700);
    assert.ok(hHoriz, 'F/A-18C ADI horizon stroke found');
    const hSlope = (hHoriz.points[1][1] - hHoriz.points[0][1]) / (hHoriz.points[1][0] - hHoriz.points[0][0]);
    assert.equal(Math.sign(hSlope), Math.sign(ilSlope), `F/A-18C ADI slope (${hSlope.toFixed(3)}) must match IL-76 PFD slope (${ilSlope.toFixed(3)}) at +30° right bank`);
    assert.ok(Math.abs(hSlope - (-Math.tan(bankRad))) < 1e-4, `expected slope -tan(30°), got ${hSlope}`);
  } finally {
    globalThis.document = prevDoc;
  }
});

// H4: Wreck.shiftOrigin shifts active pieces, livePieces, impactPos, bursts, fire, smoke, fragments, and ground marks.
check('H4: Wreck.shiftOrigin shifts all world-space wreck/particle/mark state cleanly across >30 km shift', () => {
  const scene = new THREE.Scene();
  const wreck = new Wreck(scene);
  const dx = 35000, dz = -12000;
  wreck.impactPos = new THREE.Vector3(35100, 120, -11900);
  wreck.pieces.push({ pos: new THREE.Vector3(35050, 10, -11950), safePos: new THREE.Vector3(35048, 10, -11952), markX: 35045, markZ: -11955 });
  wreck.livePieces.push({ pos: new THREE.Vector3(35020, 50, -11980), safePos: new THREE.Vector3(35019, 50, -11981), markX: 35015, markZ: -11985 });
  wreck.bursts.push({ t: 0.5, x: 35010, y: 5, z: -11990, r: 4, k: 0.5 });
  wreck.fire.emit(35012, 8, -11988, 0, 1, 0, 2, 1, 2, 0);
  wreck.smoke.emit(35014, 12, -11986, 0, 1, 0, 4, 1, 3, 1);
  wreck.fragments.emit(35016, 6, -11984, 1, 2, 0, 0.5, 3, 0x2f5a27, 0);
  wreck.ground.addSkid(35018, 0, -11982, 0, 0, 0, 1, 2);
  wreck.ground.addSoot(35020, 0, -11980, 0, 0, 3);
  wreck.ground.shock(35022, 0, -11978, 0, 0, 10, 1);

  wreck.shiftOrigin(dx, dz);
  assert.deepEqual([wreck.impactPos.x, wreck.impactPos.z], [100, 100]);
  assert.deepEqual([wreck.pieces[0].pos.x, wreck.pieces[0].pos.z], [50, 50]);
  assert.deepEqual([wreck.pieces[0].markX, wreck.pieces[0].markZ], [45, 45]);
  assert.deepEqual([wreck.livePieces[0].pos.x, wreck.livePieces[0].pos.z], [20, 20]);
  assert.deepEqual([wreck.bursts[0].x, wreck.bursts[0].z], [10, 10]);
  assert.deepEqual([wreck.fire.p[0], wreck.fire.p[2]], [12, 12]);
  assert.deepEqual([wreck.smoke.p[0], wreck.smoke.p[2]], [14, 14]);
  assert.ok(Math.abs(wreck.fragments.p[0] - 16) < 1e-2 && Math.abs(wreck.fragments.p[2] - 16) < 1e-2);
  assert.deepEqual([wreck.ground.marks[0].x, wreck.ground.marks[0].z], [18, 18]);
  assert.deepEqual([wreck.ground.sootMarks[0].x, wreck.ground.sootMarks[0].z], [20, 20]);
  assert.deepEqual([wreck.ground.shockX, wreck.ground.shockZ], [22, 22]);
});

// M1: HornetReheat keeps eye and ray-march in consistent metric nozzle space.
check('M1: HornetReheat uniforms and shader use consistent metric nozzle space', () => {
  const model = new THREE.Group();
  const reheat = new HornetReheat(model);
  const fdm = new HornetModel();
  fdm.reset(new THREE.Vector3(0, 1000, 0), 90, 200, false, 0, { gearDown: false });
  fdm.engines[0].lit = fdm.engines[0].abLit = true; fdm.engines[0].ab = 1; fdm.engines[0].thrust = 70000;
  reheat.update(0.016, fdm, new THREE.Vector3(0, 1000, 0), 0, 'chase');
  const fx = reheat.engines[0];
  assert.ok(fx.mesh.material.uniforms.uLength.value > 5, 'uLength set to plume length');
  assert.equal(fx.mesh.material.uniforms.uLength.value, fx.mesh.scale.z);
  const cam = new THREE.PerspectiveCamera();
  cam.position.set(10, 0.183, -20);
  model.updateMatrixWorld(true); cam.updateMatrixWorld(true);
  fx.mesh.onBeforeRender(null, null, cam);
  const eye = fx.mesh.material.uniforms.eye.value;
  // Nozzle 0 is at (0.524, 0.183, -7.71), so metric eye.z should be -20 - (-7.71) = -12.29 (not divided by scale.z!)
  assert.ok(Math.abs(eye.z - (-12.29)) < 1e-3, `expected metric eye.z ≈ -12.29, got ${eye.z}`);
});

// M2 & L3: IL-76 ND compass numerals upright; EICAS distinguishes deploying vs deployed REV.
check('M2 & L3: IL-76 ND compass numerals stay upright and EICAS distinguishes REV deploying vs deployed', () => {
  const prevDoc = globalThis.document;
  globalThis.document = { createElement: () => makeRecorder() };
  try {
    const d = new IL76Displays({ scale: 1 });
    d.drawND({ hdg: 123, gs: 420, tas: 440, mach: 0.72 });
    const cardinals = d.nd.ctx.texts.filter((t) => ['N', 'E', 'S', 'W', '3', '6', '12'].includes(t.text));
    assert.ok(cardinals.length >= 6, 'compass numerals drawn');
    for (const t of cardinals) {
      assert.ok(Math.abs(t.angle) < 1e-6, `numeral ${t.text} rotated by ${t.angle} rad instead of upright`);
    }
    d.drawEICAS({ n1: [70, 70, 70, 70], egt: [500, 500, 500, 500], rev: [0.4, 0.95, 0, 0] });
    const revTexts = d.eicas.ctx.texts.filter((t) => t.text.startsWith('REV')).map((t) => t.text);
    assert.deepEqual(revTexts, ['REV …', 'REV']);
  } finally {
    globalThis.document = prevDoc;
  }
});

// M3: Slow glancing tree strike with gear down shears the struck side's gear leg cleanly.
check('M3: slow glancing tree strike with gear down shears struck-side gear leg', () => {
  const fdm = new C172Model();
  fdm.reset(new THREE.Vector3(0, 20, 0), 90, 45, false, 0);
  fdm.gearPos = 1;
  const dmg = new DamageEngine('c172', fdm);
  fdm.crash('Tree strike', 'tree-impact', { side: -1 });
  assert.equal(fdm.crashed, null, 'slow tree strike with gear down must be handled non-fatally');
  assert.equal(dmg.parts.leftWing.detached, false, 'wing should stay attached when gear shears first');
  assert.ok(dmg.gear.some((g) => g.side === -1 && g.broken), 'left gear leg must shear');
  assert.ok(dmg.gear.every((g) => g.side !== 1 || !g.broken), 'right gear leg must stay intact');
  // Second strike on same side with gear already sheared falls through to wing detachment.
  fdm.crash('Tree strike', 'tree-impact', { side: -1 });
  assert.equal(fdm.crashed, null);
  assert.equal(dmg.parts.leftWing.detached, true, 'second strike after gear lost should detach wing');
});

// M4: Per-aircraft maxG/negG specs wired into main.js overstress check.
check('M4: overstress limits differ by aircraft spec and are wired in main.js', () => {
  const c172 = aircraftDamageSpec('c172');
  const il76 = aircraftDamageSpec('il76');
  const sr71 = aircraftDamageSpec('sr71');
  assert.ok(il76.maxG < c172.maxG && c172.maxG < sr71.maxG, 'IL-76 < C172 < SR-71 maxG');
  assert.ok(il76.negG > sr71.negG, 'IL-76 negative-G tolerance tighter than SR-71');
  const main = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(main, /damage\.spec\?\.maxG/, 'main.js uses damage.spec.maxG');
  assert.match(main, /damage\.spec\?\.negG/, 'main.js uses damage.spec.negG');
  assert.match(main, /hornetOverstress\(nzS\)/, 'Hornet overstress helper preserved');
});

// M5: SR-71 calls wreck.prepare() (not skipped).
check('M5: SR-71 is no longer skipped from wreck.prepare()', () => {
  const main = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.doesNotMatch(main, /if\s*\(\s*IS_F18C\s*\|\|\s*AIRCRAFT\s*===\s*'sr71'\s*\)/);
});

// M6: takeoffTrimFor parity with model setTakeoffTrim().
check('M6: takeoffTrimFor matches IL76Model, SF50Model, and F27Model setTakeoffTrim()', () => {
  const il76 = new IL76Model();
  il76.reset(new THREE.Vector3(0, 5, 0), 90, 0, true, 0);
  il76.setFlaps(1);
  const tIl = takeoffTrimFor('il76', il76);
  assert.equal(tIl, il76.setTakeoffTrim());
  assert.notEqual(tIl, 0.25, 'must not return stale 0.25 preset');

  const sf50 = new SF50Model();
  sf50.reset(new THREE.Vector3(0, 2, 0), 90, 0, true, 0);
  sf50.setFlaps(1);
  assert.equal(takeoffTrimFor('sf50', sf50), sf50.setTakeoffTrim());

  const f27 = new F27Model();
  f27.reset(new THREE.Vector3(0, 3, 0), 90, 0, true, 0);
  f27.setFlaps(2);
  assert.equal(takeoffTrimFor('f27', f27), f27.setTakeoffTrim());
});

// M7: partial water-mask coast tile defaults uWater to 0 until maskTex uploads.
check('M7: Terrain.bindTile does not flash full ocean on partial water tile before maskTex uploads', () => {
  const src = fs.readFileSync(new URL('../src/terrain.js', import.meta.url), 'utf8');
  assert.match(src, /u\.uWater\.value\s*=\s*t\.maskTex\s*\?\s*1\s*:\s*\(t\.water\s*===\s*1\s*\?\s*0\s*:\s*t\.water\)/);
});

// M8: entering slew disengages autopilot and aids.
check('M8: entering slew disengages autopilot, takeoff, landAid, and assist', () => {
  const main = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  const idx = main.indexOf("controls.on('slew'");
  assert.ok(idx >= 0);
  const block = main.slice(idx, idx + 700);
  assert.match(block, /ap\.disengage\(\)/);
  assert.match(block, /takeoff\.stop\(\)/);
  assert.match(block, /landAid\.disengage\(\)/);
  assert.match(block, /assist\.release\(\)/);
});

// M9: F27Audio stopStarter and reset handle throwing stop() without leaving stale refs.
check('M9: F27Audio stopStarter and reset guard InvalidStateError and clear references', () => {
  const audio = new F27SampleAudio({ currentTime: 10, state: 'running' }, {});
  audio.starters[0] = [{
    gain: { gain: { cancelScheduledValues() {}, setTargetAtTime() {} } },
    source: { stop() { throw new Error('InvalidStateError'); } },
  }];
  audio.oneshots.add({ stop() { throw new Error('InvalidStateError'); } });
  assert.doesNotThrow(() => audio.stopStarter(0));
  assert.equal(audio.starters[0], null);
  assert.doesNotThrow(() => audio.reset());
  assert.equal(audio.oneshots.size, 0);
});

// L5 & L6: DebrisField supports hex RGB tree tints and Wreck.hasLiveEffects checks ground marks.
check('L5 & L6: tree debris renders RGB green/brown and Wreck.hasLiveEffects tracks ground marks', () => {
  const scene = new THREE.Scene();
  const wreck = new Wreck(scene);
  wreck.fragments.emit(0, 5, 0, 0, 1, 0, 0.5, 3, 0x2f5a27, 0);
  const col = new THREE.Color();
  wreck.fragments.mesh.getColorAt(0, col);
  assert.ok(col.g > col.r && col.g > col.b, `expected green leaf tint, got rgb(${col.r.toFixed(2)},${col.g.toFixed(2)},${col.b.toFixed(2)})`);
  wreck.fragments.clear();
  assert.equal(wreck.hasLiveEffects(), false);
  wreck.ground.addSkid(0, 0, 0, 0, 0, 0, 1, 2);
  assert.equal(wreck.hasLiveEffects(), true, 'hasLiveEffects must return true when ground skid marks exist');
});

// L7: crash-engine fallback bank sign matches codebase convention (+bank = right wing down).
check('L7: analyzeImpact fallback bank sign matches right-wing-down positive convention', () => {
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.35); // +roll around +X (nose) -> right wing (+Z) drops (-Y)
  const fdm = { quat: q, vel: new THREE.Vector3(80, -5, 0), pos: new THREE.Vector3(0, 10, 0), gearPos: 0, out: { V: 80, M: 0.25, nz: 1 } };
  const info = analyzeImpact(fdm, 'impact', fdm.vel, new THREE.Vector3(0, 1, 0), { speedRef: 120, sinkRef: 30, size: 1 });
  assert.ok(info.signedBank > 0.3 && info.signedBank < 0.4, `expected positive right-wing-down signedBank ~0.35 rad, got ${info.signedBank}`);
});

// L8: F27 left/right propeller strike uses 'propeller strike' reason.
check('L8: F27 left/right propeller hardpoint triggers propeller strike', () => {
  const fdm = new F27Model();
  fdm.reset(new THREE.Vector3(0, 4.0, 0), 90, 40, false, 0);
  fdm.gearPos = 0; fdm.gearDown = false;
  fdm.vel.set(40, -2, 0);
  // Localized bump under left propeller (heading 90 -> nose +X, left -Z at ~3.63 m, x ~ +3.51 m, y ~ 4.7 m)
  fdm.step(1 / 60, (x, z) => (x > 2 && x < 5 && z < -2.5 && z > -5 ? 6 : 0), new THREE.Vector3());
  assert.equal(fdm.crashed, 'propeller strike');
});

// L9: cabin altitude is smooth/monotonic across FL250 (no downward step).
check('L9: cabin altitude is monotonic across FL250 boundary', () => {
  const sys = new AircraftSystems();
  const base = { running: [true, true], rpm: [80, 80], fuelKg: 5000, fuelAftKg: 2500 };
  const a24900 = sys.step(0, { ...base, altitudeFt: 24900 }).cabinAltitudeFt;
  const a25000 = sys.step(0, { ...base, altitudeFt: 25000 }).cabinAltitudeFt;
  const a25500 = sys.step(0, { ...base, altitudeFt: 25500 }).cabinAltitudeFt;
  assert.ok(a25000 >= a24900 - 1e-6, `cabin alt stepped down at FL250: ${a24900} -> ${a25000}`);
  assert.ok(a25500 >= a25000 - 1e-6, `cabin alt stepped down above FL250: ${a25000} -> ${a25500}`);
});

// L10: Hornet airborne wheels spin down.
check('L10: F/A-18C airborne wheels spin down', () => {
  const fdm = new HornetModel();
  fdm.reset(new THREE.Vector3(0, 500, 0), 90, 120, false, 0, { gearDown: true });
  fdm.wheel = [100, 100, 100];
  for (let i = 0; i < 60; i++) fdm.step(1 / 60, () => 0, new THREE.Vector3());
  assert.ok(fdm.wheel[1] < 80, `expected airborne wheel spin-down, got ${fdm.wheel[1]}`);
});

// L11: WorldShadows.casterSig reflects SHADOW_LAYER changes.
check('L11: WorldShadows.casterSig changes when mesh layer mask toggles', () => {
  const root = new THREE.Group();
  const mesh = new THREE.Mesh();
  root.add(mesh);
  const shadows = Object.create(WorldShadows.prototype);
  shadows.roots = [root];
  const sig1 = shadows.casterSig();
  mesh.layers.enable(2);
  const sig2 = shadows.casterSig();
  assert.notEqual(sig1, sig2, 'casterSig must change when SHADOW_LAYER mask changes');
});

// L12: FlightLogbook free-flight setup logs landing without overwriting resumable last airport setup.
check('L12: free-flight setup records landing without clobbering resumable last airport', () => {
  let text = null;
  const lb = new FlightLogbook(() => ({ getItem: () => text, setItem: (_, v) => { text = v; } }));
  const aptSetup = { aircraft: 'f18c', airport: 'LSZH', rwy: 0, end: 0, mode: 'runway', mission: 'free', weather: 'clear', hour: 15 };
  lb.begin(aptSetup);
  lb.begin({ aircraft: 'f18c', airport: 'FREE', rwy: 0, end: 0, mode: 'cruise', mission: 'free', weather: 'clear', hour: 15, free: true });
  lb.tick(10);
  assert.equal(lb.land('LSZH', 1.1), true, 'free-flight landing must be recorded');
  const data = lb.read();
  assert.equal(data.entries.length, 1);
  assert.equal(data.entries[0].departure, 'FREE');
  assert.equal(data.last.airport, 'LSZH', 'resumable last airport must not be overwritten by FREE');
});

// L14: traffic snapStep caps 1-deg coarsening at max range.
check('L14: traffic snapStep caps cell coarsening near MAX_DIST (250 NM)', () => {
  assert.equal(snapStep(50), 0.25);
  assert.equal(snapStep(150), 1);
  assert.equal(snapStep(250), 0.25);
});

// L15: Vite dev /api/metar proxy rewrite handles bare and query URLs.
check('L15: Vite /api/metar proxy rewrite handles both bare URL and query string', () => {
  const rewrite = viteConfig.server.proxy['/api/metar'].rewrite;
  assert.equal(rewrite('/api/metar'), '/api/data/metar?format=json');
  assert.equal(rewrite('/api/metar?ids=LSZH'), '/api/data/metar?ids=LSZH&format=json');
});

if (fails) process.exit(1);
console.log('audit-31-regressions-test: ALL PASS');
