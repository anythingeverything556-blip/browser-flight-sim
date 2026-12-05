// Universal loader + flat-buffer bridge for the AssemblyScript cloud-noise
// kernel (native/as-clouds/cloud_noise.ts -> public/wasm/cloud_noise.wasm).
//
// Node 24 loads synchronously through process.getBuiltinModule('node:fs') so
// the browser bundle never references node builtins. Browser and worker load
// through instantiateStreaming against `${BASE_URL}wasm/cloud_noise.wasm`.
//
// The kernel generates both volumes into flat WASM memory; makeCloudNoiseWasm
// copies them out into standalone Uint8Arrays so the worker can transfer their
// buffers without detaching WASM linear memory. The shape volume is RGBA 64^3.

const WASM_PATH = 'wasm/cloud_noise.wasm';
const SHAPE_LEN = 64 * 64 * 64 * 4; // RGBA: R = Perlin-Worley base, G/B/A = 3-octave Worley FBM
const DETAIL_LEN = 32 * 32 * 32;

let instance = null;
let ready = false;
let info = null;
let bootPromise = null;
let compiledModule = null;

// AssemblyScript always imports env.abort; it must never fire (kernel asserts off).
const WASM_IMPORTS = {
  env: {
    abort() { throw new Error('cloud_noise.wasm abort'); },
  },
};

function activate(inst, bytes) {
  instance = inst;
  const e = inst && inst.exports;
  ready = !!(e && e.memory && e.generateCloudNoise && e.getShapePtr && e.getDetailPtr);
  info = {
    engine: 'assemblyscript-wasm',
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
  const spec = ['..', 'public', 'wasm', 'cloud_noise.wasm'].join('/');
  const bytes = fs.readFileSync(new URL(spec, import.meta.url));
  compiledModule = new WebAssembly.Module(bytes);
  return activate(new WebAssembly.Instance(compiledModule, WASM_IMPORTS), bytes.length);
}

async function loadBrowser(baseUrl) {
  const env = import.meta.env;
  const base = baseUrl || env?.BASE_URL || '/';
  const url = `${String(base).replace(/\/?$/, '/')}${WASM_PATH}`;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { module: mod, instance: inst } = await WebAssembly.instantiateStreaming(res.clone(), WASM_IMPORTS);
    compiledModule = mod;
    return activate(inst);
  } catch {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { module: mod, instance: inst } = await WebAssembly.instantiate(await res.arrayBuffer(), WASM_IMPORTS);
    compiledModule = mod;
    return activate(inst);
  }
}

export function isCloudNoiseWasmReady() {
  return ready;
}

export function cloudNoiseWasmInfo() {
  return { ready, ...(info || {}) };
}

export function initCloudNoiseWasm(baseUrl) {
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
      info = { engine: 'assemblyscript-wasm', error: String((e && e.message) || e) };
    }
    return ready;
  })();
  return bootPromise;
}

// Generates into flat WASM memory and copies both volumes out into standalone
// Uint8Arrays, safe to transfer via postMessage (never the WASM memory buffer).
export function makeCloudNoiseWasm() {
  if (!ready) return null;
  const e = instance.exports;
  e.generateCloudNoise();
  const shape = new Uint8Array(e.memory.buffer, e.getShapePtr(), SHAPE_LEN).slice();
  const detail = new Uint8Array(e.memory.buffer, e.getDetailPtr(), DETAIL_LEN).slice();
  return { shape, detail };
}

export function getCloudNoiseWasmModule() { return compiledModule; }

export async function initCloudNoiseWasmFromModule(mod) {
  if (ready) return true;
  if (!(mod instanceof WebAssembly.Module)) return false;
  try {
    compiledModule = mod;
    const inst = await WebAssembly.instantiate(mod, WASM_IMPORTS);
    return activate(inst);
  } catch { return false; }
}
