// Earthwing AudioWorklet DSP voice: renders the engine / afterburner / wind /
// ground-roll ambience on the realtime audio thread.
//
// Loaded with `audioCtx.audioWorklet.addModule('<base>audio-worklet-dsp.js')`.
// The main thread posts `{ type: 'wasm', buffer }` (public/wasm/audio_dsp.wasm
// bytes) and the processor runs the C11 kernel; without WASM it runs the JS
// fallback below. Parameters arrive as `{ type: 'params', params: Float32Array }`
// (see src/audio-dsp-wasm.js buildDspParams — rotation constants precomputed at
// the host sample rate, so no trig runs on the audio thread).
//
// Strict CSP compatible: pure static code, no dynamic constructs.
//
// NOTE: dspRenderJS below is kept in sync with synthAudioBlockJS in
// src/audio-dsp-wasm.js (same operation order; the parity test pins them).

const N_PH = 21;       // fire(6) shaft(4) blade(3) n2(4) fan(3) bump(1)
const ST_PH = 8;       // phasor re/im pairs start at state[8]
const SEED = 0x9e3779b9;
const AMPS_FIRE = [1.0, 0.37892914162759955, 0.21479800499241811, 0.14358729437462939, 0.10506111217615070, 0.08139322365509784];
const AMPS_SHAFT = [1.0, 0.43527528164806206, 0.26758052058674359, 0.18946457081379978];
const AMPS_INV = [1.0, 0.5, 0.33333333333333331];
const IM = new Float64Array(N_PH); // phasor imaginary scratch, hoisted out of the sample loop (zero alloc)

function newState() {
  const st = new Float64Array(64);
  st[0] = SEED;
  for (let k = 0; k < N_PH; k++) st[ST_PH + 2 * k] = 1; // re = 1, im = 0
  return st;
}

// JS fallback renderer — mirrors native/c-audio/audio_dsp.c ad_render 1:1.
function dspRenderJS(params, outL, outR, frames, st) {
  const type = params[0] | 0;
  const power = params[1], n1 = params[2], n2 = params[3], ab = params[4];
  const windF = params[12], windQ = params[13], gndF = params[14], gndQ = params[15],
    abF = params[16], abQ = params[17];
  const width = params[18], vol = params[5];
  for (let i = 0; i < frames; i++) {
    let x = st[0] >>> 0;
    x = (x ^ ((x << 13) >>> 0)) >>> 0;
    x = (x ^ (x >>> 17)) >>> 0;
    x = (x ^ ((x << 5) >>> 0)) >>> 0;
    st[0] = x;
    const white = (x | 0) * (1 / 2147483648);

    const im = IM;
    for (let k = 0; k < N_PH; k++) {
      const re = st[ST_PH + 2 * k], im0 = st[ST_PH + 2 * k + 1];
      const c = params[32 + 2 * k], s = params[32 + 2 * k + 1];
      const re2 = re * c - im0 * s;
      const im2 = re * s + im0 * c;
      st[ST_PH + 2 * k] = re2;
      st[ST_PH + 2 * k + 1] = im2;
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

    let abL = st[6], abB = st[5];
    abL = abL + abF * abB;
    abB = abB + abF * (white - abL - abQ * abB);
    st[6] = abL; st[5] = abB;
    let cr = st[7];
    if (white > 0.8) cr += (1 - cr) * 0.8;
    cr *= params[11];
    st[7] = cr;
    const abN = (abB * 1.4 + abL * 0.5 + cr * white * 0.5) * params[8] * ab;

    let wL = st[2], wB = st[1];
    wL = wL + windF * wB;
    wB = wB + windF * (white - wL - windQ * wB);
    st[2] = wL; st[1] = wB;
    const windN = (wB * 1.15 + wL * 0.35) * params[6];

    let gL = st[4], gB = st[3];
    gL = gL + gndF * gB;
    gB = gB + gndF * (white - gL - gndQ * gB);
    st[4] = gL; st[3] = gB;
    const bumpMod = 1 - params[19] + params[19] * im[N_PH - 1];
    const gndN = gL * params[7] * bumpMod;

    let m = eng * params[9] + abN + windN + gndN;
    m *= vol;
    outL[i] = m * (1 - 0.06 * width);
    outR[i] = m * (1 + 0.06 * width);
  }
}

class DspProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.st = newState();
    this.params = new Float32Array(96);
    this.nextParams = null;
    this.wasm = null;
    this.renderWasm = null;
    this.active = false;
    this.paused = false;
    this.port.onmessage = (e) => {
      const d = e.data || {};
      if (d.type === 'pause') {
        this.paused = !!d.paused;
        return;
      }
      if (d.type === 'params' && d.params && d.params.length >= 96) {
        this.nextParams = d.params instanceof Float32Array ? d.params : new Float32Array(d.params);
      } else if (d.type === 'wasm' && d.buffer) {
        WebAssembly.instantiate(d.buffer, {})
          .then(({ instance }) => {
            const ex = instance.exports;
            if (ex && ex.memory && ex.ad_render && ex.ad_reset) {
              ex.ad_reset();
              this.wasm = ex;
              this.active = true;
            }
          })
          .catch(() => {});
      }
    };
  }

  process(inputs, outputs) {
    const out = outputs[0];
    if (!out || !out.length) return true;
    const outL = out[0], outR = out.length > 1 ? out[1] : out[0];
    const frames = outL.length;
    if (this.paused) {
      outL.fill(0);
      if (outR !== outL) outR.fill(0);
      return true;
    }
    if (this.nextParams) { this.params = this.nextParams; this.nextParams = null; }
    // silent until the first real param block arrives (all-zero = silence anyway)
    if (!this.active && !this.started && this.params[5] !== 0) this.started = true;
    if (this.wasm) {
      const ex = this.wasm;
      if (ex.ad_scratch_reset) ex.ad_scratch_reset();
      const pOff = ex.ad_alloc(this.params.length * 4);
      const lOff = ex.ad_alloc(frames * 4);
      const rOff = ex.ad_alloc(frames * 4);
      if (pOff && lOff && rOff) {
        new Float32Array(ex.memory.buffer, pOff, this.params.length).set(this.params);
        if (ex.ad_render(pOff, lOff, rOff, frames)) {
          outL.set(new Float32Array(ex.memory.buffer, lOff, frames));
          outR.set(new Float32Array(ex.memory.buffer, rOff, frames));
          return true;
        }
      }
      // alloc/render failure: fall through to the JS renderer for this block
    }
    dspRenderJS(this.params, outL, outR, frames, this.st); // dspRenderJS already wrote stereo into out[1]; do not clobber it with the left channel
    return true;
  }
}

registerProcessor('audio-dsp', DspProcessor);
