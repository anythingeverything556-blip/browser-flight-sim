import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';

// Water (and wet ground) reflects the scene through screen-space reflections that reuse the
// previous frame: post.js stores half-res colour + view distance, terrain-shader.js marches the
// reflected ray against it, main.js hands over last frame's matrix and the camera's move.
const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const post = read('../src/post.js'), shader = read('../src/terrain-shader.js'), main = read('../src/main.js');

assert.match(post, /SSR_FS = `[\s\S]*depthSky\(d\) \|\| w < uNear \? 6e4 : min\(w, 6e4\)/, 'sky and the own aircraft stored beyond any reflection, inside half-float range');
assert.match(post, /this\.ssrRT = new THREE\.WebGLRenderTarget\(1, 1, \{ type: 1016/, 'half-float target');
assert.match(post, /const sw = Math\.max\(1, this\.w >> 1\), sh = Math\.max\(1, this\.h >> 1\);/, 'half resolution');
assert.match(post, /resolveDepthBuffer = !!\([^)]*this\.ssr/, 'MSAA depth is resolved for the copy');
assert.ok(post.indexOf("P('ssr copy')") > post.indexOf("n.setRenderTarget(this.sceneRT); n.render(t, e);"), 'copy runs after the scene pass');
assert.match(post, /u\.uNear\.value = this\.ssrNear \|\| 0;/, 'near cut handed to the copy');

assert.match(main, /post\.ssr = !!pq\.enabled && !isEco;/, 'Vibrant and Max only');
const on = main.indexOf('su.uSsrOn.value = post.ssr'), render = main.indexOf('post.render(scene, camera, cockpit ? cabinFirst : null, cockpit);', on), off = main.indexOf('su.uSsrOn.value = 0;', render);
assert.ok(on > 0 && render > on && off > render, 'reflections are on only for the main view (not the reflection probe or shadow passes)');
assert.match(main, /sd\.lengthSq\(\) < 250000/, 'off for a frame after a teleport or origin shift');
const near = main.indexOf('post.ssrNear = cw.distanceTo(fdm.pos) + 32;');
assert.ok(near > on && near < render, 'own airframe (cockpit, canopy, wings) kept out of the reflections every frame');

assert.match(shader, /float ffSmithLambda\(float z, float s2\)/, 'FableFlight Smith masking is present');
assert.match(shader, /sky\/3\.0 \+ \(atmSky\(normalize\(r1\)\)/, 'Vibrant and Max integrate sky over five wave-slope directions');
assert.match(shader, /0\.98 \* pow\(1\.0-cv, 5\.0\*exp\(-2\.69\*sv\)\)/, 'wave-slope-aware FableFlight Fresnel');
assert.match(shader, /vec4 ssr = ssrTrace\(vRel, Rs, dist, jit\);/, 'open water, traced along the calmed normal');
assert.match(shader, /vec4 ssrW = ssrTrace\(vRel, Rw, dist, vec2\(0\.0\)\);/, 'wet ground and puddles');
assert.match(shader, /pow\(max\(textureLod\(uSsrTex, huv, 0\.0\)\.rgb, vec3\(0\.0\)\), vec3\(2\.2\)\)/, 'stored colour is sRGB-encoded');
assert.match(shader, /texelFetch\(uSsrTex,/, 'distances are read unfiltered');
assert.match(shader, /if \(behind && front\)/, 'only a front-to-behind crossing is a hit');

// JS mirror of the march (terrain-shader ssrTrace / ssrBehind). Camera 150 m above a lake, looking out.
const cam = new THREE.PerspectiveCamera(60, 16 / 9, 1, 2e5); cam.position.set(0, 0, 0); cam.lookAt(0, -0.15, -1); cam.updateMatrixWorld(true);
const vp = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
const WATER_Y = -150;
const STEP = +shader.match(/lastT = t; t \*= ([0-9.]+);/)[1];
// scene: a 300 m cliff face at z = -3000, the lake (y = -150) in front of it, sky above; optionally a jet 20 m ahead,
// which the copy stores as sky (nearer than ssrNear).
const surface = (uv, jet) => {
  const d = new THREE.Vector3(uv.x * 2 - 1, uv.y * 2 - 1, 0.5).unproject(cam).normalize();
  const hits = [];
  if (d.z < 0) { const t = -3000 / d.z, p = d.clone().multiplyScalar(t); if (p.y < 300 && p.y > WATER_Y) hits.push(-p.z); }
  if (d.y < 0) { const t = WATER_Y / d.y, p = d.clone().multiplyScalar(t); if (p.z > -3000) hits.push(-p.z); }
  if (jet && Math.abs(d.x) < 0.08 && Math.abs(d.y + 0.15) < 0.06) return 6e4; // jet pixels: excluded from the copy
  return hits.length ? Math.min(...hits) : 6e4;
};
const behindOf = (X, w, ws, baseY) => w > ws && ws < 5.9e4 && X.y * (ws / w) - baseY > 0.6 + ws * 0.002;
const trace = (P, R, dist, steps, jet = false) => {
  let t = Math.max(2, dist * 0.012), lastT = 0, front = true;
  const at = (s) => { const X = P.clone().addScaledVector(R, s); const q = new THREE.Vector4(X.x, X.y, X.z, 1).applyMatrix4(vp); return { X, q, uv: { x: q.x / q.w * 0.5 + 0.5, y: q.y / q.w * 0.5 + 0.5 } }; };
  for (let i = 0; i < steps; i++) {
    const { X, q, uv } = at(t);
    if (q.w <= 0.5 || uv.x < 0 || uv.y < 0 || uv.x > 1 || uv.y > 1) break;
    const behind = behindOf(X, q.w, surface(uv, jet), P.y);
    if (behind && front) {
      let a = lastT, b = t;
      for (let k = 0; k < 5; k++) { const m = 0.5 * (a + b), s = at(m); if (behindOf(s.X, s.q.w, surface(s.uv, jet), P.y)) b = m; else a = m; }
      const ca = at(a), cb = at(b), thick = cb.q.w - surface(cb.uv, jet), slab = Math.max(1.5, Math.abs(cb.q.w - ca.q.w) * 2 + cb.q.w * 0.006);
      if (thick < slab) return { hit: true, t: b };
    }
    front = !behind; lastT = t; t *= STEP;
  }
  return { hit: false };
};
const P = new THREE.Vector3(0, WATER_Y, -1000), V = P.clone().normalize(), R = V.clone().reflect(new THREE.Vector3(0, 1, 0));
const hit = trace(P, R, P.length(), 20);
assert.ok(hit.hit && hit.t > 1500 && hit.t < 4000, `Max (20 steps) reaches the cliff ${JSON.stringify(hit)}`);
assert.ok(trace(P, R, P.length(), 14).hit, 'Vibrant (14 steps) too');
const Pnear = new THREE.Vector3(0, WATER_Y, -400), Rsky = Pnear.clone().normalize().reflect(new THREE.Vector3(0, 1, 0)).applyAxisAngle(new THREE.Vector3(1, 0, 0), 0.5);
assert.equal(trace(Pnear, Rsky, Pnear.length(), 20).hit, false, 'a ray into the sky keeps the sky reflection');
// A grazing ray just above the lake must not "hit" the lake further on (it mirrored last frame's water back into itself).
for (const ry of [0.004, 0.01, 0.02]) {
  const Pg = new THREE.Vector3(0, WATER_Y, -900), Rg = new THREE.Vector3(0, ry, -1).normalize();
  const g = trace(Pg, Rg, Pg.length(), 20);
  assert.ok(!g.hit || g.t > 1800, `grazing ray (R.y ${ry}) finds the cliff or nothing, never the water ${JSON.stringify(g)}`);
}
// The jet in front of the camera is not mirrored: with it stored as sky the cliff is still found behind it.
assert.ok(trace(P, R, P.length(), 20, true).hit, 'the own aircraft never blocks or enters the reflection');
console.log('water-reflections-test ok');
