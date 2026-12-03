// C11/WASM audio DSP kernel (native/c-audio/audio_dsp.c -> public/wasm/audio_dsp.wasm):
//   1. the kernel loads and reports version 1
//   2. bit-comparable parity with the JS reference (src/audio-dsp-wasm.js
//      synthAudioBlockJS) across engine types, powers, and chained blocks
//   3. block continuity + reset determinism
//   4. the AudioWorklet processor (public/audio-worklet-dsp.js) is CSP-safe and
//      carries a JS fallback renderer
// Offline, no network.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { initAudioDspWasmSync, isAudioDspWasmReady, audioDspWasmInfo, setAudioDspWasmEnabled,
  createAudioDspState, resetAudioDspWasm, buildDspParams, synthAudioBlockJS,
  synthAudioBlockWasm, synthAudioBlock, DSP_P_LEN, DSP_PH_BASE, DSP_N_PHASORS } = await import('../src/audio-dsp-wasm.js');

const ok = (name, info = '') => console.log(`PASS  ${name} ${info}`);

// a) kernel is loaded and active
assert.equal(initAudioDspWasmSync(), true, 'C11 audio DSP WASM should load synchronously in Node');
assert.equal(isAudioDspWasmReady(), true);
const info = audioDspWasmInfo();
assert.ok(info.version === 1, 'ad_version() == 1');
assert.ok(info.bytes > 0 && info.bytes < 65536, `kernel bytes ${info.bytes}`);
ok('audio dsp wasm loaded and active', `(${info.bytes} bytes on disk, ${(info.memoryBytes / 65536).toFixed(0)} wasm pages resident)`);

// b) parity across every engine type and power regime
const SR = 48000;
const SCENARIOS = [
  { name: 'piston idle, on ground', s: { piston: { rpm: 700, thr: 0.15 }, engines: [{ dry: 0.1, ab: 0 }], ias: 0, gs: 0, onGround: true } },
  { name: 'piston full climb', s: { piston: { rpm: 2700, thr: 1 }, engines: [{ dry: 1, ab: 0 }], ias: 120, gs: 62 } },
  { name: 'turboprop cruise', s: { turboprop: [{ rpm: 0.9, thr: 0.8 }], engines: [{ dry: 0.8, ab: 0 }], ias: 180, gs: 95 } },
  { name: 'turbofan with afterburner', s: { engines: [{ dry: 0.85, ab: 0.9 }], profile: 'trent900', ias: 400, gs: 210 } },
  { name: 'turbofan4 ground roll', s: { engines: [{ dry: 0.3, ab: 0 }, { dry: 0.3, ab: 0 }], profile: 'turbofan4', ias: 5, gs: 8, onGround: true } },
  { name: 'crashed / silent engines', s: { engines: [{ dry: 0, ab: 0 }], ias: 90, gs: 20, crashed: true } },
];
let bitExact = true;
for (const sc of SCENARIOS) {
  const params = buildDspParams(null, sc.s, SR);
  assert.equal(params.length, DSP_P_LEN);
  for (const v of params) assert.ok(Number.isFinite(v), `${sc.name}: non-finite param`);
  for (let k = 0; k < DSP_N_PHASORS; k++) {
    const c = params[DSP_PH_BASE + 2 * k], s = params[DSP_PH_BASE + 2 * k + 1];
    assert.ok(Math.abs(c) <= 1 + 1e-6 && Math.abs(s) <= 1 + 1e-6, `${sc.name}: phasor ${k} out of range`);
  }
  resetAudioDspWasm();
  const jsState = createAudioDspState();
  const w = synthAudioBlockWasm(params, 128), j = synthAudioBlockJS(params, 128, jsState);
  let maxDiff = 0, bad = 0;
  for (let i = 0; i < 128; i++) {
    const dl = Math.abs(w.outL[i] - j.outL[i]), dr = Math.abs(w.outR[i] - j.outR[i]);
    if (!(dl < 1e-5 && dr < 1e-5)) bad++;
    if (dl !== 0 || dr !== 0) bitExact = false;
    maxDiff = Math.max(maxDiff, dl, dr);
  }
  assert.equal(bad, 0, `${sc.name}: ${bad} samples outside 1e-5 (max ${maxDiff})`);
  const rms = Math.sqrt(w.outL.reduce((a, v) => a + v * v, 0) / 128);
  assert.ok(rms > 1e-4, `${sc.name}: output is silent (rms ${rms})`);
  ok(`parity ${sc.name}`, `(max diff ${maxDiff}; rms ${rms.toFixed(4)})`);
}

// c) block continuity: chained JS blocks equal chained WASM blocks sample-for-sample
{
  const s1 = { piston: { rpm: 2200, thr: 0.7 }, engines: [{ dry: 0.7, ab: 0 }], ias: 100, gs: 45 };
  const params = buildDspParams(null, s1, SR);
  resetAudioDspWasm();
  const st = createAudioDspState();
  let maxDiff = 0;
  for (let b = 0; b < 8; b++) {
    const w = synthAudioBlockWasm(params, 128), j = synthAudioBlockJS(params, 128, st);
    for (let i = 0; i < 128; i++) maxDiff = Math.max(maxDiff, Math.abs(w.outL[i] - j.outL[i]), Math.abs(w.outR[i] - j.outR[i]));
  }
  assert.ok(maxDiff < 1e-5, `chained blocks diverge (max ${maxDiff})`);
  ok('block continuity over 8 chained blocks', `(max diff ${maxDiff})`);
}

// d) reset determinism: WASM reset == fresh JS state
{
  const s = { engines: [{ dry: 0.5, ab: 0.2 }], ias: 150, gs: 60 };
  const params = buildDspParams(null, s, SR);
  resetAudioDspWasm();
  const w1 = synthAudioBlockWasm(params, 64);
  resetAudioDspWasm();
  const w2 = synthAudioBlockWasm(params, 64);
  assert.deepEqual([...w2.outL], [...w1.outL], 'WASM reset replays the identical block');
  const j = synthAudioBlockJS(params, 64, createAudioDspState());
  let maxDiff = 0;
  for (let i = 0; i < 64; i++) maxDiff = Math.max(maxDiff, Math.abs(w1.outL[i] - j.outL[i]));
  assert.ok(maxDiff < 1e-5, `reset state diverges from JS seed (max ${maxDiff})`);
  ok('reset determinism', `(max diff ${maxDiff})`);
}

// e) kill switch routes synthAudioBlock back to the JS reference
{
  setAudioDspWasmEnabled(false);
  const s = { engines: [{ dry: 0.6, ab: 0 }], ias: 80 };
  const params = buildDspParams(null, s, SR);
  const d = synthAudioBlock(params, 64, createAudioDspState());
  const j = synthAudioBlockJS(params, 64, createAudioDspState());
  assert.deepEqual([...d.outL], [...j.outL], 'disabled dispatch returns the JS reference');
  setAudioDspWasmEnabled(true);
  ok('kill switch falls back to JS');
}

// f) worklet processor source: CSP-safe, self-contained, registers the processor
const wl = readFileSync(new URL('../public/audio-worklet-dsp.js', import.meta.url), 'utf8');
assert.ok(!/eval|new Function|importScripts|require\(/.test(wl), 'worklet must be CSP-safe and self-contained');
assert.ok(wl.includes("registerProcessor('audio-dsp'"), 'worklet registers the audio-dsp processor');
assert.ok(/extends AudioWorkletProcessor/.test(wl), 'worklet defines an AudioWorkletProcessor');
assert.ok(wl.includes('dspRenderJS'), 'worklet carries a JS fallback renderer');
assert.ok(!/node:|from ['"]\.\.\//.test(wl), 'worklet must not import node builtins or source modules');
ok('audio-worklet-dsp.js CSP-safe with JS fallback renderer', `(${wl.length} bytes)`);

// g) JS fallback renderer inside the worklet matches the reference bit-for-bit
{
  // extract dspRenderJS by evaluating the worklet body in a sandbox without
  // AudioWorklet globals; it is plain code so this is safe and deterministic.
  const body = wl.replace(/class DspProcessor[\s\S]*$/, '');
  const exports = {};
  const fn = new Function('exports', `${body}; exports.newState = newState; exports.dspRenderJS = dspRenderJS;`);
  fn(exports);
  assert.ok(exports.dspRenderJS, 'worklet fallback renderer extracted');
  const s = { piston: { rpm: 2400, thr: 0.8 }, engines: [{ dry: 0.8, ab: 0 }], ias: 110, gs: 40 };
  const params = buildDspParams(null, s, SR);
  const wOutL = new Float32Array(256), wOutR = new Float32Array(256);
  exports.dspRenderJS(params, wOutL, wOutR, 256, exports.newState());
  const j = synthAudioBlockJS(params, 256, createAudioDspState());
  let maxDiff = 0;
  for (let i = 0; i < 256; i++) maxDiff = Math.max(maxDiff, Math.abs(wOutL[i] - j.outL[i]), Math.abs(wOutR[i] - j.outR[i]));
  assert.ok(maxDiff < 1e-5, `worklet fallback diverges from reference (max ${maxDiff})`);
  ok('worklet JS fallback == reference', `(max diff ${maxDiff})`);
}

console.log(`audio-dsp-wasm: all parity checks passed${bitExact ? ' (bit-exact)' : ''}`);
