// X-Plane style 2D airfoil engine (Airfoil Maker equivalent).
// Evaluates full -180°..+180° (cl, cd, cm) polars with:
//   - Dual-Reynolds-number logarithmic interpolation (low-Re / high-Re)
//   - Attached laminar/turbulent drag bucket + stall roll-off + Viterna-Corrigan deep stall to ±180°
//   - Glauert thin-airfoil flap / aileron / elevator / rudder / slat / spoiler modifications
//   - Sweep-aware compressibility: Prandtl-Glauert subsonic, Korn transonic wave drag & AC shift,
//     Ackeret supersonic theory, and Polhamus leading-edge vortex lift for sharp deltas.

const PI = Math.PI;
const D2R = Math.PI / 180;

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const lerp = (a, b, t) => a + (b - a) * t;

// Sutherland's law for dynamic viscosity of air mu(T) [Pa·s]
export function airViscosity(T) {
  const t = Math.max(150, T);
  return 1.458e-6 * (t * Math.sqrt(t)) / (t + 110.4);
}

// Glauert thin-airfoil flap effectiveness tau(cf/c) = 1 - (theta_f - sin(theta_f)) / pi
export function glauertTau(cfRatio) {
  const r = clamp(cfRatio, 0, 1);
  if (r <= 0) return 0;
  if (r >= 1) return 1;
  const th = Math.acos(2 * r - 1);
  return 1 - (th - Math.sin(th)) / PI;
}

// Real airfoil definitions (two Reynolds regimes each, mirroring X-Plane .afl dual-Re tables).
const RAW_AIRFOILS = {
  // Cessna 172SP wing — NACA 2412
  NACA_2412: {
    name: 'NACA 2412', tc: 0.12, mdd: 0.72,
    reLow: 1.0e6, reHigh: 6.0e6,
    low:  { clAlpha: 5.75, alpha0Deg: -2.1, alphaStallPosDeg: 14.5, alphaStallNegDeg: -12.5, clMaxDrop: 0.34, cdMin: 0.0085, clMinDrag: 0.18, kBucket: 0.010, cm0: -0.050, stallSharp: 1.0 },
    high: { clAlpha: 5.95, alpha0Deg: -2.2, alphaStallPosDeg: 16.0, alphaStallNegDeg: -13.5, clMaxDrop: 0.30, cdMin: 0.0058, clMinDrag: 0.20, kBucket: 0.0075, cm0: -0.052, stallSharp: 1.0 },
  },
  // Diamond DA40 NG wing — Wortmann FX 63-137
  FX_63_137: {
    name: 'Wortmann FX 63-137', tc: 0.137, mdd: 0.70,
    reLow: 0.8e6, reHigh: 5.0e6,
    low:  { clAlpha: 6.30, alpha0Deg: -5.4, alphaStallPosDeg: 13.0, alphaStallNegDeg: -10.5, clMaxDrop: 0.30, cdMin: 0.0072, clMinDrag: 0.42, kBucket: 0.0085, cm0: -0.095, stallSharp: 1.1 },
    high: { clAlpha: 6.45, alpha0Deg: -5.6, alphaStallPosDeg: 14.5, alphaStallNegDeg: -11.5, clMaxDrop: 0.26, cdMin: 0.0050, clMinDrag: 0.45, kBucket: 0.0065, cm0: -0.100, stallSharp: 1.05 },
  },
  // Fokker F27 Mk500 root — NACA 64-421
  NACA_64_421: {
    name: 'NACA 64-421', tc: 0.21, mdd: 0.66,
    reLow: 3.0e6, reHigh: 1.4e7,
    low:  { clAlpha: 5.95, alpha0Deg: -3.2, alphaStallPosDeg: 13.0, alphaStallNegDeg: -12.0, clMaxDrop: 0.32, cdMin: 0.0078, clMinDrag: 0.32, kBucket: 0.009, cm0: -0.068, stallSharp: 1.05 },
    high: { clAlpha: 6.10, alpha0Deg: -3.4, alphaStallPosDeg: 14.0, alphaStallNegDeg: -13.0, clMaxDrop: 0.28, cdMin: 0.0056, clMinDrag: 0.35, kBucket: 0.007, cm0: -0.072, stallSharp: 1.00 },
  },
  // Fokker F27 Mk500 tip — NACA 64-415
  NACA_64_415: {
    name: 'NACA 64-415', tc: 0.15, mdd: 0.70,
    reLow: 2.0e6, reHigh: 1.0e7,
    low:  { clAlpha: 5.90, alpha0Deg: -2.8, alphaStallPosDeg: 13.5, alphaStallNegDeg: -12.5, clMaxDrop: 0.28, cdMin: 0.0068, clMinDrag: 0.28, kBucket: 0.008, cm0: -0.060, stallSharp: 1.00 },
    high: { clAlpha: 6.05, alpha0Deg: -3.0, alphaStallPosDeg: 14.5, alphaStallNegDeg: -13.5, clMaxDrop: 0.25, cdMin: 0.0049, clMinDrag: 0.30, kBucket: 0.006, cm0: -0.064, stallSharp: 0.95 },
  },
  // Cirrus SF50 Vision Jet wing — NASA NLF(1)-0414F
  NASA_NLF_0414: {
    name: 'NASA NLF(1)-0414F', tc: 0.14, mdd: 0.74,
    reLow: 2.0e6, reHigh: 1.0e7,
    low:  { clAlpha: 5.95, alpha0Deg: -3.4, alphaStallPosDeg: 12.4, alphaStallNegDeg: -10.5, clMaxDrop: 0.26, cdMin: 0.0046, clMinDrag: 0.45, kBucket: 0.0068, cm0: -0.058, stallSharp: 1.05 },
    high: { clAlpha: 6.10, alpha0Deg: -3.6, alphaStallPosDeg: 13.2, alphaStallNegDeg: -11.5, clMaxDrop: 0.22, cdMin: 0.0042, clMinDrag: 0.45, kBucket: 0.0056, cm0: -0.062, stallSharp: 1.0 },
  },
  // Ilyushin Il-76MD-90A wing — TsAGI P-151
  TSAGI_P151: {
    name: 'TsAGI P-151', tc: 0.125, mdd: 0.77,
    reLow: 6.0e6, reHigh: 3.0e7,
    low:  { clAlpha: 6.05, alpha0Deg: -2.6, alphaStallPosDeg: 16.0, alphaStallNegDeg: -12.5, clMaxDrop: 0.34, cdMin: 0.0068, clMinDrag: 0.30, kBucket: 0.0080, cm0: -0.075, stallSharp: 1.05 },
    high: { clAlpha: 6.20, alpha0Deg: -2.8, alphaStallPosDeg: 17.5, alphaStallNegDeg: -13.5, clMaxDrop: 0.30, cdMin: 0.0052, clMinDrag: 0.34, kBucket: 0.0062, cm0: -0.080, stallSharp: 1.0 },
  },
  // Airbus A380-842 wing — supercritical transonic
  SUPERCRIT_A380: {
    name: 'A380 Supercritical', tc: 0.118, mdd: 0.81,
    reLow: 1.0e7, reHigh: 5.5e7,
    low:  { clAlpha: 6.05, alpha0Deg: -2.3, alphaStallPosDeg: 15.0, alphaStallNegDeg: -12.5, clMaxDrop: 0.32, cdMin: 0.0060, clMinDrag: 0.36, kBucket: 0.0072, cm0: -0.082, stallSharp: 1.0 },
    high: { clAlpha: 6.20, alpha0Deg: -2.5, alphaStallPosDeg: 16.5, alphaStallNegDeg: -13.5, clMaxDrop: 0.28, cdMin: 0.0046, clMinDrag: 0.40, kBucket: 0.0055, cm0: -0.086, stallSharp: 0.95 },
  },
  // Lockheed SR-71A wing — modified 3.2% biconvex supersonic delta
  BICONVEX_SR71: {
    name: 'SR-71 3.2% Biconvex', tc: 0.032, mdd: 0.92, deltaVortex: true,
    reLow: 8.0e6, reHigh: 6.0e7,
    low:  { clAlpha: 5.55, alpha0Deg: -0.35, alphaStallPosDeg: 28.0, alphaStallNegDeg: -26.0, clMaxDrop: 0.22, cdMin: 0.0058, clMinDrag: 0.04, kBucket: 0.006, cm0: -0.002, stallSharp: 0.7 },
    high: { clAlpha: 5.75, alpha0Deg: -0.35, alphaStallPosDeg: 30.0, alphaStallNegDeg: -28.0, clMaxDrop: 0.20, cdMin: 0.0034, clMinDrag: 0.04, kBucket: 0.005, cm0: -0.002, stallSharp: 0.65 },
  },
  // Symmetric tail — NACA 0012
  NACA_0012: {
    name: 'NACA 0012', tc: 0.12, mdd: 0.75,
    reLow: 1.0e6, reHigh: 1.2e7,
    low:  { clAlpha: 5.75, alpha0Deg: 0.0, alphaStallPosDeg: 14.5, alphaStallNegDeg: -14.5, clMaxDrop: 0.34, cdMin: 0.0076, clMinDrag: 0.0, kBucket: 0.009, cm0: 0.0, stallSharp: 1.05 },
    high: { clAlpha: 6.00, alpha0Deg: 0.0, alphaStallPosDeg: 16.5, alphaStallNegDeg: -16.5, clMaxDrop: 0.30, cdMin: 0.0054, clMinDrag: 0.0, kBucket: 0.0065, cm0: 0.0, stallSharp: 1.0 },
  },
  // Thin symmetric V-tail / transonic stabilizer — NACA 0009
  NACA_0009: {
    name: 'NACA 0009', tc: 0.09, mdd: 0.80,
    reLow: 1.5e6, reHigh: 1.8e7,
    low:  { clAlpha: 5.80, alpha0Deg: 0.0, alphaStallPosDeg: 13.5, alphaStallNegDeg: -13.5, clMaxDrop: 0.35, cdMin: 0.0066, clMinDrag: 0.0, kBucket: 0.008, cm0: 0.0, stallSharp: 1.1 },
    high: { clAlpha: 6.02, alpha0Deg: 0.0, alphaStallPosDeg: 15.2, alphaStallNegDeg: -15.2, clMaxDrop: 0.31, cdMin: 0.0048, clMinDrag: 0.0, kBucket: 0.006, cm0: 0.0, stallSharp: 1.05 },
  },
  // SR-71 all-moving canted vertical stabilizer — 3.5% symmetric biconvex
  BICONVEX_FIN: {
    name: 'Biconvex 3.5% Fin', tc: 0.035, mdd: 0.93, deltaVortex: false,
    reLow: 6.0e6, reHigh: 5.0e7,
    low:  { clAlpha: 5.50, alpha0Deg: 0.0, alphaStallPosDeg: 22.0, alphaStallNegDeg: -22.0, clMaxDrop: 0.25, cdMin: 0.0048, clMinDrag: 0.0, kBucket: 0.006, cm0: 0.0, stallSharp: 0.8 },
    high: { clAlpha: 5.70, alpha0Deg: 0.0, alphaStallPosDeg: 24.0, alphaStallNegDeg: -24.0, clMaxDrop: 0.22, cdMin: 0.0036, clMinDrag: 0.0, kBucket: 0.005, cm0: 0.0, stallSharp: 0.75 },
  },
  // General aviation propeller blade — Clark Y
  CLARK_Y_PROP: {
    name: 'Clark Y (Prop)', tc: 0.117, mdd: 0.76,
    reLow: 0.3e6, reHigh: 2.5e6,
    low:  { clAlpha: 5.70, alpha0Deg: -3.4, alphaStallPosDeg: 13.5, alphaStallNegDeg: -11.0, clMaxDrop: 0.32, cdMin: 0.0110, clMinDrag: 0.22, kBucket: 0.012, cm0: -0.068, stallSharp: 1.0 },
    high: { clAlpha: 5.95, alpha0Deg: -3.6, alphaStallPosDeg: 15.5, alphaStallNegDeg: -12.5, clMaxDrop: 0.28, cdMin: 0.0078, clMinDrag: 0.25, kBucket: 0.009, cm0: -0.070, stallSharp: 0.95 },
  },
  // High-speed turboprop blade — NACA 16-series
  NACA_16_PROP: {
    name: 'NACA 16-509 (Turboprop)', tc: 0.09, mdd: 0.82,
    reLow: 0.8e6, reHigh: 6.0e6,
    low:  { clAlpha: 5.85, alpha0Deg: -2.6, alphaStallPosDeg: 13.5, alphaStallNegDeg: -11.5, clMaxDrop: 0.32, cdMin: 0.0085, clMinDrag: 0.24, kBucket: 0.0095, cm0: -0.055, stallSharp: 1.05 },
    high: { clAlpha: 6.05, alpha0Deg: -2.8, alphaStallPosDeg: 15.2, alphaStallNegDeg: -12.5, clMaxDrop: 0.28, cdMin: 0.0060, clMinDrag: 0.28, kBucket: 0.0072, cm0: -0.058, stallSharp: 1.0 },
  },
};

// Thin jet sections estimated for this sim's Hornet. Reuse the subsonic polar
// approximations, but don't give its wing and tail trainer-thickness wave drag.
RAW_AIRFOILS.HORNET_WING = { ...RAW_AIRFOILS.NACA_2412, name: 'Hornet wing estimate', tc: .061, mdd: .84 };
RAW_AIRFOILS.HORNET_SYM = { ...RAW_AIRFOILS.NACA_0012, name: 'Hornet symmetric section estimate', tc: .059, mdd: .86 };

function compileRegime(r) {
  return {
    clAlpha: r.clAlpha,
    alpha0: r.alpha0Deg * D2R,
    aPos: r.alphaStallPosDeg * D2R,
    aNeg: r.alphaStallNegDeg * D2R,
    clMaxDrop: r.clMaxDrop,
    cdMin: r.cdMin,
    clMinDrag: r.clMinDrag,
    kBucket: r.kBucket,
    cm0: r.cm0,
    stallSharp: r.stallSharp,
  };
}

export const AIRFOILS = {};
for (const [key, raw] of Object.entries(RAW_AIRFOILS)) {
  AIRFOILS[key] = {
    id: key,
    name: raw.name,
    tc: raw.tc,
    mdd: raw.mdd,
    deltaVortex: !!raw.deltaVortex,
    logReLow: Math.log(raw.reLow),
    logReHigh: Math.log(raw.reHigh),
    invLogReSpan: 1 / Math.max(1e-6, Math.log(raw.reHigh) - Math.log(raw.reLow)),
    low: compileRegime(raw.low),
    high: compileRegime(raw.high),
  };
}

export function createAirfoilResult() {
  return { cl: 0, cd: 0, cm: 0, stall: 0, acShift: 0 };
}

export function evalAirfoil360(
  foil, alpha, Re, machNormal, machFree,
  dAlpha0, dAlphaStall, dClMax, dCdSurf, dCmSurf, spoiler, vortexK, out
) {
  let a = alpha;
  if (a > PI || a < -PI) {
    a = ((a + PI) % (2 * PI) + 2 * PI) % (2 * PI) - PI;
  }

  const reT = clamp((Math.log(Math.max(1e4, Re)) - foil.logReLow) * foil.invLogReSpan, 0, 1);
  const lo = foil.low, hi = foil.high;
  let clAlpha = lerp(lo.clAlpha, hi.clAlpha, reT);
  const alpha0 = lerp(lo.alpha0, hi.alpha0, reT) - dAlpha0;
  const aPos = lerp(lo.aPos, hi.aPos, reT) + dAlphaStall - 0.18 * Math.max(0, dAlpha0);
  const aNeg = lerp(lo.aNeg, hi.aNeg, reT) - 0.35 * dAlphaStall - 0.55 * Math.max(0, dAlpha0);
  const clDrop = lerp(lo.clMaxDrop, hi.clMaxDrop, reT);
  const cdMin = lerp(lo.cdMin, hi.cdMin, reT);
  const clMinDrag = lerp(lo.clMinDrag, hi.clMinDrag, reT);
  const kBucket = lerp(lo.kBucket, hi.kBucket, reT);
  const cm0 = lerp(lo.cm0, hi.cm0, reT);
  const stallSharp = lerp(lo.stallSharp, hi.stallSharp, reT);

  const Mn = Math.max(0, machNormal);
  const M = Math.max(0, machFree);
  let pgScale = 1;
  let cdWave = 0;
  let acShift = 0;

  if (Mn < 0.86) {
    const mClamped = Math.min(Mn, 0.82);
    pgScale = 1 / Math.sqrt(1 - mClamped * mClamped);
  } else if (Mn < 1.20) {
    const t = smooth(0.86, 1.20, Mn);
    const peak = 1.75;
    const sup = 4.0 / Math.sqrt(1.20 * 1.20 - 1);
    pgScale = lerp(peak, sup / Math.max(clAlpha, 4.5), t);
  } else {
    const betaSup = Math.sqrt(Mn * Mn - 1);
    const ackSlope = 4.0 / Math.max(0.55, betaSup);
    pgScale = ackSlope / Math.max(clAlpha, 4.5);
  }
  pgScale = clamp(pgScale, 0.16, 1.80);
  clAlpha *= pgScale;

  const mddEff = Math.max(0.55, foil.mdd - 0.10 * Math.abs(a));
  if (Mn > mddEff) {
    if (Mn < 1.15) {
      const dm = Mn - mddEff;
      cdWave = 18.0 * foil.tc * dm * dm * dm / Math.max(0.03, 1 - mddEff);
      // Scale transonic peak continuously with Ackeret thickness-squared wave drag at Mn = 1.15.
      const cdWaveCap = Math.max(0.008, (5.333 * foil.tc * foil.tc) / Math.sqrt(1.15 * 1.15 - 1));
      cdWave = Math.min(cdWave, cdWaveCap);
    } else {
      const betaSup = Math.sqrt(Math.max(0.2, Mn * Mn - 1));
      cdWave = (3.4 * foil.tc * foil.tc) / betaSup;
    }
  }

  // Swept wings experience partial transonic shock shift on M and full 0.25c supersonic shift on normal Mach Mn.
  acShift = Math.min(0.25, 0.08 * smooth(0.86, 1.18, M) + 0.17 * smooth(0.84, 1.32, Mn));

  const sinA = Math.sin(a);
  const cosA = Math.cos(a);
  const absA = Math.abs(a);

  const clPost = 1.08 * Math.sin(2 * a);
  const cdPost = cdMin + 1.98 * sinA * sinA;
  const cmPost = -0.23 * sinA * Math.abs(sinA) * Math.sign(cosA || 1);

  let stall = 0;
  const stallBand = 0.095 / stallSharp;
  if (a > aPos) {
    stall = smooth(aPos, aPos + stallBand, a);
  } else if (a < aNeg) {
    stall = smooth(aNeg, aNeg - stallBand, a);
  }
  if (absA > 1.3) stall = 1;

  const aEff = a - alpha0;
  let clAtt = clAlpha * aEff;

  const clMaxPos = clAlpha * (aPos - alpha0) * 0.92 + dClMax;
  const clMaxNeg = clAlpha * (aNeg - alpha0) * 0.92;
  if (a > aPos - 0.06 && a < aPos + stallBand) {
    const knee = smooth(aPos - 0.06, aPos + 0.015, a);
    clAtt = lerp(clAtt, clMaxPos, knee * 0.42);
  } else if (a < aNeg + 0.06 && a > aNeg - stallBand) {
    const knee = smooth(aNeg + 0.06, aNeg - 0.015, a);
    clAtt = lerp(clAtt, clMaxNeg, knee * 0.42);
  }

  if (vortexK > 0 && absA < 0.75) {
    const vortexFade = (1 - smooth(0.45, 0.72, absA)) * (1 - 0.8 * smooth(1.0, 2.8, M));
    clAtt += vortexK * sinA * Math.abs(sinA) * cosA * vortexFade;
  }

  const postDrop = stall * (1 - smooth(0.35, 0.78, absA)) * clDrop * Math.sign(a || 1);
  let cl = lerp(clAtt, clPost, stall) - postDrop * (1 - 0.5 * stall);

  const dClB = clAtt - clMinDrag;
  const cdAtt = cdMin + kBucket * dClB * dClB + cdWave + dCdSurf;
  let cd = lerp(cdAtt, cdPost + dCdSurf * 0.5, stall * stall * (3 - 2 * stall));
  if (Mn > 1.15 && foil.deltaVortex) {
    cd += (cl * cl) * 0.012 * (1 - stall);
  }

  // Moment about moving aerodynamic center; bet-engine applies acShift directly to the 3D force lever arm.
  // Control-surface pitching effectiveness scales with compressibility/supersonic lift-curve slope.
  const cmAtt = cm0 * pgScale + dCmSurf * Math.min(1.15, pgScale);
  let cm = lerp(cmAtt, cmPost, stall);

  if (spoiler > 1e-4) {
    const sp = clamp(spoiler, 0, 1);
    cl *= (1 - 0.74 * sp);
    cl -= 0.34 * sp * (1 - stall);
    cd += 0.22 * sp;
    cm += 0.04 * sp;
  }

  out.cl = cl;
  out.cd = cd;
  out.cm = cm;
  out.stall = stall;
  out.acShift = acShift;
  return out;
}
