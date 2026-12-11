import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';
import { decalDepthBias } from '../src/sr71visual.js';

// SR-71 decals (markings, stencils, placards) lie on the skin and z-fought it while the
// camera moved. Every visible source decal material must be lifted in depth, in its
// source draw order, under both log and reversed depth.
const shaderFor = (mat) => {
  const sh = { uniforms: {}, vertexShader: 'a\n#include <project_vertex>\nb', fragmentShader: 'c\n#include <logdepthbuf_fragment>\nd' };
  mat.onBeforeCompile(sh, null);
  return sh;
};
const fragBias = (sh) => +sh.fragmentShader.match(/gl_FragDepth - ([0-9.]+)/)[1];
const vertScale = (sh) => +sh.vertexShader.match(/gl_Position\.z \*= ([0-9.]+)/)[1];

const plain = new THREE.MeshStandardMaterial();
const plainKey = plain.customProgramCacheKey();
const low = decalDepthBias(new THREE.MeshStandardMaterial({ userData: { decal: true, drawOrder: 1 } }));
const high = decalDepthBias(new THREE.MeshStandardMaterial({ userData: { decal: true, drawOrder: 10 } }));
const shLow = shaderFor(low), shHigh = shaderFor(high);
assert.match(shLow.vertexShader, /#ifdef USE_REVERSED_DEPTH_BUFFER/);
assert.match(shLow.fragmentShader, /#ifdef USE_LOGDEPTHBUF/);
assert.ok(fragBias(shLow) > 0 && vertScale(shLow) > 1, 'decal is lifted towards the camera in both depth modes');
assert.ok(fragBias(shHigh) > fragBias(shLow) && vertScale(shHigh) > vertScale(shLow), 'higher source draw order sits above lower');
assert.notEqual(low.customProgramCacheKey(), plainKey, 'biased decals get their own program');
assert.notEqual(low.customProgramCacheKey(), high.customProgramCacheKey());

// Existing hooks are chained, and a second call does not stack another bias.
const chained = new THREE.MeshStandardMaterial({ userData: { decal: true, drawOrder: 5 } });
let prevRan = 0;
chained.onBeforeCompile = () => { prevRan++; };
decalDepthBias(chained); decalDepthBias(chained);
const shChained = shaderFor(chained);
assert.equal(prevRan, 1, 'previous onBeforeCompile still runs once');
assert.equal(shChained.fragmentShader.match(/gl_FragDepth -/g).length, 1, 'bias applied once');

// The loader applies it to every material flagged as a decal in the source models.
const src = fs.readFileSync(new URL('../src/sr71visual.js', import.meta.url), 'utf8');
assert.match(src, /if\(m\.userData\?\.decal\)decalDepthBias\(m\)/);
const dir = new URL('../public/models/sr71/', import.meta.url);
let decals = 0;
for (const sub of ['exterior', 'cockpit']) {
  for (const f of fs.readdirSync(new URL(sub + '/', dir)).filter((n) => n.endsWith('.gltf'))) {
    const g = JSON.parse(fs.readFileSync(new URL(`${sub}/${f}`, dir), 'utf8'));
    decals += (g.materials || []).filter((m) => m.extras?.decal === true).length;
  }
}
assert.ok(decals > 0, 'source models still flag their decals');
console.log(`sr71-decal-bias-test ok (${decals} source decal materials)`);
