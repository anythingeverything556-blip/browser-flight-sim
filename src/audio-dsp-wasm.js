// Universal loader + JS/WASM DSP bridge for the C11 audio kernel
// (native/c-audio/audio_dsp.c -> public/wasm/audio_dsp.wasm).
//
// The kernel renders the engine / afterburner / wind / ground-roll ambience
// block on the AudioWorklet realtime thread (public/audio-worklet-dsp.js).
// synthAudioBlockJS below is the authoritative JS reference: identical
// operation order, f64 intermediates, f32 param reads — so WASM and JS output
// stay bit-comparable (< 1e-5 asserted in test/audio-dsp-wasm-test.mjs).
//
// Oscillator rotation constants and SVF coefficients are precomputed here (f32)
// and shipped in the param block, so neither side needs libm trig in the inner
// loop and the C kernel links with -nostdlib.

const WASM_PATH = 'wasm/audio_dsp.wasm';
const SEED = 0x9e3779b9;
export const DSP_N_PHASORS = 21; // fire(6) shaft(4) blade(3) n2(4) fan(3) bump(1)
export const DSP_P_LEN = 96;
export const DSP_PH_BASE = 32;
export const DSP_STATE_LEN = 64;
export const DSP_ST_PH = 8;

// fixed harmonic amplitudes (k^-1.4 / k^-1.2 / 1/k), identical to the C kernel
export const AMPS_FIRE = [1.0, 0.37892914162759955, 0.21479800499241811, 0.14358729437462939, 0.10506111217615070, 0.08139322365509784];
export const AMPS_SHAFT = [1.0, 0.43527528164806206, 0.26758052058674359, 0.18946457081379978];
export const AMPS_INV = [1.0, 0.5, 0.33333333333333331];

let instance = null;
let ready = false;
let enabled = true;
let info = null;
let bootPromise = null;

function activate(inst, bytes) {
  instance = inst;
  const e = inst && inst.exports;
  ready = !!(e && e.memory && e.ad_render && e.ad_state && e.ad_reset);
  info = {
    engine: 'c11-wasm',
    version: ready ? e.ad_version() : 0,
    bytes: bytes ?? null,
    memoryBytes: ready ? e.memory.buffer.byteLength : 0,
    exports: e ? Object.keys(e).length : 0,
  };
  return ready;
}

function loadNode() {
  const fs = globalThis.process?.getBuiltinModule?.('node:fs');
  if (!fs) return false;
  // Built at runtime so Vite cannot rewrite this public/ asset reference.
  const spec = ['..', 'public', 'wasm', 'audio_dsp.wasm'].join('/');
  const bytes = fs.readFileSync(new URL(spec, import.meta.url));
  return activate(new WebAssembly.Instance(new WebAssembly.Module(bytes), {}), bytes.length);
}

async function loadBrowser(baseUrl) {
  const env = import.meta.env;
  const base = baseUrl || env?.BASE_URL || '/';
  const url = `${String(base).replace(/\/?$/, '/')}${WASM_PATH}`;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { instance: inst } = await WebAssembly.instantiateStreaming(res.clone(), {});
    return activate(inst);
  } catch {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { instance: inst } = await WebAssembly.instantiate(await res.arrayBuffer(), {});
    return activate(inst);
  }
}

export function isAudioDspWasmReady() {
  return ready && enabled;
}

export function audioDspWasmInfo() {
  return { ready, enabled, ...(info || {}) };
}

// Soft kill switch: false routes every caller to the JS implementation.
export function setAudioDspWasmEnabled(v) {
  enabled = !!v;
}

export function loadAudioDspWasm(baseUrl) {
  if (bootPromise) return bootPromise;
  bootPromise = (async () => {
    try {
      if (typeof WorkerGlobalScope === 'undefined' && typeof window === 'undefined' && globalThis.process?.versions?.node) {
        loadNode();
      } else {
        await loadBrowser(baseUrl);
      }
    } catch (e) {
      ready = false;
      info = { engine: 'c11-wasm', error: String((e && e.message) || e) };
    }
    return ready;
  })();
  return bootPromise;
}

// Synchronous Node-only load (parity tests); a no-op in the browser.
export function initAudioDspWasmSync() {
  if (ready) return true;
  if (typeof WorkerGlobalScope !== 'undefined' || typeof window !== 'undefined' || !globalThis.process?.versions?.node) return false;
  try {
    return loadNode();
  } catch {
    return false;
  }
}

// Fetch the raw bytes so the main thread can transfer them to the worklet.
export async function fetchAudioDspWasmBytes(baseUrl) {
  const base = baseUrl || import.meta.env?.BASE_URL || '/';
  const url = `${String(base).replace(/\/?$/, '/')}${WASM_PATH}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.arrayBuffer();
}

// Fresh DSP state (f64), mirroring the kernel's static state layout.
export function createAudioDspState() {
  const st = new Float64Array(DSP_STATE_LEN);
  st[0] = SEED;
  for (let k = 0; k < DSP_N_PHASORS; k++) st[DSP_ST_PH + 2 * k] = 1; // re = 1, im = 0
  return st;
}

// JS host parameter block: frequencies and filter coefficients come from the
// aircraft state; per-sample rotation constants are derived from the sample rate.
export function buildDspParams(cfg, s, sampleRate) {
  const p = new Float32Array(DSP_P_LEN);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const engines = Array.isArray(s?.engines) && s.engines.length ? s.engines : [{ dry: 0, ab: 0 }];
  const avg = (f) => engines.reduce((a, e) => a + (f(e) || 0), 0) / engines.length;
  const crashed = !!s?.crashed;
  const power = crashed ? 0 : clamp(avg((e) => e.dry), 0, 1);
  const n1 = crashed ? 0 : clamp(avg((e) => e.rpm ?? e.dry), 0, 1);
  const ab = crashed ? 0 : clamp(avg((e) => e.ab), 0, 1);
  const type = s?.piston ? 0 : s?.turboprop ? 1 : 2;
  const blades = type === 1 ? 4 : s?.profile === 'trent900' ? 24 : s?.profile === 'turbofan4' ? 33 : s?.fan ? 14 : 2;

  const ias = clamp((s?.ias || 0) / 1.94384, 0, 680);   // knots -> m/s
  const gs = clamp(s?.gs || 0, 0, 200);                  // m/s
  const onGround = !!s?.onGround;

  p[0] = type; p[1] = power; p[2] = n1; p[3] = 0.55 + 0.45 * n1; p[4] = ab;
  p[5] = 0.35;
  p[6] = 0.1 * clamp((ias / 70) ** 2, 0, 1.4);
  p[7] = onGround && gs > 0.5 && !crashed ? 0.16 * clamp(gs / 15, 0, 1.2) : 0;
  p[8] = 0.2 * ab;
  p[9] = 0.28;
  p[10] = 0.18;          // roughness depth
  p[11] = 0.9992;        // crackle decay per sample
  p[18] = s?.cockpit ? 0 : 0.5; // stereo width
  p[19] = 0.45;          // ground bump depth

  const F = (hz) => clamp(hz, 1, sampleRate * 0.45);
  const svfCo = (hz, q) => [2 * Math.sin(Math.PI * F(hz) / sampleRate), 1 / q];
  let co = svfCo(300 + 1300 * clamp(ias / 120, 0, 1), 0.85);
  p[12] = co[0]; p[13] = co[1];
  co = svfCo(120 + 80 * clamp(gs / 30, 0, 1), 0.85);
  p[14] = co[0]; p[15] = co[1];
  co = svfCo(90, 0.85);
  p[16] = co[0]; p[17] = co[1];

  // base frequencies per engine type (Hz); each phasor is one harmonic
  let fFire = 0, fShaft = 0, fBlade = 0, fN2 = 0, fFan = 0, fBump = gs / 2;
  if (type === 0) {
    fFire = 23 + 67 * power;         // 4-cylinder firing frequency
    fBlade = fFire;                  // 2-blade prop blade pass
  } else if (type === 1) {
    fShaft = 45 + 110 * n1;
    fBlade = blades * fShaft;
  } else {
    fN2 = 60 + 160 * p[3];
    fFan = 28 + 60 * n1;
    fBlade = blades * fFan;
  }
  const rot = (hz) => {
    const w = 2 * Math.PI * F(hz) / sampleRate;
    p[k++] = Math.cos(w); p[k++] = Math.sin(w);
  };
  let k = DSP_PH_BASE;
  for (let h = 0; h < 6; h++) rot(fFire * (h + 1));
  for (let h = 0; h < 4; h++) rot(fShaft * (h + 1));
  for (let h = 0; h < 3; h++) rot(fBlade * (h + 1));
  for (let h = 0; h < 4; h++) rot(fN2 * (h + 1));
  for (let h = 0; h < 3; h++) rot(fFan * (h + 1));
  rot(fBump); // phasor 20: wheel bump
  return p;
}

// ---- JS reference renderer (authoritative; mirrors audio_dsp.c 1:1) ----
export function synthAudioBlockJS(params, frames, state) {
  const st = state || createAudioDspState();
  const outL = new Float32Array(frames), outR = new Float32Array(frames);
  const type = params[0] | 0;
  const power = params[1], n1 = params[2], n2 = params[3], ab = params[4];
  const windF = params[12], windQ = params[13], gndF = params[14], gndQ = params[15],
    abF = params[16], abQ = params[17];
  const width = params[18], vol = params[5];

  for (let i = 0; i < frames; i++) {
    // xorshift32 white noise
    let x = st[0] >>> 0;
    x = (x ^ ((x << 13) >>> 0)) >>> 0;
    x = (x ^ (x >>> 17)) >>> 0;
    x = (x ^ ((x << 5) >>> 0)) >>> 0;
    st[0] = x;
    const white = (x | 0) * (1 / 2147483648);

    // rotate the 21 phasors; collect sin components per group
    const im = new Array(DSP_N_PHASORS);
    for (let k = 0; k < DSP_N_PHASORS; k++) {
      const re = st[DSP_ST_PH + 2 * k], im0 = st[DSP_ST_PH + 2 * k + 1];
      const c = params[DSP_PH_BASE + 2 * k], s = params[DSP_PH_BASE + 2 * k + 1];
      const re2 = re * c - im0 * s;
      const im2 = re * s + im0 * c;
      st[DSP_ST_PH + 2 * k] = re2;
      st[DSP_ST_PH + 2 * k + 1] = im2;
      im[k] = im2;
    }
    let fireSum = 0;
    for (let k = 0; k < 6; k++) fireSum += AMPS_FIRE[k] * im[k];
    let shaftSum = 0;
    for (let k = 0; k < 4; k++) shaftSum += AMPS_SHAFT[k] * im[6 + k];
    let bladeSum = 0;
    for (let k = 0; k < 3; k++) bladeSum += AMPS_INV[k] * im[10 + k];
    let n2Sum = 0;
    for (let k = 0; k < 4; k++) n2Sum += AMPS_SHAFT[k] * im[13 + k];
    let fanSum = 0;
    for (let k = 0; k < 3; k++) fanSum += AMPS_INV[k] * im[17 + k];

    let eng;
    if (type === 0) eng = fireSum * (0.55 + 0.45 * power) * (1 + params[10] * white);
    else if (type === 1) eng = shaftSum * (0.3 + 0.7 * n1) * 0.6 + bladeSum * (0.35 + 0.65 * power) * 0.55;
    else eng = n2Sum * (0.35 + 0.65 * n2) * 0.5 + fanSum * (0.3 + 0.7 * n1) * 0.45 + white * 0.12 * power;

    // afterburner growl + crackle
    let abL = st[6], abB = st[5];
    abL = abL + abF * abB;
    abB = abB + abF * (white - abL - abQ * abB);
    st[6] = abL; st[5] = abB;
    let cr = st[7];
    if (white > 0.8) cr += (1 - cr) * 0.8;
    cr *= params[11];
    st[7] = cr;
    const abN = (abB * 1.4 + abL * 0.5 + cr * white * 0.5) * params[8] * ab;

    // wind / slipstream
    let wL = st[2], wB = st[1];
    wL = wL + windF * wB;
    wB = wB + windF * (white - wL - windQ * wB);
    st[2] = wL; st[1] = wB;
    const windN = (wB * 1.15 + wL * 0.35) * params[6];

    // ground roll rumble with wheel bump modulation (phasor 20 im)
    let gL = st[4], gB = st[3];
    gL = gL + gndF * gB;
    gB = gB + gndF * (white - gL - gndQ * gB);
    st[4] = gL; st[3] = gB;
    const bumpMod = 1 - params[19] + params[19] * im[DSP_N_PHASORS - 1];
    const gndN = gL * params[7] * bumpMod;

    let m = eng * params[9] + abN + windN + gndN;
    m *= vol;
    outL[i] = m * (1 - 0.06 * width);
    outR[i] = m * (1 + 0.06 * width);
  }
  return { outL, outR };
}

// ---- WASM path ----
export function resetAudioDspWasm() {
  if (ready) instance.exports.ad_reset();
}

export function synthAudioBlockWasm(params, frames) {
  if (!ready) return null;
  try {
    const e = instance.exports;
    e.ad_scratch_reset();
    const pOff = e.ad_alloc(params.length * 4);
    const lOff = e.ad_alloc(frames * 4);
    const rOff = e.ad_alloc(frames * 4);
    if (!pOff || !lOff || !rOff) return null;
    new Float32Array(e.memory.buffer, pOff, params.length).set(params);
    if (!e.ad_render(pOff, lOff, rOff, frames)) return null;
    // fresh views after ad_alloc (it can grow memory)
    return {
      outL: new Float32Array(e.memory.buffer, lOff, frames).slice(),
      outR: new Float32Array(e.memory.buffer, rOff, frames).slice(),
    };
  } catch {
    return null;
  }
}

// Dispatch: WASM when ready+enabled, JS reference otherwise.
export function synthAudioBlock(params, frames, state) {
  if (isAudioDspWasmReady()) {
    const w = synthAudioBlockWasm(params, frames);
    if (w) return w;
  }
  return synthAudioBlockJS(params, frames, state);
}
