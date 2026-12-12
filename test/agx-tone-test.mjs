import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';
import { agxLook, agxInverse, tone, AGX_GLSL, AGX_INV_GLSL, installAgxToneMapping } from '../src/atmos.js';

// A punchy AgX replaces ACES as the one display curve (atmTone in the custom shaders, three's
// CustomToneMapping for lit materials, the CPU fog/horizon colours and the reflection-capture inverse).

// The old curve (three's ACES fit, with its 1/0.6), to keep overall exposure where it was.
const mul3 = (m, v) => [m[0] * v[0] + m[3] * v[1] + m[6] * v[2], m[1] * v[0] + m[4] * v[1] + m[7] * v[2], m[2] * v[0] + m[5] * v[1] + m[8] * v[2]];
const acesOld = (c) => {
  let v = mul3([0.59719, 0.076, 0.0284, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777], c.map((x) => x / 0.6));
  v = v.map((x) => (x * (x + 0.0245786) - 0.000090537) / (x * (0.983729 * x + 0.432951) + 0.238081));
  return mul3([1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602], v).map((x) => Math.min(1, Math.max(0, x)));
};
const grey = (x) => [x, x, x];
assert.ok(Math.abs(agxLook(grey(0.18))[0] - acesOld(grey(0.18))[0]) < 0.005, 'mid-grey lands where it did with ACES');
assert.deepEqual(tone(grey(1), 2), agxLook(grey(1.2)), 'tone(c, scale) = agxLook(c * scale * 0.6), the atmTone convention');
let prev = -1;
for (let e = -14; e <= 5; e += 0.25) { const y = agxLook(grey(2 ** e))[0]; assert.ok(y >= prev && y <= 1, `monotonic and bounded at 2^${e}`); prev = y; }
assert.ok(agxLook(grey(64))[0] > 0.98 && agxLook(grey(1e-5))[0] < 0.002, 'black stays black, very bright reaches white');
// highlights roll off toward white instead of skewing hue (ACES pushes a bright orange toward yellow)
const hot = agxLook([6, 2, 0.4]), hotAces = acesOld([6, 2, 0.4]);
assert.ok(hot[1] / hot[0] < hotAces[1] / hotAces[0], 'bright orange keeps its hue better than ACES');

// The reflection capture undoes the curve exactly where it did not clip.
for (const c of [grey(0.002), grey(0.02), grey(0.18), [0.05, 0.12, 0.04], [1, 0.6, 0.3], [0.3, 0.5, 0.9], [4, 3, 2]]) {
  const r = agxInverse(agxLook(c));
  c.forEach((x, i) => assert.ok(Math.abs(r[i] - x) / Math.max(x, 0.01) < 0.002, `round trip ${JSON.stringify(c)} -> ${JSON.stringify(r)}`));
}

// GLSL twins: guarded so three's prefix and ATM_FRAG can both include it; the inverse uses the same curve.
assert.match(AGX_GLSL, /#ifndef AGX_LOOK\s*#define AGX_LOOK[\s\S]*vec3 agxLook\(vec3 c\)[\s\S]*#endif/);
assert.match(AGX_INV_GLSL, /vec3 agxInverse\(vec3 d\)[\s\S]*agxPoly\(x\)/);
// three's CustomToneMapping hook is replaced (and the install is idempotent)
installAgxToneMapping(); installAgxToneMapping();
assert.match(THREE.ShaderChunk.tonemapping_pars_fragment, /vec3 CustomToneMapping\( vec3 color \) \{ return agxLook\( color \* toneMappingExposure \); \}/);
assert.equal(THREE.ShaderChunk.tonemapping_pars_fragment.split('vec3 agxLook(').length, 2, 'installed once');
const main = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
assert.ok(main.indexOf('installAgxToneMapping();') > 0 && main.indexOf('installAgxToneMapping();') < main.indexOf('const scene = new THREE.Scene();'), 'installed before anything compiles');
console.log('agx-tone-test ok');
