// Buildings: per-frame upload budget (tile buffers + roof atlases) and ranged refits, driven through the real methods with a stub renderer.
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { PbfWriter } from 'pbf';
import { decodeBuildingTile } from '../src/buildings-worker.js';
import { initBuildingsWasm } from '../src/buildings-wasm.js';
import { buildingBoxes } from '../src/buildcollide.js';
import { ATMOS_UNIFORMS } from '../src/atmos.js';
globalThis.OffscreenCanvas ??= class { constructor(w, h) { this.width = w; this.height = h; } getContext() { return new Proxy({}, { get: () => () => ({}) }); } };
const { Buildings } = await import('../src/buildings.js');

const MB = 2 ** 20;
const tileOf = (key, dist, verts) => {
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(verts * 3), 3));
  const mesh = new THREE.Mesh(g); mesh.visible = false;
  return { key, dist, mesh, sited: true, uploaded: false, state: 'ready' };
};
const mk = () => { const b = Object.create(Buildings.prototype); Object.assign(b, { tiles: new Map(), atlases: new Map(), texQ: [], stats: {}, uploadBudget: 8 * MB, renderer: { inited: [], initTexture(t) { this.inited.push(t); } } }); b.mesh = null; return b; };
const t = (n, f) => { try { f(); console.log('PASS ', n); } catch (e) { console.error('FAIL ', n, '\n', e); process.exit(1); } };

t('building material excludes shadow maps from roofs but keeps wall shadows', () => {
  const b = new Buildings(new THREE.Scene(), {}, {}, {}), material = b._material();
  const shader = { uniforms: {}, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader };
  material.onBeforeCompile(shader, {});
  assert.match(shader.fragmentShader, /bool isRoof = vBf\.x < -0\.5/);
  assert.match(shader.fragmentShader, /if \(!isRoof\)\s*\{\s*mat3 iv = transpose\(mat3\(viewMatrix\)\); float ws = worldShadow\(/);
  assert.match(shader.fragmentShader, /reflectedLight\.directDiffuse \*= ws; reflectedLight\.directSpecular \*= ws;/);
  assert.doesNotMatch(shader.fragmentShader, /cloudShade\(|uCsTex/);
  assert.match(shader.fragmentShader, /reflectedLight\.indirectDiffuse \+= diffuseColor\.rgb \* flashIllumination\(vBWPos\)/);
  assert.equal(shader.uniforms.uFlashA, ATMOS_UNIFORMS.uFlashA, 'buildings use the shared camera-relative flash positions');
  material.dispose(); b.blank.dispose(); b.casterMat.dispose();
});

t('tile buffers upload nearest first, within the byte budget, at least one tile per frame', () => {
  const b = mk(); const big = 400000; // 4.8 MB of positions each
  for (const [k, d] of [['a', 300], ['b', 100], ['c', 200]]) b.tiles.set(k, tileOf(k, d, big));
  b._uploads(); assert.deepEqual([...b.tiles.values()].map((x) => x.mesh.visible), [false, true, false]);
  b._uploads(); assert.deepEqual([...b.tiles.values()].map((x) => x.mesh.visible), [false, true, true]);
  b._uploads(); assert.ok([...b.tiles.values()].every((x) => x.mesh.visible));
  const huge = tileOf('h', 1, 3e6); b.tiles.set('h', huge); b._uploads(); assert.ok(huge.mesh.visible, 'one oversized tile still goes');
});
t('small tiles share one frame', () => {
  const b = mk(); for (let i = 0; i < 6; i++) b.tiles.set('s' + i, tileOf('s' + i, i, 100000)); b._uploads();
  assert.ok([...b.tiles.values()].every((x) => x.mesh.visible)); assert.ok(b.stats.uploadMB < 8);
});
t('budget-evicted tiles do not churn after the retry timer unless geometry can fit', () => {
  const b = mk();
  Object.assign(b, { budgetDeferred: new Map(), triBudget: 100, radius: 5000, schedT: 1000,
    _dist: () => 300, _drop(tile) { this.tiles.delete(tile.key); } });
  const near = tileOf('near', 10, 1), far = tileOf('7/8', 300, 1);
  near.tris = 100; far.tris = 80; b.tiles.set(near.key, near); b.tiles.set(far.key, far);
  b._evict();
  assert.equal(b.budgetDeferred.get('7/8').tris, 80);
  b.schedT += 60000; b._tile(7, 8, 0, 0);
  assert.equal(b.tiles.has('7/8'), false, 'still over budget after the timer');
  near.tris = 20; b._tile(7, 8, 0, 0);
  assert.equal(b.tiles.has('7/8'), true, 'retry when enough geometry was removed');
  b.tiles.delete('7/8'); b.budgetDeferred.set('7/8', { dist: 500, tris: 80, budget: 100, until: b.schedT + 20000 });
  near.tris = 100; b._tile(7, 8, 0, 0);
  assert.equal(b.tiles.has('7/8'), true, 'approaching retries even before the timer');
  b.tiles.delete('7/8'); b.budgetDeferred.set('7/8', { dist: 300, tris: 80, budget: 99, until: b.schedT + 20000 });
  b._tile(7, 8, 0, 0);
  assert.equal(b.tiles.has('7/8'), true, 'a changed budget retries immediately');
});
t('roof atlases are pre-uploaded under the same budget, and shown only once uploaded', () => {
  const b = mk(); const own = { uRoof: { value: null }, uImg: { value: 0 } };
  const mkT = (k, d) => { const x = tileOf(k, d, 10); x.uploaded = true; x.mesh.material = { userData: { own } }; b.tiles.set(k, x); return x; };
  const t1 = mkT('p', 5), t2 = mkT('q', 9);
  const a1 = { tex: {}, key: 'p', bytes: 6 * MB, ready: !1 }, a2 = { tex: {}, key: 'q', bytes: 6 * MB, ready: !1 };
  b.atlases.set('p', a1); b.atlases.set('q', a2); b._attach(t2, a2); b._attach(t1, a1);
  assert.equal(own.uImg.value, 0, 'not shown before upload');
  b._uploads(); assert.deepEqual(b.renderer.inited, [a1.tex], 'nearest first, second waits'); assert.equal(own.uRoof.value, a1.tex); assert.equal(own.uImg.value, 0, 'starts its fade after upload');
  b._uploads(); assert.deepEqual(b.renderer.inited, [a1.tex, a2.tex]); assert.equal(b.texQ.length, 0);
});
t('a dropped owner or evicted atlas is not uploaded', () => {
  const b = mk(); const x = tileOf('z', 1, 10); x.uploaded = true; x.mesh.material = { userData: { own: { uRoof: {}, uImg: {} } } }; b.tiles.set('z', x);
  const a = { tex: {}, key: 'z', bytes: MB, ready: !1 }; b.atlases.set('z', a); b._attach(x, a); b.atlases.delete('z'); b._uploads(); assert.equal(b.renderer.inited.length, 0);
});
t('without a renderer atlases attach immediately (old path)', () => {
  const b = mk(); b.renderer = null; const own = { uRoof: { value: null }, uImg: { value: 0 } }; const x = tileOf('y', 1, 10); x.mesh.material = { userData: { own } };
  const a = { tex: {}, key: 'y', bytes: MB, ready: !1 }; b._attach(x, a); assert.equal(own.uImg.value, 1);
});
t('refit of an uploaded tile adds update ranges only for moved buildings; first upload sends everything', () => {
  const b = mk(); const nb = 10, per = 36;
  const mkRefit = (uploaded) => {
    const tl = tileOf('r', 1, nb * per); tl.uploaded = uploaded; tl.count = nb; tl.W = tl.H = 100;
    tl.bStart = Array.from({ length: nb }, (_, i) => i * per); tl.bCount = new Array(nb).fill(per); tl.base = new Float32Array(nb);
    tl.bInfo = new Float32Array(nb * 6); for (let i = 0; i < nb; i++) tl.bInfo.set([i, i, i + 1, i + 1, 0, 0].slice(0, 6), i * 6);
    tl.grid = new Float32Array(1 << 16).fill(0); tl.mesh.geometry.attributes.position.array.fill(1); return tl;
  };
  const tl = mkRefit(true); tl.base.fill(0); tl.grid.fill(0); tl.grid[0] = 0;
  const pos = tl.mesh.geometry.attributes.position; tl.grid.fill(5); tl.base.fill(5); tl.base[2] = 0; tl.base[3] = 0; tl.base[7] = 0;
  b._applyHeights(tl); assert.ok(pos.updateRanges.length >= 1, 'ranges used'); assert.equal(pos.updateRanges.reduce((s, r) => s + r.count, 0), 3 * per * 3, 'three buildings');
  assert.equal(pos.updateRanges[0].start, 2 * per * 3); assert.equal(pos.updateRanges[0].count, 2 * per * 3, 'adjacent buildings merged');
  const fresh = mkRefit(false); fresh.grid.fill(5); b._applyHeights(fresh); assert.equal(fresh.mesh.geometry.attributes.position.updateRanges.length, 0); assert.equal(fresh.mesh.visible, false, 'stays hidden until the upload queue releases it');
});
t('upload allocation counts the index buffer as well as vertex attributes', () => {
  const b=mk(), tl=tileOf('indexed',1,4);
  tl.mesh.geometry.setIndex([0,1,2,0,2,3]);
  assert.equal(b._geoBytes(tl),4*3*4+6*2);
});
t('roof upgrade retains resident image until replacement upload and frees each bitmap exactly once', () => {
  const b = mk(); b.texBytes = 0;
  const tile = tileOf('m',1,10), own = { uRoof:{value:null}, uImg:{value:0} };
  tile.uploaded = true; tile.mesh.material = {userData:{own}}; b.tiles.set('m',tile);
  b.renderer.initTexture = tex => tex.onUpdate?.();
  const arrive = (id,z) => {
    const bitmap = { count:0, close(){this.count++;} };
    b.imgJob = { id, t:tile }; b._atlas({id,z,bitmap});
    return bitmap;
  };
  const first = arrive(1,15); b._uploads(); assert.equal(first.count,1);
  const initial = tile.atlas, events = [];
  initial.tex.addEventListener('dispose', () => events.push('old disposed'));
  const at = tile.atlasAt; own.uImg.value = 1;
  const replaced = arrive(2,16), final = arrive(3,17);
  assert.equal(replaced.count,1, 'superseded pending bitmap closed');
  assert.equal(final.count,0); assert.equal(own.uRoof.value,initial.tex); assert.deepEqual(events,[]);
  assert.equal(b.texBytes,tile.atlas.bytes + initial.bytes);
  b._uploads();
  assert.equal(final.count,1); assert.equal(first.count,1); assert.deepEqual(events,['old disposed']);
  assert.equal(own.uRoof.value,tile.atlas.tex); assert.equal(own.uImg.value,1); assert.equal(tile.atlasAt,at);
  assert.equal(b.texBytes,tile.atlas.bytes);
});
t('Dubai roof detail upgrades only the containing tile on capable GPUs and shows the standard atlas first', () => {
  const b = mk(), posts = [];
  Object.assign(b, { facReady: true, terrain: { stats: { imgWait: 0 } }, _ac: [25.2, 55.27],
    _ensureImagery: () => true, imgWorker: { postMessage: msg => posts.push(msg) }, imgId: 0, imgJob: null });
  b.renderer.capabilities = { maxTextureSize: 4096 };
  const a = tileOf('inside', 0, 3), near = tileOf('near', 100, 3);
  Object.assign(a, { x: 1, y: 2, imgRetry: 0 }); Object.assign(near, { x: 2, y: 2, imgRetry: 0 });
  b.tiles.set(a.key, a); b.tiles.set(near.key, near);
  b._imgPump();
  assert.equal(a.want, 18); assert.equal(near.want, 17); assert.equal(posts.at(-1).z, 17, 'load standard roof first');
  a.atlas = { z: 17 }; near.atlas = { z: 17 }; b.imgJob = null;
  b._imgPump(); assert.equal(posts.at(-1).z, 18, 'upgrade in background');
  b.imgJob = null; b.renderer.capabilities.maxTextureSize = 2048;
  b._imgPump(); assert.equal(a.want, 17, 'small GPU textures use existing path');
  b.renderer.capabilities.maxTextureSize = 4096; b._ac = [47.4, 8.5];
  b._imgPump(); assert.equal(a.want, 17, 'outside Dubai uses existing path');
});
t('initial terrain fitting yields between chunks without showing partially placed buildings', () => {
  const b = mk();
  const make = () => {
    const count = 96, per = 12, tile = tileOf('chunk', 0, count * per);
    Object.assign(tile, { uploaded: false, sited: false, count, W: 100, H: 100,
      bStart: Uint32Array.from({length: count}, (_, i) => i * per), bCount: new Uint32Array(count).fill(per),
      bInfo: new Float32Array(count * 6), base: new Float32Array(count), grid: new Float32Array(33 * 33).fill(7), fineAtStart: true });
    return tile;
  };
  const chunk = make(), all = make();
  assert.equal(b._applyHeights(chunk, -1), false);
  assert.equal(chunk.sitWork.next, 32);
  assert.equal(chunk.sited, false); assert.equal(chunk.mesh.visible, false); assert.equal(chunk.cb, undefined);
  assert.equal(chunk.base[31], 7); assert.equal(chunk.base[32], 0);
  assert.equal(b._applyHeights(chunk, -1), false);
  assert.equal(chunk.sitWork.next, 64);
  assert.equal(b._applyHeights(chunk, -1), true);
  assert.equal(b._applyHeights(all), true);
  assert.deepEqual(chunk.mesh.geometry.attributes.position.array, all.mesh.geometry.attributes.position.array);
  assert.deepEqual(chunk.base, all.base); assert.equal(chunk.sited, true); assert.equal(chunk.mesh.visible, false);
  const cached = chunk.cb, max = chunk.cbMaxY;
  assert.strictEqual(buildingBoxes(chunk), cached, 'approaching uses precomputed collision cache');
  chunk.cb = null;
  assert.deepEqual(buildingBoxes(chunk), cached, 'precomputed boxes match full collider calculation');
  assert.equal(chunk.cbMaxY, max);
});
t('preset roof cap avoids oversized atlases', () => {
  const b = mk(), posts = [];
  Object.assign(b, { facReady: true, terrain: { stats: { imgWait: 0 } }, _ac: [25.2, 55.27], roofMaxZoom: 16,
    _ensureImagery: () => true, imgWorker: { postMessage: msg => posts.push(msg) }, imgId: 0, imgJob: null });
  b.renderer.capabilities = { maxTextureSize: 4096 };
  const a = tileOf('inside', 0, 3); Object.assign(a, { x: 1, y: 2, imgRetry: 0 }); b.tiles.set(a.key, a);
  b._imgPump(); assert.equal(a.want, 16); assert.equal(posts.at(-1).z, 16);
  b.roofMaxZoom = 17; b.imgJob = null; b._imgPump(); assert.equal(a.want, 17); assert.equal(posts.at(-1).z, 17);
});
await initBuildingsWasm();
t('distant explicit-shape buildings keep their shell while omitting tiny roof fixtures', () => {
  const p = new PbfWriter();
  p.writeMessage(3, (_, w) => {
    w.writeStringField(1, 'building');
    w.writeMessage(2, (_, f) => {
      f.writePackedVarint(2, [0, 0, 1, 1]); f.writeVarintField(3, 3);
      f.writePackedVarint(4, [9, 2000, 2000, 26, 500, 0, 0, 500, 499, 0, 15]);
    }, null);
    w.writeStringField(3, 'height'); w.writeStringField(3, 'roof_shape');
    w.writeMessage(4, (_, v) => v.writeVarintField(4, 30), null);
    w.writeMessage(4, (_, v) => v.writeStringField(1, 'flat'), null);
    w.writeVarintField(5, 4096); w.writeVarintField(15, 2);
  }, null);
  const input = { buf: p.finish(), W: 2000, H: 2000, src: 'overture', runways: [], maxTris: 260000, lat: 25.2, lon: 55.27 };
  const near = decodeBuildingTile({ ...input, ac: [0, 0] }), far = decodeBuildingTile({ ...input, ac: [5000, 5000] });
  assert.equal(near.count, 1); assert.equal(far.count, 1); assert.deepEqual(near.bInfo, far.bInfo);
  assert.ok(far.verts < near.verts); assert.ok(far.verts >= 30, 'walls and roof retained');
});
console.log('all buildings upload tests passed'); process.exit(0);
