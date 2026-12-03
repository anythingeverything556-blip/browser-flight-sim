// WebGPU cloud path: clean capability probing, seamless WebGL2 fallback when
// WebGPU is absent (Node) or disabled, and WGSL kernels that mirror the
// upgraded cauliflower marcher without violating the production CSP.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isWebGPUSupported, createWebGPUCloudPath, CLOUD_NOISE_WGSL, CLOUD_MARCH_WGSL, WEBGPU_NOISE_DIM } from '../src/webgpu-clouds.js';

// [1] capability probe and fallback descriptors never throw in Node (no navigator.gpu)
assert.equal(await isWebGPUSupported(), false, 'no WebGPU adapter in Node');
assert.equal(await isWebGPUSupported({ fresh: true }), false);
const fallback = await createWebGPUCloudPath();
assert.deepEqual(fallback, { active: false, backend: 'webgl2', reason: 'webgpu-unavailable' });
const disabled = await createWebGPUCloudPath({ enabled: false });
assert.deepEqual(disabled, { active: false, backend: 'webgl2', reason: 'webgpu-disabled' });
assert.equal(WEBGPU_NOISE_DIM, 64);
console.log('[1] probe + WebGL2 fallback descriptors are clean and inert');

// [2] noise kernel: a real compute shader baking the RGBA Perlin-Worley volume
for (const token of ['@compute', '@workgroup_size(4, 4, 4)', 'fn genCloudNoise', 'texture_storage_3d<rgba8unorm, write>', 'textureStore',
  'fn perlin(', 'fn worley(', 'fn fade(', 'wrapCell', '0.625', '0.25', '0.125', 'vec4<f32>(base, w4, w8, w16)']) {
  assert.ok(CLOUD_NOISE_WGSL.includes(token), `noise WGSL missing ${token}`);
}
assert.ok(!CLOUD_NOISE_WGSL.includes('smoothStep'), 'WGSL builtins are lowercase');
assert.ok(!CLOUD_NOISE_WGSL.includes('sampler3D') && !CLOUD_NOISE_WGSL.includes('gl_Frag'), 'no GLSL-isms in WGSL');
console.log('[2] noise kernel: RGBA Perlin-Worley compute bake');

// [3] march kernel mirrors the cauliflower raymarcher (density, cluster field, lighting)
for (const token of ['@compute', '@workgroup_size(8, 8)', 'fn marchClouds', 'texture_3d<f32>', 'texture_storage_2d<rgba16float, write>',
  'dot(c.gba, vec3<f32>(0.625, 0.25, 0.125))', 'smoothstep(0.60, 0.80, s)', '0.9 + 0.1 * smoothstep(0.0, 0.25, hn)',
  'wvc = wvc * wvc * (3.0 - 2.0 * wvc)', '0.25 + 1.75 * wvc', 'mix(0.54, 1.0, cov) * mix(0.78, 1.0, s)',
  'hg(cosT, 0.66)', 'hg(cosT, -0.26)', 'powder', 'extF = extF * 0.25', 'lum = lum * 0.52', 'phA = phA * 0.55',
  'u.night * (0.05 + 0.16 * skyAccess)', 'mix(u.fogCol, scat / tw, exp(-tm * u.aerialK))',
  'run = min(run + 1.0, 2.4)', 'warm = 2.0', '1.0 / 3400.0', '1.0 / 8800.0', '/ 900.0', 'smoothstep(0.02, 0.85, hn)']) {
  assert.ok(CLOUD_MARCH_WGSL.includes(token), `march WGSL missing ${token}`);
}
// balanced braces, no camelCase builtin, no GLSL-isms
for (const [name, w] of [['noise', CLOUD_NOISE_WGSL], ['march', CLOUD_MARCH_WGSL]]) {
  let bal = 0; for (const c of w) { if (c === '{') bal++; if (c === '}') bal--; }
  assert.equal(bal, 0, `${name} WGSL braces balanced`);
  assert.ok(!w.includes('smoothStep') && !w.includes('gl_Frag') && !w.includes('varying') && !w.includes('uniform float'), `${name} WGSL clean`);
}
console.log('[3] march kernel mirrors the WebGL2 cauliflower marcher');

// [4] CSP-safe module: no eval, no new Function, no dynamic import strings
const src = readFileSync('src/webgpu-clouds.js', 'utf8');
assert.ok(!/\beval\s*\(/.test(src), 'no eval');
assert.ok(!/new\s+Function/.test(src), 'no new Function');
assert.ok(!/document\.|window\./.test(src.replace('globalThis.navigator', '')), 'no DOM access');
// the GPUTextureUsage constant is only referenced inside the guarded init path
assert.ok(src.includes('GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING'));
console.log('[4] module is CSP-safe and side-effect free');

console.log('PASS webgpu-clouds-test');
