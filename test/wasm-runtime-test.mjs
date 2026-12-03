import assert from 'node:assert/strict';
import { initPolyglotWasm, polyglotWasmStatus } from '../src/wasm-runtime.ts';

const status = await initPolyglotWasm();
assert.equal(status.coordinator, 'typescript');
assert.equal(status.totalCount, 7);
assert.equal(status.readyCount, 7, `expected all 7 WASM modules ready, got ${JSON.stringify(status.modules)}`);
assert.ok(status.totalWasmBytes > 100_000 && status.totalWasmBytes < 300_000, `unexpected total wasm size ${status.totalWasmBytes}`);

const langs = new Set(status.modules.map(m => m.language));
for (const lang of ['rust', 'zig', 'cpp17', 'c11', 'assemblyscript']) {
  assert.ok(langs.has(lang), `missing language ${lang}`);
}
assert.deepEqual(polyglotWasmStatus(), status);
console.log(`PASS polyglot WASM runtime (TypeScript): ${status.readyCount}/${status.totalCount} engines ready (${(status.totalWasmBytes / 1024).toFixed(1)} KiB total): ${status.modules.map(m => `${m.id}[${m.language}]=${m.wasmBytes}B`).join(', ')}`);
