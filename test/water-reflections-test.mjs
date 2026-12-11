import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';

// Water (and wet ground) reflects the scene through screen-space reflections that reuse the
// previous frame: post.js stores half-res colour + view distance, terrain-shader.js marches the
// reflected ray against it, main.js hands over last frame's matrix and the camera's move.
const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const post = read('../src/post.js'), shader = read('../src/terrain-shader.js'), main = read('../src/main.js');

assert.match(post, /SSR_FS = `[\s\S]*depthSky\(d\) \? 6e4 : min\(depthW\(d\), 6e4\)/, 'sky stored beyond any reflection, inside half-float range');
assert.match(post, /this\.ssrRT = new THREE\.WebGLRenderTarget\(1, 1, \{ type: 1016/, 'half-float target');
assert.match(post, /const sw = Math\.max\(1, this\.w >> 1\), sh = Math\.max\(1, this\.h >> 1\);/, 'half resolution');
assert.match(post, /resolveDepthBuffer = !!\([^)]*this\.ssr/, 'MSAA depth is resolved for the copy');
assert.ok(post.indexOf("P('ssr copy')") > post.indexOf("n.setRenderTarget(this.sceneRT); n.render(t, e);"), 'copy runs after the scene pass');

assert.match(main, /post\.ssr = !!pq\.enabled && !isEco;/, 'Vibrant and Max only');
const on = main.indexOf('su.uSsrOn.value = post.ssr'), render = main.indexOf('post.render(scene, camera, cockpit ? cabinFirst : null, cockpit);', on), off = main.indexOf('su.uSsrOn.value = 0;', render);
assert.ok(on > 0 && render > on && off > render, 'reflections are on only for the main view (not the reflection probe or shadow passes)');
assert.match(main, /sd\.lengthSq\(\) < 250000/, 'off for a frame after a teleport or origin shift');

assert.match(shader, /vec4 ssr = ssrTrace\(vRel, Rf, dist\);/, 'open water');
assert.match(shader, /vec4 ssrW = ssrTrace\(vRel, Rw, dist\);/, 'wet ground and puddles');
assert.match(shader, /pow\(max\(textureLod\(uSsrTex, uv, 0\.0\)\.rgb, vec3\(0\.0\)\), vec3\(2\.2\)\)/, 'stored colour is sRGB-encoded');

// JS mirror of the march: from a lake 1 km out, a reflected ray finds a 300 m shore cliff 2 km behind,
// and a ray over open water finds nothing (sky reflection stays).
const cam = new THREE.PerspectiveCamera(60, 16 / 9, 1, 2e5); cam.position.set(0, 0, 0); cam.lookAt(0, -0.15, -1); cam.updateMatrixWorld(true);
const vp = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
const sceneAt = (uv) => { // view distance of what the camera sees at uv: a 300 m cliff face at z = -3000, else sky
  const ndc = new THREE.Vector3(uv.x * 2 - 1, uv.y * 2 - 1, 0.5).unproject(cam).normalize();
  const t = -3000 / ndc.z; const p = ndc.multiplyScalar(t);
  return ndc.z < 0 && p.y < 300 && p.y > -200 ? -p.z : 6e4;
};
const STEP = +shader.match(/lastT = t; t \*= ([0-9.]+);/)[1];
const trace = (P, R, dist, steps) => {
  let t = Math.max(2, dist * 0.012), lastT = 0;
  for (let i = 0; i < steps; i++) {
    const q = new THREE.Vector4(P.x + R.x * t, P.y + R.y * t, P.z + R.z * t, 1).applyMatrix4(vp);
    if (q.w <= 0.5) break;
    const uv = { x: q.x / q.w * 0.5 + 0.5, y: q.y / q.w * 0.5 + 0.5 };
    if (uv.x < 0 || uv.y < 0 || uv.x > 1 || uv.y > 1) break;
    const ws = sceneAt(uv);
    if (q.w > ws && q.w - ws < Math.max(3, (t - lastT) * 1.5 + ws * 0.004)) return { hit: true, t };
    lastT = t; t *= STEP;
  }
  return { hit: false };
};
const P = new THREE.Vector3(0, -150, -1000), V = P.clone().normalize(), R = V.clone().reflect(new THREE.Vector3(0, 1, 0));
const hit = trace(P, R, P.length(), 20);
assert.ok(hit.hit && hit.t > 1500 && hit.t < 4000, `Max (20 steps) reaches the cliff ${JSON.stringify(hit)}`);
assert.ok(trace(P, R, P.length(), 14).hit, 'Vibrant (14 steps) too');
const Pnear = new THREE.Vector3(0, -150, -400), Rsky = Pnear.clone().normalize().reflect(new THREE.Vector3(0, 1, 0)).applyAxisAngle(new THREE.Vector3(1, 0, 0), 0.5);
assert.equal(trace(Pnear, Rsky, Pnear.length(), 20).hit, false, 'a ray into the sky keeps the sky reflection');
console.log('water-reflections-test ok');
