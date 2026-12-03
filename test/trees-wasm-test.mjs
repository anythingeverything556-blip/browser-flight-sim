// Parity + speed benchmark for the C11/WASM tree rasterizer kernels.
// Verifies that the compiled wasm32-freestanding module (native/c-trees) and
// the pure-JS reference in src/trees-wasm.js agree bit-for-bit on polygon,
// line and forest-scatter workloads, and measures the JS vs WASM speedup.
import assert from 'node:assert/strict';
import {
  initTreesWasm,
  isTreesWasmReady,
  treesWasmInfo,
  fillPolygonMask,
  rasterizeLineMask,
  scatterTrees,
  fillPolygonJS,
  rasterizeLinesJS,
  scatterJS,
  flushMask,
} from '../src/trees-wasm.js';

const rngFactory = (seed = 1) => {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
};

// 1. Loader: the C11 WASM backend must be active in Node.
assert.equal(await initTreesWasm(), true, 'initTreesWasm() loads the compiled module');
assert.equal(isTreesWasmReady(), true, 'isTreesWasmReady() true after init');
const info = treesWasmInfo();
assert.equal(info.backend, 'wasm', `backend is wasm (info: ${JSON.stringify(info)})`);
assert.ok(info.exports.includes('tr_fill_poly') && info.exports.includes('tr_lines') && info.exports.includes('tr_scatter'), 'kernels exported');
console.log(`PASS wasm loaded: version=${info.version} bytes=${info.wasmBytes} pages=${info.memoryPages}`);

// 2. Polygon parity: concave, holes, self-intersections, edge clipping, degenerates.
{
  const ring = (n, cx, cy, radii, phase = 0) =>
    Array.from({ length: n }, (_, i) => {
      const a = (i / n) * Math.PI * 2 + phase;
      const r = typeof radii === 'number' ? radii : radii(i);
      return { x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r };
    });

  const cases = [
    { name: 'concave star', rings: [ring(24, 90, 90, (i) => (i % 2 ? 25 : 70))], flag: 1 },
    { name: 'two holes', rings: [ring(40, 80, 80, 78), ring(12, 60, 70, 12), ring(9, 100, 60, 9)], flag: 1 },
    { name: 'hole inside hole (even-odd nesting)', rings: [ring(30, 90, 90, 80), ring(20, 90, 90, 50), ring(10, 90, 90, 22)], flag: 2 },
    { name: 'bowtie self-intersecting', rings: [[{ x: 10, y: 10 }, { x: 150, y: 150 }, { x: 150, y: 10 }, { x: 10, y: 150 }]], flag: 64 },
    { name: 'clipped by mask edges', rings: [ring(30, 20, 20, 60), ring(30, 170, 165, 55)], flag: 128 },
    { name: 'degenerate point', rings: [[{ x: 42, y: 42 }, { x: 42, y: 42 }, { x: 42, y: 42 }]], flag: 8 },
    { name: 'degenerate line ring', rings: [[{ x: 5, y: 5 }, { x: 100, y: 100 }]], flag: 16 },
    { name: 'outside mask', rings: [ring(16, -30, -30, 45)], flag: 32 },
  ];
  for (const c of cases) {
    const mw = 171, mh = 171, seedMask = 8;
    const a = new Uint8Array(mw * mh).fill(seedMask);
    const b = new Uint8Array(mw * mh).fill(seedMask);
    fillPolygonMask(a, mw, mh, c.rings, c.flag);
    fillPolygonJS(b, mw, mh, c.rings, c.flag);
    flushMask(a);
    let diff = 0;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diff++;
    assert.equal(diff, 0, `polygon parity: ${c.name} (${diff} differing bytes)`);
  }
  // sequential fills accumulate flags exactly like the worker's Jt pass
  const mw = 200, mh = 200;
  const a = new Uint8Array(mw * mh), b = new Uint8Array(mw * mh);
  const seq = [
    [ring(50, 100, 100, (i) => (i % 3 ? 40 : 95)), 1],
    [ring(30, 140, 60, 30), 2],
    [[{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 3 }, { x: 0, y: 3 }], 32],
  ];
  for (const [rings, flag] of seq) {
    fillPolygonMask(a, mw, mh, rings, flag);
    fillPolygonJS(b, mw, mh, rings, flag);
  }
  flushMask(a);
  assert.deepEqual([...a], [...b], 'sequential multi-feature fill parity');
  console.log(`PASS polygon parity: ${cases.length} complex cases + sequential fills, 0 differing bytes`);
}

// 3. Line parity: radii buffers, zero-length segments, clipping.
{
  const rng = rngFactory(77);
  const cases = [];
  for (let i = 0; i < 24; i++) {
    const n = 2 + ((rng() * 12) | 0);
    const pts = Array.from({ length: n }, () => ({ x: rng() * 220 - 20, y: rng() * 220 - 20 }));
    if (i % 5 === 0) pts[1] = { ...pts[0] }; // zero-length segment
    const radius = [0.5, 1, 2.6, 4.5, 8, 25][i % 6];
    cases.push({ pts, radius, flag: [1, 32, 64][i % 3] });
  }
  const mw = 171, mh = 171;
  const a = new Uint8Array(mw * mh), b = new Uint8Array(mw * mh);
  for (const c of cases) {
    rasterizeLineMask(a, mw, mh, [c.pts], c.radius, c.flag);
    rasterizeLinesJS(b, mw, mh, [c.pts], [c.radius], [c.flag]);
  }
  flushMask(a);
  let diff = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diff++;
  assert.equal(diff, 0, `line parity (${diff} differing bytes)`);
  // multi-polyline batch in one call (roads feature with several ways)
  const batch = Array.from({ length: 6 }, () => Array.from({ length: 4 }, () => ({ x: rng() * 171, y: rng() * 171 })));
  const c1 = new Uint8Array(mw * mh), c2 = new Uint8Array(mw * mh);
  rasterizeLineMask(c1, mw, mh, batch, 3.2, 32);
  rasterizeLinesJS(c2, mw, mh, batch, [3.2, 3.2, 3.2, 3.2, 3.2, 3.2], [32, 32, 32, 32, 32, 32]);
  flushMask(c1);
  diff = 0;
  for (let i = 0; i < c1.length; i++) if (c1[i] !== c2[i]) diff++;
  assert.equal(diff, 0, 'batched line parity');
  console.log(`PASS line parity: ${cases.length} radii cases + batched polylines, 0 differing bytes`);
}

// 4. Scatter parity: mask/runway/biome filtering, imagery canopy, spacing, packing.
{
  const synthImg = (rng, known = [1, 1, 0, 0]) => {
    const px = new Uint8ClampedArray(512 * 512 * 4);
    const canopy = new Uint8Array(512 * 512);
    for (let y = 0; y < 512; y++)
      for (let x = 0; x < 512; x++) {
        const i = y * 512 + x;
        const blob = (x - 160) * (x - 160) + (y - 300) * (y - 300) < 130 * 130;
        const stripe = ((x / 7) | 0) % 3 === 0;
        canopy[i] = (blob && stripe) || (x % 211 < 12 && y % 97 < 30) ? 1 : 0;
        px[i * 4] = blob ? 34 + rng() * 30 : 120 + rng() * 60;
        px[i * 4 + 1] = blob ? 70 + rng() * 80 : 110 + rng() * 60;
        px[i * 4 + 2] = blob ? 30 + rng() * 40 : 90 + rng() * 50;
        px[i * 4 + 3] = 255;
      }
    const iC = new Int32Array(513 * 513);
    for (let y = 0; y < 512; y++) {
      let row = 0;
      for (let x = 0; x < 512; x++) {
        row += canopy[y * 512 + x];
        iC[(y + 1) * 513 + x + 1] = iC[y * 513 + x + 1] + row;
      }
    }
    return { px, canopy, iC, known: Uint8Array.from(known) };
  };

  const synthMask = (mw, mh, rng) => {
    const mask = new Uint8Array(mw * mh);
    for (let i = 0; i < mask.length; i++) {
      const r = rng();
      mask[i] = r < 0.42 ? 1 : r < 0.5 ? 2 : r < 0.58 ? 4 : r < 0.64 ? 8 : r < 0.7 ? 16 : r < 0.78 ? 32 : r < 0.82 ? 64 : r < 0.9 ? 128 : 0;
    }
    return mask;
  };

  const variants = {
    temperate: { biome: 'temperate-broadleaf', heightScale: 1, crownScale: 1, densityFactor: 1, seasonalFactor: 0.93, color: [1.18, 1.18, 0.94], shapeIndex: 0 },
    boreal: { biome: 'boreal-conifer', heightScale: 0.9, crownScale: 0.84, densityFactor: 0.88, seasonalFactor: 1, color: [1.02, 1.16, 0.9], shapeIndex: 1 },
    desert: { biome: 'desert-scrub', heightScale: 0.68, crownScale: 0.82, densityFactor: 0.58, seasonalFactor: 1, color: [1.24, 1.18, 0.9], shapeIndex: 1 },
    savanna: { biome: 'savanna', heightScale: 1, crownScale: 1.16, densityFactor: 0.82, seasonalFactor: 0.8, color: [1.25, 1.18, 0.88], shapeIndex: 0 },
  };

  const scenes = [
    { name: 'forest tile, no imagery, big cap', W: 1200, H: 1000, cap: 4000, lat: 39.1, elev: 0, img: null, runways: [] },
    { name: 'imagery canopy + runways', W: 900, H: 900, cap: 900, lat: 45, elev: 150, img: synthImg(rngFactory(11)), runways: [[100, -50, 0.7071067811865476, 0.7071067811865476, 30, 400], [-200, 150, 1, 0, 45, 300]] },
    { name: 'boreal, high elevation, full imagery', W: 1500, H: 1500, cap: 6000, lat: 61, elev: 900, img: synthImg(rngFactory(23), [1, 1, 1, 1]), runways: [] },
    { name: 'savanna, small cap (A=7 grid)', W: 700, H: 700, cap: 400, lat: 0.5, elev: 0, img: null, runways: [] },
    { name: 'tropical near equator', W: 1100, H: 800, cap: 2500, lat: -3, elev: 40, img: synthImg(rngFactory(31), [0, 1, 1, 0]), runways: [] },
    { name: 'mid-latitude winter desert', W: 800, H: 800, cap: 1200, lat: 25, elev: 0, img: synthImg(rngFactory(41)), runways: [[0, 0, 0, 1, 20, 250]] },
  ];
  const eqF32 = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  const eqU8 = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

  for (const scene of scenes) {
    const rng = rngFactory(99);
    const mw = Math.ceil(scene.W / 3), mh = Math.ceil(scene.H / 3);
    const mask = synthMask(mw, mh, rng);
    for (const [key, variant] of Object.entries(variants)) {
      const params = {
        seed: (scene.W * 73856093) ^ (scene.H * 19349663),
        W: scene.W, H: scene.H, cap: scene.cap, lat: scene.lat, elev: scene.elev,
        runways: scene.runways, mask, mw, mh, img: scene.img, variant,
      };
      const a = scatterTrees(params);
      const b = scatterJS(params);
      assert.equal(a.count, b.count, `${scene.name}/${key}: count ${a.count} vs ${b.count}`);
      assert.deepEqual(a.counts, b.counts, `${scene.name}/${key}: per-class counts`);
      assert.ok(eqF32(a.pos, b.pos), `${scene.name}/${key}: pos buffers bit-identical`);
      assert.ok(eqF32(a.A, b.A), `${scene.name}/${key}: attribute buffers bit-identical`);
      assert.ok(eqU8(Uint8Array.from(a.C), b.C), `${scene.name}/${key}: color buffers bit-identical`);
    }
  }
  // determinism: same input twice -> same output
  const rng = rngFactory(5);
  const mw = 400, mh = 400;
  const mask = synthMask(mw, mh, rng);
  const p = { seed: 4242, W: 1200, H: 1200, cap: 5000, lat: 47, elev: 0, runways: [], mask, mw, mh, img: null, variant: variants.temperate };
  const r1 = scatterTrees(p), r2 = scatterTrees(p);
  assert.ok(eqF32(r1.pos, r2.pos) && eqU8(Uint8Array.from(r1.C), r2.C), 'scatter is deterministic');
  console.log(`PASS scatter parity: ${scenes.length} scenes x ${Object.keys(variants).length} biomes, counts and buffers bit-identical`);
}

// 5. Benchmark: city/forest mask rasterization + 20k-candidate scatter, JS vs C11 WASM.
{
  const rng = rngFactory(1234);
  const mw = 512, mh = 512;
  const mkMask = () => new Uint8Array(mw * mh);
  const polygons = [];
  for (let i = 0; i < 500; i++) {
    const cx = rng() * mw, cy = rng() * mh;
    const outer = Array.from({ length: 8 + ((rng() * 20) | 0) }, (_, k) => {
      const a = (k / 20) * Math.PI * 2;
      const r = 8 + rng() * 55;
      return { x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r };
    });
    const rings = [outer];
    if (i % 3 === 0) {
      rings.push(Array.from({ length: 10 }, (_, k) => {
        const a = (k / 10) * Math.PI * 2;
        return { x: cx + Math.cos(a) * (5 + rng() * 12), y: cy + Math.sin(a) * (5 + rng() * 12) };
      }));
    }
    polygons.push({ rings, flag: [1, 2, 4, 8, 16, 64][i % 6] });
  }
  const roads = [];
  for (let i = 0; i < 300; i++) {
    const pts = Array.from({ length: 3 + ((rng() * 6) | 0) }, () => ({ x: rng() * mw, y: rng() * mh }));
    roads.push({ pts, radius: [1, 1.07, 1.83, 2.17, 3, 1.07][i % 6] });
  }

  const bench = (fn, reps = 5) => {
    fn(); // warmup
    let best = Infinity;
    for (let i = 0; i < reps; i++) {
      const t = performance.now();
      fn();
      best = Math.min(best, performance.now() - t);
    }
    return best;
  };

  const jsRaster = () => {
    const mask = mkMask();
    for (const p of polygons) fillPolygonJS(mask, mw, mh, p.rings, p.flag);
    for (const r of roads) rasterizeLinesJS(mask, mw, mh, [r.pts], [r.radius], [32]);
    return mask;
  };
  const wasmRaster = () => {
    const mask = mkMask();
    for (const p of polygons) fillPolygonMask(mask, mw, mh, p.rings, p.flag);
    for (const r of roads) rasterizeLineMask(mask, mw, mh, [r.pts], r.radius, 32);
    return flushMask(mask);
  };
  const jsMs = bench(jsRaster);
  const wasmMs = bench(wasmRaster);
  const maskJs = jsRaster(), maskW = wasmRaster();
  let diff = 0;
  for (let i = 0; i < maskJs.length; i++) if (maskJs[i] !== maskW[i]) diff++;
  assert.equal(diff, 0, `benchmark raster parity (${diff} differing bytes)`);
  const rasterSpeedup = jsMs / wasmMs;
  assert.ok(rasterSpeedup > 1, `wasm rasterization faster than JS (${rasterSpeedup.toFixed(1)}x)`);

  const img = synthBenchImg(rngFactory(7));
  const W = 1600, H = 1600, cap = 20000;
  const smw = Math.ceil(W / 3), smh = Math.ceil(H / 3);
  const forestMask = new Uint8Array(smw * smh);
  for (let i = 0; i < forestMask.length; i++) {
    const r = rng();
    forestMask[i] = r < 0.55 ? 1 : r < 0.65 ? 2 : r < 0.7 ? 4 : r < 0.76 ? 32 : r < 0.8 ? 64 : r < 0.88 ? 128 : 0;
  }
  const params = {
    seed: (W * 73856093) ^ (H * 19349663),
    W, H, cap, lat: 47.5, elev: 120,
    runways: [[200, -100, 0.7071067811865476, 0.7071067811865476, 40, 600]],
    mask: forestMask, mw: smw, mh: smh, img,
    variant: { biome: 'temperate-broadleaf', heightScale: 1, crownScale: 1, densityFactor: 1, seasonalFactor: 0.9, color: [1.18, 1.18, 0.94], shapeIndex: 0 },
  };
  const a = scatterTrees(params);
  const b = scatterJS(params);
  assert.equal(a.count, b.count, `scatter benchmark count ${a.count} vs ${b.count}`);
  const eqF32 = (x, y) => x.length === y.length && x.every((v, i) => v === y[i]);
  assert.ok(eqF32(a.pos, b.pos), 'scatter benchmark buffers bit-identical');
  const jsScatterMs = bench(() => scatterJS(params), 3);
  const wasmScatterMs = bench(() => scatterTrees(params), 3);
  const scatterSpeedup = jsScatterMs / wasmScatterMs;
  assert.ok(scatterSpeedup > 1, `wasm scatter faster than JS (${scatterSpeedup.toFixed(1)}x)`);

  console.log(`BENCH rasterize 500 polygons + 300 roads (${mw}x${mh} mask): JS ${jsMs.toFixed(1)} ms vs WASM ${wasmMs.toFixed(1)} ms -> ${rasterSpeedup.toFixed(1)}x`);
  console.log(`BENCH scatter 20000-candidate forest tile (${W}x${H}, cap ${cap}, ${a.count} placed): JS ${jsScatterMs.toFixed(1)} ms vs WASM ${wasmScatterMs.toFixed(1)} ms -> ${scatterSpeedup.toFixed(1)}x`);
}

function synthBenchImg(rng) {
  const px = new Uint8ClampedArray(512 * 512 * 4);
  const canopy = new Uint8Array(512 * 512);
  for (let y = 0; y < 512; y++)
    for (let x = 0; x < 512; x++) {
      const i = y * 512 + x;
      canopy[i] = ((x * 13 + y * 7) % 53) < 34 ? 1 : 0;
      px[i * 4] = canopy[i] ? 30 + rng() * 50 : 100 + rng() * 80;
      px[i * 4 + 1] = canopy[i] ? 60 + rng() * 90 : 100 + rng() * 70;
      px[i * 4 + 2] = canopy[i] ? 25 + rng() * 40 : 80 + rng() * 60;
      px[i * 4 + 3] = 255;
    }
  const iC = new Int32Array(513 * 513);
  for (let y = 0; y < 512; y++) {
    let row = 0;
    for (let x = 0; x < 512; x++) {
      row += canopy[y * 512 + x];
      iC[(y + 1) * 513 + x + 1] = iC[y * 513 + x + 1] + row;
    }
  }
  return { px, canopy, iC, known: Uint8Array.from([1, 1, 1, 1]) };
}

console.log('PASS trees-wasm: C11 WASM active, bit-exact parity, and speedup verified');
