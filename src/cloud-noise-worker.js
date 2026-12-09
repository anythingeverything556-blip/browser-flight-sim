import { makeCloudNoise } from './cloud-noise.js';
import { initCloudNoiseWasm, initCloudNoiseWasmFromModule, makeCloudNoiseWasm } from './cloud-noise-wasm.js';
self.onmessage = async (e) => {
  const d = e.data || {};
  let n = null;
  try {
    let ok = false;
    if (d.wasmModule instanceof WebAssembly.Module) ok = await initCloudNoiseWasmFromModule(d.wasmModule);
    if (!ok) ok = await initCloudNoiseWasm(d.base);
    if (ok) n = makeCloudNoiseWasm();
  } catch {}
  try {
    if (!n) n = makeCloudNoise();
    self.postMessage(n, [n.shape.buffer, n.detail.buffer]);
  } catch (err) {
    self.postMessage({ error: String((err && err.message) || err) });
  }
};
