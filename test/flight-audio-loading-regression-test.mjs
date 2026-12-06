if (!globalThis.Image) globalThis.Image = class { set src(_) {} };
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';
import { FlightModel } from '../src/flight.js';
import { C172Model, C172 } from '../src/c172.js';
import { DA40Model, DA40 } from '../src/da40.js';
import { F27Model, F27 } from '../src/f27.js';
import { SF50Model, SF50 } from '../src/sf50.js';
import { IL76Model, IL76 } from '../src/il76.js';
import { makeAutoTrim, autoTrimStep, takeoffTrimFor, AT, AT_C172, AT_F27 } from '../src/autotrim.js';
import { Audio } from '../src/audio.js';
import { PostFX } from '../src/post.js';
import { WorldShadows } from '../src/shadows.js';
import { LoadTracker, formatBytes, formatSpeed, readResponseBytes } from '../src/load-tracker.js';

const ZERO = new THREE.Vector3(), GND = () => 0, DEG = 180 / Math.PI;
function pitchDeg(f) {
  const fwd = new THREE.Vector3(1, 0, 0).applyQuaternion(f.quat);
  return Math.asin(Math.max(-1, Math.min(1, fwd.y))) * DEG;
}
function stepAT(f, at, cfg, pScale, stick, thr, dt = 1 / 60) {
  f.ctrl.de = stick; f.ctrl.da = 0; f.ctrl.dr = 0; f.throttle = thr;
  f.trim = autoTrimStep(at, {
    enabled: true, trim: f.trim, q: f.w.z,
    power: (f.out?.pitchPower || 1) * pScale,
    alpha: f.out?.alpha || 0, stick, V: f.out?.V || 0, onGround: f.onGround, dt,
  }, cfg);
  f.step(dt, GND, ZERO);
}

// 1. SR-71 nose-heavy & takeoff/cruise/approach trajectory
{
  const f = new FlightModel(), at = makeAutoTrim();
  f.reset(new THREE.Vector3(0, 2.3, 0), 0, 0, true, 0);
  f.trim = takeoffTrimFor('sr71', f);
  assert.ok(f.trim > 0.10 && f.trim < 0.18, `SR-71 runway takeoff trim expected ~0.135, got ${f.trim}`);
  let phase = 'roll', relT = -1, minP = 99, minVs = 999, reTouch = false;
  for (let i = 0; i < 60 * 60; i++) {
    const t = i / 60;
    let stick = 0;
    if (phase === 'roll' && f.out.V >= 103) phase = 'rot';
    if (phase === 'rot') {
      const p = pitchDeg(f), q = f.w.z * DEG;
      stick = Math.max(-0.4, Math.min(0.65, 0.08 * (10 - p) - 0.04 * q));
      if (!f.onGround && f.pos.y > 18 && Math.abs(p - 10) < 2) { phase = 'free'; relT = t; }
    }
    if (phase === 'free') {
      minP = Math.min(minP, pitchDeg(f));
      minVs = Math.min(minVs, f.vel.y);
      if (f.onGround && t - relT > 0.5) reTouch = true;
      if (t - relT >= 12) break;
    }
    stepAT(f, at, AT, 1, stick, 1);
  }
  assert.ok(!reTouch, 'SR-71 must not sink back onto runway after liftoff');
  assert.ok(minP > 6, `SR-71 post-liftoff pitch dropped too low: ${minP.toFixed(1)}°`);
  assert.ok(minVs > 2, `SR-71 post-liftoff vertical speed dropped too low: ${minVs.toFixed(1)} m/s`);

  const fc = new FlightModel(), atc = makeAutoTrim();
  fc.reset(new THREE.Vector3(0, 8000, 0), 0, 310, false, 0);
  const p0 = pitchDeg(fc);
  for (let i = 0; i < 600; i++) stepAT(fc, atc, AT, 1, 0, fc.throttle);
  assert.ok(Math.abs(pitchDeg(fc) - p0) < 0.8, `SR-71 cruise pitch drifted: ${p0.toFixed(1)} -> ${pitchDeg(fc).toFixed(1)}`);
  // Accelerating from subsonic toward supersonic with auto-trim keeps trajectory steady instead of pitching nose-down
  fc.throttle = 1;
  let minPAcc = 99;
  for (let i = 0; i < 600; i++) { stepAT(fc, atc, AT, 1, 0, 1); minPAcc = Math.min(minPAcc, pitchDeg(fc)); }
  assert.ok(minPAcc > -1.5, `SR-71 dropped nose during acceleration: min pitch ${minPAcc.toFixed(1)}°`);
}

// 2. All 6 aircraft cruise + approach (-3°) trajectory stability
const SF50_AT = { ...AT, minV: 30, rate: 0.45, maxStep: 0.14, limit: 1 };
const IL76_AT = { ...AT, minV: 55, rate: 0.4, maxStep: 0.12, limit: 1 };
for (const [id, mk, vCruise, altCruise, vApp, atCfg, pScale] of [
  ['sr71', () => new FlightModel(), 310, 8000, 98, AT, 1],
  ['c172', () => new C172Model(), 55, 1500, 33, AT_C172, 0.6],
  ['da40', () => new DA40Model(), 62, 1500, 36, AT_C172, 0.6],
  ['f27',  () => new F27Model(), 105, 3000, 54, AT_F27, 0.6],
  ['sf50', () => new SF50Model(), 130, 5000, 46, SF50_AT, 0.48],
  ['il76', () => new IL76Model(), 195, 6000, 75, IL76_AT, 0.55],
]) {
  const fc = mk(), atc = makeAutoTrim();
  fc.reset(new THREE.Vector3(0, altCruise, 0), 0, vCruise, false, 0);
  const p0 = pitchDeg(fc);
  for (let i = 0; i < 600; i++) stepAT(fc, atc, atCfg, pScale, 0, fc.throttle);
  assert.ok(Math.abs(pitchDeg(fc) - p0) < 1.0, `${id} cruise pitch drifted ${p0.toFixed(1)} -> ${pitchDeg(fc).toFixed(1)}`);
  assert.ok(Math.abs(fc.vel.y) < 0.8, `${id} cruise vertical speed drifted: ${fc.vel.y.toFixed(2)} m/s`);

  const fa = mk(), ata = makeAutoTrim();
  fa.reset(new THREE.Vector3(0, 600, 0), 0, vApp, false, -3);
  assert.ok(Math.abs(fa.trim) < 0.95, `${id} approach trim saturated at ${fa.trim.toFixed(3)}`);
  const pa0 = pitchDeg(fa);
  for (let i = 0; i < 600; i++) stepAT(fa, ata, atCfg, pScale, 0, fa.throttle);
  assert.ok(Math.abs(pitchDeg(fa) - pa0) < 2.0, `${id} approach pitch drifted ${pa0.toFixed(1)} -> ${pitchDeg(fa).toFixed(1)}`);
}

// 3. F-27 audio: no synthesized AudioWorklet DSP for turboprop & attenuated/filtered inverter
{
  const a = new Audio();
  a.configure({ engines: 2, turboprop: true });
  let booted = false;
  a._bootDspWorklet = () => { booted = true; };
  const fakeParam = () => ({ value: 0, setValueAtTime() {}, setTargetAtTime() {}, cancelScheduledValues() {} });
  const fakeNode = () => ({ gain: fakeParam(), frequency: fakeParam(), Q: fakeParam(), pan: fakeParam(), playbackRate: fakeParam(), detune: fakeParam(), connect() {}, disconnect() {}, start() {}, stop() {} });
  const fakeCtx = {
    sampleRate: 44100, currentTime: 0, state: 'running', destination: {},
    createGain: fakeNode, createBiquadFilter: fakeNode, createStereoPanner: fakeNode,
    createOscillator: fakeNode, createBufferSource: fakeNode,
    createDynamicsCompressor: () => ({ threshold: fakeParam(), knee: fakeParam(), ratio: fakeParam(), attack: fakeParam(), release: fakeParam(), connect() {} }),
    createBuffer: (ch, len) => ({ numberOfChannels: ch, length: len, getChannelData: () => new Float32Array(len) }),
  };
  a.init(fakeCtx);
  assert.equal(booted, false, 'F-27 turboprop must not boot synthesized AudioWorklet DSP');
  const f27AudioSrc = fs.readFileSync('src/f27audio.js', 'utf8');
  assert.ok(f27AudioSrc.includes("key === 'inverter'") && f27AudioSrc.includes('650'), 'F-27 inverter lowpass filter present');
}

// 4. Graphics mode-switch zero-stall caching & tab-return worker deadline shift
{
  const fakeRenderer = { capabilities: { isWebGL2: true, maxSamples: 4 }, getPixelRatio: () => 1, getRenderTarget: () => null, setRenderTarget() {}, clear() {} };
  const post = new PostFX(fakeRenderer, false);
  post.configure({ enabled: true, msaa: 0, ao: 0.75, aoSamples: 8, bloom: 0.2, smaa: true });
  const ao8 = post.aoMat;
  post.configure({ enabled: true, msaa: 0, ao: 1.0, aoSamples: 12, bloom: 0.22, smaa: true });
  const ao12 = post.aoMat;
  post.configure({ enabled: true, msaa: 0, ao: 0.75, aoSamples: 8, bloom: 0.2, smaa: true });
  assert.strictEqual(post.aoMat, ao8, 'PostFX reuses cached aoMat(8) without shader recompilation');
  post.configure({ enabled: true, msaa: 0, ao: 1.0, aoSamples: 12, bloom: 0.22, smaa: true });
  assert.strictEqual(post.aoMat, ao12, 'PostFX reuses cached aoMat(12) without shader recompilation');

  post.setBandwidthMode(true);
  const compLo = post.compRT;
  post.setBandwidthMode(false);
  const compHi = post.compRT;
  post.setBandwidthMode(true);
  assert.strictEqual(post.compRT, compLo, 'PostFX reuses cached low-bandwidth compRT');
  post.setBandwidthMode(false);
  assert.strictEqual(post.compRT, compHi, 'PostFX reuses cached high-bandwidth compRT');

  const sh = new WorldShadows(new THREE.Scene(), fakeRenderer, false);
  sh.configure(2, 1024, [100, 1200]);
  const rts1024 = sh.rts;
  sh.configure(3, 2048, [120, 900, 4500]);
  sh.configure(2, 1024, [100, 1200]);
  assert.strictEqual(sh.rts, rts1024, 'WorldShadows pools shadow RTs by size across mode switches');

  const mainSrc = fs.readFileSync('src/main.js', 'utf8');
  assert.ok(mainSrc.includes('if (!state.started) terrain.setSeg('), 'live mode switches do not destroy all terrain tiles');
  assert.ok(mainSrc.includes('if (!state.started && renderer.shadowMap.type !== wantShadowType)'), 'live mode switches do not invalidate all shadow shaders');
  assert.ok(mainSrc.includes('buildings.shiftDeadlines?.(hiddenMs)') && mainSrc.includes('trees.shiftDeadlines?.(hiddenMs)'), 'tab return shifts worker deadlines');
}

// 5. Loading screen tracker & streaming bytes
{
  const tr = new LoadTracker();
  tr.reset(1000);
  tr.update('part1', { label: 'SR-71 airframe', loaded: 512 * 1024, total: 1024 * 1024, done: false }, 1200);
  tr.update('part1', { label: 'SR-71 airframe', loaded: 1024 * 1024, total: 1024 * 1024, done: true }, 1500);
  tr.update('part2', { label: 'SR-71 cockpit', loaded: 256 * 1024, total: 2048 * 1024, done: false }, 1700);
  const snap = tr.snapshot(1700);
  assert.equal(snap.loaded, 1280 * 1024);
  assert.equal(snap.doneCount, 1);
  assert.equal(snap.activeCount, 1);
  assert.equal(snap.activeItem.label, 'SR-71 cockpit');
  assert.equal(formatBytes(1536 * 1024), '1.5 MB');
  assert.ok(formatSpeed(2 * 1024 * 1024).includes('MB/s'));

  const chunks = [new Uint8Array([1, 2, 3]), new Uint8Array([4, 5])];
  let idx = 0;
  const events = [];
  const fakeRes = {
    headers: { get: (k) => (k.toLowerCase() === 'content-length' ? '5' : null) },
    body: { getReader: () => ({ read: async () => (idx < chunks.length ? { done: false, value: chunks[idx++] } : { done: true }) }) },
  };
  const out = await readResponseBytes(fakeRes, (loaded, total, done) => events.push({ loaded, total, done }));
  assert.deepEqual([...out], [1, 2, 3, 4, 5]);
  assert.equal(events[events.length - 1].done, true);
  assert.equal(events[events.length - 1].loaded, 5);

  const html = fs.readFileSync('index.html', 'utf8');
  for (const id of ['ls-aircraft', 'ls-mode', 'ls-elapsed', 'ls-transfer', 'ls-current', 'ls-transfer-bytes', 'ls-dl-total', 'ls-dl-speed', 'ls-feed']) {
    assert.ok(html.includes(`id="${id}"`), `index.html missing loading UI element #${id}`);
  }
}

console.log('PASS flight-audio-loading-regression-test: SR-71 nose-heavy, 6-aircraft trajectories, F-27 audio, zero-stall mode/tab switches, and real-download loading UI');
