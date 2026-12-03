/*
 * trees_raster.c — C11 / WASM SIMD128 kernels for the Earthwing tree worker.
 *
 * Targets wasm32-freestanding (zig cc / clang, -std=c11 -O3 -msimd128
 * -nostdlib -Wl,--no-entry). No libc: floor/ceil/sqrt/fabs/min/max come from
 * LLVM builtins that lower to native wasm instructions, so every float result
 * is bit-identical to the JS reference in src/trees-wasm.js (same IEEE-754
 * double ops in the same order; the only transcendental, b^0.9, uses a shared
 * bit-exact log2/exp2 implementation on both sides).
 *
 * Memory protocol: the JS bridge resets the arena (optionally above a pinned
 * resident tile mask), tr_alloc()s one flat block for inputs/outputs, copies
 * inputs in, calls a kernel, and reads outputs. Kernels grow linear memory
 * through __builtin_wasm_memory_grow for their own scratch, so large tiles
 * never overflow.
 */
#include <stdint.h>
#include <wasm_simd128.h>

/* Land-cover bit flags — must match src/trees-worker.js / src/trees-wasm.js. */
#define TR_TREE 1u
#define TR_PARK 2u
#define TR_SCRUB 4u
#define TR_WATER 8u
#define TR_BUILD 16u
#define TR_ROAD 32u
#define TR_AERO 64u
#define TR_OBS (TR_WATER | TR_BUILD | TR_ROAD | TR_AERO) /* 120 */
#define TR_TREELESS 128u

#define IMG_W 512
#define IMG_S 513 /* canopy integral-image stride (w + 1) */

typedef union {
  double d;
  uint64_t u;
} dbits;

/* ---------------------------------------------------------------- arena -- */

extern unsigned char __heap_base[];
static uintptr_t arena_off;

static uintptr_t mem_bytes(void) {
  return (uintptr_t)__builtin_wasm_memory_size(0) << 16;
}

/* Resets the scratch arena. `floor` (byte offset) keeps allocations above any
 * region the JS bridge pinned outside the arena (the resident tile mask), so
 * repeated kernel calls never clobber it. 0 means the natural heap base. */
__attribute__((export_name("tr_reset"))) void tr_reset(int32_t floor) {
  uintptr_t base = ((uintptr_t)__heap_base + 15u) & ~(uintptr_t)15u;
  uintptr_t f = ((uintptr_t)(uint32_t)floor + 15u) & ~(uintptr_t)15u;
  arena_off = f > base ? f : base;
}

__attribute__((export_name("tr_alloc"))) int32_t tr_alloc(int32_t n) {
  if (n <= 0) return 0;
  uintptr_t p = (arena_off + 15u) & ~(uintptr_t)15u;
  uintptr_t need = p + (uintptr_t)n;
  if (need > mem_bytes()) {
    uintptr_t pages = ((need - mem_bytes()) + 65535u) >> 16;
    if (__builtin_wasm_memory_grow(0, pages) == (uintptr_t)-1) return 0;
  }
  arena_off = need;
  return (int32_t)p;
}

__attribute__((export_name("tr_pages"))) int32_t tr_pages(void) {
  return (int32_t)__builtin_wasm_memory_size(0);
}

__attribute__((export_name("tr_version"))) int32_t tr_version(void) {
  return 20261202;
}

/* internal scratch allocator; continues above whatever the caller reserved */
static void *s_alloc(uintptr_t n) {
  if (n == 0) return (void *)16;
  uintptr_t p = (arena_off + 15u) & ~(uintptr_t)15u;
  uintptr_t need = p + n;
  if (need > mem_bytes()) {
    uintptr_t pages = ((need - mem_bytes()) + 65535u) >> 16;
    if (__builtin_wasm_memory_grow(0, pages) == (uintptr_t)-1) return 0;
  }
  arena_off = need;
  return (void *)p;
}

/* ----------------------------------------------------- exact float math -- */

/* Math.round(x) as floor(x + 0.5): same double add on both sides. */
static inline double jr(double x) { return __builtin_floor(x + 0.5); }

typedef struct {
  uint32_t s;
} Rng;

/* zt(seed): mulberry-style counter hash, identical integer ops to JS. */
static inline double rng_next(Rng *r) {
  r->s += 1831565813u;
  uint32_t n = r->s;
  n = (n ^ (n >> 15)) * (n | 1u);
  n = n ^ (n + (n ^ (n >> 7)) * (n | 61u));
  n = n ^ (n >> 14);
  return (double)n / 4294967296.0;
}

/* ft(e, t): integer lattice hash -> [0,1). */
static double ft_hash(int32_t e, int32_t t) {
  uint32_t n = (uint32_t)((uint32_t)e * 374761393u + (uint32_t)t * 668265263u);
  n = (n ^ (n >> 13)) * 1274126177u;
  n = n ^ (n >> 16);
  return (double)n / 4294967296.0;
}

/* yt(e, t): smooth value noise. */
static double vnoise(double e, double t) {
  double n = __builtin_floor(e), r = __builtin_floor(t);
  double s = e - n, i = t - r;
  double a = s * s * (3.0 - 2.0 * s), o = i * i * (3.0 - 2.0 * i);
  int32_t ni = (int32_t)n, ri = (int32_t)r;
  double y = ft_hash(ni, ri), c = ft_hash(ni + 1, ri);
  double l = ft_hash(ni, ri + 1), m = ft_hash(ni + 1, ri + 1);
  return (y + (c - y) * a) * (1.0 - o) + (l + (m - l) * a) * o;
}

/*
 * Bit-exact shared log2/exp2 so Math.pow(b, 0.9) matches the JS reference
 * without depending on any libm. Both sides run the same operation sequence.
 */
static double t_log2(double x) {
  dbits v;
  v.d = x;
  uint32_t hi = (uint32_t)(v.u >> 32);
  int e = (int)((hi >> 20) & 0x7FF) - 1023;
  v.u = (v.u & 0xFFFFFFFFFFFFFULL) | 0x3FF0000000000000ULL;
  double m = v.d; /* [1, 2) */
  double s = (m - 1.0) / (m + 1.0);
  double s2 = s * s;
  double acc = 0.0, term = s;
  for (int k = 1; k <= 39; k += 2) {
    acc += term / (double)k;
    term *= s2;
  }
  return (double)e + 2.0 * acc * 1.4426950408889634;
}

static double t_exp2(double x) {
  double fi = __builtin_floor(x);
  int i = (int)fi;
  double f = x - fi;
  double u = f * 0.6931471805599453;
  double term = 1.0, acc = 1.0;
  for (int k = 1; k <= 24; k++) {
    term *= u / (double)k;
    acc += term;
  }
  dbits v;
  if (i > -1022 && i < 1024) {
    v.u = (uint64_t)(uint32_t)(i + 1023) << 52;
    return acc * v.d;
  }
  double sc = 1.0;
  if (i < 0) for (int k = 0; k > i; k--) sc *= 0.5;
  else for (int k = 0; k < i; k++) sc *= 2.0;
  return acc * sc;
}

static double pow09(double b) { return b > 0.0 ? t_exp2(0.9 * t_log2(b)) : 0.0; }

/* ------------------------------------------------------------- sorting -- */

static void sort_doubles(double *a, int32_t n) {
  while (n > 16) {
    int32_t mid = n / 2;
    double t;
    if (a[0] > a[mid]) { t = a[0]; a[0] = a[mid]; a[mid] = t; }
    if (a[0] > a[n - 1]) { t = a[0]; a[0] = a[n - 1]; a[n - 1] = t; }
    if (a[mid] > a[n - 1]) { t = a[mid]; a[mid] = a[n - 1]; a[n - 1] = t; }
    double p = a[mid];
    int32_t i = 0, j = n - 1;
    while (i <= j) {
      while (a[i] < p) i++;
      while (a[j] > p) j--;
      if (i <= j) { t = a[i]; a[i] = a[j]; a[j] = t; i++; j--; }
    }
    if (j + 1 < n - i) { sort_doubles(a, j + 1); a += i; n -= i; }
    else { sort_doubles(a + i, n - i); n = j + 1; }
  }
  for (int32_t i = 1; i < n; i++) {
    double v = a[i];
    int32_t j = i - 1;
    while (j >= 0 && a[j] > v) { a[j + 1] = a[j]; j--; }
    a[j + 1] = v;
  }
}

/* ------------------------------------------- even-odd polygon scanline -- */

__attribute__((export_name("tr_fill_poly"))) int32_t tr_fill_poly(
    uint8_t *mask, int32_t mw, int32_t mh, const double *pts,
    const int32_t *ringLen, int32_t nRings, uint8_t flag) {
  int64_t npts = 0;
  for (int32_t r = 0; r < nRings; r++) {
    if (ringLen[r] < 0) return -2;
    npts += ringLen[r];
  }
  if (npts <= 0 || mw <= 0 || mh <= 0) return 0;
  double miny = 1e300, maxy = -1e300;
  for (int64_t i = 0; i < npts; i++) {
    double y = pts[2 * i + 1];
    if (y < miny) miny = y;
    if (y > maxy) maxy = y;
  }
  int64_t y0 = (int64_t)__builtin_floor(miny);
  if (y0 < 0) y0 = 0;
  int64_t y1 = (int64_t)__builtin_ceil(maxy);
  if (y1 > mh - 1) y1 = mh - 1;
  double *xs = (double *)s_alloc((uintptr_t)npts * sizeof(double) + 64);
  if (!xs) return -1;
  const v128_t fv = wasm_i8x16_splat((int8_t)flag);
  for (int64_t y = y0; y <= y1; y++) {
    double cy = (double)y + 0.5;
    int32_t nx = 0;
    int64_t idx = 0;
    for (int32_t r = 0; r < nRings; r++) {
      int32_t len = ringLen[r];
      for (int32_t mi = 0; mi < len; mi++) {
        int32_t hi = mi == 0 ? len - 1 : mi - 1;
        const double *u = pts + 2 * (idx + hi);
        const double *g = pts + 2 * (idx + mi);
        if ((u[1] <= cy) != (g[1] <= cy))
          xs[nx++] = u[0] + ((cy - u[1]) / (g[1] - u[1])) * (g[0] - u[0]);
      }
      idx += len;
    }
    if (nx > 1) sort_doubles(xs, nx);
    for (int32_t l = 0; l + 1 < nx; l += 2) {
      int64_t st = (int64_t)jr(xs[l]);
      if (st < 0) st = 0;
      int64_t en = (int64_t)jr(xs[l + 1]);
      if (en > mw) en = mw;
      /* OR-ing a constant byte is idempotent, so overlapping unaligned v128
       * stores are safe: 16 mask bytes per store. */
      uint8_t *row = mask + y * mw;
      int64_t x = st;
      for (; x + 16 <= en; x += 16)
        wasm_v128_store(row + x, wasm_v128_or(wasm_v128_load(row + x), fv));
      for (; x < en; x++) row[x] |= flag;
    }
  }
  return 1;
}

/* --------------------------------------------- line with radius buffer -- */

__attribute__((export_name("tr_lines"))) int32_t tr_lines(
    uint8_t *mask, int32_t mw, int32_t mh, const double *pts,
    const int32_t *lineLen, int32_t nLines, const double *radii,
    const uint8_t *flags) {
  int64_t idx = 0;
  for (int32_t L = 0; L < nLines; L++) {
    int32_t len = lineLen[L];
    double s = radii[L];
    uint8_t fl = flags[L];
    for (int32_t a = 0; a + 1 < len; a++) {
      double ox = pts[2 * (idx + a)], oy = pts[2 * (idx + a) + 1];
      double yx = pts[2 * (idx + a + 1)], yy = pts[2 * (idx + a + 1) + 1];
      double c = yx - ox, l = yy - oy;
      double m = c * c + l * l;
      if (m == 0.0) m = 1e-9;
      int64_t h = (int64_t)__builtin_floor((ox < yx ? ox : yx) - s);
      if (h < 0) h = 0;
      int64_t u = (int64_t)__builtin_ceil((ox < yx ? yx : ox) + s);
      if (u > mw - 1) u = mw - 1;
      int64_t g = (int64_t)__builtin_floor((oy < yy ? oy : yy) - s);
      if (g < 0) g = 0;
      int64_t f = (int64_t)__builtin_ceil((oy < yy ? yy : oy) + s);
      if (f > mh - 1) f = mh - 1;
      double r2 = s * s;
      const v128_t oxv = wasm_f64x2_splat(ox), oyv = wasm_f64x2_splat(oy);
      const v128_t cv = wasm_f64x2_splat(c), lv = wasm_f64x2_splat(l);
      const v128_t mv = wasm_f64x2_splat(m), r2v = wasm_f64x2_splat(r2);
      const v128_t half = wasm_f64x2_splat(0.5), one = wasm_f64x2_splat(1.0), two = wasm_f64x2_splat(2.0);
      const v128_t zero = wasm_f64x2_splat(0.0);
      for (int64_t V = g; V <= f; V++) {
        /*
         * Per row, the set of pixels satisfying dist(px, segment) <= s is a
         * union of at most three intervals: the two endpoint cap circles and
         * the perpendicular band where the projection lands inside the
         * segment. Compute conservative candidate ranges (slack far above
         * float error), then run the EXACT per-pixel formula inside them, so
         * marks stay bit-identical to the JS reference while the scanned
         * width collapses from the whole bbox to about 2*radius per row.
         */
        const double Ym = V + 0.5;
        const double dyA = Ym - oy, dyB = Ym - yy;
        const double xlo = ox < yx ? ox : yx, xhi = ox < yx ? yx : ox;
        const double r2e = r2 + __builtin_fabs(r2) * 1e-12 + 1e-9;
        double rng[6];
        int32_t nr = 0;
        const double dA = r2e - dyA * dyA;
        if (dA >= 0.0) {
          const double sA = __builtin_sqrt(dA);
          rng[nr++] = ox - sA;
          rng[nr++] = ox + sA;
        }
        const double dB = r2e - dyB * dyB;
        if (dB >= 0.0) {
          const double sB = __builtin_sqrt(dB);
          rng[nr++] = yx - sB;
          rng[nr++] = yx + sB;
        }
        {
          double bLo = 0.0, bHi = 0.0;
          int hasBand = 1;
          if (c != 0.0) {
            /* u-interval where the projection parameter t(u) in [0,1]:
             * t = ((u-ox)*c + (Ym-oy)*l)/m is affine in u with slope c/m */
            const double t1 = ox - (Ym - oy) * l / c;
            const double t2 = ox + (m - (Ym - oy) * l) / c;
            bLo = t1 < t2 ? t1 : t2;
            bHi = t1 < t2 ? t2 : t1;
          } else if (l != 0.0) {
            const double sv = (Ym - oy) * l / m; /* vertical segment: t is u-independent */
            if (!(sv >= 0.0 && sv <= 1.0)) hasBand = 0;
            else { bLo = -1e300; bHi = 1e300; }
          } else {
            bLo = -1e300; bHi = 1e300; /* degenerate point segment */
          }
          if (hasBand) {
            if (l != 0.0) {
              const double K = ox * l + (Ym - oy) * c;
              const double w = __builtin_sqrt(r2e * m);
              const double p1 = (K - w) / l, p2 = (K + w) / l;
              const double plo = p1 < p2 ? p1 : p2, phi = p1 < p2 ? p2 : p1;
              if (plo > bLo) bLo = plo;
              if (phi < bHi) bHi = phi;
              if (bLo > bHi) hasBand = 0;
            } else if (c != 0.0) {
              const double cross = -(Ym - oy) * c; /* horizontal segment: constant perp */
              if (cross * cross > r2e * m) hasBand = 0;
            }
          }
          if (hasBand) {
            rng[nr++] = bLo;
            rng[nr++] = bHi;
          }
        }
        const v128_t dyl = wasm_f64x2_splat((V + 0.5 - oy) * l);
        const v128_t Vv = wasm_f64x2_splat((double)V);
        uint8_t *row = mask + V * mw;
        for (int32_t pi = 0; pi < nr; pi += 2) {
          int64_t vlo = (int64_t)__builtin_floor(rng[pi] - 0.5) - 1;
          int64_t vhi = (int64_t)__builtin_ceil(rng[pi + 1] - 0.5) + 1;
          if (vlo < h) vlo = h;
          if (vhi > u) vhi = u;
          if (vlo > vhi) continue;
          /* Lane ops mirror the scalar expression exactly: same add/mul/div
           * sequence per pixel, so results stay bit-identical to the JS side. */
          v128_t pxv = wasm_f64x2_make((double)vlo + 0.5, (double)vlo + 1.5); /* (v + 0.5) per lane */
          v128_t vv = wasm_f64x2_make((double)vlo, (double)vlo + 1.0);
          int64_t v = vlo;
          for (; v + 2 <= vhi; v += 2) {
            v128_t E = wasm_f64x2_div(
                wasm_f64x2_add(wasm_f64x2_mul(wasm_f64x2_sub(pxv, oxv), cv), dyl), mv);
            E = wasm_f64x2_min(wasm_f64x2_max(E, zero), one);
            v128_t Lx = wasm_f64x2_sub(wasm_f64x2_sub(wasm_f64x2_add(oxv, wasm_f64x2_mul(E, cv)), vv), half);
            v128_t Ly = wasm_f64x2_sub(wasm_f64x2_sub(wasm_f64x2_add(oyv, wasm_f64x2_mul(E, lv)), Vv), half);
            v128_t hit = wasm_f64x2_le(
                wasm_f64x2_add(wasm_f64x2_mul(Lx, Lx), wasm_f64x2_mul(Ly, Ly)), r2v);
            if (wasm_i64x2_extract_lane(hit, 0)) row[v] |= fl;
            if (wasm_i64x2_extract_lane(hit, 1)) row[v + 1] |= fl;
            pxv = wasm_f64x2_add(pxv, two);
            vv = wasm_f64x2_add(vv, two);
          }
          for (; v <= vhi; v++) {
            double E = ((v + 0.5 - ox) * c + (V + 0.5 - oy) * l) / m;
            if (E < 0.0) E = 0.0;
            else if (E > 1.0) E = 1.0;
            double Lx = ox + E * c - v - 0.5;
            double Ly = oy + E * l - V - 0.5;
            if (Lx * Lx + Ly * Ly <= r2) row[v] |= fl;
          }
        }
      }
    }
    idx += len;
  }
  return 1;
}

/* ------------------------------------------------------- forest scatter -- */

#define C_SEED 0
#define C_W 1
#define C_H 2
#define C_CAP 3
#define C_LAT 4
#define C_ELEV 5
#define C_HASIMG 6
#define C_BIOME 7
#define C_SHAPE 8
#define C_HSCALE 9
#define C_CSCALE 10
#define C_DSCALE 11
#define C_SSCALE 12
#define C_TINT0 13
#define C_TINT1 14
#define C_TINT2 15
#define C_PTINT0 16
#define C_PTINT1 17
#define C_PTINT2 18
#define C_N 24

#define HBUCKETS 65536

typedef struct {
  double x, M;
  int32_t cls, k, S;
} Cand;

static uint8_t sample_mask(const uint8_t *mask, int32_t mw, int32_t mh,
                           double x, double M, double W, double H) {
  int32_t vx = (int32_t)__builtin_floor(((x + W / 2.0) / W) * mw);
  int32_t vy = (int32_t)__builtin_floor(((H / 2.0 - M) / H) * mh);
  if (vx < 0 || vy < 0 || vx >= mw || vy >= mh) return (uint8_t)TR_OBS;
  return mask[vy * mw + vx];
}

static int runway_hit(const double *rw, int32_t n, double d, double p) {
  for (int32_t i = 0; i < n; i++) {
    const double *x = rw + 6 * i;
    double M = d - x[0], _m = p - x[1];
    double F = M * x[2] + _m * x[3];
    double k = M * x[3] - _m * x[2];
    if (__builtin_fabs(F) < x[4] && __builtin_fabs(k) < x[5]) return 1;
  }
  return 0;
}

static double canopy_density(const int32_t *iC, int32_t d, int32_t p, int32_t x) {
  int32_t _l = d - x > 0 ? d - x : 0;
  int32_t F = d + x + 1 < IMG_W ? d + x + 1 : IMG_W;
  int32_t k = p - x > 0 ? p - x : 0;
  int32_t S = p + x + 1 < IMG_W ? p + x + 1 : IMG_W;
  return (double)(iC[S * IMG_S + F] - iC[k * IMG_S + F] - iC[S * IMG_S + _l] +
                  iC[k * IMG_S + _l]) /
         (double)((F - _l) * (S - k));
}

static const double L8[8][2] = {{1, 0},      {0.7, 0.7},   {0, 1},   {-0.7, 0.7},
                                {-1, 0},     {-0.7, -0.7}, {0, -1},  {0.7, -0.7}};

static double canopy_reach(const uint8_t *canopy, double d, double p, double x,
                           double mScale) {
  double tot = 0.0;
  for (int i = 0; i < 8; i++) {
    int32_t F = 0;
    while (F < x) {
      int32_t kk = (int32_t)jr(d + L8[i][0] * (F + 1));
      int32_t Sj = (int32_t)jr(p + L8[i][1] * (F + 1));
      if (kk < 0 || Sj < 0 || kk >= IMG_W || Sj >= IMG_W || !canopy[Sj * IMG_W + kk]) break;
      F++;
    }
    tot += F;
  }
  return (tot / 8.0) * mScale;
}

static const double TD[13][2] = {{0, 0},          {0.5, 0},        {-0.5, 0},
                                 {0, 0.5},        {0, -0.5},       {0.35, 0.35},
                                 {-0.35, 0.35},   {0.35, -0.35},   {-0.35, -0.35},
                                 {0.9, 0},        {-0.9, 0},       {0, 0.9},
                                 {0, -0.9}};

static int canopy_avg(const uint8_t *px, const uint8_t *canopy, double d, double p,
                      double x, double *out) {
  double a0 = 0, a1 = 0, a2 = 0, b0 = 0, b1 = 0, b2 = 0;
  int32_t k = 0, b = 0;
  for (int i = 0; i < 13; i++) {
    int32_t B = (int32_t)jr(d + TD[i][0] * x);
    int32_t P = (int32_t)jr(p + TD[i][1] * x);
    if (B < 0 || P < 0 || B >= IMG_W || P >= IMG_W) continue;
    int32_t U = (P * IMG_W + B) * 4;
    if (canopy[P * IMG_W + B]) {
      a0 += px[U]; a1 += px[U + 1]; a2 += px[U + 2]; k++;
    } else {
      b0 += px[U]; b1 += px[U + 1]; b2 += px[U + 2]; b++;
    }
  }
  if (k) { out[0] = a0 / k; out[1] = a1 / k; out[2] = a2 / k; return 1; }
  if (b) { out[0] = b0 / b; out[1] = b1 / b; out[2] = b2 / b; return 1; }
  return 0;
}

static const double KT[3][3] = {{0.2, 0.34, 0.12}, {0.1, 0.2, 0.12}, {0.18, 0.36, 0.1}};

/* spatial hash: bucket -> key-node chain -> per-key tree chain */
typedef struct {
  int32_t *hb;      /* HBUCKETS heads into kn */
  int32_t *kn_key;  /* key per node */
  int32_t *kn_head; /* tree-chain head per node */
  int32_t *kn_next; /* next node in bucket */
  int32_t *hn;      /* tree-chain links */
  int32_t nk;
} HMap;

static int32_t hb_bucket(int32_t key) {
  return (int32_t)((((uint32_t)key * 2654435761u) >> 16) & (HBUCKETS - 1));
}

static int32_t hb_node(const HMap *m, int32_t key) {
  for (int32_t n = m->hb[hb_bucket(key)]; n >= 0; n = m->kn_next[n])
    if (m->kn_key[n] == key) return n;
  return -1;
}

static void hb_push(HMap *m, int32_t key, int32_t tree) {
  int32_t node = hb_node(m, key);
  if (node < 0) {
    node = m->nk++;
    m->kn_key[node] = key;
    m->kn_head[node] = -1;
    m->kn_next[node] = m->hb[hb_bucket(key)];
    m->hb[hb_bucket(key)] = node;
  }
  m->hn[tree] = m->kn_head[node];
  m->kn_head[node] = tree;
}

__attribute__((export_name("tr_scatter"))) int32_t tr_scatter(
    const double *cfg, const uint8_t *mask, int32_t mw, int32_t mh,
    const double *runways, int32_t nRunways, const uint8_t *px,
    const uint8_t *canopy, const int32_t *iC, const uint8_t *known,
    float *posOut, float *aOut, uint8_t *cOut, int32_t *countsOut) {
  const double W = cfg[C_W], H = cfg[C_H], cap = cfg[C_CAP];
  const double lat = cfg[C_LAT], elev = cfg[C_ELEV];
  const int hasImg = cfg[C_HASIMG] != 0.0;
  const double mScale = W / 512.0;
  const int32_t biome = (int32_t)cfg[C_BIOME], shapeIdx = (int32_t)cfg[C_SHAPE];
  Rng rng;
  rng.s = (uint32_t)(int32_t)cfg[C_SEED];
  if (!(W > 0) || !(H > 0) || !(cap >= 0)) return -2;
  const double Astep = cap < 1000 ? 7.0 : 3.2;

  /* worst-case candidate count for the jittered grid (slack for fp drift) */
  int64_t nCand = ((int64_t)(H / Astep) + 3) * ((int64_t)(W / Astep) + 3);
  uint64_t capU = cap > 2e9 ? 2e9 : (uint64_t)cap;
  Cand *cand = (Cand *)s_alloc((uintptr_t)nCand * sizeof(Cand));
  int32_t *order = (int32_t *)s_alloc((uintptr_t)nCand * sizeof(int32_t));
  double *T = (double *)s_alloc((capU + 2) * 6 * sizeof(double));
  double *attr = (double *)s_alloc((capU + 2) * 9 * sizeof(double));
  HMap map;
  map.hb = (int32_t *)s_alloc(HBUCKETS * sizeof(int32_t));
  map.kn_key = (int32_t *)s_alloc((capU + 2) * sizeof(int32_t));
  map.kn_head = (int32_t *)s_alloc((capU + 2) * sizeof(int32_t));
  map.kn_next = (int32_t *)s_alloc((capU + 2) * sizeof(int32_t));
  map.hn = (int32_t *)s_alloc((capU + 2) * sizeof(int32_t));
  map.nk = 0;
  if (!cand || !order || !T || !attr || !map.hb || !map.kn_key || !map.kn_head ||
      !map.kn_next || !map.hn)
    return -1;
  for (int32_t i = 0; i < HBUCKETS; i++) map.hb[i] = -1;

  /* pass 1: jittered-grid candidates + mask/runway/biome filtering */
  int64_t nc = 0;
  double X = 0.0, OT = 0.0;
  for (double d = -H / 2.0 + Astep / 2.0; d < H / 2.0; d += Astep) {
    for (double p = -W / 2.0 + Astep / 2.0; p < W / 2.0; p += Astep) {
      double x = p + (rng_next(&rng) - 0.5) * Astep;
      double M = d + (rng_next(&rng) - 0.5) * Astep;
      uint8_t v = sample_mask(mask, mw, mh, x, M, W, H);
      if ((v & TR_OBS) || (nRunways > 0 && runway_hit(runways, nRunways, x, M))) continue;
      if ((v & TR_TREELESS) && !(v & (TR_TREE | TR_PARK | TR_SCRUB))) continue;
      int F = (v & TR_TREE) ? 1 : 0;
      int32_t k = (int32_t)__builtin_floor(((x + W / 2.0) / W) * 512.0);
      int32_t S = (int32_t)__builtin_floor(((H / 2.0 - M) / H) * 512.0);
      int I;
      int knownBit = hasImg && known[(S >> 8) * 2 + (k >> 8)];
      if (knownBit) {
        double C = canopy_density(iC, k, S, 2);
        double thr = F ? 0.4 : (v & TR_SCRUB) ? 0.5 : (v & TR_PARK) ? 0.5 : 0.72;
        I = C >= thr;
      } else {
        double b = F ? 0.9 : (v & TR_SCRUB) ? 0.25 : (v & TR_PARK) ? 0.14 : 0.0;
        I = b > 0 && rng_next(&rng) < b * (0.6 + 0.8 * vnoise(x / 60.0, M / 60.0));
      }
      if (I) {
        cand[nc].x = x;
        cand[nc].M = M;
        cand[nc].cls = F ? 1 : (v & TR_SCRUB) ? 2 : 0;
        cand[nc].k = k;
        cand[nc].S = S;
        nc++;
        if (F) X += Astep * Astep; else OT += Astep * Astep;
      }
    }
  }

  /* shuffle candidates with the same deterministic RNG stream */
  for (int64_t i = 0; i < nc; i++) order[i] = (int32_t)i;
  for (int64_t i = nc - 1; i > 0; i--) {
    int64_t j = (int64_t)(rng_next(&rng) * (double)(i + 1));
    int32_t t = order[i];
    order[i] = order[j];
    order[j] = t;
  }

  /* spacing radii, shrunk if the density estimate exceeds the cap */
  double z = 9.0, q = 5.5;
  double xt = X / (1.4 * z * z) + OT / (1.4 * q * q);
  if (xt > cap) {
    double dd = __builtin_sqrt(xt / cap);
    z *= dd;
    q *= dd;
  }

  /* pass 2: shuffled insertion with spatial-hash minimum spacing */
  int32_t Dt = (int32_t)__builtin_ceil(W / 4.0);
  double Zt = z > q ? z : q;
  int32_t pt = (int32_t)__builtin_ceil(Zt / 4.0);
  int64_t ntree = 0;
  for (int64_t i = 0; i < nc; i++) {
    const Cand *cd = cand + order[i];
    double x = cd->x, M = cd->M;
    int32_t cls = cd->cls, Fk = cd->k, Sk = cd->S;
    double S = cls == 1 ? z : cls == 2 ? q * 0.8 : q;
    int32_t Cc = (int32_t)__builtin_floor((x + W / 2.0) / 4.0);
    int32_t Iy = (int32_t)__builtin_floor((M + H / 2.0) / 4.0);
    int b = 0;
    for (int32_t P = -pt; P <= pt && !b; P++) {
      for (int32_t U = -pt; U <= pt; U++) {
        int32_t key = (Iy + P) * Dt + (Cc + U);
        int32_t node = hb_node(&map, key);
        if (node >= 0) {
          for (int32_t N = map.kn_head[node]; N >= 0; N = map.hn[N]) {
            double dx = T[N * 6] - x, dy = T[N * 6 + 1] - M;
            if (__builtin_sqrt(dx * dx + dy * dy) < (S + T[N * 6 + 2]) * 0.5) {
              b = 1;
              break;
            }
          }
          if (b) break;
        }
      }
    }
    if (b) continue;
    hb_push(&map, Iy * Dt + Cc, (int32_t)ntree);
    T[ntree * 6] = x;
    T[ntree * 6 + 1] = M;
    T[ntree * 6 + 2] = S;
    T[ntree * 6 + 3] = (double)cls;
    T[ntree * 6 + 4] = (double)Fk;
    T[ntree * 6 + 5] = (double)Sk;
    ntree++;
    if ((double)ntree >= cap) break;
  }

  /* pass 3: per-tree attributes (shape/height/crown/colour) */
  int64_t ee = ntree;
  for (int64_t i = 0; i < ee; i++) {
    double p_ = T[i * 6], x_ = T[i * 6 + 1], Msp = T[i * 6 + 2];
    int32_t cls = (int32_t)T[i * 6 + 3];
    int32_t kImg = (int32_t)T[i * 6 + 4], SImg = (int32_t)T[i * 6 + 5];
    int Sf = cls == 1, Cf = cls == 2;
    double Irv = rng_next(&rng), b_ = rng_next(&rng), O_ = rng_next(&rng);
    double B = 0.0, Pcol[3];
    int hasP = 0;
    int knownBit = hasImg && known[(SImg >> 8) * 2 + (kImg >> 8)];
    if (knownBit) B = canopy_reach(canopy, kImg, SImg, jr(9.0 / mScale), mScale);
    if (hasImg && B >= 0.0 && knownBit)
      hasP = canopy_avg(px, canopy, kImg, SImg,
                        (1.5 > (B / mScale) * 0.7 ? 1.5 : (B / mScale) * 0.7), Pcol);
    double U = hasP ? 0.299 * Pcol[0] + 0.587 * Pcol[1] + 0.114 * Pcol[2] : 90.0;
    double gt = vnoise(p_ / 110.0 + 7.3, x_ / 110.0 - 3.1) * 0.75 +
                vnoise(p_ / 35.0, x_ / 35.0) * 0.25;
    const double hh = __builtin_fabs(lat);
    double N = hh > 52 ? 0.9 : hh > 45 ? 0.55 : hh > 35 ? 0.25 : hh < 24 ? 0.02 : 0.1;
    if (!Sf) N *= 0.3;
    if (elev > 1e3) N += 0.25;
    if (elev > 1800) N += 0.25;
    if (U < 52) N += 0.2;
    int Hh = 0;
    if ((hh < 24 && !Cf && Irv < (Sf ? 0.08 : 0.38) && B < 6.5) ||
        (hh < 31 && hh > 24 && Irv < 0.12 && !Sf))
      Hh = 2;
    else if (gt < N * 0.78 + (N > 0.5 ? 0.1 : 0.0))
      Hh = 1;
    if (biome == 2 || biome == 3 || biome == 4) Hh = shapeIdx;
    else if (biome == 0 && Hh == 1) Hh = 0;
    else if (biome == 5 && Hh == 1 && b_ < 0.72) Hh = 0;
    double K, J;
    if (Hh == 2) {
      K = 7 + b_ * 9;
      J = 3.2 + O_ * 1.6;
    } else if (Cf) {
      double Bv = B != 0.0 ? B : 2.5;
      K = 3 + b_ * 4;
      J = 1.6 > (3.5 < Bv ? 3.5 : Bv) ? 1.6 : (3.5 < Bv ? 3.5 : Bv);
    } else if (Sf) {
      K = 12 + 13 * pow09(b_) * (0.75 + 0.5 * vnoise(p_ / 90.0, x_ / 90.0));
      if (K > 25) K = 25;
      J = Msp * (0.58 + 0.2 * O_);
    } else {
      double t = B * 1.05;
      if (t == 0.0) t = 3.2 + O_ * 2.0;
      J = 2 > (8 < t ? 8 : t) ? 2 : (8 < t ? 8 : t);
      double kraw = 4.6 + J * 1.15 + b_ * 3;
      K = 14 < (5.5 > kraw ? 5.5 : kraw) ? 14 : (5.5 > kraw ? 5.5 : kraw);
    }
    if (Hh == 1) {
      J *= 0.72;
      if (Sf) K *= 1.05;
    }
    K *= cfg[C_HSCALE];
    J *= cfg[C_CSCALE] * __builtin_sqrt(cfg[C_DSCALE] * cfg[C_SSCALE]);
    const double *rt = KT[Hh];
    double kt, Vt, St;
    if (hasP) {
      double Y = 1.22 * (0.92 + 0.16 * O_);
      kt = (1 < (Pcol[0] / 255.0) * Y ? 1 : (Pcol[0] / 255.0) * Y) * 0.85 + rt[0] * 0.15;
      Vt = (1 < (Pcol[1] / 255.0) * Y ? 1 : (Pcol[1] / 255.0) * Y) * 0.85 + rt[1] * 0.15;
      St = (1 < (Pcol[2] / 255.0) * Y ? 1 : (Pcol[2] / 255.0) * Y) * 0.85 + rt[2] * 0.15;
    } else {
      double Y = 0.8 + 0.4 * O_;
      double ne = (b_ - 0.5) * 0.12;
      kt = (rt[0] + ne) * Y;
      Vt = rt[1] * Y;
      St = rt[2] * Y;
    }
    kt = 1 < kt * 1.1 * cfg[C_PTINT0] ? 1 : kt * 1.1 * cfg[C_PTINT0];
    Vt = 1 < Vt * 1.1 * cfg[C_PTINT1] ? 1 : Vt * 1.1 * cfg[C_PTINT1];
    St = 1 < St * 1.1 * cfg[C_PTINT2] ? 1 : St * 1.1 * cfg[C_PTINT2];
    double *a = attr + i * 9;
    a[0] = K;
    a[1] = J;
    a[2] = Irv * 6.2832;
    a[3] = kt;
    a[4] = Vt;
    a[5] = St;
    a[6] = (double)Hh;
    a[7] = b_ < 0.5 ? 0.0 : 1.0;
    a[8] = (double)cls;
  }

  /* pass 4: pack Float32 instance buffers grouped by shape class */
  int64_t G = 0;
  for (int d = 0; d < 3; d++) {
    int64_t cnt = 0;
    for (int64_t i = 0; i < ee; i++) {
      const double *a = attr + i * 9;
      const int Hh = (int)a[6];
      if (Hh != d) continue;
      posOut[G * 2] = (float)T[i * 6];
      posOut[G * 2 + 1] = (float)T[i * 6 + 1];
      aOut[G * 4] = (float)a[0];
      aOut[G * 4 + 1] = (float)a[1];
      aOut[G * 4 + 2] = (float)a[2];
      aOut[G * 4 + 3] = (float)d;
      cOut[G * 4] = (uint8_t)jr(a[3] * 255.0);
      cOut[G * 4 + 1] = (uint8_t)jr(a[4] * 255.0);
      cOut[G * 4 + 2] = (uint8_t)jr(a[5] * 255.0);
      cOut[G * 4 + 3] = (uint8_t)(Hh + 3 * (int)a[7]);
      G++;
      cnt++;
    }
    countsOut[d] = (int32_t)cnt;
  }
  return (int32_t)G;
}
