// Earthwing audio DSP kernel: C11 -> wasm32-freestanding (zig cc, SIMD128).
//
// Renders the engine / afterburner / wind / ground-roll ambience block consumed
// by the AudioWorklet processor (public/audio-worklet-dsp.js) and mirrored 1:1
// by the JS reference (src/audio-dsp-wasm.js synthAudioBlockJS).
//
// Every oscillator rotation constant and state-variable-filter coefficient
// arrives in the f32 param block (computed by the JS host from the sample
// rate), so the kernel performs only + - * arithmetic: no libm dependency
// (-nostdlib) and f32-rounded results stay bit-comparable to the JS reference.

typedef unsigned int u32;
typedef int i32;
typedef long long i64;
typedef unsigned long uintptr_u;
typedef float f32;
typedef double f64;

static const u32 kPage = 65536;

static u32 mem_bytes() { return (u32)__builtin_wasm_memory_size(0) * kPage; }

// Bump arena above the module data (rewound only by ad_scratch_reset).
static u32 g_init = 0, g_base = 0, g_ptr = 0;

static void heap_init() {
  if (g_init) return;
  u32 base = (mem_bytes() + 15u) & ~15u;
  g_base = g_ptr = base;
  g_init = 1;
}

__attribute__((export_name("ad_alloc"))) u32 ad_alloc(u32 bytes) {
  heap_init();
  u32 p = (g_ptr + 15u) & ~15u, end = p + bytes;
  if (end > mem_bytes() && __builtin_wasm_memory_grow(0, (end - mem_bytes() + kPage - 1) / kPage) == (u32)(uintptr_u)-1)
    return 0;
  g_ptr = end;
  return p;
}

__attribute__((export_name("ad_scratch_reset"))) void ad_scratch_reset() {
  heap_init();
  g_ptr = g_base;
}

__attribute__((export_name("ad_version"))) u32 ad_version() { return 1; }

// ---- param block (f32, 96 entries; the JS host fills it) ----
#define P_TYPE 0      // 0 piston, 1 turboprop, 2 turbofan
#define P_POWER 1
#define P_N1 2
#define P_N2 3
#define P_AB 4        // afterburner amount 0..1
#define P_VOLUME 5
#define P_WIND_GAIN 6
#define P_GND_GAIN 7
#define P_AB_GAIN 8
#define P_ENG_GAIN 9
#define P_ROUGH 10        // piston combustion roughness depth
#define P_CRACKLE_DECAY 11
#define P_WIND_F 12   // state-variable filter: frequency coefficient
#define P_WIND_Q 13   // state-variable filter: 1/Q damping
#define P_GND_F 14
#define P_GND_Q 15
#define P_AB_F 16
#define P_AB_Q 17
#define P_WIDTH 18    // stereo width 0..1
#define P_BUMP_AMT 19 // ground-roll bump modulation depth
#define PH_BASE 32    // 21 phasors x [c, s] (f32 pair, stride 2)
#define N_PH 21
#define P_LEN 96

// phasor groups: fire(6) shaft(4) blade(3) n2(4) fan(3) bump(1)
static const f64 kAmpsFire[6] = {1.0, 0.37892914162759955, 0.21479800499241811,
                                 0.14358729437462939, 0.10506111217615070, 0.08139322365509784};
static const f64 kAmpsShaft[4] = {1.0, 0.43527528164806206, 0.26758052058674359, 0.18946457081379978};
static const f64 kAmpsInv[3] = {1.0, 0.5, 0.33333333333333331};

// ---- persistent state (f64[64]; lives in module data) ----
#define ST_RNG 0
#define ST_WIND_B 1
#define ST_WIND_L 2
#define ST_GND_B 3
#define ST_GND_L 4
#define ST_AB_B 5
#define ST_AB_L 6
#define ST_CRACKLE 7
#define ST_PH 8 // 21 phasors x [re, im]
#define ST_LEN 64

static f64 g_state[ST_LEN];

__attribute__((export_name("ad_state"))) u32 ad_state() { return (u32)(uintptr_u)g_state; }

__attribute__((export_name("ad_reset"))) void ad_reset() {
  for (u32 i = 0; i < ST_LEN; i++) g_state[i] = 0.0;
  g_state[ST_RNG] = (f64)0x9e3779b9u;
  for (u32 k = 0; k < N_PH; k++) g_state[ST_PH + 2 * k] = 1.0; // re = 1, im = 0
}

// xorshift32 white noise, reinitialised by ad_reset.
static inline f64 noise(f64 *st) {
  u32 x = (u32)st[ST_RNG];
  x ^= x << 13;
  x ^= x >> 17;
  x ^= x << 5;
  st[ST_RNG] = (f64)x;
  return (f64)(i32)x * (1.0 / 2147483648.0);
}

// Chamberlin state-variable filter step; low/band updated in this exact order.
static inline void svf(f64 *lo, f64 *ba, f64 f, f64 q, f64 in) {
  *lo = *lo + f * *ba;
  *ba = *ba + f * (in - *lo - q * *ba);
}

// Renders one block: params at pOff, f32 output planes at outLOff/outROff.
__attribute__((export_name("ad_render"))) i32 ad_render(u32 pOff, u32 outLOff, u32 outROff, u32 frames) {
  if (!pOff || !outLOff || !outROff) return 0;
  const f32 *p = (const f32 *)pOff;
  f32 *outL = (f32 *)outLOff, *outR = (f32 *)outROff;
  f64 *st = g_state;
  const i32 type = (i32)p[P_TYPE];
  const f64 power = p[P_POWER], n1 = p[P_N1], n2 = p[P_N2], ab = p[P_AB];
  const f64 windF = p[P_WIND_F], windQ = p[P_WIND_Q], gndF = p[P_GND_F], gndQ = p[P_GND_Q],
            abF = p[P_AB_F], abQ = p[P_AB_Q];
  const f64 width = p[P_WIDTH], vol = p[P_VOLUME];

  for (u32 i = 0; i < frames; i++) {
    const f64 white = noise(st);

    // rotate every phasor once; collect the sin components per group
    f64 im[N_PH];
    for (u32 k = 0; k < N_PH; k++) {
      const f64 re = st[ST_PH + 2 * k], im0 = st[ST_PH + 2 * k + 1];
      const f64 c = p[PH_BASE + 2 * k], s = p[PH_BASE + 2 * k + 1];
      const f64 re2 = re * c - im0 * s;
      const f64 im2 = re * s + im0 * c;
      st[ST_PH + 2 * k] = re2;
      st[ST_PH + 2 * k + 1] = im2;
      im[k] = im2;
    }
    f64 fireSum = 0.0;
    for (u32 k = 0; k < 6; k++) fireSum += kAmpsFire[k] * im[k];
    f64 shaftSum = 0.0;
    for (u32 k = 0; k < 4; k++) shaftSum += kAmpsShaft[k] * im[6 + k];
    f64 bladeSum = 0.0;
    for (u32 k = 0; k < 3; k++) bladeSum += kAmpsInv[k] * im[10 + k];
    f64 n2Sum = 0.0;
    for (u32 k = 0; k < 4; k++) n2Sum += kAmpsShaft[k] * im[13 + k];
    f64 fanSum = 0.0;
    for (u32 k = 0; k < 3; k++) fanSum += kAmpsInv[k] * im[17 + k];

    f64 eng;
    if (type == 0) {
      eng = fireSum * (0.55 + 0.45 * power) * (1.0 + p[P_ROUGH] * white);
    } else if (type == 1) {
      eng = shaftSum * (0.3 + 0.7 * n1) * 0.6 + bladeSum * (0.35 + 0.65 * power) * 0.55;
    } else {
      eng = n2Sum * (0.35 + 0.65 * n2) * 0.5 + fanSum * (0.3 + 0.7 * n1) * 0.45 + white * 0.12 * power;
    }

    // afterburner: low bandpass growl plus decaying crackle spikes
    svf(&st[ST_AB_L], &st[ST_AB_B], abF, abQ, white);
    f64 cr = st[ST_CRACKLE];
    if (white > 0.8) cr += (1.0 - cr) * 0.8;
    cr *= p[P_CRACKLE_DECAY];
    st[ST_CRACKLE] = cr;
    const f64 abN = (st[ST_AB_B] * 1.4 + st[ST_AB_L] * 0.5 + cr * white * 0.5) * p[P_AB_GAIN] * ab;

    // aerodynamic wind / slipstream bandpass noise
    svf(&st[ST_WIND_L], &st[ST_WIND_B], windF, windQ, white);
    const f64 windN = (st[ST_WIND_B] * 1.15 + st[ST_WIND_L] * 0.35) * p[P_WIND_GAIN];

    // landing gear / ground roll rumble, modulated by the wheel bump phasor
    svf(&st[ST_GND_L], &st[ST_GND_B], gndF, gndQ, white);
    const f64 bumpMod = 1.0 - p[P_BUMP_AMT] + p[P_BUMP_AMT] * im[N_PH - 1];
    const f64 gndN = st[ST_GND_L] * p[P_GND_GAIN] * bumpMod;

    f64 m = eng * p[P_ENG_GAIN] + abN + windN + gndN;
    m *= vol;
    outL[i] = (f32)(m * (1.0 - 0.06 * width));
    outR[i] = (f32)(m * (1.0 + 0.06 * width));
  }
  return 1;
}
