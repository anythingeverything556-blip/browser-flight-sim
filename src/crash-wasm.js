// Universal loader + flat-buffer bridge for the Rust crash kernels inside
// bet_core.wasm (native/rust-bet/src/crash.rs -> public/wasm/bet_core.wasm).
//
// Node 24 loads synchronously via process.getBuiltinModule('node:fs') so the
// browser bundle never references node builtins; browsers instantiate via
// fetch + WebAssembly.instantiate. Every bridge returns null/false on any
// failure so callers fall back to the JS references in src/crash-engine.js.

const WASM_PATH = 'wasm/bet_core.wasm';
let instance = null;
let ready = false;
let enabled = true;
let info = null;
let bootPromise = null;

function activate(inst, bytes) {
  instance = inst;
  const e = inst && inst.exports;
  ready = !!(e && e.memory && e.crash_split_plane && e.crash_step_debris);
  info = {
    engine: 'rust-wasm',
    version: ready && e.crash_version ? e.crash_version() : 0,
    bytes: bytes ?? null,
    memoryBytes: ready ? e.memory.buffer.byteLength : 0,
  };
  return ready;
}

function loadNode() {
  const fs = globalThis.process?.getBuiltinModule?.('node:fs');
  if (!fs) return false;
  // Built at runtime so Vite cannot rewrite this public/ asset reference.
  const spec = ['..', 'public', 'wasm', 'bet_core.wasm'].join('/');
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

export function isCrashWasmReady() {
  return ready && enabled;
}

export function crashWasmInfo() {
  return { ready, enabled, ...(info || {}) };
}

// Soft kill switch: false routes every caller to the JS implementation.
export function setCrashWasmEnabled(v) {
  enabled = !!v;
}

export function loadCrashWasm(baseUrl) {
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
      info = { engine: 'rust-wasm', error: String((e && e.message) || e) };
    }
    return ready;
  })();
  return bootPromise;
}

// Synchronous Node-only load (parity tests); a no-op in the browser.
export function initCrashWasmSync() {
  if (ready) return true;
  if (typeof WorkerGlobalScope !== 'undefined' || typeof window !== 'undefined' || !globalThis.process?.versions?.node) return false;
  try {
    return loadNode();
  } catch {
    return false;
  }
}

// Plane-split of a triangle soup. verts: Float32Array of 9*ntri xyz triplets.
// Returns { front, back } Float32Arrays (fresh, transferable) or null.
export function splitMeshPlaneWasm(verts, nx, ny, nz, d) {
  if (!ready || !verts) return null;
  try {
    const e = instance.exports;
    const ntri = (verts.length / 9) | 0;
    if (ntri < 1) return null;
    e.bet_alloc_reset?.();
    const vOff = e.bet_alloc(ntri * 36), fOff = e.bet_alloc(ntri * 72),
      bOff = e.bet_alloc(ntri * 72), sOff = e.bet_alloc(8);
    if (!vOff || !fOff || !bOff || !sOff) return null;
    new Float32Array(e.memory.buffer, vOff, ntri * 9).set(verts);
    if (!e.crash_split_plane(vOff, ntri, nx, ny, nz, d, fOff, bOff, sOff)) return null;
    const stats = new Uint32Array(e.memory.buffer, sOff, 2);
    return {
      front: new Float32Array(e.memory.buffer, fOff, stats[0] * 9).slice(),
      back: new Float32Array(e.memory.buffer, bOff, stats[1] * 9).slice(),
    };
  } catch {
    return null;
  }
}

// One debris physics step in place. st: Float64Array [px,py,pz,vx,vy,vz,wx,wy,wz] * n.
// params: { dt, g, drag, restitution, friction, groundY, angDamp }. Returns true or false.
export function stepDebrisWasm(st, n, params) {
  if (!ready || !st) return false;
  try {
    const e = instance.exports;
    const p = params || {};
    // JS-created Float64Arrays can legally start at byteOffset 0, which the
    // kernel would read as a null pointer: copy into wasm-owned scratch first.
    const off = e.bet_alloc(Math.max(1, n * 9 * 8));
    if (!off) return false;
    new Float64Array(e.memory.buffer, off, n * 9).set(st.subarray(0, n * 9));
    if (!e.crash_step_debris(off, n, p.dt ?? 0.016, p.g ?? 9.81, p.drag ?? 0,
      p.restitution ?? 0, p.friction ?? 1, p.groundY ?? -1e9, p.angDamp ?? 0)) return false;
    st.set(new Float64Array(e.memory.buffer, off, n * 9));
    return true;
  } catch {
    return false;
  }
}
