// Universal loader + flat-buffer bridge for the C++17/WASM buildings kernel
// (native/cpp-buildings/buildings_mesh.cpp -> public/wasm/buildings_mesh.wasm).
//
// Node 24 loads synchronously through process.getBuiltinModule('node:fs') so the
// browser bundle never references node builtins. Browser and worker load through
// instantiateStreaming against `${BASE_URL}wasm/buildings_mesh.wasm`.
//
// The kernel works on flat views over WASM linear memory: callers allocate with
// bm_alloc (scratch, reset per call) or bm_palloc (persistent per-tile caches),
// copy typed arrays in, call a bm_* kernel, then read results back through fresh
// views (memory can grow at any allocation, which detaches old views).

const WASM_PATH = 'wasm/buildings_mesh.wasm';
let instance = null;
let ready = false;
let enabled = true;
let info = null;
let bootPromise = null;

function activate(inst, bytes) {
  instance = inst;
  const e = inst && inst.exports;
  ready = !!(e && e.memory && e.bm_index && e.bm_boxes && e.bm_collide_tile);
  info = {
    engine: 'cpp17-wasm',
    version: ready ? e.bm_version() : 0,
    bytes: bytes ?? null,
    memoryBytes: ready ? e.memory.buffer.byteLength : 0,
    exports: e ? Object.keys(e).length : 0,
  };
  return ready;
}

function loadNode() {
  // Static `import fs from 'node:fs'` breaks Vite browser bundling; resolve lazily.
  const fs = globalThis.process?.getBuiltinModule?.('node:fs');
  if (!fs) return false;
  // Built at runtime so Vite cannot rewrite this public/ asset reference.
  const spec = ['..', 'public', 'wasm', 'buildings_mesh.wasm'].join('/');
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

export function isBuildingsWasmReady() {
  return ready && enabled;
}

export function buildingsWasmInfo() {
  return { ready, enabled, ...(info || {}) };
}

// Soft kill switch: false routes every consumer back to the JS implementation.
export function setBuildingsWasmEnabled(v) {
  enabled = !!v;
}

export function buildingsWasm() {
  return isBuildingsWasmReady() ? instance.exports : null;
}

export function initBuildingsWasm(baseUrl) {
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
      info = { engine: 'cpp17-wasm', error: String((e && e.message) || e) };
    }
    return ready;
  })();
  return bootPromise;
}

// ---- wall extrusion / roof triangulation kernels (mirrors in buildings-worker.js) ----

// Wall extrusion for closed rings. rings: [{ pts: [x,z,...] } | number[]] or an
// array of flat x,z arrays. Returns { pos, nor, uv, idx, quads } with fresh,
// transferable buffers, or null to fall back to the JS mirror.
export function wasmExtrudeWalls(rings, h0, h1, uvScale) {
  const W = buildingsWasm();
  if (!W || !W.bm_extrude) return null;
  try {
    W.bm_reset();
    const nRings = rings.length;
    const counts = new Uint32Array(nRings);
    let nPts = 0, quads = 0;
    for (let r = 0; r < nRings; r++) {
      const n = (rings[r].pts ? rings[r].pts.length : rings[r].length) >> 1;
      counts[r] = n;
      nPts += n;
      quads += n;
    }
    if (!quads) return null;
    const pts = new Float32Array(nPts * 2);
    let o = 0;
    for (let r = 0; r < nRings; r++) {
      const src = rings[r].pts || rings[r];
      pts.set(src instanceof Float32Array ? src : Float32Array.from(src), o);
      o += counts[r] * 2;
    }
    const cntOff = W.bm_alloc(nRings * 4), ptsOff = W.bm_alloc(nPts * 8),
      posOff = W.bm_alloc(quads * 48), norOff = W.bm_alloc(quads * 48),
      uvOff = W.bm_alloc(quads * 32), idxOff = W.bm_alloc(quads * 24);
    if (!cntOff || !ptsOff || !posOff || !norOff || !uvOff || !idxOff) return null;
    new Uint32Array(W.memory.buffer, cntOff, nRings).set(counts);
    new Float32Array(W.memory.buffer, ptsOff, nPts * 2).set(pts);
    const q = W.bm_extrude(nRings, cntOff, ptsOff, h0, h1, uvScale, posOff, norOff, uvOff, idxOff, quads * 4, quads * 6);
    if (q !== quads) return null;
    return {
      pos: new Float32Array(W.memory.buffer, posOff, quads * 12).slice(),
      nor: new Float32Array(W.memory.buffer, norOff, quads * 12).slice(),
      uv: new Float32Array(W.memory.buffer, uvOff, quads * 8).slice(),
      idx: new Uint32Array(W.memory.buffer, idxOff, quads * 6).slice(),
      quads,
    };
  } catch {
    return null;
  }
}

// Ear-clipping triangulation of a hole-free footprint. pts: flat [x,z,...].
// Returns a Uint32Array of (n-2)*3 indices, or null to fall back to the JS
// mirror (and ultimately earcut for degenerate polygons).
export function wasmTriangulateRoof(pts) {
  const W = buildingsWasm();
  if (!W || !W.bm_roof_tri) return null;
  try {
    W.bm_reset();
    const nPts = pts.length >> 1;
    if (nPts < 3) return null;
    const flat = pts instanceof Float32Array ? pts : Float32Array.from(pts);
    const ptsOff = W.bm_alloc(nPts * 8), outOff = W.bm_alloc((nPts - 2) * 3 * 4);
    if (!ptsOff || !outOff) return null;
    new Float32Array(W.memory.buffer, ptsOff, nPts * 2).set(flat);
    const n = W.bm_roof_tri(nPts, ptsOff, outOff, (nPts - 2) * 3);
    if (n < 0) return null;
    return new Uint32Array(W.memory.buffer, outOff, n).slice();
  } catch {
    return null;
  }
}
