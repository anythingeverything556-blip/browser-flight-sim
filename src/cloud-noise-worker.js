import { makeCloudNoise } from './cloud-noise.js';
import { initCloudNoiseWasm, initCloudNoiseWasmFromModule, makeCloudNoiseWasm } from './cloud-noise-wasm.js';
self.onmessage = async (e) => {
  const d = e.data || {};
  let ok = false;
  if (d.wasmModule instanceof WebAssembly.Module) ok = await initCloudNoiseWasmFromModule(d.wasmModule);
  if (!ok) ok = await initCloudNoiseWasm(d.base);
  const n = (ok && makeCloudNoiseWasm()) || makeCloudNoise();
  self.postMessage(n, [n.shape.buffer, n.detail.buffer]);
};
