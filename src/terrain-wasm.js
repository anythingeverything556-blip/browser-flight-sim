// Universal loader + flat-buffer bridge for the Zig terrain kernels
// (native/zig-terrain -> public/wasm/terrain_dem.wasm).
//
// Node loads synchronously via process.getBuiltinModule('node:fs') — a static
// `import fs from 'node:fs'` would break Vite browser bundling. Browsers and
// workers call initTerrainWasm() (async, instantiateStreaming with fallback).

let instance = null;
let ex = null;
let initPromise = null;
let enabled = true;
let statsPrev = { lines: 0, borderSpikes: 0, compactSpikes: 0 };

// Built at runtime so Vite does not rewrite this into a build-time asset URL.
const WASM_SEGMENTS = ['..', 'public', 'wasm', 'terrain_dem.wasm'];

function nodeFs() {
  return globalThis.process?.getBuiltinModule?.('node:fs');
}

function adopt(inst) {
  instance = inst;
  ex = inst.exports;
}

// Synchronous load, Node only; a no-op in the browser.
export function initTerrainWasmSync() {
  if (instance) return true;
  const fs = nodeFs();
  if (!fs || typeof globalThis.window !== 'undefined') return false;
  try {
    const bytes = fs.readFileSync(new URL(WASM_SEGMENTS.join('/'), import.meta.url));
    adopt(new WebAssembly.Instance(new WebAssembly.Module(bytes), {}));
    return true;
  } catch {
    instance = null;
    ex = null;
    return false;
  }
}

export async function initTerrainWasm(baseUrl) {
  if (instance) return true;
  if (initPromise) return initPromise;
  initPromise = (async () => {
    if (nodeFs() && typeof globalThis.window === 'undefined') return initTerrainWasmSync();
    try {
      const base = baseUrl || import.meta.env?.BASE_URL || '/';
      const spec = (base.endsWith('/') ? base : base + '/') + 'wasm/terrain_dem.wasm';
      const url = new URL(spec, globalThis.location?.origin || import.meta.url);
      if (typeof WebAssembly.instantiateStreaming === 'function') {
        try {
          const result = await WebAssembly.instantiateStreaming(fetch(url), {});
          adopt(result.instance);
          return true;
        } catch {
          instance = null;
          ex = null;
        }
      }
      const bytes = await (await fetch(url)).arrayBuffer();
      adopt((await WebAssembly.instantiate(bytes, {})).instance);
      return true;
    } catch {
      instance = null;
      ex = null;
      return false;
    }
  })();
  return initPromise;
}

export function isTerrainWasmReady() {
  return instance != null;
}

export function terrainWasmInfo() {
  if (!instance) return null;
  return {
    ready: true,
    kernel: 'zig-terrain',
    abi: ex.abiVersion?.() ?? 0,
    memoryBytes: ex.memory.buffer.byteLength,
    memoryPages: ex.memory.buffer.byteLength / 65536,
  };
}

// Global kill switch for parity tests / debugging; both call sites consult it.
export function setTerrainWasmEnabled(v) {
  enabled = !!v;
}
export function terrainWasmActive() {
  return enabled && instance != null;
}

function takeStats() {
  const cum = {
    lines: ex.statLines(),
    borderSpikes: ex.statBorder(),
    compactSpikes: ex.statCompact(),
  };
  const delta = {
    lines: cum.lines - statsPrev.lines,
    borderSpikes: cum.borderSpikes - statsPrev.borderSpikes,
    compactSpikes: cum.compactSpikes - statsPrev.compactSpikes,
  };
  statsPrev = cum;
  return delta;
}

// Terrarium RGBA tile -> heights. Returns { heights, stats } or null (caller
// falls back to the JS reference). All buffers are allocated before the call so
// linear memory never grows during processing and views stay valid.
export function wasmTerrariumToHeights(data, size, z, x, y) {
  if (!instance) return null;
  try {
    ex.jsreset();
    const dataLen = data.byteLength;
    const dataPtr = ex.jsalloc(dataLen);
    const hPtr = ex.jsalloc(size * size * 4);
    const scratchPtr = ex.jsalloc(ex.scratchNeedTerrain(size));
    if (!dataPtr || !hPtr || !scratchPtr) return null;
    const mem = new Uint8Array(ex.memory.buffer);
    const heights = new Float32Array(ex.memory.buffer, hPtr, size * size);
    mem.set(new Uint8Array(data.buffer, data.byteOffset, dataLen), dataPtr);
    if (!ex.terrainDecode(dataPtr, hPtr, scratchPtr, dataLen, size, z, x, y)) return null;
    const out = new Float32Array(size * size);
    out.set(heights);
    return { heights: out, stats: takeStats() };
  } catch {
    return null;
  }
}

// RGBA photo balance in place. Returns true on success, false to fall back to JS.
export function wasmBalancePhoto(rgba, size, ref, cells) {
  if (!instance) return false;
  try {
    if (!ref || ref.length !== cells * cells * 3) return false;
    ex.jsreset();
    const pxLen = size * size * 4;
    const pxPtr = ex.jsalloc(pxLen);
    const refPtr = ex.jsalloc(ref.length * 4);
    const scratchPtr = ex.jsalloc(ex.scratchNeedPhoto(size, cells));
    if (!pxPtr || !refPtr || !scratchPtr) return false;
    const mem = new Uint8Array(ex.memory.buffer);
    mem.set(new Uint8Array(rgba.buffer, rgba.byteOffset, pxLen), pxPtr);
    new Float32Array(ex.memory.buffer, refPtr, ref.length).set(ref);
    if (!ex.photoBalance(pxPtr, refPtr, scratchPtr, size, cells)) return false;
    rgba.set(new Uint8Array(ex.memory.buffer, pxPtr, pxLen));
    return true;
  } catch {
    return false;
  }
}

// ---- grid mesh builder (mirrors terrainBuildMeshJS in src/terrain-worker.js) ----

export function terrainMeshSizes(size, skirt) {
  const s = size >>> 0, skirtOn = !!skirt;
  return {
    verts: s * s + (skirtOn ? 4 * s : 0),
    indices: (s - 1) * (s - 1) * 6 + (skirtOn ? 4 * (s - 1) * 6 : 0),
  };
}

// Builds vertex positions, smooth normals, UVs and skirt from a heights grid.
// Returns { positions, normals, uvs, indices } (u32 indices) or null for JS fallback.
export function wasmTerrainBuildMesh(heights, size, spacing, skirt, skirtDepth) {
  if (!instance || size < 2) return null;
  try {
    const { verts, indices } = terrainMeshSizes(size, skirt);
    ex.jsreset();
    const hPtr = ex.jsalloc(size * size * 4), posPtr = ex.jsalloc(verts * 12),
      norPtr = ex.jsalloc(verts * 12), uvPtr = ex.jsalloc(verts * 8), idxPtr = ex.jsalloc(indices * 4);
    if (!hPtr || !posPtr || !norPtr || !uvPtr || !idxPtr) return null;
    new Float32Array(ex.memory.buffer, hPtr, size * size).set(heights);
    if (!ex.terrainBuildMesh(hPtr, size, spacing, skirt ? 1 : 0, skirtDepth, posPtr, norPtr, uvPtr, idxPtr)) return null;
    return {
      positions: new Float32Array(ex.memory.buffer, posPtr, verts * 3).slice(),
      normals: new Float32Array(ex.memory.buffer, norPtr, verts * 3).slice(),
      uvs: new Float32Array(ex.memory.buffer, uvPtr, verts * 2).slice(),
      indices: new Uint32Array(ex.memory.buffer, idxPtr, indices).slice(),
    };
  } catch {
    return null;
  }
}
