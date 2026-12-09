// Universal loader + flat-buffer bridge for the Rust BET WASM kernel
// (native/rust-bet -> public/wasm/bet_core.wasm).
//
// Node: loads the .wasm synchronously via process.getBuiltinModule('node:fs')
// (never a static `import fs from 'node:fs'`, which would break `vite build`),
// so every existing synchronous Node test exercises the real Rust kernel.
// Browser: initBetWasm() fetches + instantiateStreaming (with an arrayBuffer
// fallback) and installs the instance. Until a WASM instance is active —
// or whenever anything fails — the pure-JS evaluator in bet-engine.js runs
// instead, so nothing here can ever throw into the flight model.

const WASM_FILE = 'bet_core.wasm';

let _exports = null;
let _memory = null;
let _wasmBytes = 0;
let _enabled = true; // global switch; the parity test flips this off to run the JS reference

function installInstance(instance, wasmBytes) {
  _exports = instance.exports;
  _memory = _exports.memory;
  _wasmBytes = wasmBytes;
}

// ----- Node synchronous bootstrap (Vite-safe: dynamic module lookup) -----
if (typeof globalThis.process?.getBuiltinModule === 'function' && globalThis.process.versions?.node) {
  try {
    const fs = globalThis.process.getBuiltinModule('node:fs');
    const wasmUrl = new URL('../public/wasm/' + WASM_FILE, import.meta.url);
    const bytes = fs.readFileSync(wasmUrl);
    installInstance(new WebAssembly.Instance(new WebAssembly.Module(bytes), {}), bytes.byteLength);
  } catch {
    // Missing file / non-Node context: stay unready until initBetWasm() resolves.
  }
}

/**
 * Browser entry point: fetch and instantiate the Rust kernel, then make it
 * active for every BET model. Safe to call more than once.
 * @param {string} [baseUrl] base the app is served from (defaults to Vite BASE_URL or '/')
 */
export async function initBetWasm(baseUrl) {
  if (_exports) return betWasmInfo();
  let base = baseUrl;
  if (base == null) {
    try {
      base = import.meta.env?.BASE_URL || '/';
    } catch {
      base = '/';
    }
  }
  const url = String(base).replace(/\/?$/, '/') + 'wasm/' + WASM_FILE;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`bet_core.wasm fetch failed: ${res.status}`);
  try {
    const { instance } = await WebAssembly.instantiateStreaming(res.clone(), {});
    installInstance(instance, 0);
    // Streaming does not expose the byte length; refill from the clone for telemetry.
    try {
      _wasmBytes = (await res.arrayBuffer()).byteLength;
    } catch { /* keep 0 */ }
  } catch {
    const bytes = await res.arrayBuffer();
    installInstance((await WebAssembly.instantiate(bytes, {})).instance, bytes.byteLength);
  }
  return betWasmInfo();
}

export function isBetWasmReady() {
  return !!(_exports && _enabled);
}

export function betWasmInfo() {
  return { engine: 'rust-wasm', ready: !!_exports, wasmBytes: _wasmBytes, enabled: _enabled };
}

/** Global kill switch: false forces every model onto the pure-JS path. */
export function setBetWasmEnabled(on) {
  _enabled = !!on;
}

/** Internal: true only when the WASM instance is loaded and enabled. */
export function betWasmActive() {
  return _enabled && !!_exports;
}

// ---------------------------------------------------------------------------
// Flat-memory model layout — MUST stay in sync with native/rust-bet/src/lib.rs.
// All offsets are f64-slot units relative to the model base pointer.
// ---------------------------------------------------------------------------
const H_NELEM = 0, H_NSURF = 1, H_NPROP = 2;
const H_OFF_STATE = 4, H_OFF_STATIONS = 5, H_OFF_OUTPUT = 6, H_OFF_ELEMTEL = 7, H_OFF_INPUT = 8;
const H_REFS = 9;      // refS refB refC wingArea wingMeanX wingMeanY wingAR dxTail
const H_FUS = 17;      // length frontArea sideArea planArea wetArea cd0 cdWaveK cdWaveM0 cdCross munkPitch munkYaw gearCd gearY gearX
const H_PROP_OFF = 31, H_ELEM_OFF = 32, H_CTRL_OFF = 33, H_SURF_OFF = 34, H_PROPS = 35;
const PROP_HDR = 17;
const ELEM_STRIDE = 28, CTRL_STRIDE = 12, SURF_STRIDE = 7;
const ST_STRIDE = 15, TEL_STRIDE = 15, OUT_STRIDE = 15, IN_STRIDE = 33, IN_PROP_STRIDE = 6;

const FOIL_ORDER = [
  'NACA_2412', 'FX_63_137', 'NACA_64_421', 'NACA_64_415', 'NASA_NLF_0414',
  'TSAGI_P151', '_RESERVED_FOIL_6', 'BICONVEX_SR71', 'NACA_0012', 'NACA_0009',
  'BICONVEX_FIN', 'CLARK_Y_PROP', 'NACA_16_PROP', 'HORNET_WING', 'HORNET_SYM',
];
const FOIL_ID = new Map(FOIL_ORDER.map((id, i) => [id, i]));
const ROLE_CODE = { wing: 0, htail: 1, vtail: 2, vfin: 3 };
const CTRL_CODE = {
  aileron: 0, flap: 1, slat: 2, spoiler: 3, rollSpoiler: 4,
  elevator: 5, rudder: 6, ruddervator: 7, elevon: 8, allMoving: 9,
};

/**
 * Serialize the JS-compiled BladeElementModel into flat WASM memory and return
 * a handle whose evaluate() runs the Rust kernel with zero per-call allocations.
 * Returns null when the kernel is not loaded, false when serialization failed
 * (model then stays on the JS path permanently).
 */
export function attachBetWasmModel(model) {
  if (!_exports) return null;
  try {
    return buildHandle(model);
  } catch {
    return false;
  }
}

function buildHandle(model) {
  const elements = model.elements;
  const surfaces = model.surfaces;
  const props = model.props;
  // A cached older kernel cannot evaluate the newer airfoils. Fall back to
  // JavaScript for this model rather than silently selecting airfoil zero.
  const foilCount = _exports.bet_airfoil_count?.() ?? 13;
  const supported = e => (FOIL_ID.get(e.foil.id) ?? Infinity) < foilCount;
  if (!elements.every(supported) || !props.every(supported)) return false;
  const nElem = elements.length;
  const nSurf = surfaces.length;
  const nProp = props.length;
  let nCtrl = 0;
  for (const el of elements) nCtrl += el.controls.length;
  let stationSlots = 0;
  for (const p of props) stationSlots += p.stations.length * 4 + p.azimuths.length * 2;

  const modelSlots = H_PROPS + nProp * PROP_HDR + nElem * ELEM_STRIDE + nCtrl * CTRL_STRIDE + nSurf * SURF_STRIDE;
  const stateSlots = nProp * ST_STRIDE + nSurf + 8;
  const outSlots = OUT_STRIDE;
  const telSlots = nElem * TEL_STRIDE;
  const inSlots = IN_STRIDE + nProp * IN_PROP_STRIDE;
  const totalSlots = modelSlots + stateSlots + stationSlots + outSlots + telSlots + inSlots;

  const ptr = _exports.bet_alloc(totalSlots * 8);
  if (!ptr) return false;
  const mem = new Float64Array(_memory.buffer, ptr, totalSlots);
  const offState = modelSlots;
  const offStations = offState + stateSlots;
  const offOutput = offStations + stationSlots;
  const offElemTel = offOutput + outSlots;
  const offInput = offElemTel + telSlots;
  const propOff = H_PROPS;
  const elemOff = propOff + nProp * PROP_HDR;
  const ctrlOff = elemOff + nElem * ELEM_STRIDE;
  const surfOff = ctrlOff + nCtrl * CTRL_STRIDE;

  mem[H_NELEM] = nElem;
  mem[H_NSURF] = nSurf;
  mem[H_NPROP] = nProp;
  mem[H_PROP_OFF] = propOff;
  mem[H_ELEM_OFF] = elemOff;
  mem[H_CTRL_OFF] = ctrlOff;
  mem[H_SURF_OFF] = surfOff;
  mem[H_OFF_STATE] = offState;
  mem[H_OFF_STATIONS] = offStations;
  mem[H_OFF_OUTPUT] = offOutput;
  mem[H_OFF_ELEMTEL] = offElemTel;
  mem[H_OFF_INPUT] = offInput;
  mem[H_REFS] = model.refS;
  mem[H_REFS + 1] = model.refB;
  mem[H_REFS + 2] = model.refC;
  mem[H_REFS + 3] = model.wingArea;
  mem[H_REFS + 4] = model.wingMeanX;
  mem[H_REFS + 5] = model.wingMeanY;
  mem[H_REFS + 6] = model.wingAR;
  mem[H_REFS + 7] = model.dxTail;
  const fus = model.fuselage;
  const fusFields = [
    'length', 'frontArea', 'sideArea', 'planArea', 'wetArea', 'cd0', 'cdWaveK',
    'cdWaveM0', 'cdCross', 'munkPitch', 'munkYaw', 'gearCd', 'gearY', 'gearX',
  ];
  for (let i = 0; i < 14; i++) mem[H_FUS + i] = fus[fusFields[i]];

  for (let pi = 0; pi < nProp; pi++) {
    const p = props[pi];
    const b = propOff + pi * PROP_HDR;
    mem[b] = p.hx; mem[b + 1] = p.hy; mem[b + 2] = p.hz;
    mem[b + 3] = p.R; mem[b + 4] = p.rHub; mem[b + 5] = p.diskArea;
    mem[b + 6] = p.nBlades; mem[b + 7] = p.dir; mem[b + 8] = p.inertia;
    mem[b + 9] = p.constantSpeed ? 1 : 0;
    mem[b + 10] = p.betaMin; mem[b + 11] = p.betaMax; mem[b + 12] = p.betaFixed;
    mem[b + 13] = p.washSwirlGain;
    mem[b + 14] = FOIL_ID.get(p.foil.id);
    if (mem[b + 14] === undefined) return null;
    mem[b + 15] = p.azimuths.length;
    mem[b + 16] = p.stations.length;
  }

  let ctrlCursor = ctrlOff;
  for (let ei = 0; ei < nElem; ei++) {
    const el = elements[ei];
    const b = elemOff + ei * ELEM_STRIDE;
    mem[b] = el.px; mem[b + 1] = el.py; mem[b + 2] = el.pz;
    mem[b + 3] = el.ux; mem[b + 4] = el.uy; mem[b + 5] = el.uz;
    mem[b + 6] = el.nx; mem[b + 7] = el.ny; mem[b + 8] = el.nz;
    mem[b + 9] = el.sx; mem[b + 10] = el.sy; mem[b + 11] = el.sz;
    mem[b + 12] = el.chord; mem[b + 13] = el.ds; mem[b + 14] = el.area;
    mem[b + 15] = el.eta; mem[b + 16] = el.cosSweep; mem[b + 17] = el.tipLoss;
    mem[b + 18] = el.arEff; mem[b + 19] = el.oswald; mem[b + 20] = el.vortexK;
    mem[b + 21] = el.downwashReceives ? 1 : 0;
    mem[b + 22] = el.tTail ? 1 : 0;
    mem[b + 23] = FOIL_ID.get(el.foil.id);
    if (mem[b + 23] === undefined) return null;
    mem[b + 24] = ROLE_CODE[el.role] ?? 0;
    mem[b + 25] = el.side || 0;
    mem[b + 26] = ctrlCursor;
    mem[b + 27] = el.controls.length;
    for (const c of el.controls) {
      mem[ctrlCursor] = CTRL_CODE[c.type] ?? -1;
      if (mem[ctrlCursor] < 0) return null;
      mem[ctrlCursor + 1] = c.cov;
      mem[ctrlCursor + 2] = c.tau;
      mem[ctrlCursor + 3] = c.gain;
      mem[ctrlCursor + 4] = c.sign;
      mem[ctrlCursor + 5] = c.rollGain;
      mem[ctrlCursor + 6] = c.yawGain;
      mem[ctrlCursor + 7] = c.dClMax;
      mem[ctrlCursor + 8] = c.dCd;
      mem[ctrlCursor + 9] = c.dCm;
      mem[ctrlCursor + 10] = c.dAlphaStall;
      mem[ctrlCursor + 11] = c.maxRad;
      ctrlCursor += CTRL_STRIDE;
    }
  }

  for (let si = 0; si < nSurf; si++) {
    const s = surfaces[si];
    const b = surfOff + si * SURF_STRIDE;
    mem[b] = s.startIdx; mem[b + 1] = s.count; mem[b + 2] = s.area;
    mem[b + 3] = s.arEff; mem[b + 4] = s.oswald; mem[b + 5] = s.cosSweep;
    mem[b + 6] = ROLE_CODE[s.role] ?? 0;
  }

  let stCursor = offStations;
  for (const p of props) {
    for (const s of p.stations) {
      mem[stCursor] = s.r; mem[stCursor + 1] = s.dr; mem[stCursor + 2] = s.chord; mem[stCursor + 3] = s.betaGeo;
      stCursor += 4;
    }
    for (const az of p.azimuths) {
      mem[stCursor] = az.cosP; mem[stCursor + 1] = az.sinP;
      stCursor += 2;
    }
  }

  _exports.bet_model_init(ptr);

  const handle = {
    ptr,
    nElem,
    nSurf,
    nProp,
    offState,
    offOutput,
    offElemTel,
    offInput,
    stateSlots,
    _buf: null,
    state: null,
    output: null,
    tel: null,
    input: null,
  };

  const ensureViews = () => {
    if (handle._buf !== _memory.buffer) {
      handle._buf = _memory.buffer;
      const base = ptr >> 3;
      handle.state = new Float64Array(handle._buf, (base + offState) * 8, stateSlots);
      handle.output = new Float64Array(handle._buf, (base + offOutput) * 8, outSlots);
      handle.tel = new Float64Array(handle._buf, (base + offElemTel) * 8, telSlots);
      handle.input = new Float64Array(handle._buf, (base + offInput) * 8, inSlots);
    }
  };
  handle.ensureViews = ensureViews;

  // solveTrim()/reset() write model state directly on the JS object; the WASM
  // state region must follow, so push the JS mirrors in before every call.
  // (Outside those methods the mirrors are exact copies of the WASM state, so
  // this is a no-op in steady-state evaluation.)
  handle.syncStateFromModel = () => {
    ensureViews();
    const sv = handle.state;
    const mb = nProp * ST_STRIDE + nSurf;
    sv[mb] = model.downwashLag;
    sv[mb + 1] = model.wingCL;
    sv[mb + 2] = model.meanStall;
    sv[mb + 3] = model.maxStall;
    sv[mb + 4] = model.rootStall;
    sv[mb + 5] = model.tipStall;
    for (let i = 0; i < nSurf; i++) sv[nProp * ST_STRIDE + i] = surfaces[i].lastCL;
  };

  const copyElementTelemetry = () => {
    const tv = handle.tel;
    for (let i = 0; i < nElem; i++) {
      const el = elements[i];
      const t = i * TEL_STRIDE;
      el.fx = tv[t]; el.fy = tv[t + 1]; el.fz = tv[t + 2];
      el.lx = tv[t + 3]; el.ly = tv[t + 4]; el.lz = tv[t + 5];
      el.dx = tv[t + 6]; el.dy = tv[t + 7]; el.dz = tv[t + 8];
      el.alpha = tv[t + 9];
      el.cl = tv[t + 10];
      el.cd = tv[t + 11];
      el.stall = tv[t + 12];
      el.inPropwash = tv[t + 13];
      el.ge = tv[t + 14];
    }
  };

  // Debug overlays (bet-vectors.js) can pull element telemetry on demand when
  // evaluate() ran with p.skipTelemetry set.
  handle.syncTelemetry = () => {
    ensureViews();
    copyElementTelemetry();
  };

  handle.evaluate = (p) => {
    ensureViews();
    handle.syncStateFromModel();
    const iv = handle.input;
    const vb = p.vb, w = p.w, atm = p.atm, ctrl = p.ctrl;
    iv[0] = vb.x; iv[1] = vb.y; iv[2] = vb.z;
    iv[3] = w.x; iv[4] = w.y; iv[5] = w.z;
    if (p.quat) {
      iv[6] = p.quat.x; iv[7] = p.quat.y; iv[8] = p.quat.z; iv[9] = p.quat.w;
      iv[10] = 1;
    } else {
      iv[10] = 0;
    }
    iv[11] = Math.max(0.25, p.agl ?? 100);
    iv[12] = p.cgDx || 0;
    iv[13] = atm.rho; iv[14] = atm.a; iv[15] = atm.T;
    const updateState = p.updateState !== false;
    iv[16] = updateState ? (p.dt || 0) : 0;
    iv[17] = ctrl.de ?? 0;
    iv[18] = ctrl.da ?? 0;
    iv[19] = ctrl.dr ?? 0;
    iv[20] = ctrl.flaps ?? 0;
    iv[21] = ctrl.slats ?? 0;
    iv[22] = ctrl.spoilers ?? 0;
    iv[23] = ctrl.rollSpoilL ?? 0;
    iv[24] = ctrl.rollSpoilR ?? 0;
    iv[25] = ctrl.gearPos ?? 0;
    iv[26] = ctrl.vtailL ?? ctrl.de ?? 0;
    iv[27] = ctrl.vtailR ?? ctrl.de ?? 0;
    iv[28] = ctrl.ctrlScale ?? 1;
    iv[29] = ctrl.dampScale ?? 1;
    iv[30] = updateState ? 1 : 0;
    iv[31] = p.syncSurfaces ? 1 : 0;

    const propsIn = p.props;
    const nIn = propsIn ? Math.min(propsIn.length, nProp) : 0;
    iv[32] = propsIn ? propsIn.length + 1 : 0; // 0 = null, count+1 = present
    for (let i = 0; i < nProp; i++) {
      const b = IN_STRIDE + i * IN_PROP_STRIDE;
      const inp = i < nIn ? propsIn[i] : null;
      if (inp) {
        iv[b] = inp.rpm || 0;
        iv[b + 1] = inp.powerAvail != null ? 1 : 0;
        iv[b + 2] = inp.powerAvail ?? 0;
        iv[b + 3] = inp.thrustRef != null ? 1 : 0;
        iv[b + 4] = inp.thrustRef ?? 0;
        iv[b + 5] = inp.matchEngineThrust ? 1 : 0;
      } else {
        iv[b] = 0; iv[b + 1] = 0; iv[b + 2] = 0; iv[b + 3] = 0; iv[b + 4] = 0; iv[b + 5] = 0;
      }
    }

    _exports.bet_evaluate(ptr);

    // Copy results back into the JS objects every consumer reads.
    const out = model._out;
    const ov = handle.output;
    out.fx = ov[0]; out.fy = ov[1]; out.fz = ov[2];
    out.mx = ov[3]; out.my = ov[4]; out.mz = ov[5];
    out.propFx = ov[6]; out.propFy = ov[7]; out.propFz = ov[8];
    out.propMx = ov[9]; out.propMy = ov[10]; out.propMz = ov[11];
    out.CL = ov[12]; out.CD = ov[13]; out.stall = ov[14];

    const sv = handle.state;
    for (let i = 0; i < nProp; i++) {
      const b = i * ST_STRIDE;
      const pr = props[i];
      pr.betaNow = sv[b];
      if (sv[b + 2]) pr.rawTorque = sv[b + 1];
      pr.thrust = sv[b + 3];
      pr.torque = sv[b + 4];
      pr.vSlip = sv[b + 5];
      pr.vSwirl = sv[b + 6];
      pr.rpm = sv[b + 7];
      pr.tipMach = sv[b + 8];
      pr.fx = sv[b + 9]; pr.fy = sv[b + 10]; pr.fz = sv[b + 11];
      pr.mx = sv[b + 12]; pr.my = sv[b + 13]; pr.mz = sv[b + 14];
    }
    const surfBase = nProp * ST_STRIDE;
    if (updateState || p.syncSurfaces) {
      for (let i = 0; i < nSurf; i++) surfaces[i].lastCL = sv[surfBase + i];
    }
    if (updateState) {
      if (!p.skipTelemetry) {
        const tv = handle.tel;
        for (let i = 0; i < nElem; i++) {
          const el = elements[i];
          const t = i * TEL_STRIDE;
          el.fx = tv[t]; el.fy = tv[t + 1]; el.fz = tv[t + 2];
          el.lx = tv[t + 3]; el.ly = tv[t + 4]; el.lz = tv[t + 5];
          el.dx = tv[t + 6]; el.dy = tv[t + 7]; el.dz = tv[t + 8];
          el.alpha = tv[t + 9];
          el.cl = tv[t + 10];
          el.cd = tv[t + 11];
          el.stall = tv[t + 12];
          el.inPropwash = tv[t + 13];
          el.ge = tv[t + 14];
        }
      }
      const mb = surfBase + nSurf;
      model.downwashLag = sv[mb];
      model.wingCL = sv[mb + 1];
      model.meanStall = sv[mb + 2];
      model.maxStall = sv[mb + 3];
      model.rootStall = sv[mb + 4];
      model.tipStall = sv[mb + 5];
      model.totalCL = sv[mb + 6];
      model.totalCD = sv[mb + 7];
    } else if (p.syncSurfaces) {
      model.wingCL = sv[surfBase + nSurf + 1];
    }
    return out;
  };

  handle.reset = () => {
    ensureViews();
    _exports.bet_model_reset(ptr);
    const sv = handle.state;
    for (let i = 0; i < nProp; i++) {
      const b = i * ST_STRIDE;
      const pr = props[i];
      pr.betaNow = sv[b];
      pr.thrust = sv[b + 3];
      pr.torque = sv[b + 4];
      pr.vSlip = sv[b + 5];
      pr.vSwirl = sv[b + 6];
    }
    const surfBase = nProp * ST_STRIDE;
    for (let i = 0; i < nSurf; i++) surfaces[i].lastCL = sv[surfBase + i];
    const mb = surfBase + nSurf;
    model.downwashLag = sv[mb];
    model.wingCL = sv[mb + 1];
    model.meanStall = sv[mb + 2];
    model.maxStall = sv[mb + 3];
    model.rootStall = sv[mb + 4];
    model.tipStall = sv[mb + 5];
  };

  return handle;
}

/** Internal: raw WASM exports (used by the benchmark/profiling harness). */
export function betWasmExports() {
  return _exports;
}
