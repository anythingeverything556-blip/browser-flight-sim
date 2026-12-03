import { makeCloudNoise } from './cloud-noise.js';
import { initCloudNoiseWasm } from './cloud-noise-wasm.js';

(async () => {
  await initCloudNoiseWasm().catch(() => {});
  const n = makeCloudNoise();
  postMessage(n, [n.shape.buffer, n.detail.buffer]);
})();
