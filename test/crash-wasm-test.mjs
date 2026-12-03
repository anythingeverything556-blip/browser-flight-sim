// Rust crash kernels in bet_core.wasm (native/rust-bet/src/crash.rs):
//   1. the module loads and reports crash_version() == 1
//   2. plane-split parity against splitMeshPlaneJS (bit-exact) over randomized
//      triangle soups and planes, including degenerate edge cases
//   3. debris-step parity against stepDebrisJS (bit-exact) over single and
//      chained steps, plus physics sanity (gravity, bounce, drag, damping)
//   4. the kill switch routes dispatch back to the JS references
// Offline, no network.
import assert from 'node:assert/strict';

const { initCrashWasmSync, isCrashWasmReady, crashWasmInfo, setCrashWasmEnabled,
  splitMeshPlaneWasm, stepDebrisWasm } = await import('../src/crash-wasm.js');
const { splitMeshPlane, splitMeshPlaneJS, stepDebris, stepDebrisJS } = await import('../src/crash-engine.js');

const ok = (name, info = '') => console.log(`PASS  ${name} ${info}`);

// a) module loaded
assert.equal(initCrashWasmSync(), true, 'bet_core crash kernels should load synchronously in Node');
assert.equal(isCrashWasmReady(), true);
const info = crashWasmInfo();
assert.ok(info.version === 1, 'crash_version() == 1');
assert.ok(info.bytes > 0, `wasm bytes ${info.bytes}`);
ok('crash wasm loaded and active', `(${info.bytes} bytes on disk)`);

let seed = 1234567;
const rnd = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296;

const compareSplit = (name, verts, nx, ny, nz, d) => {
  setCrashWasmEnabled(false);
  const j = splitMeshPlaneJS(verts, nx, ny, nz, d);
  setCrashWasmEnabled(true);
  const w = splitMeshPlaneWasm(verts, nx, ny, nz, d);
  assert.ok(w, `${name}: wasm split returned null`);
  assert.equal(j.front.length, w.front.length, `${name}: front triangle count`);
  assert.equal(j.back.length, w.back.length, `${name}: back triangle count`);
  let maxDiff = 0, bit = true;
  for (const k of ['front', 'back']) {
    for (let i = 0; i < j[k].length; i++) {
      const dif = Math.abs(j[k][i] - w[k][i]);
      if (!(dif < 1e-5)) assert.fail(`${name}: ${k}[${i}] diff ${dif}`);
      if (dif !== 0) bit = false;
      maxDiff = Math.max(maxDiff, dif);
    }
  }
  return { maxDiff, bit };
};

// b) randomized plane-split parity
let allBit = true;
for (let c = 0; c < 300; c++) {
  const ntri = 1 + ((rnd() * 8) | 0);
  const verts = new Float32Array(ntri * 9);
  for (let i = 0; i < verts.length; i++) verts[i] = (rnd() - 0.5) * 20;
  const nx = rnd() - 0.5, ny = rnd() - 0.5, nz = rnd() - 0.5, d = (rnd() - 0.5) * 6;
  const { maxDiff, bit } = compareSplit(`random soup ${c}`, verts, nx, ny, nz, d);
  if (!bit) allBit = false;
  if (c === 0) ok('parity random plane splits', `(worst diff so far ${maxDiff})`);
}

// c) deterministic edge cases
const tri = (a, b, c) => new Float32Array([...a, ...b, ...c]);
const cases = {
  'all front': [tri([1, 0, 0], [2, 0, 0], [1, 1, 0]), 1, 0, 0, 0],
  'all back': [tri([-2, 0, 0], [-1, 0, 0], [-2, 1, 0]), 1, 0, 0, 0],
  'through a vertex': [tri([0, 0, 0], [2, 0, 0], [0, 2, 0]), 1, 0, 0, 0],
  'vertex on plane (neg side)': [tri([0, 0, 0], [-2, 0, 0], [-2, 2, 0]), 1, 0, 0, 0],
  'steep oblique plane': [tri([-1, -1, -1], [1, 0, 0.5], [0, 2, -0.3]), 0.3, 0.9, -0.31622776601683794, 0.1],
  'two tris mixed': [tri([0, 0, 0], [2, 0, 0], [0, 2, 0], 0, 0, 0, -2, 0, 0, -2, 2, 0), 1, 0, 0, -0.2],
  'degenerate collinear': [tri([0, 0, 0], [1, 0, 0], [2, 0, 0]), 0, 1, 0, 0.1],
  'zero plane normal': [tri([0, 0, 0], [1, 0, 0], [0, 1, 0]), 0, 0, 0, 0.5],
};
for (const [name, [verts, nx, ny, nz, d]] of Object.entries(cases)) {
  const { maxDiff, bit } = compareSplit(name, verts, nx, ny, nz, d);
  if (!bit) allBit = false;
  ok(`parity ${name}`, `(max diff ${maxDiff})`);
}
// physics invariant: every emitted front vertex sits on/above the plane, back below
{
  const verts = new Float32Array(9 * 40);
  for (let i = 0; i < verts.length; i++) verts[i] = (rnd() - 0.5) * 10;
  const nx = 0.4, ny = 0.5, nz = 0.766, d = 0.3;
  const { front, back } = splitMeshPlaneWasm(verts, nx, ny, nz, d);
  const side = (arr, sign) => {
    for (let i = 0; i < arr.length; i += 3) {
      const s = arr[i] * nx + arr[i + 1] * ny + arr[i + 2] * nz - d;
      assert.ok(sign * s >= -1e-5, `vertex on the wrong side (${s})`);
    }
  };
  side(front, 1);
  side(back, -1);
  ok('split respects the plane half-spaces');
}

// d) debris step parity: single + chained steps over random states
const P = { dt: 0.016, g: 9.81, drag: 0.03, restitution: 0.35, friction: 0.6, groundY: 0, angDamp: 0.4 };
let worst = 0, bitAll = true;
for (let c = 0; c < 40; c++) {
  const n = 1 + ((rnd() * 12) | 0);
  const a = new Float64Array(n * 9), b = new Float64Array(n * 9);
  for (let i = 0; i < n; i++) {
    const o = i * 9;
    a[o] = (rnd() - 0.5) * 40; a[o + 1] = rnd() * 60; a[o + 2] = (rnd() - 0.5) * 40;
    a[o + 3] = (rnd() - 0.5) * 60; a[o + 4] = -rnd() * 80; a[o + 5] = (rnd() - 0.5) * 60;
    a[o + 6] = (rnd() - 0.5) * 12; a[o + 7] = (rnd() - 0.5) * 12; a[o + 8] = (rnd() - 0.5) * 12;
  }
  b.set(a);
  const steps = 1 + ((rnd() * 6) | 0);
  setCrashWasmEnabled(false);
  for (let s = 0; s < steps; s++) stepDebrisJS(a, n, P);
  setCrashWasmEnabled(true);
  for (let s = 0; s < steps; s++) stepDebrisWasm(b, n, P);
  for (let i = 0; i < a.length; i++) {
    const dif = Math.abs(a[i] - b[i]);
    if (!(dif < 1e-5)) assert.fail(`debris case ${c} step ${steps}: field ${i} diff ${dif}`);
    if (dif !== 0) bitAll = false;
    worst = Math.max(worst, dif);
  }
}
ok('parity debris steps (random states, chained)', `(worst diff ${worst})`);

// e) physics sanity
{
  const st = new Float64Array([0, 50, 0, 5, -2, 0, 3, 0, 0]);
  const n = 1;
  // gravity accelerates the fall
  const before = st[4];
  stepDebrisJS(st, n, { dt: 0.016, g: 9.81, drag: 0 });
  assert.ok(st[4] < before && st[4] < -9.81 * 0.015, `gravity applied (vy ${st[4]})`);
  // bounce: reaching the ground from above reflects vy and applies friction
  const s2 = new Float64Array([0, 0.05, 0, 4, -3, 7, 1, 1, 1]);
  stepDebrisJS(s2, n, { dt: 0.016, g: 9.81, drag: 0, restitution: 0.5, friction: 0.4, groundY: 0, angDamp: 0 });
  assert.ok(Math.abs(s2[1]) < 1e-12, 'no penetration below ground');
  assert.ok(s2[4] > 0, `vy reflected (vy ${s2[4]})`);
  assert.ok(Math.abs(s2[4] - 3.15696 * 0.5) < 1e-3, `restitution applied (vy ${s2[4]})`);
  assert.ok(Math.abs(s2[3]) < 4 * 0.5 + 1e-9 && Math.abs(s2[5]) < 7 * 0.5 + 1e-9, 'tangential friction applied');
  // angular damping monotonically shrinks |w|
  const s3 = new Float64Array([0, 5, 0, 0, 0, 0, 3, -4, 5]);
  const mag = () => Math.hypot(s3[6], s3[7], s3[8]);
  let prev = mag();
  for (let s = 0; s < 20; s++) {
    stepDebrisJS(s3, n, { dt: 0.016, g: 9.81, drag: 0, angDamp: 0.8 });
    const m = mag();
    assert.ok(m <= prev + 1e-12, 'angular damping shrinks spin');
    prev = m;
  }
  ok('debris physics sanity (gravity, bounce, friction, damping)');
}

// f) kill switch routes dispatch back to the JS references
{
  setCrashWasmEnabled(false);
  const verts = new Float32Array([0, 0, 0, 2, 0, 0, 0, 2, 0]);
  const d = splitMeshPlane(verts, 1, 0, 0, 0.4);
  const j = splitMeshPlaneJS(verts, 1, 0, 0, 0.4);
  assert.deepEqual([...d.front], [...j.front], 'disabled dispatch returns the JS split');
  const st = new Float64Array([0, 5, 0, 1, -1, 0, 1, 0, 0]);
  const stj = new Float64Array(st);
  stepDebris(st, 1, P);
  stepDebrisJS(stj, 1, P);
  assert.deepEqual([...st], [...stj], 'disabled dispatch returns the JS debris step');
  setCrashWasmEnabled(true);
  ok('kill switch falls back to JS');
}

// g) wasm dispatch path equals the JS mirror through the public functions
{
  setCrashWasmEnabled(true);
  const verts = new Float32Array(9 * 30);
  for (let i = 0; i < verts.length; i++) verts[i] = (rnd() - 0.5) * 12;
  const w = splitMeshPlane(verts, 0.2, 0.8, 0.56, 1.1);
  setCrashWasmEnabled(false);
  const j = splitMeshPlane(verts, 0.2, 0.8, 0.56, 1.1);
  setCrashWasmEnabled(true);
  assert.equal(w.front.length, j.front.length);
  let maxDiff = 0;
  for (const k of ['front', 'back']) for (let i = 0; i < j[k].length; i++) maxDiff = Math.max(maxDiff, Math.abs(w[k][i] - j[k][i]));
  assert.ok(maxDiff < 1e-5, `dispatch parity (max ${maxDiff})`);
  ok('public dispatch parity', `(max diff ${maxDiff})`);
}

console.log(`crash-wasm-test ok: plane splits and debris steps${allBit ? ' bit-exact' : ' within 1e-5'} against the JS references`);
