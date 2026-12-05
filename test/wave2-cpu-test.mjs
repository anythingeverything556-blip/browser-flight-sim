// Wave-2 CPU / physics / audio / UI performance regressions.
// Verifies behaviour, not just source text, wherever the modules run in Node.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';
import { FlightModel } from '../src/flight.js';
import { createBetModel } from '../src/bet-aircraft.js';
import { SR71Audio } from '../src/sr71audio.js';

let count = 0;
const ok = (name, extra = '') => { count++; console.log('PASS', name, extra); };
const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');

// ---- 1. flight.js: airborne substeps must collapse groundAt + gear/hard-point work ----
{
  const wind = new THREE.Vector3();
  const cruiseGround = () => -100000; // flat ground 100 km below
  const f = new FlightModel();
  f.reset(new THREE.Vector3(0, 20000, 0), 90, 900, false);
  f.gearDown = false;
  f.setEngines(1, true);
  for (let i = 0; i < 60; i++) f.step(1 / 240, cruiseGround, wind); // settle reset transients
  assert.equal(f.crashed, null);
  assert.ok(f.pos.y - cruiseGround(f.pos.x, f.pos.z) > 80, 'test aircraft must be airborne-clear');

  let calls = 0;
  const countingGround = () => { calls++; return -100000; };
  const substeps = 240;
  const fc = new FlightModel(); // fresh model: keep f pristine for the telemetry twin below
  fc.reset(new THREE.Vector3(0, 20000, 0), 90, 900, false);
  fc.gearDown = false; fc.setEngines(1, true);
  for (let i = 0; i < 60; i++) fc.step(1 / 240, cruiseGround, wind);
  for (let i = 0; i < substeps; i++) fc.step(1 / 240, countingGround, wind);
  const perSubstep = calls / substeps;
  assert.equal(perSubstep, 1, `airborne groundAt calls per substep: ${perSubstep}`);
  assert.equal(fc.crashed, null);
  assert.equal(fc.onGround, false);
  for (let i = 0; i < fc.contacts.length; i++) {
    assert.equal(fc.contacts[i], 0); assert.equal(fc.compress[i], 0); assert.equal(fc.brakePress[i], 0);
  }
  ok('airborne substep does 1 groundAt call (was 2 + gear + hard points)', `(${perSubstep}/substep)`);

  assert.equal(f.betTelemetry, false);
  const twin = new FlightModel();
  twin.reset(new THREE.Vector3(0, 20000, 0), 90, 900, false);
  twin.gearDown = false; twin.setEngines(1, true);
  for (let i = 0; i < 60; i++) twin.step(1 / 240, cruiseGround, wind); // identical deterministic history as f's settle
  for (let i = 0; i < 30; i++) {
    f.step(1 / 240, cruiseGround, wind);
    twin.betTelemetry = true;
    twin.step(1 / 240, cruiseGround, wind);
    twin.betTelemetry = false;
  }
  assert.equal(twin.crashed, null);
  assert.equal(f.crashed, null);
  for (const k of ['V', 'M', 'CL', 'CD', 'alpha', 'nz']) {
    assert.ok(Math.abs(f.out[k] - twin.out[k]) <= 1e-9 * Math.max(1, Math.abs(twin.out[k])), 'skipTelemetry must not disturb ' + k + ': ' + f.out[k] + ' vs ' + twin.out[k]);
  }
  ok('BET evaluates with skipTelemetry set (forces unchanged)');

  const g = new FlightModel();
  g.reset(new THREE.Vector3(0, 1.2, 0), 90, 0, true);
  g.setEngines(0.1, true);
  for (let i = 0; i < 120; i++) g.step(1 / 240, () => 0, wind);
  assert.equal(g.crashed, null);
  assert.equal(g.onGround, true, 'grounded aircraft keeps its gear contact model');
  assert.ok(g.contacts.some((c) => c > 0), 'grounded aircraft carries strut load');
  ok('on-ground substeps keep the full gear contact model');
}

// ---- 2. bet-wasm.js: skipTelemetry gates the element copy; syncTelemetry restores it ----
{
  const m = createBetModel('sr71');
  const vb = new THREE.Vector3(900, 0, 0), w = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const atm = { rho: 0.3, a: 300, T: 220 };
  const ctrl = { de: 0.1, da: 0, dr: 0, gearPos: 0 };
  const base = { vb, w, quat, agl: 5000, cgDx: 0, atm, dt: 1 / 240, ctrl, props: null, updateState: true };

  const r1 = m.evaluate({ ...base });
  const fx1 = m.elements.map((el) => el.fx), lx1 = m.elements.map((el) => el.lx);
  assert.ok(fx1.some((v) => v !== 0), 'default evaluate copies element telemetry');

  m.reset();
  const r2 = m.evaluate({ ...base, skipTelemetry: true });
  assert.deepEqual({ fx: r2.fx, fy: r2.fy, fz: r2.fz, CL: r2.CL, CD: r2.CD }, { fx: r1.fx, fy: r1.fy, fz: r1.fz, CL: r1.CL, CD: r1.CD }, 'skipTelemetry must not change forces');
  assert.deepEqual(m.elements.map((el) => el.fx), fx1, 'skipTelemetry leaves element telemetry at its previous values');

  const handle = m._betWasm;
  if (handle && typeof handle.syncTelemetry === 'function') {
    handle.syncTelemetry();
    assert.deepEqual(m.elements.map((el) => el.fx), fx1, 'syncTelemetry restores element telemetry');
    assert.deepEqual(m.elements.map((el) => el.lx), lx1);
    ok(`skipTelemetry gates element telemetry; syncTelemetry restores on demand (${m.elements.length} elements)`);
  } else {
    ok('skipTelemetry gates element telemetry (JS fallback path; handle absent)');
  }
}

// ---- 3. panel.js: signature is only built inside the throttled window ----
{
  const panelSrc = read('../src/panel.js');
  const drawIdx = panelSrc.indexOf('  draw(t, e) {');
  assert.ok(drawIdx > 0, 'CockpitPanel.draw found');
  const body = panelSrc.slice(drawIdx, panelSrc.indexOf('this.stateKey = key;', drawIdx));
  assert.ok(/if \(now - this\.lastDrawAt < 50\) return false;/.test(body), 'draw throttle must run before signature construction');
  assert.ok(body.indexOf('lastDrawAt < 50') < body.indexOf('panelSignature(t)'), 'panelSignature is built after the draw throttle');
  assert.ok(/if \(now - this\.lastSlowAt >= 1000 \/ SLOW_HZ\) \{[\s\S]*?panelSignature/.test(body), 'panelSignature is built only inside the slow-layer window');
  ok('panel.js draw() builds the slow signature only inside the throttle window (source)');
}

// ---- 4. sr71audio.js: change-gated AudioParam scheduling ----
{
  const a = new SR71Audio();
  let mixSchedules = 0, gainSchedules = 0, rateSchedules = 0, t = 0;
  const mkParam = (counter) => ({ value: 0, setTargetAtTime() { counter(); } });
  const mkSlotNodes = () => {
    const gainNode = { gain: mkParam(() => gainSchedules++), connect() {}, disconnect() {} };
    const source = { buffer: null, loop: false, playbackRate: mkParam(() => rateSchedules++), connect() {}, disconnect() {}, start() {}, stop() {} };
    return { gainNode, source };
  };
  a.ctx = {
    createGain() { return mkSlotNodes().gainNode; },
    createBufferSource() { return mkSlotNodes().source; },
  };
  Object.defineProperty(a.ctx, 'currentTime', { get: () => t });
  a.mix = { gain: mkParam(() => mixSchedules++) };
  a.flightActive = true;
  a.manifest = { clips: [], nodes: [] };
  // one clip per engine view so update() creates real loop slots
  a.clipBanks = { inside: [], outside: [{ path: [], file: 'x', sound: 1, abOnly: false, media: 1 }] };
  a.load = async () => ({ duration: 10 });

  const engines = [{ dry: 0.8, ab: 0, thrust: 100000 }, { dry: 0.8, ab: 0, thrust: 100000 }];
  const s = () => ({ started: true, paused: false, crashed: false, cockpit: false, camDist: 40, engines, loading: false, gearMoving: false });
  a.update(s()); // first frame: everything schedules
  await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); // let slot.buffer resolve
  a.update(s()); // now the gain nodes exist and the voices schedule
  const first = mixSchedules + gainSchedules + rateSchedules;
  assert.ok(mixSchedules >= 1 && gainSchedules >= 2, `first updates schedule the mix and voices (mix=${mixSchedules} gain=${gainSchedules} rate=${rateSchedules})`);
  mixSchedules = 0; gainSchedules = 0; rateSchedules = 0;
  for (let i = 0; i < 100; i++) { t += 0.016; a.update(s()); }
  assert.equal(mixSchedules, 0, `steady-state mix schedules: ${mixSchedules} (was 1/frame)`);
  assert.equal(gainSchedules + rateSchedules, 0, `steady-state voice schedules: ${gainSchedules + rateSchedules}`);
  ok('sr71audio steady state schedules nothing', `(${first} calls on the first two frames, then 0 over 100)`);

  // a real change still schedules, and an unwanted voice fades exactly once
  t += 0.016;
  engines[0] = { ...engines[0], thrust: 0 }; // engine cut: its voice level falls to 0
  a.update(s());
  assert.ok(gainSchedules + rateSchedules > 0, 'a real engine change reaches the audio graph');
  t += 0.016; mixSchedules = 0; gainSchedules = 0; rateSchedules = 0;
  a.update(s());
  assert.equal(gainSchedules + rateSchedules + mixSchedules, 0, 'unchanged state does not reschedule');
  // voices that disappear (no engines left) fade exactly once, then hold
  engines.length = 0;
  t += 0.016; gainSchedules = 0;
  a.update(s());
  const fadeCalls = gainSchedules;
  t += 0.016; gainSchedules = 0;
  a.update(s());
  assert.equal(gainSchedules, 0, 'unwanted-voice fade schedules once, not every frame');
  ok('unwanted voices fade once and hold', `(${fadeCalls} fade call)`);
}

// ---- 5. audio-worklet-dsp.js: zero alloc in the sample loop + stereo not clobbered ----
{
  const wl = read('../public/audio-worklet-dsp.js');
  const body = wl.replace(/class DspProcessor[\s\S]*$/, '');
  assert.ok(!/new Array\(/.test(body), 'sample-loop scratch must not allocate a JS array');
  assert.ok(/const IM = new Float64Array\(N_PH\)/.test(body), 'phasor scratch is a hoisted module-level typed array');
  assert.ok(!/out\[1\]\.set\(outL\)/.test(wl), 'process() must not overwrite the stereo right channel with the left');
  const exportsObj = {};
  new Function('exports', `${body}; exports.dspRenderJS = dspRenderJS;`)(exportsObj);
  assert.equal(typeof exportsObj.dspRenderJS, 'function');
  const params = new Float32Array(96); params[0] = 2; params[1] = 0.7; params[3] = 0.6; params[5] = 0.8; params[9] = 1; params[18] = 0.5;
  params[32] = 1; params[33] = 0; params[34] = 1; params[35] = 0;
  const outL = new Float32Array(64), outR = new Float32Array(64);
  const st = new Float64Array(64); st[0] = 0x9e3779b9;
  for (let k = 0; k < 21; k++) st[8 + 2 * k] = 1;
  exportsObj.dspRenderJS(params, outL, outR, 64, st);
  let differs = 0;
  for (let i = 0; i < 64; i++) if (outL[i] !== outR[i]) differs++;
  assert.ok(differs > 0, 'stereo width survives (right channel is not a copy of the left)');
  ok('audio worklet: hoisted scratch, stereo right channel preserved');
}

// ---- 6. hud.js: DPR capped at 2 ----
{
  const hud = read('../src/hud.js');
  assert.match(hud, /Math\.min\(2,\s*devicePixelRatio/);
  assert.doesNotMatch(hud, /Math\.min\(3,\s*devicePixelRatio/);
  ok('hud.js caps devicePixelRatio at 2');
}

console.log(`wave2-cpu: ${count} checks passed`);
