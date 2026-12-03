// AssemblyScript WASM cloud-noise kernel: readiness, voxel parity vs the JS
// reference, standalone/detachable buffers, and a JS-vs-WASM benchmark.
import assert from 'node:assert/strict';
import { MessageChannel } from 'node:worker_threads';
import { makeCloudNoise, makeCloudNoiseJs } from '../src/cloud-noise.js';
import { initCloudNoiseWasm, isCloudNoiseWasmReady, cloudNoiseWasmInfo, makeCloudNoiseWasm } from '../src/cloud-noise-wasm.js';

const SHAPE_LEN = 64 * 64 * 64 * 4; // RGBA cauliflower shape volume: R = Perlin-Worley base, G/B/A = 3-octave Worley FBM
const DETAIL_LEN = 32 * 32 * 32;

function benchMs(fn, warm, runs) {
  for (let i = 0; i < warm; i++) fn();
  const t0 = performance.now();
  for (let i = 0; i < runs; i++) fn();
  return (performance.now() - t0) / runs;
}

// [1] JS reference first: WASM is not initialized yet, so this is the pure JS path.
const t0 = performance.now();
const js = makeCloudNoiseJs();
const jsFirstMs = performance.now() - t0;
console.log(`[1] JS reference generated in ${jsFirstMs.toFixed(1)} ms (pure JS path before init)`);

// [2] WASM loads and becomes active in Node.
await initCloudNoiseWasm();
assert.equal(isCloudNoiseWasmReady(), true, 'AssemblyScript WASM kernel should be ready in Node');
const info = cloudNoiseWasmInfo();
assert.equal(info.engine, 'assemblyscript-wasm');
assert.equal(info.ready, true);
console.log(`[2] AssemblyScript WASM active: ${info.bytes} bytes, memory ${info.memoryBytes} bytes, ${info.exports} exports`);

// makeCloudNoise() must route through WASM now, with the same sync signature.
const direct = makeCloudNoiseWasm();
assert.ok(direct, 'makeCloudNoiseWasm() should return volumes once ready');
const n = makeCloudNoise();
assert.equal(n.shape.length, SHAPE_LEN);
assert.equal(n.detail.length, DETAIL_LEN);

// [3] Byte parity against the JS reference (max diff <= 1), all four RGBA channels.
let maxShape = 0, maxDetail = 0, exactShape = 0, exactDetail = 0;
for (let i = 0; i < SHAPE_LEN; i++) {
  const d = Math.abs(js.shape[i] - n.shape[i]);
  if (d === 0) exactShape++;
  if (d > maxShape) maxShape = d;
}
for (let i = 0; i < DETAIL_LEN; i++) {
  const d = Math.abs(js.detail[i] - n.detail[i]);
  if (d === 0) exactDetail++;
  if (d > maxDetail) maxDetail = d;
}
assert.ok(maxShape <= 1, `shape max diff ${maxShape} exceeds 1`);
assert.ok(maxDetail <= 1, `detail max diff ${maxDetail} exceeds 1`);
console.log(`[3] parity shape: max diff ${maxShape}/255 over ${SHAPE_LEN} voxels (${exactShape} bit-exact, ${(100 * exactShape / SHAPE_LEN).toFixed(3)}%)`);
console.log(`[3] parity detail: max diff ${maxDetail}/255 over ${DETAIL_LEN} voxels (${exactDetail} bit-exact, ${(100 * exactDetail / DETAIL_LEN).toFixed(3)}%)`);

// [4] Returned buffers are standalone copies, not views over WASM memory.
assert.notEqual(n.shape.buffer.byteLength, info.memoryBytes, 'shape buffer must be a standalone copy, not WASM memory');
assert.notEqual(n.detail.buffer.byteLength, info.memoryBytes, 'detail buffer must be a standalone copy, not WASM memory');
assert.ok(n.shape.buffer instanceof ArrayBuffer && n.detail.buffer instanceof ArrayBuffer);
// postMessage transfer fails for WASM-memory-backed buffers; this must succeed.
await new Promise((resolve, reject) => {
  const { port1, port2 } = new MessageChannel();
  port2.on('message', (m) => {
    assert.equal(m.shape.length, SHAPE_LEN);
    assert.equal(m.detail.length, DETAIL_LEN);
    port1.close();
    port2.close();
    resolve();
  });
  port2.on('messageerror', reject);
  port1.postMessage(n, [n.shape.buffer, n.detail.buffer]);
});
assert.equal(n.shape.buffer.byteLength, 0, 'shape buffer should be detached after transfer');
console.log('[4] buffers are standalone ArrayBuffers and transfer cleanly via postMessage');

// [5] Benchmark: real ms and speedup, JS reference vs AssemblyScript WASM.
const JS_RUNS = 5, WASM_RUNS = 20;
const jsMs = benchMs(() => makeCloudNoiseJs(), 1, JS_RUNS);
const wasmMs = benchMs(() => makeCloudNoise(), 1, WASM_RUNS);
const speedup = jsMs / wasmMs;
console.log(`[5] JS: ${jsMs.toFixed(2)} ms/call (${JS_RUNS} runs) | AssemblyScript WASM: ${wasmMs.toFixed(2)} ms/call (${WASM_RUNS} runs) | speedup ${speedup.toFixed(1)}x`);
assert.ok(wasmMs < jsMs, 'WASM should be faster than the JS reference');

console.log('PASS cloud-noise-wasm-test');
