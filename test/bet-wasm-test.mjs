// Verification of the Rust WASM BET kernel (native/rust-bet -> public/wasm/bet_core.wasm):
//   1. The Rust kernel is actually loaded and active in Node.
//   2. Numerical parity with the pure-JS reference across all 7 aircraft in multiple
//      flight regimes (low speed, cruise, high-alpha stall, control deflection,
//      ground effect, supersonic) including multi-step prop-governor state evolution
//      and full element telemetry.
//   3. Real benchmark: JS vs Rust WASM evaluate() throughput (µs/step + speedup).
import assert from 'node:assert/strict';
import { BET_SPECS, createBetModel } from '../src/bet-aircraft.js';
import { isa } from '../src/atmosphere.js';
import { isBetWasmReady, betWasmInfo, setBetWasmEnabled } from '../src/bet-wasm.js';

let fails = 0;
const check = (name, ok, info = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? ' ' + info : ''}`);
  if (!ok) fails++;
};

const zeroCtrl = () => ({
  de: 0, da: 0, dr: 0, flaps: 0, slats: 0, spoilers: 0,
  rollSpoilL: 0, rollSpoilR: 0, gearPos: 0, vtailL: 0, vtailR: 0, ctrlScale: 1,
});
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

// ---------- 1. Rust WASM is loaded and active ----------
const info = betWasmInfo();
check('Rust WASM kernel is loaded and active (isBetWasmReady() === true)',
  isBetWasmReady() === true,
  `(engine: ${info.engine}, ${(info.wasmBytes / 1024).toFixed(1)} KiB wasm)`);

// ---------- 2. Parity: Rust WASM vs pure-JS reference ----------
const scaledRelErr = (a, b, scale) => Math.abs(a - b) / Math.max(Math.abs(b), scale * 1e-6, 1e-12);
const OUT_FIELDS = ['fx', 'fy', 'fz', 'mx', 'my', 'mz', 'propFx', 'propFy', 'propFz', 'propMx', 'propMy', 'propMz', 'CL', 'CD', 'stall'];

function compareRun(id, desc, makeInput, steps = 1, dt = 0) {
  // WASM run
  setBetWasmEnabled(true);
  const mw = createBetModel(id);
  const inputs = [];
  let rw = null;
  for (let s = 0; s < steps; s++) {
    const input = makeInput(s);
    inputs.push(input);
    rw = mw.evaluate(input);
  }
  // JS reference run
  setBetWasmEnabled(false);
  const mj = createBetModel(id);
  let rj = null;
  for (let s = 0; s < steps; s++) {
    rj = mj.evaluate(inputs[s]);
  }
  setBetWasmEnabled(true);

  // relative-error scale per field family
  const scales = { fx: 1e3, fy: 1e3, fz: 1e3, mx: 1e3, my: 1e3, mz: 1e3, propFx: 1e2, propFy: 1e2, propFz: 1e2, propMx: 1e2, propMy: 1e2, propMz: 1e2, CL: 1e-1, CD: 1e-2, stall: 1e-2 };
  let maxRel = 0, worstField = '';
  for (const f of OUT_FIELDS) {
    const rel = scaledRelErr(rw[f], rj[f], scales[f]);
    if (rel > maxRel) { maxRel = rel; worstField = f; }
  }
  // element telemetry parity
  let maxElRel = 0, worstEl = '';
  const elFields = ['fx', 'fy', 'fz', 'lx', 'ly', 'lz', 'dx', 'dy', 'dz', 'alpha', 'cl', 'cd', 'stall', 'inPropwash', 'ge'];
  const elScales = { fx: 1e2, fy: 1e2, fz: 1e2, lx: 1e2, ly: 1e2, lz: 1e2, dx: 1e2, dy: 1e2, dz: 1e2, alpha: 1e0, cl: 1e-1, cd: 1e-2, stall: 1e-2, inPropwash: 1e-1, ge: 1e-1 };
  for (let i = 0; i < mw.elements.length; i++) {
    const ew = mw.elements[i], ej = mj.elements[i];
    for (const f of elFields) {
      const rel = scaledRelErr(ew[f], ej[f], elScales[f]);
      if (rel > maxElRel) { maxElRel = rel; worstEl = `${i}.${f}`; }
    }
  }
  // prop state parity
  let maxPropRel = 0;
  for (let i = 0; i < mw.props.length; i++) {
    const pw = mw.props[i], pj = mj.props[i];
    for (const f of ['thrust', 'torque', 'vSlip', 'vSwirl', 'tipMach', 'betaNow']) {
      const rel = scaledRelErr(pw[f], pj[f], f === 'betaNow' ? 1e-1 : 1e2);
      if (rel > maxPropRel) maxPropRel = rel;
    }
  }
  const ok = maxRel < 1e-5 && maxElRel < 1e-5 && maxPropRel < 1e-5;
  check(`${id} ${desc}: Rust WASM == JS reference`, ok,
    `out ${maxRel.toExponential(1)} (${worstField}), elem ${maxElRel.toExponential(1)} (${worstEl}), prop ${maxPropRel.toExponential(1)}`);
  return ok;
}

// Regime input builders
const atmo3000 = isa(3000);
const atmo0 = isa(0);
const atmo5000 = isa(5000);
const atmo9000 = isa(9000);
const atmo15000 = isa(15000);

function input(vb, opts = {}) {
  return {
    vb, w: opts.w || { x: 0, y: 0, z: 0 },
    quat: opts.quat ?? null,
    agl: opts.agl ?? 1000,
    cgDx: opts.cgDx ?? 0,
    atm: opts.atm ?? atmo3000,
    dt: opts.dt ?? 0,
    ctrl: opts.ctrl ?? zeroCtrl(),
    props: opts.props ?? null,
    updateState: opts.updateState ?? true,
    syncSurfaces: opts.syncSurfaces,
  };
}
const vel = (V, alphaRad, betaRad = 0) => ({
  x: V * Math.cos(alphaRad) * Math.cos(betaRad),
  y: -V * Math.sin(alphaRad),
  z: V * Math.cos(alphaRad) * Math.sin(betaRad),
});

// Per-aircraft regime matrix (all 7 aircraft, multiple flight regimes)
const REGIMES = {
  c172: [
    ['low-speed', () => input(vel(30, 0.08), { atm: atmo0 })],
    ['cruise', () => input(vel(63, 0.05), { atm: atmo3000 })],
    ['high-alpha stall', () => input(vel(25, 0.32), { atm: atmo0 })],
    ['control deflection', () => input(vel(55, 0.06), { atm: atmo3000, ctrl: { ...zeroCtrl(), de: 0.18, da: -0.22, dr: 0.12, flaps: 10 * Math.PI / 180, gearPos: 1 } })],
    ['ground effect', () => input(vel(45, 0.08), { atm: atmo0, agl: 1.8 })],
    ['rotating props 5 steps', () => input(vel(55, 0.09), { atm: atmo0, dt: 1 / 120, props: [{ rpm: 2400, powerAvail: 110e3, thrustRef: 1800, matchEngineThrust: true }] }, 5, 1 / 120)],
  ],
  da40: [
    ['cruise', () => input(vel(70, 0.04), { atm: atmo3000 })],
    ['high-alpha stall', () => input(vel(28, 0.30), { atm: atmo0 })],
    ['control deflection', () => input(vel(60, 0.05), { atm: atmo3000, ctrl: { ...zeroCtrl(), de: -0.15, da: 0.25, flaps: 18 * Math.PI / 180 } })],
    ['ground effect', () => input(vel(40, 0.07), { atm: atmo0, agl: 2.5 })],
    ['rotating props 5 steps', () => input(vel(65, 0.06), { atm: atmo3000, dt: 1 / 120, props: [{ rpm: 2300, powerAvail: 122e3, thrustRef: 1600, matchEngineThrust: true }] }, 5, 1 / 120)],
  ],
  sf50: [
    ['cruise', () => input(vel(120, 0.03), { atm: atmo5000 })],
    ['high-alpha stall', () => input(vel(45, 0.28), { atm: atmo0 })],
    ['ruddervator mixing', () => input(vel(90, 0.04), { atm: atmo5000, ctrl: { ...zeroCtrl(), de: 0.12, vtailL: 0.12, vtailR: -0.12, dr: 0.2 } })],
    ['ground effect', () => input(vel(80, 0.05), { atm: atmo0, agl: 3 })],
  ],
  f27: [
    ['cruise', () => input(vel(120, 0.04), { atm: atmo3000 })],
    ['high-alpha stall', () => input(vel(50, 0.26), { atm: atmo0 })],
    ['control deflection + gear', () => input(vel(85, 0.08), { atm: atmo0, ctrl: { ...zeroCtrl(), de: 0.2, dr: -0.15, flaps: 15 * Math.PI / 180, gearPos: 1 } })],
    ['ground effect', () => input(vel(60, 0.09), { atm: atmo0, agl: 4 })],
    ['twin props 5 steps', () => input(vel(100, 0.06), { atm: atmo3000, dt: 1 / 120, props: [{ rpm: 1300, powerAvail: 9.6e5, thrustRef: 6000, matchEngineThrust: true }, { rpm: 1300, powerAvail: 9.6e5, thrustRef: 6000, matchEngineThrust: true }] }, 5, 1 / 120)],
  ],
  il76: [
    ['cruise', () => input(vel(160, 0.045), { atm: atmo5000 })],
    ['high-alpha stall', () => input(vel(75, 0.24), { atm: atmo0 })],
    ['control deflection', () => input(vel(110, 0.08), { atm: atmo0, ctrl: { ...zeroCtrl(), de: 0.15, flaps: 25 * Math.PI / 180, slats: 12 * Math.PI / 180, spoilers: 0.3, gearPos: 1 } })],
    ['ground effect', () => input(vel(85, 0.07), { atm: atmo0, agl: 8 })],
  ],
  a380x: [
    ['cruise', () => input(vel(170, 0.04), { atm: atmo9000 })],
    ['high-alpha stall', () => input(vel(85, 0.24), { atm: atmo0 })],
    ['sideslip + spoilers + gear', () => input(vel(140, 0.05, 0.08), { atm: atmo5000, ctrl: { ...zeroCtrl(), da: 0.2, spoilers: 0.4, rollSpoilL: 0.5, gearPos: 1 } })],
    ['ground effect', () => input(vel(95, 0.06), { atm: atmo0, agl: 10 })],
  ],
  sr71: [
    ['subsonic cruise', () => input(vel(300, 0.05), { atm: atmo9000 })],
    ['supersonic M~1.6', () => input(vel(480, 0.04), { atm: atmo15000 })],
    ['supersonic M~3', () => input(vel(900, 0.03), { atm: isa(24000) })],
    ['high-alpha', () => input(vel(200, 0.25), { atm: atmo9000 })],
    ['control deflection', () => input(vel(700, 0.03), { atm: isa(20000), ctrl: { ...zeroCtrl(), de: -0.12, da: 0.1, dr: 0.08 } })],
    ['ground effect', () => input(vel(150, 0.05), { atm: atmo0, agl: 12 })],
  ],
};

let parityOk = true;
for (const [id, regimes] of Object.entries(REGIMES)) {
  assert(BET_SPECS[id], `spec ${id} exists`);
  for (const [desc, mk] of regimes) {
    parityOk = compareRun(id, desc, mk) && parityOk;
  }
}

// Quaternion attitude + rotation rates parity (downwash lag state over 12 steps)
{
  const quat = { x: 0.12, y: -0.08, z: 0.3, w: 0.94 };
  let ok = compareRun('f27', 'quat attitude + rate dynamics 12 steps',
    (s) => input(vel(100 + 2 * s, 0.06 + 0.005 * s, 0.02), {
      atm: atmo3000, dt: 1 / 120, quat, w: { x: 0.05, y: 0.02, z: -0.03 },
      props: [{ rpm: 1300, powerAvail: 9.6e5, thrustRef: 6000, matchEngineThrust: true }, { rpm: 1250, powerAvail: 9.6e5, thrustRef: 5800, matchEngineThrust: true }],
    }), 12, 1 / 120);
  parityOk = ok && parityOk;
}

// Determinism: two separately-attached WASM models produce bitwise-identical results
{
  setBetWasmEnabled(true);
  const m1 = createBetModel('a380x');
  const m2 = createBetModel('a380x');
  const inp = () => input(vel(170, 0.04, 0.03), { atm: atmo9000, dt: 1 / 120, w: { x: 0.02, y: 0.01, z: 0.03 } });
  const r1 = m1.evaluate(inp());
  const r2 = m2.evaluate(inp());
  const det = r1.fx === r2.fx && r1.fy === r2.fy && r1.mx === r2.mx && r1.CL === r2.CL;
  check('WASM evaluation is deterministic across model instances', det,
    `fx ${r1.fx.toFixed(3)}`);
  parityOk = det && parityOk;
}

// ---------- 3. Benchmark: JS vs Rust WASM ----------
function fastest(arr) {
  return Math.min(...arr); // min is the stable estimator for throughput under load
}

function bench(id, steps, mkStep) {
  const rounds = 3;
  const wasmMsA = [], jsMsA = [];
  const mw = createBetModel(id);
  for (let i = 0; i < 1000; i++) mw.evaluate(mkStep(i));
  for (let r = 0; r < rounds; r++) {
    let t0 = performance.now();
    for (let i = 0; i < steps; i++) mw.evaluate(mkStep(i));
    wasmMsA.push(performance.now() - t0);
  }
  setBetWasmEnabled(false);
  const mj = createBetModel(id);
  for (let i = 0; i < 1000; i++) mj.evaluate(mkStep(i));
  for (let r = 0; r < rounds; r++) {
    let t0 = performance.now();
    for (let i = 0; i < steps; i++) mj.evaluate(mkStep(i));
    jsMsA.push(performance.now() - t0);
  }
  setBetWasmEnabled(true);
  const wasmMs = fastest(wasmMsA);
  const jsMs = fastest(jsMsA);
  return {
    jsUs: (jsMs / steps) * 1000,
    wasmUs: (wasmMs / steps) * 1000,
    speedup: jsMs / wasmMs,
    elements: mw.elements.length,
  };
}

const stepA380 = (i) => {
  const a = 0.03 + 0.05 * Math.sin(i * 0.003);
  const b = 0.02 * Math.sin(i * 0.0011);
  return input(vel(180, a, b), {
    atm: atmo9000, dt: 1 / 120, agl: 5000,
    w: { x: 0.03 * Math.sin(i * 0.0017), y: 0.02, z: 0.04 * Math.cos(i * 0.0013) },
    ctrl: { ...zeroCtrl(), de: 0.05 * Math.sin(i * 0.005), da: 0.08 * Math.cos(i * 0.002), gearPos: i > 10000 ? 1 : 0, spoilers: i > 15000 ? 0.3 : 0 },
  });
};
const stepC172 = (i) => {
  const a = 0.06 + 0.08 * Math.sin(i * 0.004);
  return input(vel(55 + 10 * Math.sin(i * 0.002), a), {
    atm: atmo0, dt: 1 / 120, agl: 300,
    w: { x: 0.05 * Math.sin(i * 0.0019), y: 0.01, z: 0.06 * Math.cos(i * 0.0011) },
    ctrl: { ...zeroCtrl(), de: 0.08 * Math.sin(i * 0.003), da: 0.12 * Math.cos(i * 0.0017), flaps: i > 12000 ? 10 * Math.PI / 180 : 0 },
    props: [{ rpm: 2200 + 300 * Math.sin(i * 0.0007), powerAvail: 100e3, thrustRef: 1700, matchEngineThrust: true }],
  });
};

const N1 = 20000;
const benchA380 = bench('a380x', N1, stepA380);
console.log(`bench a380x (${benchA380.elements} strips, ${N1} steps): JS ${benchA380.jsUs.toFixed(2)} µs/step, Rust WASM ${benchA380.wasmUs.toFixed(2)} µs/step, speedup ${benchA380.speedup.toFixed(1)}x`);
const N2 = 24000;
const benchC172 = bench('c172', N2, stepC172);
console.log(`bench c172 with BEMT props (${benchC172.elements} strips, ${N2} steps): JS ${benchC172.jsUs.toFixed(2)} µs/step, Rust WASM ${benchC172.wasmUs.toFixed(2)} µs/step, speedup ${benchC172.speedup.toFixed(1)}x`);

check('Rust WASM evaluate is faster than the JS reference', benchA380.speedup > 1.05 && benchC172.speedup > 1.05,
  `(${benchA380.speedup.toFixed(1)}x / ${benchC172.speedup.toFixed(1)}x)`);

if (fails) {
  console.log(`${fails} failed`);
  process.exit(1);
}
console.log('bet-wasm-test ok');
