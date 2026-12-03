import { PbfReader } from 'pbf';
import { VectorTile } from '@mapbox/vector-tile';
import { getTreeClimateVariant } from './treeclimate.js';
import { initTreesWasm, fillPolygonMask, rasterizeLineMask, scatterTrees, flushMask } from './trees-wasm.js';

const w = 512,
  lt = 3,
  ct = 1,
  Z = 2,
  ut = 4,
  Pt = 8,
  At = 16,
  mt = 32,
  dt = 64,
  Ct = Pt | At | mt | dt,
  NLC = 128, // treeless land cover: crops, meadow and pasture, open marsh, sand, rock, ice
  Ht = {
    motorway: 9,
    trunk: 8,
    primary: 6.5,
    secondary: 5.5,
    tertiary: 4.5,
    minor: 3.2,
    service: 2.6,
    rail: 3,
    raceway: 6,
    busway: 3,
    bus_guideway: 3,
  },
  Xt = new Set([
    'residential',
    'suburb',
    'neighbourhood',
    'cemetery',
    'school',
    'garden',
    'allotments',
    'grass',
    'village_green',
    'recreation_ground',
    'playground',
    'college',
    'university',
    'hospital',
  ]),
  $t = new Set(['pitch', 'stadium', 'track', 'quarry', 'railway', 'bus_station', 'parking', 'runway']);

// Preload the C11 WASM kernels at worker startup; non-fatal, the JS fallbacks
// in trees-wasm.js cover any load failure.
const wasmReady = initTreesWasm().catch(() => false);

function Jt(e, t) {
  const n = Math.ceil(t.W / lt),
    r = Math.ceil(t.H / lt),
    s = new Uint8Array(n * r);
  let tags = {};
  if (!e) return { mask: s, mw: n, mh: r, have: !1 };
  const i = new VectorTile(new PbfReader(new Uint8Array(e))),
    o = ((i.layers.landcover || i.layers.transportation || i.layers.building || { extent: 4096 }).extent || 4096) / 2,
    y = t.sx * o,
    c = t.sy * o,
    l = (h) => h.map((u) => u.map((g) => ({ x: ((g.x - y) / o) * n, y: ((g.y - c) / o) * r }))),
    captureTreeTags = (properties, kind) => {
      const candidate = {};
      for (const key of ['leaf_type', 'leaf_cycle', 'genus', 'species', 'natural', 'landuse', 'wood'])
        if (typeof properties[key] === 'string') candidate[key] = properties[key];
      if (kind === 'wood' && !candidate.natural) candidate.natural = 'wood';
      if (kind === 'forest' && !candidate.landuse) candidate.landuse = 'forest';
      if (kind === 'mangrove' && !candidate.wood) candidate.wood = 'mangrove';
      if (Object.keys(candidate).length >= Object.keys(tags).length) tags = candidate;
    },
    m = (h, u) => {
      const g = i.layers[h];
      if (g)
        for (let f = 0; f < g.length; f++) {
          const V = g.feature(f);
          u(V, V.properties);
        }
    };
  return (
    m('landcover', (h, u) => {
      if (h.type !== 3) return;
      const g = u.class,
        f =
          g === 'wood'
            ? ct
            : g === 'wetland'
              ? u.subclass === 'swamp' || u.subclass === 'mangrove'
                ? ct
                : NLC
              : g === 'grass'
                ? u.subclass === 'scrub'
                  ? ut
                  : NLC
                : g === 'farmland'
                  ? u.subclass === 'orchard' || u.subclass === 'plant_nursery'
                    ? Z
                    : NLC
                  : g === 'sand' || g === 'rock' || g === 'ice'
                    ? NLC
                    : 0;
      if (g === 'wood') captureTreeTags(u, 'wood');
      if (u.subclass === 'mangrove') captureTreeTags(u, 'mangrove');
      f && fillPolygonMask(s, n, r, l(h.loadGeometry()), f);
    }),
    m('landuse', (h, u) => {
      if (h.type === 3 && (u.class === 'forest' || u.class === 'wood'))
        captureTreeTags(u, u.class === 'wood' ? 'wood' : 'forest');
      h.type === 3 &&
        (u.class === 'forest' || u.class === 'wood'
          ? fillPolygonMask(s, n, r, l(h.loadGeometry()), ct)
          : Xt.has(u.class)
            ? fillPolygonMask(s, n, r, l(h.loadGeometry()), Z)
            : $t.has(u.class) && fillPolygonMask(s, n, r, l(h.loadGeometry()), dt));
    }),
    m('park', (h, u) => {
      h.type === 3 && (u.class === 'park' || u.class === 'garden') && fillPolygonMask(s, n, r, l(h.loadGeometry()), Z);
    }),
    m('water', (h) => {
      h.type === 3 && fillPolygonMask(s, n, r, l(h.loadGeometry()), Pt);
    }),
    m('building', (h) => {
      h.type === 3 && fillPolygonMask(s, n, r, l(h.loadGeometry()), At);
    }),
    m('aeroway', (h, u) => {
      const g = l(h.loadGeometry());
      if (h.type === 3) fillPolygonMask(s, n, r, g, dt);
      else if (h.type === 2) rasterizeLineMask(s, n, r, g, (u.class === 'runway' ? 25 : 12) / lt, dt);
    }),
    m('transportation', (h, u) => {
      if (u.brunnel === 'tunnel') return;
      const g = l(h.loadGeometry());
      if (h.type === 3) {
        u.class !== 'path' && fillPolygonMask(s, n, r, g, mt);
        return;
      }
      const f = Ht[String(u.class).replace(/_construction$/, '')];
      if (f && h.type === 2) rasterizeLineMask(s, n, r, g, f / lt, mt);
    }),
    { mask: flushMask(s), mw: n, mh: r, have: !0, tags }
  );
}
function Yt(e) {
  const t = new OffscreenCanvas(w, w),
    n = t.getContext('2d', { willReadFrequently: !0 }),
    r = new Uint8Array(4);
  let s = 0;
  for (let f = 0; f < 4; f++)
    e[f] && (n.drawImage(e[f], (f & 1) * 256, (f >> 1) * 256, 256, 256), e[f].close(), (r[f] = 1), s++);
  if (!s) return null;
  const i = performance.now(),
    a = n.getImageData(0, 0, w, w).data,
    o = w + 1,
    y = performance.now();
  self.prof2 = [i, y];
  const c = new Float64Array(o * o),
    l = new Float64Array(o * o),
    m = new Float32Array(w * w);
  for (let f = 0; f < w; f++) {
    let V = 0,
      v = 0;
    for (let E = 0; E < w; E++) {
      const L = (f * w + E) * 4,
        R = 0.299 * a[L] + 0.587 * a[L + 1] + 0.114 * a[L + 2];
      ((m[f * w + E] = R), (V += R), (v += R * R), (c[(f + 1) * o + E + 1] = c[f * o + E + 1] + V), (l[(f + 1) * o + E + 1] = l[f * o + E + 1] + v));
    }
  }
  const h = new Uint8Array(w * w),
    u = 2;
  for (let f = 0; f < w; f++) {
    const V = Math.max(0, f - u),
      v = Math.min(w, f + u + 1);
    for (let E = 0; E < w; E++) {
      if (!r[(f >> 8) * 2 + (E >> 8)]) continue;
      const L = (f * w + E) * 4,
        R = a[L],
        tt = a[L + 1],
        it = a[L + 2],
        A = m[f * w + E],
        D = Math.max(0, E - u),
        X = Math.min(w, E + u + 1),
        ot = (X - D) * (v - V),
        Mt = c[v * o + X] - c[V * o + X] - c[v * o + D] + c[V * o + D],
        z = l[v * o + X] - l[V * o + X] - l[v * o + D] + l[V * o + D],
        q = Mt / ot,
        xt = Math.sqrt(Math.max(0, z / ot - q * q)),
        et = tt >= R + 3 && tt >= it + 6,
        $ = A < 120 && (A < q * 0.92 || A < 75),
        nt = A < 58 && 2 * tt - R - it >= 0 && tt >= it + 2;
      // texture is always required: smooth dark green is a crop, a lawn or dark water, not a canopy of crowns
      ((et && $ && xt > 7) || (nt && xt > 5)) && (h[f * w + E] = 1);
    }
  }
  self.prof2.push(performance.now());
  const g = new Int32Array(o * o);
  for (let f = 0; f < w; f++) {
    let V = 0;
    for (let v = 0; v < w; v++) ((V += h[f * w + v]), (g[(f + 1) * o + v + 1] = g[f * o + v + 1] + V));
  }
  return { px: a, canopy: h, iC: g, known: r, S: o };
}
async function Qt(e) {
  try {
    await wasmReady;
  } catch {}
  const t = performance.now(),
    n = (e.x15 * 73856093) ^ (e.y15 * 19349663),
    { mask: r, mw: s, mh: i, tags: treeTags = {} } = Jt(e.vt, e),
    a = performance.now() - t,
    o = e.imgs ? Yt(e.imgs) : null,
    y = performance.now() - t,
    c = e.W,
    l = e.H,
    u = e.elev || 0,
    variant = getTreeClimateVariant(e.lat, e.lon, u, e.date || 172, treeTags),
    // jittered scatter, biome/elevation/mask filtering, spatial-hash spacing,
    // per-tree attributes and Float32 packing all run in C11 WASM (JS fallback)
    placed = scatterTrees({
      seed: n,
      W: c,
      H: l,
      cap: e.cap,
      lat: e.lat,
      elev: u,
      runways: e.runways || [],
      mask: r,
      mw: s,
      mh: i,
      img: o ? { px: o.px, canopy: o.canopy, iC: o.iC, known: o.known } : null,
      variant,
    }),
    te = performance.now() - t;
  return {
    count: placed.count,
    counts: placed.counts,
    pos: placed.pos,
    A: placed.A,
    C: placed.C,
    photo: !!o,
    vector: !!e.vt,
    prof: [a, y, te, te, ...(self.prof2 || []).map((d) => d - t)].map(Math.round),
    ms: performance.now() - t,
  };
}
self.onmessage = async (e) => {
  const t = e.data;
  try {
    const n = await Qt(t);
    self.postMessage({ id: t.id, ...n }, [n.pos.buffer, n.A.buffer, n.C.buffer]);
  } catch (n) {
    self.postMessage({ id: t.id, error: String((n && n.stack) || n) });
  }
};
