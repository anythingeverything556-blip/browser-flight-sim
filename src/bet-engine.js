// Complete X-Plane style Blade Element Theory (BET) aerodynamic solver.
// Body axes (Three.js right-handed): +x nose, +y up, +z right wing.
// Angular rates w: w.x = p (+ right wing down), w.y = -r (+ nose left), w.z = q (+ nose up).
// Moments mb: mb.x = roll (+ right wing down), mb.y = yaw (+ nose left), mb.z = pitch (+ nose up).
//
// Zero heap allocations in evaluate(): all element structs and scratch buffers are pre-allocated.

import { AIRFOILS, airViscosity, glauertTau, createAirfoilResult, evalAirfoil360 } from './bet-airfoils.js';
import { attachBetWasmModel, betWasmActive } from './bet-wasm.js';

const PI = Math.PI;
const D2R = Math.PI / 180;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const lerp = (a, b, t) => a + (b - a) * t;

// Build a compiled blade-element array from a declarative surface spec.
function compileSurface(spec, cgModel, surfaceIndex, outElements) {
  const n = spec.nElem || 8;
  const rx = spec.root[0] - cgModel.x, ry = spec.root[1] - cgModel.y, rz = spec.root[2] - cgModel.z;
  const tx = spec.tip[0] - cgModel.x, ty = spec.tip[1] - cgModel.y, tz = spec.tip[2] - cgModel.z;
  const sx0 = tx - rx, sy0 = ty - ry, sz0 = tz - rz;
  const panelSpan = Math.hypot(sx0, sy0, sz0);
  // Streamwise trapezoid area uses span perpendicular to x (hypot(dy, dz)), not diagonal swept length.
  const perpSpan = Math.hypot(sy0, sz0);
  const invSpan = 1 / Math.max(1e-6, panelSpan);
  const sx = sx0 * invSpan, sy = sy0 * invSpan, sz = sz0 * invSpan;

  // Quarter-chord sweep angle from the span vector's x-component
  const sinSweep = clamp(Math.abs(sx), 0, 0.94);
  const cosSweep = Math.sqrt(1 - sinSweep * sinSweep);

  // Section normal perpendicular to streamwise forward (1,0,0) and span vector s:
  // Right wing (side=+1): s x (1,0,0) = (0, sz, -sy) -> +y up, tilts inward with positive dihedral.
  // Left wing  (side=-1): (1,0,0) x s = (0, -sz, sy) -> +y up, tilts inward with positive dihedral.
  // Vertical fin (role='vfin'): (1,0,0) x s = (0, -sz, sy) -> +z right for upright fin (0,1,0).
  let nx0, ny0, nz0;
  if (spec.side > 0 && spec.role !== 'vfin') {
    nx0 = 0; ny0 = sz; nz0 = -sy;
  } else {
    nx0 = 0; ny0 = -sz; nz0 = sy;
  }
  const nLen = Math.hypot(nx0, ny0, nz0) || 1;
  nx0 /= nLen; ny0 /= nLen; nz0 /= nLen;

  const foilRoot = AIRFOILS[spec.airfoil] || AIRFOILS.NACA_2412;
  const foilTip = spec.airfoilTip ? (AIRFOILS[spec.airfoilTip] || foilRoot) : foilRoot;
  const ds = perpSpan / n;
  const controls = (spec.controls || []).map((c) => ({
    type: c.type,
    eta0: c.eta0 ?? 0,
    eta1: c.eta1 ?? 1,
    cf: c.cf ?? 0.25,
    tau: c.tau ?? glauertTau(c.cf ?? 0.25),
    gain: c.gain ?? 1,
    rollGain: c.rollGain ?? c.gain ?? 1,
    yawGain: c.yawGain ?? c.gain ?? 1,
    sign: c.sign ?? 1,
    dClMax: c.dClMax ?? 0,
    dCd: c.dCd ?? 0,
    dCm: c.dCm ?? 0,
    dAlphaStall: c.dAlphaStall ?? 0,
    maxRad: (c.maxDeg ?? 25) * D2R,
  }));

  const startIdx = outElements.length;
  let totalArea = 0;
  for (let i = 0; i < n; i++) {
    const eta = (i + 0.5) / n;
    const px = lerp(rx, tx, eta);
    const py = lerp(ry, ty, eta);
    const pz = lerp(rz, tz, eta);
    const chord = lerp(spec.cRoot, spec.cTip, eta);
    const area = chord * ds;
    totalArea += area;

    // Geometric twist (washout: tip incidence < root incidence)
    const inc = lerp(spec.incRootDeg ?? 0, spec.incTipDeg ?? 0, eta) * D2R;
    const ci = Math.cos(inc), si = Math.sin(inc);
    const ux = ci, uy = ny0 * si, uz = nz0 * si;
    const nx = -si, ny = ny0 * ci, nz = nz0 * ci;

    // Prandtl tip-loss roll-off near free tips (eta -> 1)
    let tipLoss = 1;
    if (spec.tipLoss !== false) {
      const tipDist = Math.max(0.015, 1 - eta);
      const fArg = Math.min(20, (spec.arEff || 6) * 0.5 * tipDist);
      tipLoss = (2 / PI) * Math.acos(clamp(Math.exp(-fArg), 0, 0.9999));
      tipLoss = clamp(0.55 + 0.45 * tipLoss, 0.55, 1.0);
    }

    const elemControls = [];
    for (const c of controls) {
      const lo = Math.max(c.eta0, i / n);
      const hi = Math.min(c.eta1, (i + 1) / n);
      if (hi > lo + 1e-6) {
        const cov = (hi - lo) * n;
        elemControls.push({ ...c, cov });
      }
    }

    outElements.push({
      surfaceIndex,
      role: spec.role,
      side: spec.side || 0,
      eta,
      px, py, pz,
      chord, ds, area,
      ux, uy, uz,
      nx, ny, nz,
      sx, sy, sz,
      cosSweep,
      tipLoss,
      arEff: spec.arEff || 6.5,
      oswald: spec.oswald || 0.80,
      vortexK: spec.vortexK || 0,
      downwashReceives: !!spec.downwashReceives,
      tTail: !!spec.tTail,
      foil: eta < 0.5 ? foilRoot : foilTip,
      controls: elemControls,
      // Live telemetry (updated in-place each step, zero alloc)
      fx: 0, fy: 0, fz: 0,
      lx: 0, ly: 0, lz: 0,
      dx: 0, dy: 0, dz: 0,
      alpha: 0, cl: 0, cd: 0, stall: 0,
      inPropwash: 0, ge: 1,
    });
  }

  // Normalize tip-loss factors across the panel so spanwise lift redistributes realistically
  // (higher inboard, tapering toward the tip) without artificially shrinking total wing CLmax.
  if (spec.tipLoss !== false && totalArea > 0) {
    let weighted = 0;
    for (let i = 0; i < n; i++) {
      const el = outElements[startIdx + i];
      weighted += el.tipLoss * el.area;
    }
    const meanTip = weighted / totalArea;
    if (meanTip > 0.1) {
      const normScale = 1 / meanTip;
      for (let i = 0; i < n; i++) outElements[startIdx + i].tipLoss *= normScale;
    }
  }

  return {
    name: spec.name || spec.role,
    role: spec.role,
    side: spec.side || 0,
    startIdx,
    count: n,
    area: totalArea,
    span: panelSpan,
    arEff: spec.arEff || 6.5,
    oswald: spec.oswald || 0.80,
    cosSweep,
    meanX: 0.5 * (rx + tx),
    meanY: 0.5 * (ry + ty),
    meanZ: 0.5 * (rz + tz),
    lastCL: 0,
  };
}

// Compile propeller BEMT station geometry (radial x azimuthal blade elements)
function compileProp(p, cgModel) {
  const nRad = p.nRadial || 8;
  const nAz = p.nAzimuth || 6;
  const R = p.radius;
  const rHub = p.rHub || R * 0.16;
  const dr = (R - rHub) / nRad;
  const foil = AIRFOILS[p.airfoil] || AIRFOILS.CLARK_Y_PROP;
  const stations = [];
  for (let j = 0; j < nRad; j++) {
    const xi = (j + 0.5) / nRad;
    const r = rHub + (j + 0.5) * dr;
    const rNorm = r / R;
    const chord = (p.chordRoot || R * 0.11) * (1 - 0.52 * xi * xi) * (0.72 + 0.55 * Math.sin(PI * clamp(xi, 0.08, 0.95)));
    const pitchAt75 = (p.pitch75Deg || 22) * D2R;
    const betaGeo = Math.atan(Math.tan(pitchAt75) * (0.75 * R) / r);
    stations.push({ r, rNorm, dr, chord, betaGeo });
  }
  const azimuths = [];
  for (let k = 0; k < nAz; k++) {
    const psi = (k + 0.5) * (2 * PI / nAz);
    azimuths.push({ psi, cosP: Math.cos(psi), sinP: Math.sin(psi) });
  }
  return {
    engineIndex: p.engineIndex ?? 0,
    hx: p.hub[0] - cgModel.x,
    hy: p.hub[1] - cgModel.y,
    hz: p.hub[2] - cgModel.z,
    R,
    rHub,
    diskArea: PI * R * R,
    nBlades: p.nBlades || 2,
    dir: p.dir ?? 1,
    inertia: p.inertia || 1.2,
    constantSpeed: !!p.constantSpeed,
    betaMin: (p.betaMinDeg ?? 10) * D2R,
    betaMax: (p.betaMaxDeg ?? 52) * D2R,
    betaFixed: (p.pitch75Deg ?? 22) * D2R,
    betaNow: (p.pitch75Deg ?? 22) * D2R,
    washSwirlGain: p.washSwirlGain ?? 0.65,
    foil,
    stations,
    azimuths,
    thrust: 0,
    torque: 0,
    vSlip: 0,
    vSwirl: 0,
    rpm: 0,
    tipMach: 0,
    fx: 0, fy: 0, fz: 0,
    mx: 0, my: 0, mz: 0,
  };
}

// Residual Helmbold-vs-Prandtl lift-slope factor for low-AR and swept wings.
// Because subtracting alphaInd = CL/(pi*AR*e) already applies Prandtl's 1/(1 + a0/(pi*AR*e))
// reduction, we apply only the residual ratio (Helmbold / Prandtl) so 3D lift isn't double-reduced!
function residualFiniteFactor(ar, e, cosSweep, M) {
  if (M > 1.25) return clamp(1 - 0.14 / Math.max(0.8, ar), 0.78, 0.98);
  const a0 = 2 * PI;
  const prandtl = 1 / (1 + a0 / (PI * Math.max(1.0, ar) * Math.max(0.5, e)));
  const beta2 = Math.max(0.18, 1 - Math.min(M, 0.86) ** 2 * cosSweep * cosSweep);
  const tan2 = (1 - cosSweep * cosSweep) / Math.max(0.10, cosSweep * cosSweep);
  const helmbold = ar / (2 + Math.sqrt(4 + ar * ar * (1 + tan2 / beta2)));
  return clamp(helmbold / Math.max(0.15, prandtl), 0.62, 1.04);
}

export class BladeElementModel {
  constructor(spec) {
    this.spec = spec;
    this.id = spec.id;
    this.refS = spec.refS;
    this.refB = spec.refB;
    this.refC = spec.refC;
    this.wingH = spec.wingH ?? 0;
    this.cgModel = spec.cgModel;

    this.elements = [];
    this.surfaces = [];
    for (let i = 0; i < spec.surfaces.length; i++) {
      this.surfaces.push(compileSurface(spec.surfaces[i], spec.cgModel, i, this.elements));
    }

    let wingArea = 0, wingX = 0, wingY = 0, wingARSum = 0;
    let tailX = null;
    for (const s of this.surfaces) {
      if (s.role === 'wing') {
        wingArea += s.area;
        wingX += s.meanX * s.area;
        wingY += s.meanY * s.area;
        wingARSum += s.arEff * s.area;
      } else if ((s.role === 'htail' || s.role === 'vtail') && tailX === null) {
        tailX = s.meanX;
      }
    }
    this.wingArea = Math.max(1, wingArea);
    this.wingMeanX = wingX / this.wingArea;
    this.wingMeanY = wingY / this.wingArea;
    this.wingAR = wingARSum / this.wingArea;
    this.dxTail = Math.max(2, this.wingMeanX - (tailX ?? (this.wingMeanX - 5)));

    this.props = (spec.props || []).map((p) => compileProp(p, spec.cgModel));
    this.fuselage = {
      length: spec.fuselage?.length ?? 10,
      frontArea: spec.fuselage?.frontArea ?? 1.6,
      sideArea: spec.fuselage?.sideArea ?? 7.0,
      planArea: spec.fuselage?.planArea ?? 6.5,
      wetArea: spec.fuselage?.wetArea ?? 22.0,
      cd0: spec.fuselage?.cd0 ?? 0.015,
      cdWaveK: spec.fuselage?.cdWaveK ?? 0,
      cdWaveM0: spec.fuselage?.cdWaveM0 ?? 0.80,
      cdCross: spec.fuselage?.cdCross ?? 0.55,
      munkPitch: spec.fuselage?.munkPitch ?? 0.08,
      munkYaw: spec.fuselage?.munkYaw ?? 0.08,
      gearCd: spec.fuselage?.gearCd ?? 0.018,
      gearY: spec.fuselage?.gearY ?? -1.2,
      gearX: spec.fuselage?.gearX ?? -0.2,
    };

    this.downwashLag = 0;
    this.wingCL = 0;
    this.meanStall = 0;
    this.maxStall = 0;
    this.rootStall = 0;
    this.tipStall = 0;
    this.totalCL = 0;
    this.totalCD = 0;

    this._af = createAirfoilResult();
    this._afProp = createAirfoilResult();
    // WASM handle cache is internal machinery, not model state: keep it off
    // Object.keys() so state snapshots/tests ignore it.
    Object.defineProperty(this, '_betWasm', { value: undefined, writable: true, enumerable: false, configurable: true });
    this._out = {
      fx: 0, fy: 0, fz: 0,
      mx: 0, my: 0, mz: 0,
      propFx: 0, propFy: 0, propFz: 0,
      propMx: 0, propMy: 0, propMz: 0,
      CL: 0, CD: 0, stall: 0,
    };
  }

  reset() {
    this.downwashLag = 0;
    this.wingCL = 0;
    this.meanStall = 0;
    this.maxStall = 0;
    this.rootStall = 0;
    this.tipStall = 0;
    for (const s of this.surfaces) s.lastCL = 0;
    for (const p of this.props) {
      p.betaNow = p.betaFixed;
      p.thrust = 0; p.torque = 0; p.vSlip = 0; p.vSwirl = 0;
    }
    if (this._betWasm && this._betWasm.reset) this._betWasm.reset();
  }

  // Propeller Blade Element Momentum Theory (BEMT) with radial x azimuthal discretization,
  // Prandtl tip/hub loss, true P-factor, torque roll, gyroscopic precession, and spiraling slipstream.
  evalPropellers(vb, w, cgDx, atm, propsInput, dt) {
    const out = this._out;
    out.propFx = 0; out.propFy = 0; out.propFz = 0;
    out.propMx = 0; out.propMy = 0; out.propMz = 0;
    if (!this.props.length || !propsInput) return;

    const rho = atm.rho, aSound = atm.a, mu = airViscosity(atm.T);
    const af = this._afProp;

    for (let pi = 0; pi < this.props.length; pi++) {
      const prop = this.props[pi];
      const inp = propsInput[pi];
      if (!inp) {
        prop.thrust = 0; prop.torque = 0; prop.vSlip = 0; prop.vSwirl = 0;
        continue;
      }
      const rpm = Math.max(0, inp.rpm || 0);
      const omega = rpm * (PI / 30);
      prop.rpm = rpm;

      if (omega < 5) {
        prop.thrust = 0; prop.torque = 0; prop.vSlip = 0; prop.vSwirl = 0;
        prop.fx = prop.fy = prop.fz = prop.mx = prop.my = prop.mz = 0;
        continue;
      }

      const rxH = prop.hx - cgDx, ryH = prop.hy, rzH = prop.hz;
      const vhx = vb.x + (w.y * rzH - w.z * ryH);
      const vhy = vb.y + (w.z * rxH - w.x * rzH);
      const vhz = vb.z + (w.x * ryH - w.y * rxH);
      const vAxial = Math.max(-5, vhx);

      let dBeta = 0;
      const vDiskBase = Math.max(0, vAxial);
      const tEst = Math.max(0, inp.thrustRef ?? prop.thrust);
      let vIndMean = 0.5 * (-vDiskBase + Math.sqrt(vDiskBase * vDiskBase + 2 * tEst / Math.max(0.05, rho * prop.diskArea)));
      vIndMean = clamp(vIndMean, 0, 55);

      if (prop.constantSpeed && inp.powerAvail != null && omega > 20) {
        // Aerodynamic target pitch at 75% radius: advance angle phi_75 + optimal ~5 deg AoA.
        const betaFlow = clamp(
          Math.atan2(vDiskBase + vIndMean, Math.max(10, 0.75 * omega * prop.R)) + 5.0 * D2R,
          prop.betaMin, prop.betaMax
        );
        if (dt <= 0) {
          prop.betaNow = betaFlow;
        } else {
          const qTarget = Math.max(0, inp.powerAvail) / omega;
          const qRef = prop.rawTorque != null ? prop.rawTorque : prop.torque;
          const qErr = qTarget - qRef;
          const govRate = clamp(qErr / Math.max(400, qTarget + 200), -1, 1) * 0.25;
          const betaTarget = clamp(betaFlow + govRate * 0.005, prop.betaMin, prop.betaMax);
          prop.betaNow += (betaTarget - prop.betaNow) * Math.min(1, dt * 3.0);
        }
        dBeta = prop.betaNow - prop.betaFixed;
      } else {
        prop.betaNow = prop.betaFixed;
      }

      let Ttot = 0, Qtot = 0, FyTot = 0, FzTot = 0;
      let MxTot = 0, MyTot = 0, MzTot = 0;
      const dir = prop.dir;
      const nB = prop.nBlades;
      const azWeight = nB / prop.azimuths.length;

      for (let j = 0; j < prop.stations.length; j++) {
        const st = prop.stations[j];
        const r = st.r, dr = st.dr, c = st.chord;
        const beta = st.betaGeo + dBeta;
        const vTanRot = omega * r;
        const sinPhiEst = Math.max(0.08, (vDiskBase + vIndMean) / Math.hypot(vDiskBase + vIndMean, Math.max(1, vTanRot)));
        const fTip = (nB * 0.5) * (prop.R - r) / Math.max(0.01, r * sinPhiEst);
        const fHub = (nB * 0.5) * (r - prop.rHub) / Math.max(0.01, r * sinPhiEst);
        const Fprandtl = clamp((2 / PI) * Math.acos(clamp(Math.exp(-Math.min(20, fTip)), 0, 0.9999))
          * (2 / PI) * Math.acos(clamp(Math.exp(-Math.min(20, fHub)), 0, 0.9999)), 0.15, 1.0);

        for (let k = 0; k < prop.azimuths.length; k++) {
          const az = prop.azimuths[k];
          const dy = r * az.cosP;
          const dz = r * az.sinP;
          // Tangential blade velocity direction (CW from cockpit: top moves +z, right moves -y)
          const ty = -dir * az.sinP;
          const tz = dir * az.cosP;

          const vTanAir = vTanRot - (vhy * ty + vhz * tz);
          const vAxLocal = vAxial + vIndMean * Fprandtl;
          const vMag = Math.hypot(vAxLocal, vTanAir);
          if (vMag < 0.5) continue;

          const phi = Math.atan2(vAxLocal, Math.max(0.5, vTanAir));
          const alphaB = beta - phi;
          const Re = rho * vMag * c / mu;
          const Mloc = vMag / aSound;

          evalAirfoil360(prop.foil, alphaB, Re, Mloc, Mloc, 0, 0, 0, 0, 0, 0, 0, af);

          const qdA = 0.5 * rho * vMag * vMag * c * dr * azWeight * Fprandtl;
          const sinP = Math.sin(phi), cosP = Math.cos(phi);
          const dT = qdA * (af.cl * cosP - af.cd * sinP);
          const dFtan = qdA * (af.cl * sinP + af.cd * cosP);
          const dFy = -dFtan * ty;
          const dFz = -dFtan * tz;

          Ttot += dT;
          Qtot += dFtan * r;
          FyTot += dFy;
          FzTot += dFz;

          const ex = rxH, ey = ryH + dy, ez = rzH + dz;
          MxTot += ey * dFz - ez * dFy;
          MyTot += ez * dT - ex * dFz;
          MzTot += ex * dFy - ey * dT;
        }
      }

      prop.rawTorque = Qtot;
      if (inp.thrustRef != null && Math.abs(Ttot) > 10 && inp.matchEngineThrust) {
        const scale = clamp(inp.thrustRef / Ttot, 0.25, 2.6);
        Ttot *= scale; Qtot *= scale; FyTot *= scale; FzTot *= scale;
        MxTot *= scale; MyTot *= scale; MzTot *= scale;
      }

      // Gyroscopic precession: M_gyro = -(w_body x L_prop)
      const Lx = dir * prop.inertia * omega;
      MyTot += -w.z * Lx;
      MzTot += w.y * Lx;

      const tPos = Math.max(0, Ttot);
      const vIndSolved = 0.5 * (-vDiskBase + Math.sqrt(vDiskBase * vDiskBase + 2 * tPos / Math.max(0.05, rho * prop.diskArea)));
      prop.vSlip = 1.65 * vIndSolved;
      prop.vSwirl = clamp(
        prop.washSwirlGain * dir * (Qtot / Math.max(10, rho * prop.diskArea * Math.max(8, vDiskBase + vIndSolved) * prop.R * 0.7)),
        -22, 22
      );
      prop.thrust = Ttot;
      prop.torque = Qtot;
      prop.tipMach = Math.hypot(vAxial, omega * prop.R) / aSound;
      prop.fx = Ttot; prop.fy = FyTot; prop.fz = FzTot;
      prop.mx = MxTot; prop.my = MyTot; prop.mz = MzTot;

      out.propFx += Ttot; out.propFy += FyTot; out.propFz += FzTot;
      out.propMx += MxTot; out.propMy += MyTot; out.propMz += MzTot;
    }
  }

  evaluate(p) {
    // Rust WASM fast path (this._betWasm: undefined/null = retry until the kernel
    // loads, false = permanently unavailable, handle = active). Falls back to JS.
    if (this._betWasm === undefined || this._betWasm === null) {
      this._betWasm = attachBetWasmModel(this);
    }
    if (this._betWasm && betWasmActive()) {
      try {
        return this._betWasm.evaluate(p);
      } catch {
        this._betWasm = false;
      }
    }
    const out = this._out;
    out.fx = 0; out.fy = 0; out.fz = 0;
    out.mx = 0; out.my = 0; out.mz = 0;
    out.CL = 0; out.CD = 0; out.stall = 0;

    const vb = p.vb, w = p.w, atm = p.atm, ctrl = p.ctrl;
    const V = Math.hypot(vb.x, vb.y, vb.z);
    const M = V / atm.a;
    const rho = atm.rho;
    const mu = airViscosity(atm.T);
    const cgDx = p.cgDx || 0;
    const agl = Math.max(0.25, p.agl ?? 100);
    const updateState = p.updateState !== false;

    this.evalPropellers(vb, w, cgDx, atm, p.props, updateState ? (p.dt || 0) : 0);

    let wyx = 0, wyy = 1, wyz = 0;
    if (p.quat) {
      const qx = p.quat.x, qy = p.quat.y, qz = p.quat.z, qw = p.quat.w;
      wyx = 2 * (qx * qy + qw * qz);
      wyy = 1 - 2 * (qx * qx + qz * qz);
      wyz = 2 * (qy * qz - qw * qx);
    }

    const af = this._af;
    const cScale = ctrl.ctrlScale ?? 1;
    const wingSpan = this.refB;
    const bodyAlpha = V > 0.5 ? Math.atan2(-vb.y, vb.x) : 0;
    const bodyBeta = V > 0.5 ? Math.asin(clamp(vb.z / V, -1, 1)) : 0;

    // Wing-to-tail downwash with physical transport lag tau = dxTail / V
    const epsTarget = (2 * this.wingCL) / (PI * Math.max(1.5, this.wingAR));
    let epsTail = this.downwashLag;
    if (updateState && p.dt > 0 && V > 5) {
      const tauLag = clamp(this.dxTail / Math.max(V, 15), 0.02, 0.35);
      this.downwashLag += (epsTarget - this.downwashLag) * Math.min(1, p.dt / tauLag);
      epsTail = this.downwashLag;
    } else {
      epsTail = epsTarget;
    }

    let wingLiftSum = 0;
    let wingStallSum = 0, wingAreaWeight = 0;
    let rootStallSum = 0, rootAreaWeight = 0;
    let tipStallSum = 0, tipAreaWeight = 0;
    let maxStall = 0;
    const qRef = 0.5 * rho * V * V;

    for (let si = 0; si < this.surfaces.length; si++) {
      const surf = this.surfaces[si];
      const liftRes = residualFiniteFactor(surf.arEff, surf.oswald, surf.cosSweep, M);
      const surfCLPrev = surf.lastCL;
      let surfLift = 0;

      for (let ei = 0; ei < surf.count; ei++) {
        const el = this.elements[surf.startIdx + ei];
        const rx = el.px - cgDx, ry = el.py, rz = el.pz;

        // 1) Local airspeed from translation + rotation (vb + w x r)
        const dmp = ctrl.dampScale ?? 1;
        let vx = vb.x + dmp * (w.y * rz - w.z * ry);
        let vy = vb.y + dmp * (w.z * rx - w.x * rz);
        let vz = vb.z + dmp * (w.x * ry - w.y * rx);

        // 2) Upstream propeller spiraling slipstream injection
        let inWash = 0;
        for (let pi = 0; pi < this.props.length; pi++) {
          const pr = this.props[pi];
          if (pr.vSlip <= 0.1) continue;
          const dxBehind = pr.hx - el.px;
          if (dxBehind <= 0.05) continue;
          const rStream = pr.R * (0.94 - 0.12 * smooth(0, pr.R * 4, dxBehind));
          const dyW = el.py - pr.hy;
          const dzW = el.pz - pr.hz;
          const rDist = Math.hypot(dyW, dzW);
          if (rDist < rStream * 1.15) {
            const wFac = 1 - smooth(rStream * 0.72, rStream * 1.15, rDist);
            const decay = 1 / (1 + 0.035 * dxBehind / Math.max(0.5, pr.R));
            const fW = wFac * decay;
            inWash = Math.max(inWash, fW);
            vx += pr.vSlip * fW;
            const invR = 1 / Math.max(0.25 * pr.R, rDist);
            const swirlMag = pr.vSwirl * fW * Math.min(1, rDist / (0.45 * pr.R));
            vy += swirlMag * dzW * invR;
            vz -= swirlMag * dyW * invR;
          }
        }

        // 3) Wing-to-tail downwash & T-tail deep-stall wake blanking
        let qWake = 1;
        const hElem = Math.max(0.25, agl + wyx * rx + wyy * ry + wyz * rz);
        const r16 = (16 * hElem / wingSpan) ** 2;
        const ge = r16 / (1 + r16);
        const gnd = 1 - ge;

        if (el.downwashReceives) {
          const epsLocal = clamp(epsTail * ge, -0.35, 0.35);
          vy += Math.max(0, vx) * Math.tan(epsLocal);
          if (el.tTail && bodyAlpha > 0.22) {
            const dxW = Math.max(1, this.wingMeanX - el.px);
            const wakeY = this.wingMeanY + dxW * Math.tan(bodyAlpha - epsLocal * 0.5);
            const sep = Math.abs(el.py - wakeY);
            const blank = (1 - smooth(0.4, 1.8, sep)) * smooth(0.22, 0.42, bodyAlpha);
            qWake = 1 - 0.55 * blank;
          }
        }

        // 4) Project local velocity onto the element's 2D section plane
        const vu = vx * el.ux + vy * el.uy + vz * el.uz;
        const vn = vx * el.nx + vy * el.ny + vz * el.nz;
        const v2 = vu * vu + vn * vn;
        if (v2 < 0.04) {
          if (updateState) {
            el.fx = el.fy = el.fz = el.lx = el.ly = el.lz = el.dx = el.dy = el.dz = 0;
            el.alpha = el.cl = el.cd = el.stall = 0; el.inPropwash = inWash; el.ge = ge;
          }
          continue;
        }
        const vSec = Math.sqrt(v2);
        const alphaGeo = Math.atan2(-vn, vu);

        // 5) Control surface deflections covering this blade element
        let dAlpha0 = 0, dAlphaStall = 0, dClMax = 0, dCdSurf = 0, dCmSurf = 0, spoiler = 0;
        let allMovingRad = 0;
        for (let ci = 0; ci < el.controls.length; ci++) {
          const c = el.controls[ci];
          const cov = c.cov;
          switch (c.type) {
            case 'aileron': {
              const def = ctrl.da * c.sign * cScale;
              dAlpha0 += def * c.tau * c.gain * cov;
              dCdSurf += 0.015 * Math.abs(def) * cov;
              dCmSurf -= 0.14 * def * cov;
              break;
            }
            case 'flap': {
              const flRad = ctrl.flaps || 0;
              const fl = clamp(flRad / Math.max(1e-3, c.maxRad), 0, 1.2);
              dAlpha0 += flRad * c.tau * c.gain * cov;
              dClMax += c.dClMax * fl * cov;
              dCdSurf += c.dCd * fl * fl * cov;
              dCmSurf += c.dCm * fl * cov;
              break;
            }
            case 'slat': {
              const sl = clamp((ctrl.slats || 0) / Math.max(1e-3, c.maxRad), 0, 1.2);
              dAlphaStall += c.dAlphaStall * sl * cov;
              dClMax += c.dClMax * sl * cov;
              dCdSurf += c.dCd * sl * cov;
              break;
            }
            case 'spoiler': {
              spoiler = Math.max(spoiler, (ctrl.spoilers || 0) * c.gain * cov);
              break;
            }
            case 'rollSpoiler': {
              const rs = el.side < 0 ? (ctrl.rollSpoilL || 0) : (ctrl.rollSpoilR || 0);
              spoiler = Math.max(spoiler, rs * c.gain * cov);
              break;
            }
            case 'elevator': {
              const def = -ctrl.de * c.sign * cScale;
              dAlpha0 += def * c.tau * c.gain * cov;
              dCdSurf += 0.012 * Math.abs(def) * cov;
              dCmSurf -= 0.10 * def * cov;
              break;
            }
            case 'rudder': {
              const def = -ctrl.dr * c.sign * cScale;
              dAlpha0 += def * c.tau * c.gain * cov;
              dCdSurf += 0.014 * Math.abs(def) * cov;
              break;
            }
            case 'ruddervator': {
              const vL = ctrl.vtailL ?? ctrl.de;
              const vR = ctrl.vtailR ?? ctrl.de;
              const sym = 0.5 * (vL + vR);
              const diff = el.side < 0 ? 0.5 * (vL - vR) : -0.5 * (vL - vR);
              const def = -(sym * c.gain + diff * c.yawGain) * c.sign * cScale;
              dAlpha0 += def * c.tau * cov;
              dCdSurf += 0.014 * Math.abs(def) * cov;
              break;
            }
            case 'elevon': {
              const def = (-ctrl.de * c.gain + ctrl.da * c.sign * c.rollGain) * cScale;
              dAlpha0 += def * c.tau * cov;
              dCdSurf += 0.012 * Math.abs(def) * cov;
              dCmSurf += c.dCm * ctrl.de * cScale * cov;
              break;
            }
            case 'allMoving': {
              allMovingRad += -ctrl.dr * c.sign * c.gain * cScale * cov;
              break;
            }
          }
        }

        // 6) Finite-wing induced angle alpha_i (generates true induced drag & adverse yaw)
        // Solve Prandtl's lifting-line fixed point analytically using local Mach-scaled lift slope
        // (avoids explicit surfCLPrev period-2 oscillation on low-AR transonic/supersonic surfaces).
        const alphaIn = alphaGeo + allMovingRad;
        const Mloc = vSec / atm.a;
        const Mn = Mloc * el.cosSweep;
        const pgEst = Mn < 0.86
          ? 1 / Math.sqrt(1 - Math.min(Mn, 0.82) ** 2)
          : (Mn < 1.20 ? 1.55 : clamp(4.0 / (Math.max(0.55, Math.sqrt(Mn * Mn - 1)) * 5.8), 0.16, 1.55));
        const a2d = 6.0 * clamp(pgEst, 0.16, 1.80) * liftRes;
        const piARe = PI * Math.max(1.2, el.arEff) * el.oswald;
        const alpha0Foil = 0.5 * (el.foil.low.alpha0 + el.foil.high.alpha0);
        const cl3dEst = clamp((a2d / (1 + a2d / piARe)) * (alphaIn - alpha0Foil + dAlpha0), -2.2, 2.8);
        const alphaInd = clamp((cl3dEst / piARe) * ge, -0.35, 0.35);
        const alphaEff = alphaIn - alphaInd * (1 - smooth(0.35, 0.85, Math.abs(alphaIn)));

        // 7) Evaluate 2D airfoil at local Re and sweep-corrected normal Mach
        const Re = rho * vSec * el.chord / mu;
        evalAirfoil360(
          el.foil, alphaEff, Re, Mn, Mloc,
          dAlpha0, dAlphaStall, dClMax, dCdSurf, dCmSurf, spoiler, el.vortexK, af
        );

        const cl3D = af.cl * lerp(liftRes, 1.0, af.stall) * el.tipLoss * (1 + 0.10 * gnd * (1 - af.stall));
        const sinAi = Math.sin(alphaInd * (1 - af.stall));
        const cosAi = Math.cos(alphaInd * (1 - af.stall));
        const cdTotal = af.cd + Math.max(0, cl3D * sinAi);
        const clNet = cl3D * cosAi;

        // 8) Convert 2D lift & drag to 3D body-frame force vector
        // Swept-wing sideslip coupling: windward swept panel sees reduced effective sweep (higher q_n),
        // producing authentic positive dihedral roll stability Cl_beta proportional to CL * sin(sweep).
        let sweepFac = 1;
        if (el.role !== 'vfin' && el.side !== 0 && Math.abs(el.sx) > 0.05) {
          sweepFac = clamp(1 + 0.65 * el.side * (-el.sx) * (vz / Math.max(vSec, 5)), 0.70, 1.30);
        }
        const qdS = 0.5 * rho * v2 * el.area * qWake * sweepFac * sweepFac;
        const invV = 1 / vSec;
        const du = vu * invV, dn = vn * invV;
        const dragDirX = -(du * el.ux + dn * el.nx);
        const dragDirY = -(du * el.uy + dn * el.ny);
        const dragDirZ = -(du * el.uz + dn * el.nz);
        const liftDirX = -dn * el.ux + du * el.nx;
        const liftDirY = -dn * el.uy + du * el.ny;
        const liftDirZ = -dn * el.uz + du * el.nz;

        const Lmag = qdS * clNet;
        const Dmag = qdS * cdTotal;
        const lx = liftDirX * Lmag, ly = liftDirY * Lmag, lz = liftDirZ * Lmag;
        const dx = dragDirX * Dmag, dy = dragDirY * Dmag, dz = dragDirZ * Dmag;
        const fx = lx + dx, fy = ly + dy, fz = lz + dz;

        out.fx += fx; out.fy += fy; out.fz += fz;

        // Moment about CG including transonic AC shift
        const acX = rx - af.acShift * el.chord * el.ux;
        const acY = ry - af.acShift * el.chord * el.uy;
        const acZ = rz - af.acShift * el.chord * el.uz;
        out.mx += acY * fz - acZ * fy;
        out.my += acZ * fx - acX * fz;
        out.mz += acX * fy - acY * fx;

        // Local airfoil section pitching moment + chordwise rotational pitch-rate damping (Theodorsen)
        const sSign = el.role === 'vfin' ? 0 : (el.side >= 0 ? 1 : -1);
        if (sSign !== 0) {
          const qLoc = (w.x * el.sx + w.y * el.sy + w.z * el.sz) * sSign;
          const dCmRot = -0.55 * (el.chord / Math.max(vSec, 15)) * qLoc * dmp * (1 - 0.5 * af.stall);
          const mSec = qdS * el.chord * (af.cm + dCmRot);
          out.mx += mSec * el.sx * sSign;
          out.my += mSec * el.sy * sSign;
          out.mz += mSec * el.sz * sSign;
        }

        surfLift += clNet * el.area;
        if (el.role === 'wing') {
          wingLiftSum += clNet * el.area;
          wingStallSum += af.stall * el.area;
          wingAreaWeight += el.area;
          if (el.eta < 0.35) { rootStallSum += af.stall * el.area; rootAreaWeight += el.area; }
          if (el.eta > 0.65) { tipStallSum += af.stall * el.area; tipAreaWeight += el.area; }
          if (af.stall > maxStall) maxStall = af.stall;
        }

        if (updateState) {
          el.fx = fx; el.fy = fy; el.fz = fz;
          el.lx = lx; el.ly = ly; el.lz = lz;
          el.dx = dx; el.dy = dy; el.dz = dz;
          el.alpha = alphaGeo;
          el.cl = clNet;
          el.cd = cdTotal;
          el.stall = af.stall;
          el.inPropwash = inWash;
          el.ge = ge;
        }
      }

      const surfCLNow = clamp(surfLift / Math.max(0.1, surf.area), -2.5, 3.0);
      if (updateState || p.syncSurfaces) {
        surf.lastCL = surfCLNow;
      }
    }

    // 9) 3D Fuselage & Nacelle Body Element Aerodynamics
    if (V > 0.5) {
      const fus = this.fuselage;
      const ReF = Math.max(1e5, rho * V * fus.length / mu);
      const cfRatio = Math.pow(Math.log10(1e7) / Math.log10(ReF), 2.2);
      const sinA = Math.sin(bodyAlpha), sinB = Math.sin(bodyBeta);
      // Transonic drag rise peaks near M ~ 1.08 then decays supersonically per Sears-Haack/Ackeret theory.
      let cdWaveF = 0;
      if (M > fus.cdWaveM0 && fus.cdWaveK > 0) {
        const mPeak = fus.cdWaveM0 < 0.86 ? 1.07 : Math.max(fus.cdWaveM0 + 0.14, 1.08);
        if (M <= mPeak) {
          cdWaveF = fus.cdWaveK * (M - fus.cdWaveM0) ** 2;
        } else {
          const cdPeak = fus.cdWaveK * (mPeak - fus.cdWaveM0) ** 2;
          cdWaveF = cdPeak * (0.02 + 0.98 * Math.sqrt(mPeak * mPeak - 0.92) / Math.sqrt(M * M - 0.92));
        }
      }
      const cdGear = fus.gearCd * (ctrl.gearPos || 0);
      const cdBody = fus.cd0 * clamp(cfRatio, 0.75, 1.35) + cdWaveF
        + (fus.cdCross * (fus.planArea / this.refS)) * sinA * sinA * Math.abs(sinA)
        + (fus.cdCross * (fus.sideArea / this.refS)) * sinB * sinB * Math.abs(sinB);

      const invV = 1 / V;
      const dxB = vb.x * invV, dyB = vb.y * invV, dzB = vb.z * invV;
      const qS = qRef * this.refS;
      const dBody = qS * cdBody;
      out.fx -= dxB * dBody;
      out.fy -= dyB * dBody;
      out.fz -= dzB * dBody;

      if (cdGear > 1e-5) {
        const dG = qS * cdGear;
        const gx = fus.gearX - cgDx, gy = fus.gearY;
        const fgx = -dxB * dG, fgy = -dyB * dG, fgz = -dzB * dG;
        out.fx += fgx; out.fy += fgy; out.fz += fgz;
        out.mz += gx * fgy - gy * fgx;
      }

      const cyBody = -(fus.sideArea / this.refS) * 0.45 * Math.sin(2 * bodyBeta);
      const clBody = (fus.planArea / this.refS) * 0.28 * Math.sin(2 * bodyAlpha);
      out.fz += qS * cyBody;
      out.fy += qS * clBody;
      out.mz += qS * this.refC * fus.munkPitch * Math.sin(2 * bodyAlpha);
      out.my -= qS * this.refB * fus.munkYaw * Math.sin(2 * bodyBeta);
    }

    const wingCL = wingLiftSum / this.wingArea;
    const meanStall = wingAreaWeight > 0 ? wingStallSum / wingAreaWeight : 0;
    if (updateState) {
      this.wingCL = wingCL;
      this.meanStall = meanStall;
      this.maxStall = maxStall;
      this.rootStall = rootAreaWeight > 0 ? rootStallSum / rootAreaWeight : 0;
      this.tipStall = tipAreaWeight > 0 ? tipStallSum / tipAreaWeight : 0;
    } else if (p.syncSurfaces) {
      this.wingCL = wingCL;
    }
    if (qRef > 1) {
      const qS = qRef * this.refS;
      const invV = 1 / V;
      const dAlong = -(out.fx * vb.x + out.fy * vb.y + out.fz * vb.z) * invV;
      const lPerp = out.fy * Math.cos(bodyAlpha) + out.fx * Math.sin(bodyAlpha);
      out.CL = lPerp / qS;
      out.CD = dAlong / qS;
    }
    out.stall = meanStall;
    if (updateState) {
      this.totalCL = out.CL;
      this.totalCD = out.CD;
    }
    return out;
  }

  // Solve steady-state longitudinal trim (alpha, de, required thrust T) directly with BET.
  solveTrim({ V, gammaRad, mass, grav, atm, cgDx, flaps, slats, slatSchedule = null, gearPos, thrustLineY, thrustCantRad = 0, deMin = -0.35, deMax = 0.35, props = null, ctrlScale = 1 }) {
    const Wneed = mass * grav * Math.cos(gammaRad);
    const Wclimb = mass * grav * Math.sin(gammaRad);
    const vb = { x: V, y: 0, z: 0 };
    const wZero = { x: 0, y: 0, z: 0 };
    const ctrl = {
      de: 0, da: 0, dr: 0, flaps: flaps || 0, slats: slats || 0,
      spoilers: 0, rollSpoilL: 0, rollSpoilR: 0, gearPos: gearPos || 0,
      vtailL: 0, vtailR: 0, ctrlScale,
    };

    const qS = 0.5 * atm.rho * V * V * this.refS;
    this.wingCL = clamp(Wneed / Math.max(1, qS), -0.5, 2.0);
    for (const s of this.surfaces) s.lastCL = s.role === 'wing' ? this.wingCL : 0;

    const cosC = Math.cos(thrustCantRad), sinC = Math.sin(thrustCantRad);
    let alpha = 0.04, de = 0, T = 0;
    for (let outer = 0; outer < 14; outer++) {
      let lo = -0.26, hi = 0.36;
      for (let i = 0; i < 24; i++) {
        const mid = 0.5 * (lo + hi);
        vb.x = V * Math.cos(mid); vb.y = -V * Math.sin(mid);
        if (slatSchedule) ctrl.slats = slatSchedule(mid);
        ctrl.de = de; ctrl.vtailL = de; ctrl.vtailR = de;
        const r = this.evaluate({ vb, w: wZero, quat: null, agl: 1000, cgDx, atm, dt: 0, ctrl, props, updateState: false });
        const fxT = T * cosC, fyT = -T * sinC;
        const fyProp = props ? r.propFy : 0;
        const lift = (r.fy + fyT + fyProp) * Math.cos(mid) + (r.fx + fxT) * Math.sin(mid);
        if (lift < Wneed) lo = mid; else hi = mid;
      }
      alpha = 0.5 * (lo + hi);
      vb.x = V * Math.cos(alpha); vb.y = -V * Math.sin(alpha);

      ctrl.de = de; ctrl.vtailL = de; ctrl.vtailR = de;
      // Sync surface lastCL and wingCL at the current converged (alpha, de)
      if (slatSchedule) ctrl.slats = slatSchedule(alpha);
      const r0 = this.evaluate({ vb, w: wZero, quat: null, agl: 1000, cgDx, atm, dt: 0, ctrl, props, updateState: false, syncSurfaces: true });
      const fyProp0 = props ? r0.propFy : 0;
      const drag = -(r0.fx * Math.cos(alpha) - (r0.fy + fyProp0) * Math.sin(alpha));
      T = Math.max(0, (drag + Wclimb) / Math.max(0.5, Math.cos(alpha - thrustCantRad)));
      if (props) {
        for (let k = 0; k < props.length; k++) props[k].thrustRef = T / props.length;
      }

      let dLo = deMin, dHi = deMax;
      for (let i = 0; i < 22; i++) {
        const dMid = 0.5 * (dLo + dHi);
        ctrl.de = dMid; ctrl.vtailL = dMid; ctrl.vtailR = dMid;
        const r = this.evaluate({ vb, w: wZero, quat: null, agl: 1000, cgDx, atm, dt: 0, ctrl, props, updateState: false });
        const mNet = r.mz + (props ? r.propMz : -(thrustLineY || 0) * T);
        if (mNet < 0) dLo = dMid; else dHi = dMid;
      }
      de = 0.5 * (dLo + dHi);
    }
    // Final sync so surf.lastCL and downwashLag match the exact trimmed (alpha, de)
    vb.x = V * Math.cos(alpha); vb.y = -V * Math.sin(alpha);
    ctrl.de = de; ctrl.vtailL = de; ctrl.vtailR = de;
    this.evaluate({ vb, w: wZero, quat: null, agl: 1000, cgDx, atm, dt: 0, ctrl, props, updateState: false, syncSurfaces: true });
    this.downwashLag = (2 * this.wingCL) / (PI * Math.max(1.5, this.wingAR));
    if (!Number.isFinite(this.downwashLag)) this.downwashLag = 0;
    return { alpha, de, T };
  }
}
