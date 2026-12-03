import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { CloudShadow } from '../src/cloudshadow.js';
import { Vector2, Vector3 } from 'three';
const shadow = new CloudShadow();
const glsl = shadow.mat.fragmentShader.replace(/\/\/[^\n]*/g, '');
for (const name of Object.keys(shadow.mat.uniforms)) assert.match(glsl, new RegExp('uniform\\s+\\w+\\s+[^;]*\\b' + name + '\\b'), `active declaration for ${name}`);
// Audit GLSL-bearing JS strings for the same accidentally commented-out declaration.
for (const file of readdirSync('src').filter(f => f.endsWith('.js'))) {
  const source = readFileSync('src/' + file, 'utf8');
  for (const template of source.matchAll(/`([^`]*\b(?:uniform|gl_FragColor|gl_Position)\b[^`]*)`/g)) {
    assert.doesNotMatch(template[1], /\/\/[^\n]*\b(?:uniform|varying|attribute)\s+(?:float|int|bool|[biu]?vec[234]|mat[234]|sampler\w+)\s+\w+\s*[;,]/, file + ': swallowed GLSL declaration');
  }
}
// Moving sun and wind used to interrupt a texture crossfade. Simulate
// rapid sky changes, entering/leaving scattered weather, and two render gaps.
let target = null, draws = 0;
const renderer = { autoClear: false, getRenderTarget: () => target, setRenderTarget: t => { target = t; }, render: () => { draws++; } };
const input = { shape: {}, cover: 0.5, base: 1000, top: 2400, wind: new Vector2(40, 0), drift: new Vector2(), cam: new Vector3(), sunDir: new Vector3(0, 1, 0), groundY: 35 };
const advance = (now, cover = 0.5) => {
  input.sunDir.set(now * 0.1, 1, 0).normalize();
  input.cam.x = now * 280;
  input.drift.x = now * 40;
  shadow.update(renderer, { ...input, now, cover });
  assert.equal(target, null); assert.equal(renderer.autoClear, false);
};
advance(0); assert.equal(draws, 1); assert(shadow.map.w < 0.01);
for (let i = 1; i <= 60; i++) advance(i / 60);
assert.equal(draws, 2, 'changing sun cannot overwrite either target during the blend');
advance(1.025); assert.equal(shadow.map.w, 1); assert.equal(shadow.map2.w, 0); assert.equal(shadow.mix, 1);
advance(1.07); assert.equal(draws, 3); assert.equal(shadow.mix, 0); assert.equal(shadow.map2.w, 1);
advance(1.16, 0); assert.equal(draws, 3); assert(shadow.map.w < 1 && shadow.map.w > 0.6, 'clear transition fades instead of dropping a shadow frame');
advance(1.24, 0.5); assert.equal(draws, 3); assert(shadow.map.w > 0.9);
for (let i = 1; i <= 8; i++) advance(1.24 + 0.08 * i, 0);
assert.equal(shadow.map.w, 0); assert.equal(shadow.map2.w, 0);
// A new terrain level can arrive midway through a shadow render cycle. The
// shadow's projection plane must not jump to the new elevation or blink out.
const origin = new Vector2(271, -138);
shadow.setAnchor(origin, 2); advance(2.0);
for (let i = 1; i < 48; i++) advance(2.0 + i / 60);
const rolling = shadow.g, priorDraws = draws;
input.groundY = 735;
advance(2.81);
assert(shadow.g > rolling && shadow.g < rolling + 9, 'DEM step is damped in real time');
shadow.setAnchor(origin, 2);
advance(2.83);
assert.equal(draws, priorDraws, 'reapplying the same anchor cannot disturb an in-flight blend');
assert.equal(shadow.map.w, 1, 'the projected shadow stays on during the DEM recovery');
shadow.rt.dispose(); shadow.rtOld.dispose(); shadow.mat.dispose(); shadow.quad.geometry.dispose();
console.log('PASS cloud shadow uniform declarations and GLSL inline-comment audit');
