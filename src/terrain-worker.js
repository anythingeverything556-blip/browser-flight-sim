import { PbfReader } from 'pbf';
import { VectorTile } from '@mapbox/vector-tile';
import { SOURCES, isBlank } from './imagery-sources.js';
import { terrariumToHeights } from './terrain-dem.js';

const xb = 2521,
  Mb = 2463699343;
function wb(s) {
  if (s.byteLength !== xb) return !1;
  const t = new Uint8Array(s);
  let e = 2166136261;
  for (let n = 0; n < t.length; n++) ((e ^= t[n]), (e = Math.imul(e, 16777619) >>> 0));
  return e === Mb;
}
const fs = 256,
  bb = 14,
  Sb = 'https://tiles.openfreemap.org/planet';
let Pl = null;
function Tb() {
  return (
    Pl ||
      (Pl = fetch(Sb, { mode: 'cors', signal: AbortSignal.timeout(10000) })
        .then((s) => s.json())
        .then((s) => s.tiles[0])
        .catch((s) => {
          throw ((Pl = null), s);
        })),
    Pl
  );
}
const Ds = new Map();
function Ab(s, t, e) {
  const n = `${s}/${t}/${e}`;
  let i = Ds.get(n);
  return i
    ? (Ds.delete(n), Ds.set(n, i), i)
    : ((i = (async () => {
        const r = (await Tb()).replace('{z}', s).replace('{x}', t).replace('{y}', e),
          a = new AbortController(),
          l = setTimeout(() => a.abort(), a0);
        try {
          const h = await fetch(r, { mode: 'cors', signal: a.signal });
          if (h.status === 404 || h.status === 204) return null;
          if (!h.ok) throw new Error('vt ' + h.status);
          return new VectorTile(new PbfReader(new Uint8Array(await h.arrayBuffer()))).layers.water || null;
        } finally {
          clearTimeout(l);
        }
      })()),
      i.catch(() => Ds.delete(n)),
      Ds.set(n, i),
      Ds.size > 48 && Ds.delete(Ds.keys().next().value),
      i);
}
async function Eb(s, t, e) {
  const n = Math.min(s, bb),
    i = s - n,
    r = 2 ** i,
    a = Math.floor(t / r),
    l = Math.floor(e / r),
    h = await Ab(n, a, l);
  if (!h) return { water: 0 };
  const u = h.extent,
    f = t - a * r,
    d = e - l * r,
    p = (fs * r) / u,
    v = u * 0.02,
    y = (f / r) * u - v,
    x = ((f + 1) / r) * u + v,
    g = (d / r) * u - v,
    _ = ((d + 1) / r) * u + v,
    w = new OffscreenCanvas(fs, fs),
    b = w.getContext('2d', { willReadFrequently: !0 });
  (b.setTransform(p, 0, 0, p, -f * fs, -d * fs), (b.fillStyle = '#fff'));
  let oceanOnly = true;
  for (let D = 0; D < h.length; D++) {
    const N = h.feature(D),
      R = N.properties;
    if (N.type !== 3 || R.class === 'swimming_pool' || R.intermittent === 1) continue;
    const C = N.bbox();
    if (!(C[2] < y || C[0] > x || C[3] < g || C[1] > _)) {
      oceanOnly &&= R.class === 'ocean';
      b.beginPath();
      for (const F of N.loadGeometry())
        (F.forEach((k, J) => (J ? b.lineTo(k.x, k.y) : b.moveTo(k.x, k.y))), b.closePath());
      b.fill('evenodd');
    }
  }
  const S = b.getImageData(0, 0, fs, fs).data;
  let E = 0;
  for (let D = 3; D < S.length; D += 4) E += S[D];
  const A = E / (255 * fs * fs);
  if (A < 5e-4) return { water: 0 };
  if (A > 0.9995) return { water: 2, ocean: oceanOnly && A === 1 };
  // 16 x 16 coarse land/water grid for the flight model (is the aircraft over water?): a cell is water where most of its pixels are
  const grid = new Uint8Array(256), cell = fs / 16;
  for (let gy = 0; gy < 16; gy++) for (let gx = 0; gx < 16; gx++) {
    let sum = 0;
    for (let yy = 0; yy < cell; yy += 2) for (let xx = 0; xx < cell; xx += 2) sum += S[((gy * cell + yy) * fs + gx * cell + xx) * 4 + 3];
    grid[gy * 16 + gx] = sum > 127 * (cell / 2) * (cell / 2) ? 1 : 0;
  }
  return { water: 1, coast: oceanOnly, bmp: w.transferToImageBitmap(), grid };
}
const Hh = new Map(),
  a0 = 2e4,
  Gh = new OffscreenCanvas(64, 64).getContext('2d', { willReadFrequently: !0 });
function Rb(s) {
  (Gh.clearRect(0, 0, 64, 64), Gh.drawImage(s, 0, 0, 64, 64));
  return isBlank(Gh.getImageData(0, 0, 64, 64).data);
}
const Vh = {};
function Cb(s) {
  if (Vh[s]) return Vh[s];
  const t = new Uint8Array(768);
  return (
    SOURCES[s].forEach((e, n) => {
      for (let i = 0; i < 256; i++) {
        let r = 2;
        for (; r < e.length - 2 && e[r] < i;) r += 2;
        const a = e[r - 2],
          l = e[r - 1],
          h = e[r],
          u = e[r + 1];
        t[n * 256 + i] = Math.max(
          0,
          Math.min(255, Math.round(h > a ? l + (u - l) * Math.min(1, Math.max(0, (i - a) / (h - a))) : u)),
        );
      }
    }),
    (Vh[s] = t)
  );
}
function kp(s, t, e, n, i, perPart = false, feather = false) {
  const r = new OffscreenCanvas(s, s),
    a = r.getContext('2d', { willReadFrequently: !0 });
  for (const u of t) (a.drawImage(u.bmp, u.x, u.y, u.s, u.s), u.bmp.close());
  const l = a.getImageData(0, 0, s, s),
    h = l.data;
  let graded = false;
  for (const { grade, x, y, s: size } of perPart ? t : [{ grade: e, x: 0, y: 0, s }]) {
    if (!grade || !SOURCES[grade]) continue;
    const u = Cb(grade);
    graded = true;
    for (let j = y; j < y + size; j++) for (let k = x; k < x + size; k++) {
      const f = (j * s + k) * 4;
      h[f] = u[h[f]]; h[f + 1] = u[256 + h[f + 1]]; h[f + 2] = u[512 + h[f + 2]];
    }
  }
  if (n) balancePhoto(h, s, n, i);
  if (feather) {
    // Transition into the coarse parent at the boundary of a partial mosaic.
    // Keep almost all of the sharper pixels instead of stretching the parent.
    for (const { x, y, s: size } of t) {
      for (let j = 0; j < size; j++) for (let k = 0; k < size; k++) {
        const edge = Math.min(j, k, size - 1 - j, size - 1 - k);
        if (edge < 8) h[((y + j) * s + x + k) * 4 + 3] *= edge / 8;
      }
    }
  }
  if (graded || n || feather) a.putImageData(l, 0, 0);
  return { bmp: r.transferToImageBitmap(), low: perPart ? null : l0(h, s, 16) };
}
function l0(s, t, e) {
  const n = new Float32Array(e * e * 3),
    i = t / e,
    r = Math.max(1, i >> 3);
  for (let a = 0; a < e; a++)
    for (let l = 0; l < e; l++) {
      let h = 0,
        u = 0,
        f = 0,
        d = 0;
      for (let v = a * i; v < (a + 1) * i; v += r)
        for (let y = l * i; y < (l + 1) * i; y += r) {
          const x = (v * t + y) * 4;
          ((h += s[x]), (u += s[x + 1]), (f += s[x + 2]), d++);
        }
      const p = (a * e + l) * 3;
      ((n[p] = h / d), (n[p + 1] = u / d), (n[p + 2] = f / d));
    }
  return n;
}
// Coarse mip colours are an edge guide, not a grading target. Use restrained
// luminance matching and bound channel correction to retain real photo colors.
function balancePhoto(s, t, e, n) {
  const i = l0(s, t, n),
    r = new Float32Array(n * n * 3);
  for (let h = 0; h < r.length; h += 3) {
    const luma = a => a[h] * 0.2126 + a[h + 1] * 0.7152 + a[h + 2] * 0.0722;
    const lum = Math.max(0.78, Math.min(1.20, (luma(e) + 24) / (luma(i) + 24)));
    for (let c = 0; c < 3; c++) {
      const raw = (e[h + c] + 24) / (i[h + c] + 24);
      r[h + c] = lum * Math.max(0.94, Math.min(1.06, raw / lum));
    }
  }
  if (n > 2) {
    const h = r.slice();
    for (let u = 0; u < n; u++)
      for (let f = 0; f < n; f++)
        for (let d = 0; d < 3; d++) {
          let p = 0,
            v = 0;
          for (let y = -1; y <= 1; y++)
            for (let x = -1; x <= 1; x++) {
              const g = u + y,
                _ = f + x;
              g < 0 || _ < 0 || g >= n || _ >= n || ((p += h[(g * n + _) * 3 + d]), v++);
            }
          r[(u * n + f) * 3 + d] = p / v;
        }
  }
  const a = t / n,
    l = new Float32Array(n * 3);
  for (let h = 0; h < t; h++) {
    const u = Math.min(n - 1, Math.max(0, (h + 0.5) / a - 0.5)),
      f = Math.floor(u),
      d = Math.min(n - 1, f + 1),
      p = u - f;
    for (let v = 0; v < n * 3; v++) l[v] = r[f * n * 3 + v] * (1 - p) + r[d * n * 3 + v] * p;
    for (let v = 0; v < t; v++) {
      const y = Math.min(n - 1, Math.max(0, (v + 0.5) / a - 0.5)),
        x = Math.floor(y),
        g = Math.min(n - 1, x + 1),
        _ = y - x,
        w = (h * t + v) * 4;
      const edge = Math.min(h, v, t - 1 - h, t - 1 - v);
      const blend = 0.16 + 0.62 * Math.max(0, 1 - edge / (t * 0.24));
      for (let b = 0; b < 3; b++) {
        const gain = l[x * 3 + b] * (1 - _) + l[g * 3 + b] * _;
        s[w + b] *= 1 + (gain - 1) * blend;
      }
    }
  }
}
// b: a regional source (its 404 / blank means outside its coverage, not "nothing finer here"); f: the entry to use instead
// when this one fails, is missing or blank (Wayback -> current Esri)
async function zp({ u: s, b: t, g: grade, provider = grade ?? null }, e) {
  const n = await fetch(s, { mode: 'cors', signal: e });
  if (n.status === 404 || n.status === 410 || n.status === 204) return t ? { missing: !0, blank: !0 } : { missing: !0 };
  if (!n.ok) throw new Error('img ' + n.status);
  const i = await n.arrayBuffer();
  if (wb(i)) return { missing: !0 };
  // some ArcGIS caches (ACT) send JPEG bytes as application/octet-stream
  const c = n.headers.get('content-type'),
    r = await createImageBitmap(new Blob([i], { type: c && c.startsWith('image/') ? c : 'image/jpeg' }));
  return t && Rb(r) ? (r.close(), { missing: !0, blank: !0 }) : { bmp: r, grade, provider };
}
function Zf(s, t) {
  return s.f
    ? zp(s, t)
        .catch((e) => {
          if (t.aborted) throw e;
          return {};
        })
        .then((e) => (e.bmp ? e : zp(s.f, t)))
    : zp(s, t);
}
// Each higher-resolution quadrant resolves its own provider and fallback.
// Keep missing quadrants transparent so one gap doesn't discard useful photos.
async function progressivePhoto(s, signal, reply) {
  const parts = await Promise.all(s.quadrants.map(async (chain, i) => {
    for (let k = 0; k < chain.length; k++) {
      try {
        const result = await Zf(chain[k], signal);
        if (result.bmp) return { ...result, x: (i & 1) * 256, y: (i >> 1) * 256, s: 256 };
      } catch (error) {
        if (signal.aborted || k === chain.length - 1) return { error };
      }
    }
    return null;
  }));
  const photos = parts.filter(p => p?.bmp);
  if (signal.aborted || !photos.length) {
    for (const p of photos) p.bmp.close();
    const failed = parts.find(p => p?.error);
    reply({ id: s.id, ...(failed ? { error: String(failed.error) } : { nodata: true }) });
    return;
  }
  const partial = photos.length < 4;
  const { bmp } = kp(512, photos, null, partial ? null : s.ref, s.cells, true, partial);
  const mask = parts.reduce((bits, p, i) => p?.bmp ? bits | (1 << i) : bits, 0);
  reply({ id: s.id, bmp, hi: true, quadrants: photos.length, mask }, [bmp]);
}

async function Lb(s, t, e) {
  if (s.quadrants) return progressivePhoto(s, t, e);
  let n = !1;
  if (s.hi) {
    const i = await Promise.all(s.hi.map((a) => Zf(a, t).catch((l) => ({ err: l })))),
      r = i.find((a) => a.err);
    if (r) throw (i.forEach((a) => a.bmp && a.bmp.close()), r.err);
    if (i.every((a) => a.bmp)) {
      const a = kp(
        512,
        i.map((l, h) => ({ bmp: l.bmp, x: (h & 1) * 256, y: (h >> 1) * 256, s: 256 })),
        s.hi[0].g,
        s.ref,
        s.cells,
      );
      e({ id: s.id, bmp: a.bmp, low: a.low, hi: !0 }, [a.bmp]);
      return;
    }
    (i.forEach((a) => a.bmp && a.bmp.close()), (n = i.some((a) => a.blank)));
  }
  // a failed (5xx, CORS) or blank source tile falls through to the next entry; only the last entry's error is reported
  for (let k = 0; k < s.lo.length; k++) {
    const i = s.lo[k];
    let r;
    try {
      r = await Zf(i, t);
    } catch (a) {
      if (t.aborted || k === s.lo.length - 1) throw a;
      continue;
    }
    if (r.bmp) {
      const a = kp(r.bmp.width, [{ bmp: r.bmp, x: 0, y: 0, s: r.bmp.width }], r.grade, s.ref, s.cells);
      e({ id: s.id, bmp: a.bmp, low: a.low, provider: r.provider, capped: !!s.hi && !n }, [a.bmp]);
      return;
    }
  }
  e({ id: s.id, nodata: !0, hiBlank: n });
}
async function handle(s, t) {
  if (s.type === 'cancel') {
    const i = Hh.get(s.id);
    i && i.abort();
    return;
  }
  if (s.type === 'mask') {
    try {
      const i = await Eb(s.z, s.x, s.y);
      t({ id: s.id, water: i.water, ocean: i.ocean, coast: i.coast, bmp: i.bmp, grid: i.grid }, i.bmp ? [i.bmp] : []);
    } catch (i) {
      t({ id: s.id, error: String((i && i.message) || i) });
    }
    return;
  }
  const e = new AbortController(),
    n = setTimeout(() => e.abort(), a0);
  Hh.set(s.id, e);
  try {
    if (s.type === 'img') {
      await Lb(s, e.signal, t);
      return;
    }
    const i = await fetch(s.url, { mode: 'cors', signal: e.signal });
    if (!i.ok) {
      t({ id: s.id, status: i.status });
      return;
    }
    const r = await i.arrayBuffer();
    {
      const a = await createImageBitmap(new Blob([r], { type: 'image/png' }), {
          colorSpaceConversion: 'none',
          premultiplyAlpha: 'none',
        }),
        l = new OffscreenCanvas(a.width, a.height),
        h = l.getContext('2d', { willReadFrequently: !0 });
      h.drawImage(a, 0, 0);
      const u = h.getImageData(0, 0, a.width, a.height).data;
      a.close();
      const f = terrariumToHeights(u, l.width, s.z, s.x, s.y);
      t({ id: s.id, data: f }, [f.buffer]);
    }
  } catch (i) {
    t({ id: s.id, error: String((i && i.message) || i) });
  } finally {
    (clearTimeout(n), Hh.delete(s.id));
  }
}
typeof WorkerGlobalScope < 'u' &&
  self instanceof WorkerGlobalScope &&
  (self.onmessage = (s) => handle(s.data, (t, e) => self.postMessage(t, e || [])));

export { balancePhoto, handle };
