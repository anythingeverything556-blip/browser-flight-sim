import * as THREE from 'three';
import { airData, trueAirspeedFromCas } from './airdata.js';
import { isa, gravityAt, R_EARTH, OMEGA_EARTH } from './atmosphere.js';
import { landingLimits, modeOf } from './difficulty.js';
import { FlightModel, lerpTable, smooth, clamp, UP, newEngine, tyre, surfaceTyreGrip, TYRE_B, TYRE_C, KAPPA_PK, V_REG } from './flight.js';

const KT = 1.943844; 
// Experimental 737-800-specific configuration using Earthwing's transport
// rigid-body solver. Public geometry and an empirical clean drag polar are
// combined with provisional, unvalidated stability, gear and engine estimates.
// This is a research prototype, not PMDG flight code, a certified flight model,
// or a source for real-world aviation use.
export const B738 = {
  S: 124.577, B: 35.79, C: 3.96, LENGTH: 39.5, HEIGHT: 12.57, AR: 9.45,
  EMPTY: 41412, PAYLOAD: 13000, FUEL_MAX: 20897, FUEL_START: 10000,
  MTOW: 79015, MLW: 66360, MZFW: 62731,
  THRUST0: 121430, // CFM56-7B27 certified takeoff rating, N, not an engine deck
  VMO: 340, MMO: 0.82, VLE: 320, VLO: 270, VLE_EMERG: 320,
  V_PANEL_MAX: 300, NZ_LIMIT: 2.5, NZ_NEG_LIMIT: -1.0, NZ_FLAP_LIMIT: 2.0, NZ_FLAP_NEG: -0.1,
  VS_CLEAN_210: 145, VR_210: 142, V2_210: 150, VREF_210: 140, VMCG: 110,
  CEILING: 41000 * .3048, CRUISE_ALT: 35000 * .3048, CRUISE_MACH: 0.785,
  GEAR_UP_TIME: 12, GEAR_DOWN_TIME: 15,
};
// The slat angles, transit rates and speeds are approximations until validated.
export const NOTCHES = [
  { name:'UP', slat:0, flap:0, vfe:Infinity },
  { name:'1', slat:14, flap:1, vfe:250 },
  { name:'2', slat:14, flap:2, vfe:250 },
  { name:'5', slat:14, flap:5, vfe:250 },
  { name:'10', slat:25, flap:10, vfe:210 },
  { name:'15', slat:25, flap:15, vfe:200 },
  { name:'25', slat:25, flap:25, vfe:190 },
  { name:'30', slat:25, flap:30, vfe:175 },
  { name:'40', slat:25, flap:40, vfe:162 },
];
export const NOTCH_TAKEOFF = 3, NOTCH_APPROACH = 5, NOTCH_LANDING = 8;
const FLAP_RATE = 40 / 45, SLAT_RATE = 25 / 10;
const SPOILER_TIME = 3.5;
const SPOILER_LANDING_AIR_TIME = 1, SPOILER_DEPLOY_GS = 25, SPOILER_STOW_GS = 8, SPOILER_MAX_THRUST = 0.35;
const REV_TIME = 1.8; 

// Deployed contact positions and visual tire radii measured on the prepared
// model. Spring rates, inertias and thrust arms remain simulator estimates.
export const B738_CG = new THREE.Vector3(0, 2.7, 0);
const MAC_LE_X = 0.25 * B738.C;
// Representative, evenly loaded 737-800 for the sim, not a loading envelope.
// Fuel near the wing changes the total mass moment; it does not move the CG
// aft by a fixed distance every time the tanks approach empty.
const ZERO_FUEL_CG_X = -0.050, FUEL_CG_X = 0.235;
// Prototype takeoff-only damping above a normal rotation rate. Unlike a
// hard rate limit, it still permits overshoot or a tail strike on overcontrol.
const ROTATION_RATE = 2.55 * Math.PI / 180, ROTATION_DAMP = 1350;
const B = (x, y, z) => new THREE.Vector3(x - B738_CG.x, y - B738_CG.y, z - B738_CG.z);
export const B738_GEAR = [
  { name:'nose', p:new THREE.Vector3(12.245, -2.548, 0), k:5.0e5, c:8.0e4, steer:true, brake:false, R:0.340, J:25, TB:0 },
  { name:'left', p:new THREE.Vector3(-3.359, -2.873, -2.862), k:2.2e6, c:2.4e5, steer:false, brake:true, R:0.561, J:110, TB:5.5e4 },
  { name:'right', p:new THREE.Vector3(-3.359, -2.873, 2.862), k:2.2e6, c:2.4e5, steer:false, brake:true, R:0.561, J:110, TB:5.5e4 },
];
export const B738_HARD = [
  ['nose', B(19.5, 2.2, 0)], ['belly', B(5, 1.1, 0)], ['tail', B(-18, 2.2, 0)],
  ['left wingtip', B(-3, 3, -17.9)], ['right wingtip', B(-3, 3, 17.9)],
  ['left engine', B(2, 1.0, -5.5)], ['right engine', B(2, 1.0, 5.5)],
];
export const B738_ENGINES = [B(2, 1.8, -5.5), B(2, 1.8, 5.5)];
const THRUST_LINE_Y = B738_ENGINES[0].y; // symmetric engine installations share this vertical arm
const D2R = Math.PI / 180;
const DE_UP = 21 * D2R, DE_DN = 15 * D2R, DA_MAX = 22 * D2R, DR_MAX = 27 * D2R; 
export const TRIM_AUTH = 0.6; 
const STEER_LO = 50, STEER_HI = 7, STEER_FADE = 20; 
const CASTOR_MIN = 0.3, CASTOR_V0 = 10, CASTOR_V1 = 35;

// BW prototype calibration: low-detent Fowler travel and the deployed
// leading edge contribute appreciable lift before the large landing detents.
// Match the representative Flaps 5 rotation envelope without changing clean CL.
const FLAP_CL = [[0, 0], [1, .10], [5, .33], [15, .42], [30, .60], [40, .76]];
const FLAP_CD = [[0, 0], [15, 0.008], [30, 0.025], [43, 0.045]];      
const SLAT_CD = [[0, 0], [14, 0.002], [25, 0.005]];
const FLAP_CM = [[0, 0], [15, -0.04], [30, -0.08], [43, -0.14]];     
const FLAP_CLMAX = [[0, 0], [5, .15], [15, .27], [30, .53], [43, .98]];
const SLAT_CLMAX = [[0, 0], [14, 0.20], [25, 0.32]];
export const CL0 = 0.32, CLA = 4.6, CLMAX0 = 1.4, CLQ = 6, CL_DE = 0.35, CD0 = 0.023, K_IND = 0.044; 
const CM0 = 0.04, CMA = -1.10, CMQ = -18, CMAD = -6, CM_DE = 1.13; 
const GEAR_CD = 0.015, SPOIL_CD = 0.05, ENG_OUT_CD = 0.004, WAVE_M0 = 0.76, WAVE_K = 6; 
const CY_B = -0.55, CY_DR = -0.16, CL_B = -0.10, CL_P = -0.45, CL_R = 0.15, CL_DA = 0.07, CL_DR = 0.012; 
const CN_B = 0.15, CN_P = -0.04, CN_R = -0.15, CN_DA = -0.012, CN_DR = 0.11; 
const SPOILER_DLIFT_GND = 0.45, SPOILER_DLIFT_AIR = 0.18; 
const pgFac = (M) => 1 / Math.sqrt(1 - Math.min(0.9 * M, 0.55) ** 2); 
const clmaxAt = (flapDeg, slatDeg, M, mx = 1) => (CLMAX0 + lerpTable(FLAP_CLMAX, flapDeg) + lerpTable(SLAT_CLMAX, slatDeg)) * mx * (1 - 0.5 * Math.max(0, M - 0.35));

export function b738Lift(alpha, flapDeg, slatDeg, M = 0, mx = 1, drop = 0.22) {
  const cla = CLA * pgFac(M), cl0 = CL0 + lerpTable(FLAP_CL, flapDeg), clmax = clmaxAt(flapDeg, slatDeg, M, mx), as = (clmax - cl0) / cla, an = (-0.9 - cl0) / cla;
  const lin = cl0 + cla * alpha, plate = 1.05 * Math.sin(2 * alpha);
  if (alpha > as) { const t = smooth(as, as + 0.12, alpha); return (clmax * (1 - drop * t)) * (1 - smooth(0.45, 0.8, alpha)) + plate * smooth(0.45, 0.8, alpha); }
  if (alpha < an) { const t = smooth(an, an - 0.14, alpha); return -0.9 * (1 - 0.3 * t) * (1 - smooth(-0.45, -0.8, alpha)) + plate * smooth(-0.45, -0.8, alpha); }
  return lin;
}
export const stallAlpha = (flapDeg, slatDeg, M = 0, mx = 1) => (clmaxAt(flapDeg, slatDeg, M, mx) - CL0 - lerpTable(FLAP_CL, flapDeg)) / (CLA * pgFac(M));
export const zeroLiftAlpha = (flapDeg, M = 0) => -(CL0 + lerpTable(FLAP_CL, flapDeg)) / (CLA * pgFac(M));

export const ratingAt = (iasKt) => 1 - 0.15 * smooth(160, 240, iasKt); 
export const thrustMax = (rho, M, iasKt = 0) => {
  // Separate the low-speed takeoff schedule from the high-Mach thrust lapse.
  // The old model carried the full takeoff derate into cruise and ran out of
  // power at normal altitude. This blend is empirical, not a CFM engine deck.
  const cruise = smooth(0.50, 0.77, M), takeoff = ratingAt(iasKt);
  return B738.THRUST0 * (rho / 1.225) ** (0.90 - 0.09 * cruise)
    * (1 - 0.2 * M - 0.3 * M * M) * (takeoff + (1 - takeoff) * cruise);
};
const THR_FRAC = [[0, 0.035], [0.2, 0.075], [0.4, 0.18], [0.6, 0.36], [0.8, 0.62], [0.9, 0.80], [1, 1]]; 
export const thrustFrac = (dry) => lerpTable(THR_FRAC, dry);
const REV_PEAK = 3600 * 9.80665; 
const REV_ENGINES_REAL = [0, 1]; 
const SFC = (M) => 0.372 + (0.594 - 0.372) * Math.min(1, M / 0.8); 
const FF_IDLE = 650 / 3600; 
const SPOOL_TAU = 2.0, SPOOL_UP = 0.14, SPOOL_DN = 0.4; 
const N1_IDLE = 30, N2_IDLE = 60, EGT_IDLE = 300, EGT_TO = 655; 
const REV_SPEED_OFF = 14; 

export const B738_MODES = {
  realistic: { damp: 1, stab: 1, ctrl: 1, clmax: 1, stallDrop: 0.22, wingDrop: 1, spool: 1, thrust: 1, brake: 1, reverse: 1, revEngines: REV_ENGINES_REAL, autoSpoilers: false, autoRev: false, flapRate: 1, gearTime: 1, vlim: 1, struct: 1 },
  medium: { damp: 1.3, stab: 1.12, ctrl: 1.15, clmax: 1.04, stallDrop: 0.12, wingDrop: 0.5, spool: 1.4, thrust: 1.03, brake: 1.25, reverse: 1.8, revEngines: [0, 1], autoSpoilers: true, autoRev: false, flapRate: 2, gearTime: 0.75, vlim: 1.08, struct: 1.25 },
  easy: { damp: 1.7, stab: 1.25, ctrl: 1.3, clmax: 1.09, stallDrop: 0.04, wingDrop: 0, spool: 2, thrust: 1.06, brake: 1.6, reverse: 3, revEngines: [0, 1], autoSpoilers: true, autoRev: true, flapRate: 3, gearTime: 0.6, vlim: 1.18, struct: 1.5, protect: true },
};

const IXX_210 = 1.96e6, IYY_210 = 4.1e6, IZZ_210 = 2.8e6;

export const vfeFor = (flapDeg, _slatDeg) => flapDeg > 30 ? 162 : flapDeg > 25 ? 175 : flapDeg > 15 ? 190 : flapDeg > 10 ? 200 : flapDeg > 5 ? 210 : flapDeg > 0.1 ? 250 : Infinity;
const ENG_OUT_DRAG = (rho, V) => ENG_OUT_CD * 0.5 * rho * V * V * B738.S; 

const _qi = new THREE.Quaternion(), _dq = new THREE.Quaternion();
const V3 = () => new THREE.Vector3();
const _air = V3(), _vb = V3(), _d = V3(), _lift = V3(), _side = V3(), _fa = V3(), _mb = V3(), _F = V3(), _T = V3(), _w = V3(), _fwd = V3(), _r = V3(), _vp = V3(),
  _fh = V3(), _right = V3(), _Fg = V3(), _rc = V3(), _I = V3(), _Iw = V3(), _gyro = V3(), _w2 = V3(), _t = V3(), _cg = V3();
const _mp = { m: 0, cgx: 0, Ix: 0, Iy: 0, Iz: 0 };
const _betCtrl = { de: 0, da: 0, dr: 0, flaps: 0, slats: 0, spoilers: 0, rollSpoilL: 0, rollSpoilR: 0, gearPos: 1, vtailL: 0, vtailR: 0, ctrlScale: 1 };
const _betInput = { vb: null, w: null, quat: null, agl: 0, cgDx: 0, atm: null, dt: 0, ctrl: _betCtrl, props: null, updateState: true };
const NG = B738_GEAR.length, NE = 2;

export class B738Model extends FlightModel {
  constructor() {
    super();
    this.type = 'b738';
    this.mode = 'medium'; this.mx = B738_MODES.medium;
    this.land = landingLimits('b738', 'medium');
    this.fuel = B738.FUEL_MAX; this.cgx = B738_CG.x; this.payload = B738.PAYLOAD;
    this.flaps = 0; this.slats = 0; this.flapCmd = 0;
    this.spoilers = 0; this.spoilerCmd = false; this.autoSpeedbrake = false; this.spoilerAirTime = 0;
    this.rollSpoil = { l: 0, r: 0 };
    this.reverserCmd = false; this.rpm = 0;
    this.engines = Array.from({ length: NE }, () => this.newEng());
    this.sasOn = true; this.antiSkid = true;
    this.contacts = new Array(NG).fill(0); this.compress = new Array(NG).fill(0); this.wheel = new Array(NG).fill(0); this.brakePress = new Array(NG).fill(0);
    this.tailGearCmd = false; this.tailGearPos = 0; this.tailContact = 0; this.tailWheel = 0;
    this.gearOverspeed = false; this.noTrim = false; this.pushing = false; this.nosteer = 0;
    this.surfN = { el: 0, ail: 0, rud: 0 }; 
    this.bet = null; // no B738 blade-element model is validated yet
  }
  newEng() { const e = newEngine(); Object.assign(e, { n1: 0, n2: 0, itt: 15, egt: 15, rpm: 0, lit: true, fail: false, spin: 1, rev: 0, revPow: 0, ffLbh: 0 }); return e; }
  setTailGear() { return false; }
  get magnetos() { return this.engines.some((e) => !e.fail); }
  set magnetos(v) { for (const e of this.engines) e.fail = !v; }
  get mass() { return B738.EMPTY + this.payload + this.fuel; }
  setMode(mode) { this.mode = modeOf(mode); this.mx = B738_MODES[this.mode]; this.land = landingLimits('b738', this.mode); }
  failEngine(i, fail = true) { if (this.engines[i]) this.engines[i].fail = !!fail; }
  massProps() {
    const zeroFuel = B738.EMPTY + this.payload, m = zeroFuel + this.fuel, s = m / 65000;
    _mp.m = m; _mp.cgx = B738_CG.x + (zeroFuel * ZERO_FUEL_CG_X + this.fuel * FUEL_CG_X) / m;
    _mp.Ix = IXX_210 * s; _mp.Iy = IYY_210 * s; _mp.Iz = IZZ_210 * s;
    return _mp;
  }
  // Start on the modeled oleos, rather than dropping from a flat attitude.
  // Solve the loaded nose/main heights and left/right runway cross-slope.
  placeOnGround(heading, groundAt, fallbackHeight) {
    const yaw = new THREE.Quaternion().setFromAxisAngle(UP, Math.PI / 2 - heading * D2R);
    const cg = this.massProps().cgx, weight = this.mass * gravityAt(fallbackHeight);
    const [nose, left, right] = B738_GEAR;
    const noseRatio = (cg - left.p.x) / (nose.p.x - left.p.x);
    const heights = B738_GEAR.map((g, i) => {
      const pos = g.p.clone(); pos.x -= cg; pos.applyQuaternion(yaw);
      const ground = groundAt(this.pos.x + pos.x, this.pos.z + pos.z);
      this.contacts[i] = weight * (i === 0 ? noseRatio : (1 - noseRatio) / 2);
      this.compress[i] = this.contacts[i] / g.k;
      return (Number.isFinite(ground) ? ground : fallbackHeight) - g.p.y - this.compress[i];
    });
    const mainHeight = (heights[1] + heights[2]) / 2;
    const pitch = Math.max(-.16, Math.min(.16, (heights[0] - mainHeight) / (nose.p.x - left.p.x)));
    const bank = Math.max(-.12, Math.min(.12, (heights[1] - heights[2]) / (right.p.z - left.p.z)));
    this.pos.y = mainHeight + pitch * (cg - left.p.x);
    this.quat.copy(yaw).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(bank, 0, pitch, 'ZXY')));
    this.onGround = true;
  }
  scheduleCG() {}
  
  updateSas(V) {
    const s = this.sas; s.de = 0; s.da = 0;
    if (!this.sasOn || this.onGround || V < 60) { s.dr = 0; return; }
    s.dr = clamp(60 / V * this.w.y * 0.9, -0.3, 0.3);
  }
  setFlaps(notch) { this.flapCmd = clamp(Math.round(notch), 0, NOTCHES.length - 1); }
  
  setGear(down) {
    if (!down && (this.weightOnWheels() || this.onGround || this.damageState?.bellySlide > 0.05)) return false;
    this.gearDown = !!down; return true;
  }
  get speedbrakesSelected() { return this.spoilerCmd || this.autoSpeedbrake; }
  setSpoilers(on) {
    this.spoilerCmd = !!on;
    this.autoSpeedbrake = false; // A manual command overrides the landing assist.
    return true;
  }
  updateSpeedbrakes(dt, iasKt) {
    const groundSpeed = Math.hypot(this.vel.x, this.vel.z);
    const mainLoaded = this.onGround && this.contacts[1] + this.contacts[2] > 0.1 * this.mass * gravityAt(this.pos.y);
    const forwardThrust = !this.reverserCmd && this.engines.some((_, i) => this.throttle + (this.leverTrim?.[i] || 0) >= SPOILER_MAX_THRUST);
    if (mainLoaded) {
      // Easy/Medium assist is a touchdown event, not a sustained throttle/speed trigger.
      if (this.mx.autoSpoilers && !this.spoilerCmd && this.spoilerAirTime >= SPOILER_LANDING_AIR_TIME && groundSpeed > SPOILER_DEPLOY_GS && !forwardThrust) this.autoSpeedbrake = true;
      this.spoilerAirTime = 0;
    } else if (!this.onGround) this.spoilerAirTime += dt;
    if (!this.mx.autoSpoilers || (!mainLoaded && this.spoilerAirTime >= SPOILER_LANDING_AIR_TIME) || forwardThrust || groundSpeed < SPOILER_STOW_GS) this.autoSpeedbrake = false;

    const cap = iasKt > B738.V_PANEL_MAX && !this.onGround ? 0.5 : 1;
    const target = this.speedbrakesSelected ? cap : 0;
    const prev = this.spoilers;
    this.spoilers += clamp(target - prev, -dt / SPOILER_TIME, dt / SPOILER_TIME);
    if ((prev < 0.5) !== (this.spoilers < 0.5)) this.events.push({ type: this.spoilers >= 0.5 ? 'spoilers-out' : 'spoilers-in' });
  }
  
  setReverser(on) {
    if (on && !this.weightOnWheels()) return false;
    this.reverserCmd = !!on; return true;
  }
  weightOnWheels() { let s = 0; for (let i = 0; i < NG; i++) s += this.contacts[i]; return s > 0.1 * this.mass * gravityAt(this.pos ? this.pos.y : 0); }
  nrev() { return this.engines.reduce((n, e) => n + (e.rev > 0.9 ? 1 : 0), 0); }

  
  setEngines(th) {
    this.throttle = th;
    const fuelOk = this.fuel > 0 || this.unlimitedFuel;
    for (const e of this.engines) {
      e.lit = fuelOk && !e.fail; e.spin = e.lit ? 1 : 0.12; e.rev = 0; e.revPow = 0;
      e.dry = e.lit ? clamp(th, 0, 1) : 0; e.ab = 0; e.abLit = false; e.unstart = 0;
      this.engineGauges(e, isa(this.pos ? this.pos.y : 0), true);
    }
    this.spool = th;
  }
  engineGauges(e, atm, snap, dt = 0) {
    const n1 = e.lit ? N1_IDLE + (100 - N1_IDLE) * e.dry : 30 * e.spin, n2 = e.lit ? N2_IDLE + (100 - N2_IDLE) * e.dry : 60 * e.spin;
    const egtT = e.lit ? EGT_IDLE + (EGT_TO - EGT_IDLE) * e.dry ** 1.3 : atm.T - 273.15;
    e.n1 = n1; e.n2 = n2; e.egt = snap ? egtT : e.egt + (egtT - e.egt) * Math.min(1, dt / 6); e.itt = e.egt;
    e.rpm = n1;
  }
  
  updateEngines(dt, atm, M, V, gs) {
    const mx = this.mx, fuelOk = this.fuel > 0 || this.unlimitedFuel, wow = this.onGround;
    
    const rho = atm.rho, sig = rho / 1.225, tmax = thrustMax(rho, M, V * Math.sqrt(sig) * KT) * mx.thrust;
    if (this.eThrust === undefined) this.eThrust = new Array(NE).fill(0);
    if (this.reverserCmd && !this.weightOnWheels()) this.reverserCmd = false; 
    if (this.reverserCmd && mx.autoRev && gs < 8) this.reverserCmd = false;
    let total = 0, ff = 0;
    for (let i = 0; i < NE; i++) {
      const e = this.engines[i], hasRev = mx.revEngines.includes(i);
      e.lit = fuelOk && !e.fail;
      const rcmd = this.reverserCmd && hasRev ? 1 : 0;
      e.rev += clamp(rcmd - e.rev, -dt / REV_TIME, dt / REV_TIME);
      const revOpen = e.rev > 0.9, revBusy = e.rev > 0.02 && !revOpen;
      
      const own = clamp(this.throttle + ((this.leverTrim && this.leverTrim[i]) || 0), 0, 1); 
      const lever = revBusy || (this.reverserCmd && !hasRev) ? 0 : revOpen ? (mx.autoRev ? 0.9 : Math.min(own, 0.9)) : own;
      const target = e.lit ? clamp(lever, 0, 1) : 0;
      e.dry += clamp((target - e.dry) / (SPOOL_TAU / mx.spool), -SPOOL_DN * mx.spool, SPOOL_UP * mx.spool) * dt;
      e.dry = clamp(e.dry, 0, 1);
      e.spin += ((e.lit ? 1 : 0.12) - e.spin) * Math.min(1, dt / 8);
      e.ab = 0; e.abLit = false; e.unstart = 0;
      let T = 0;
      const frac = thrustFrac(e.dry);
      if (e.lit) {
        const fwd = tmax * frac * (1 - smooth(0.05, 0.5, e.rev));
        const rev = REV_PEAK * mx.reverse * frac * (0.4 + 0.6 * Math.min(1, V / 70)) * sig * smooth(0.6, 0.95, e.rev) * smooth(REV_SPEED_OFF - 6, REV_SPEED_OFF, gs);
        T = fwd - rev;
        e.ff = (Math.abs(T) / 9.80665 * SFC(M) / 3600 * (1 + 0.35 * (1 - e.dry)) + FF_IDLE * Math.sqrt(sig) * (1 - 0.7 * e.dry));
      } else { T = -ENG_OUT_DRAG(atm.rho, V); e.ff = 0; }
      e.thrust = T; e.revPow = revOpen ? e.dry : 0; e.ffLbh = e.ff * 3600 * 2.20462;
      this.eThrust[i] = T; total += T; ff += e.ff;
      this.engineGauges(e, atm, false, dt);
    }
    this.rpm = this.engines.reduce((s, e) => s + e.n1, 0) / NE;
    this.spool = this.engines[0].dry;
    this.ffTotal = ff;
    return total;
  }

  reset(pos, headingDeg, speed, onGround, gammaDeg = 0, config = {}) {
    const spawnAtm = isa(pos.y), casMs = airData({ V: speed, M: speed / spawnAtm.a, rho: spawnAtm.rho, T: spawnAtm.T }).cas;
    if (!Number.isFinite(this.fuel) || this.fuel > B738.FUEL_MAX) this.fuel = B738.FUEL_MAX;
    const kias = casMs * KT;
    
    const autoNotch = onGround ? 0 : kias < 145 ? NOTCH_LANDING : kias < 170 ? NOTCH_APPROACH : kias < 210 ? 3 : 0;
    const notch = Number.isFinite(config?.flapNotch) ? clamp(Math.round(config.flapNotch), 0, NOTCHES.length - 1) : autoNotch;
    this.flapCmd = notch; this.flaps = NOTCHES[notch].flap; this.slats = NOTCHES[notch].slat;
    this.spoilers = 0; this.spoilerCmd = false; this.autoSpeedbrake = false; this.spoilerAirTime = 0;
    this.reverserCmd = false; this.rollSpoil = { l: 0, r: 0 };
    this.b738Doors = { passenger: false, cargo: false };
    this.engines = Array.from({ length: NE }, () => this.newEng());
    this.noTrim = true;
    super.reset(pos, headingDeg, speed, onGround, gammaDeg);
    this.noTrim = false;
    this.engines = Array.from({ length: NE }, () => this.newEng());
    this.eThrust = new Array(NE).fill(0);
    this.gearDown = onGround || (config?.gearDown ?? kias < B738.VLO * 0.85); this.gearPos = this.gearDown ? 1 : 0; this.chute = 'stowed'; this.gearOverspeed = false;
    this.contacts = new Array(NG).fill(0); this.compress = new Array(NG).fill(0); this.brakePress = new Array(NG).fill(0);
    this.wheel = B738_GEAR.map((g) => (this.gearDown ? speed / g.R : 0));
    this.surfN = { el: 0, ail: 0, rud: 0 };
    if (onGround) this.setEngines(0); else { this.setEngines(0.6); if (speed > 30) this.trimLevel(gammaDeg); }
    this.out.flaps = this.flaps; this.out.slats = this.slats;
  }

  
  
  trimSolve(V, gammaDeg, flapDeg, gearPos, slatDeg = this.slats) {
    const atm = isa(this.pos.y), M = V / atm.a, mp = this.massProps(), g = gammaDeg * D2R, qS = 0.5 * atm.rho * V * V * B738.S;
    const W = mp.m * (gravityAt(this.pos.y) - V * V * Math.cos(g) ** 2 / (R_EARTH + Math.max(0, this.pos.y))), pg = pgFac(M), mx = this.mx;
    const dCg = (B738_CG.x - mp.cgx) / B738.C, fcm = lerpTable(FLAP_CM, flapDeg);
    const cdCfg = CD0 + lerpTable(FLAP_CD, flapDeg) + lerpTable(SLAT_CD, slatDeg) + GEAR_CD * gearPos + WAVE_K * Math.max(0, M - WAVE_M0) ** 2;
    const arm = -THRUST_LINE_Y;
    if (this.aeroModel === 'bet' && this.bet) {
      const gravEff = gravityAt(this.pos.y) - V * V * Math.cos(g) ** 2 / (R_EARTH + Math.max(0, this.pos.y));
      const s = this.bet.solveTrim({ V, gammaRad: g, mass: mp.m, grav: gravEff, atm, cgDx: mp.cgx - B738_CG.x, flaps: flapDeg * D2R, slats: slatDeg * D2R, gearPos, thrustLineY: -arm, deMin: -DE_DN, deMax: DE_UP, ctrlScale: mx.ctrl });
      return { alpha: s.alpha, de: s.de, T: s.T, trim: clamp(s.de / (s.de > 0 ? DE_UP : DE_DN) / TRIM_AUTH, -1, 1), M, rho: atm.rho };
    }
    let alpha = 0.05, de = 0, T = 0;
    for (let it = 0; it < 14; it++) {
      // Use flight-path forces, matching step(): thrust is along the body,
      // so at nonzero AoA it carries some lift as well as balancing drag.
      const need = (W * Math.cos(g) - T * Math.sin(alpha)) / qS;
      let lo = -0.2, hi = stallAlpha(flapDeg, slatDeg, M, mx.clmax) - 0.005;
      for (let i = 0; i < 30; i++) { const mid = (lo + hi) / 2; if (b738Lift(mid, flapDeg, slatDeg, M, mx.clmax, mx.stallDrop) - CL_DE * pg * de * mx.ctrl < need) lo = mid; else hi = mid; }
      alpha = (lo + hi) / 2;
      const CD = cdCfg + K_IND * need * need;
      T = Math.max(0, (CD * qS + W * Math.sin(g)) / Math.cos(alpha));
      de = clamp(-(CM0 + CMA * mx.stab * pg * alpha + fcm + dCg * need + arm * T / (qS * B738.C)) / (CM_DE * pg * mx.ctrl), -DE_DN, DE_UP);
    }
    return { alpha, de, T, trim: clamp(de / (de > 0 ? DE_UP : DE_DN) / TRIM_AUTH, -1, 1), M, rho: atm.rho };
  }
  trimLevel(gammaDeg = 0) {
    if (this.noTrim) return;
    const V = this.vel.length(), g = gammaDeg * D2R, s = this.trimSolve(V, gammaDeg, this.flaps, this.gearPos), alpha = s.alpha;
    this.trim = s.trim;
    // Initialize an absolute, wings-level equilibrium at the current heading.
    // Re-trimming after a preset change must not accumulate pitch or climb.
    const heading = new THREE.Vector3(1, 0, 0).applyQuaternion(this.quat);
    this.quat.setFromAxisAngle(UP, Math.atan2(-heading.z, heading.x))
      .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), alpha + g));
    const fwd = new THREE.Vector3(1, 0, 0).applyQuaternion(this.quat), side = new THREE.Vector3(0, 0, 1).applyQuaternion(this.quat);
    this.vel.copy(fwd).applyAxisAngle(side, -alpha).multiplyScalar(V);
    const tmax = thrustMax(s.rho, s.M, V * Math.sqrt(s.rho / 1.225) * KT) * this.mx.thrust * NE;
    let lo = 0, hi = 1;
    for (let i = 0; i < 30; i++) { const mid = (lo + hi) / 2; if (tmax * thrustFrac(mid) < s.T) lo = mid; else hi = mid; }
    this.setEngines((lo + hi) / 2);
  }
  
  setTakeoffTrim() {
    const V = trueAirspeedFromCas(1.05 * this.vSpeed(B738.V2_210) / KT, isa(this.pos.y));
    this.trim = this.trimSolve(V, 0, NOTCHES[this.flapCmd].flap, 1, NOTCHES[this.flapCmd].slat).trim;
    return this.trim;
  }
  
  vSpeed(v210) { return v210 * Math.sqrt(this.mass / 65000); }
  vref() { return B738.VREF_210 * Math.sqrt(this.mass / 65000); }

  step(dt, groundAt, wind) {
    if (this.crashed || !(dt > 0)) return;
    const { S, B: SPAN, C } = B738, mx = this.mx;
    _qi.copy(this.quat).invert();
    const air = _air.copy(this.vel).sub(wind), vb = _vb.copy(air).applyQuaternion(_qi), V = vb.length();
    const atm = isa(this.pos.y), grav = gravityAt(this.pos.y), M = V / atm.a, qbar = 0.5 * atm.rho * V * V;
    const alpha = V > 1 ? Math.atan2(-vb.y, vb.x) : 0, beta = V > 1 ? Math.asin(clamp(vb.z / V, -1, 1)) : 0;
    if (this.alphaPrev == null) this.alphaPrev = alpha;
    this.alphaDot += (clamp((alpha - this.alphaPrev) / dt, -3, 3) - this.alphaDot) * Math.min(1, 20 * dt); this.alphaPrev = alpha;
    const mp = this.massProps(), m = mp.m, I = _I.set(mp.Ix, mp.Iy, mp.Iz); this.cgx = mp.cgx;
    const cgv = _cg.set(mp.cgx - B738_CG.x, 0, 0);
    const { eas, cas } = airData({ V, M, rho: atm.rho, T: atm.T });
    const ias = cas, iasKt = cas * KT, gs = this.vel.length();

    
    const nt = NOTCHES[this.flapCmd];
    this.flaps += clamp(nt.flap - this.flaps, -FLAP_RATE * mx.flapRate * dt, FLAP_RATE * mx.flapRate * dt);
    this.slats += clamp(nt.slat - this.slats, -SLAT_RATE * mx.flapRate * dt, SLAT_RATE * mx.flapRate * dt);
    
    if (!this.gearDown && this.gearPos >= 0.98 && this.weightOnWheels()) { this.gearDown = true; this.events.push({ type: 'gear-interlock' }); }
    const gearTarget = this.gearDown ? 1 : 0;
    if (this.gearPos !== gearTarget) {
      const tt = (this.gearDown ? B738.GEAR_DOWN_TIME : B738.GEAR_UP_TIME) * mx.gearTime;
      this.gearPos += clamp(gearTarget - this.gearPos, -dt / tt, dt / tt);
      if (this.gearPos === gearTarget) this.events.push('gear-lock');
    }
    const gearOver = this.gearPos > 0.02 && iasKt > B738.VLE * mx.vlim;
    if (gearOver && !this.gearOverspeed) this.events.push({ type: 'gear-overspeed' });
    this.gearOverspeed = gearOver;

    
    this.updateSpeedbrakes(dt, iasKt);

    
    this.updateSas(V);
    const act = (cur, cmd, rate) => cur + clamp((clamp(cmd, -1, 1) - cur) * dt / (0.05 + dt), -rate * dt, rate * dt);
    this.surf.de = act(this.surf.de, this.ctrl.de, 3); this.surf.da = act(this.surf.da, this.ctrl.da, 3); this.surf.dr = act(this.surf.dr, this.ctrl.dr + this.sas.dr, 3);
    const deCmd = clamp(this.surf.de + this.trim * TRIM_AUTH, -1, 1), dEc = deCmd * (deCmd > 0 ? DE_UP : DE_DN), dRc = this.surf.dr * DR_MAX, dA = this.surf.da * DA_MAX;
    const dE = dEc, dR = dRc; 
    this.surfN.el = deCmd; this.surfN.ail = this.surf.da; this.surfN.rud = this.surf.dr;
    const rollIn = Math.abs(this.surf.da) < 0.08 ? 0 : (Math.abs(this.surf.da) - 0.08) / 0.92;
    this.rollSpoil.l = this.surf.da < 0 ? rollIn : 0; this.rollSpoil.r = this.surf.da > 0 ? rollIn : 0;

    
    const thrustSum = this.updateEngines(dt, atm, M, V, gs), fuelOk = this.fuel > 0 || this.unlimitedFuel;
    let nOut = 0; for (const e of this.engines) if (!e.lit) nOut++;

    
    const bodyAgl = this.pos.y - groundAt(this.pos.x, this.pos.z);
    const hWing = Math.max(0.3, bodyAgl - 0.2);
    const r16 = (16 * hWing / SPAN) ** 2, ge = r16 / (1 + r16);

    
    const Vk = Math.max(V, 20), bv = SPAN / (2 * Vk), cv = C / (2 * Vk), pg = pgFac(M);
    const p = this.w.x, q = this.w.z, r = -this.w.y;
    const flapDeg = this.flaps, slatDeg = this.slats;
    const sp = this.spoilers, qS = qbar * S, as = stallAlpha(flapDeg, slatDeg, M, mx.clmax);
    const fa = _fa.set(0, 0, 0);
    const fb = fa; fb.x += thrustSum;
    const mb = _mb.set(0, 0, 0);
    for (let i = 0; i < NE; i++) { const pe = B738_ENGINES[i], Ti = this.eThrust[i]; mb.y += pe.z * Ti; mb.z -= pe.y * Ti; }
    let stall = 0, CL = 0, CD = 0;
    if (this.aeroModel === 'bet' && this.bet) {
      _betCtrl.de = dE; _betCtrl.da = dA; _betCtrl.dr = dR; _betCtrl.flaps = flapDeg * D2R; _betCtrl.slats = slatDeg * D2R;
      _betCtrl.spoilers = sp; _betCtrl.rollSpoilL = this.rollSpoil.l; _betCtrl.rollSpoilR = this.rollSpoil.r;
      _betCtrl.gearPos = this.gearPos; _betCtrl.ctrlScale = mx.ctrl; _betCtrl.dampScale = mx.damp;
      _betInput.vb = vb; _betInput.w = this.w; _betInput.quat = this.quat; _betInput.agl = Math.max(0.3, bodyAgl);
      _betInput.cgDx = cgv.x; _betInput.atm = atm; _betInput.dt = dt; _betInput.props = null; _betInput.updateState = true;
      _betInput.skipTelemetry = !this.betTelemetry;
      const br = this.bet.evaluate(_betInput);
      fa.set(br.fx + thrustSum, br.fy, br.fz);
      mb.x += br.mx; mb.y += br.my; mb.z += br.mz;
      stall = br.stall; CL = br.CL; CD = br.CD;
    } else {
      stall = smooth(as, as + 0.1, alpha);
      const dLift = (this.onGround ? SPOILER_DLIFT_GND : SPOILER_DLIFT_AIR) * sp;
      CL = b738Lift(alpha, flapDeg, slatDeg, M, mx.clmax, mx.stallDrop) - CL_DE * pg * dE * mx.ctrl + CLQ * q * cv - dLift;
      const kInd = K_IND;
      CD = CD0 + lerpTable(FLAP_CD, flapDeg) + lerpTable(SLAT_CD, slatDeg) + GEAR_CD * this.gearPos + SPOIL_CD * sp + WAVE_K * Math.max(0, M - WAVE_M0) ** 2
        + kInd * CL * CL * ge + 0.6 * stall * Math.sin(alpha) ** 2 + 0.25 * Math.abs(Math.sin(beta));
      const bC = clamp(beta, -0.5, 0.5);
      const Cy = CY_B * bC + CY_DR * dR;
      if (V > 0.5) {
        const d = _d.copy(vb).divideScalar(V);
        const lift = _lift.set(0, 1, 0).addScaledVector(d, -d.y); if (lift.lengthSq() > 1e-6) lift.normalize();
        const side = _side.set(0, 0, 1).addScaledVector(d, -d.z); if (side.lengthSq() > 1e-6) side.normalize();
        fa.addScaledVector(d, -qS * CD).addScaledVector(lift, qS * CL).addScaledVector(side, qS * Cy);
      }
      if (V > 1) {
        const fcm = lerpTable(FLAP_CM, flapDeg);
        const Cm = CM0 + CMA * mx.stab * pg * alpha * (1 - 0.15 * stall) - 0.10 * stall + fcm + mx.damp * (CMQ * q * cv + CMAD * this.alphaDot * cv) + CL * (B738_CG.x - mp.cgx) / C;
        // The old ground multiplier amplified both trim and the pilot's pull,
        // even after liftoff. Add authority only to positive column movement,
        // and damp the pitch-rate transient as the nose gear unloads. Fade out
        // continuously above the runway; do not lock the pitch angle or rate.
        const rotate = this.gearDown && this.gearPos >= .98 && this.throttle > .78
          ? smooth(.78, .97, this.throttle) * (1 - smooth(4, 14, bodyAgl)) : 0;
        let rotationMoment = 0;
        if (rotate > 0) {
          const upColumn = Math.max(0, Math.min(this.surf.de, deCmd));
          // Use the preceding step's nose load; there is no discontinuity when
          // the strut lifts off. Extra authority is not added to trim alone.
          const noseLoaded = smooth(0, .045, this.contacts[0] / (m * grav));
          const rotationElevator = DE_UP * Math.min(2.65 * upColumn, .77 + .32 * noseLoaded);
          rotationMoment = rotate * (CM_DE * pg * rotationElevator * mx.ctrl
            - ROTATION_DAMP * Math.max(q - ROTATION_RATE, 0) * cv);
        }
        mb.z += qS * C * (Cm + CM_DE * pg * dE * mx.ctrl + rotationMoment);
        const wd = mx.wingDrop;
        const Cl = CL_B * mx.stab * bC + CL_P * mx.damp * (1 - 0.8 * stall * wd) * p * bv + CL_R * (1 + 4 * stall * wd) * r * bv + CL_DA * mx.ctrl * (1 - 0.5 * stall * wd) * dA * (1 + 0.15 * Math.max(0, this.rollSpoil.l + this.rollSpoil.r)) + CL_DR * dR;
        const Cn = CN_B * mx.stab * bC + CN_P * p * bv + CN_R * mx.damp * r * bv + CN_DA * dA + CN_DR * mx.ctrl * dR;
        mb.x += qS * SPAN * Cl;
        mb.y -= qS * SPAN * Cn;
      }
    }

    const F = _F.copy(fb).applyQuaternion(this.quat), T = _T.set(0, 0, 0);
    F.y -= m * grav;
    F.y += m * (this.vel.x * this.vel.x + this.vel.z * this.vel.z) / (R_EARTH + Math.max(0, this.pos.y));
    { const lat = this.latDeg * D2R, Oy = OMEGA_EARTH * Math.sin(lat), Oz = -OMEGA_EARTH * Math.cos(lat), v = this.vel;
      F.x -= 2 * m * (Oy * v.z - Oz * v.y); F.y -= 2 * m * (Oz * v.x); F.z -= 2 * m * (-Oy * v.x); }

    
    let onGround = false;
    let maxExcessPen = 0;
    const wWorld = _w.copy(this.w).applyQuaternion(this.quat), fwd = _fwd.set(1, 0, 0).applyQuaternion(this.quat);
    const dead = this.crashOff;
    this.nosteer = 0; // must recenter when the nose leaves the ground or gear retracts
    for (let i = 0; i < NG; i++) {
      const g = B738_GEAR[i];
      const rr = _r.copy(g.p).sub(cgv).applyQuaternion(this.quat);
      const px = this.pos.x + rr.x, py = this.pos.y + rr.y, pz = this.pos.z + rr.z;
      let pen = groundAt(px, pz) - py;
      const was = this.contacts[i];
      this.contacts[i] = 0; this.compress[i] = 0;
      if (pen <= 0 || this.gearPos < 0.98 || this.gearBroken?.[i]) {
        this.wheel[i] *= 1 - (this.gearPos < 0.98 ? 3 : 0.3) * dt; 
        this.brakePress[i] = 0; continue;
      }
      onGround = true;
      const vp = _vp.crossVectors(wWorld, rr).add(this.vel);
      if (!was && vp.y < -0.3) this.events.push({ type: 'touch', vs: -vp.y, wheel: i });
      
      const sinkMax = i === 0 && (this.contacts[1] > 0 || this.contacts[2] > 0) ? this.land.sinkMax * 1.25 : this.land.sinkMax;
      if (!was && vp.y < -sinkMax) { if (!dead) { this.crash(`hard landing (${(-vp.y).toFixed(1)} m/s sink)`, 'impact', { legIndex: i }); if (this.crashed) return; if (this.gearBroken?.[i]) continue; } else { this.absorb(0); vp.y = Math.max(vp.y, -1); } }
      if (pen > 0.5) {
        if (vp.y < -this.land.sinkBottom) { if (!dead) { this.crash(`hard landing (${(-vp.y).toFixed(1)} m/s sink)`, 'impact', { legIndex: i }); if (this.crashed) return; if (this.gearBroken?.[i]) continue; } else { this.absorb(0); vp.y = Math.max(vp.y, -1); } }
        if (!this.gearBroken?.some(Boolean)) {
          if (pen - 0.15 > maxExcessPen) maxExcessPen = pen - 0.15;
          pen = 0.5;
        }
      }
      const Fn = Math.max(0, g.k * pen - g.c * vp.y);
      this.contacts[i] = Fn; this.compress[i] = Math.min(0.5, pen);
      const fh = _fh.set(fwd.x, 0, fwd.z); if (fh.lengthSq() < 1e-6) fh.set(1, 0, 0); fh.normalize();
      
      let steer = 0;
      if (g.steer) { steer = -this.ctrl.dr * (STEER_HI + (STEER_LO - STEER_HI) * clamp(1 - gs / STEER_FADE, 0, 1)); fh.applyAxisAngle(UP, steer * D2R); this.nosteer = steer; }
      const right = _right.crossVectors(fh, UP);
      const vLong = vp.dot(fh), vLat = vp.dot(right), vref = Math.max(Math.abs(vLong), V_REG);
      const om = this.wheel[i], tanA = vLat / vref, kap = (om * g.R - vLong) / vref;
      const mu = surfaceTyreGrip(this.surfaceWetness, vLong);
      const ty = tyre(kap, tanA, Fn, mu), fx = ty[0];
      let fy = ty[1];
      if (g.steer) fy *= CASTOR_MIN + (1 - CASTOR_MIN) * (1 - smooth(CASTOR_V0, CASTOR_V1, gs));
      const dF = mu * Fn * TYRE_B * TYRE_C / KAPPA_PK * g.R / vref;
      let demand = g.brake ? Math.max(this.brakes, this.parkingBrake ? 0.8 : 0) : 0; 
      if (this.antiSkid && !this.parkingBrake && Math.abs(vLong) > 4) demand *= 1 - clamp((-kap - 0.10) / 0.10, 0, 1);
      this.brakePress[i] += (demand - this.brakePress[i]) * Math.min(1, dt / 0.15);
      const tqMax = g.TB * mx.brake * this.brakePress[i] + (0.02 + 0.02 * (1 - smooth(0.5, 3, Math.abs(vLong)))) * Fn * g.R, th = Math.tanh(om / 0.2);
      const dom = -dt * (g.R * fx + tqMax * th) / (g.J + dt * g.R * dF + dt * tqMax * (1 - th * th) / 0.2);
      const fxEff = clamp(fx + dF * dom, -mu * Fn, mu * Fn);
      this.wheel[i] = Math.max(-5, om + dom);
      const Fg = _Fg.set(0, Fn, 0).addScaledVector(fh, fxEff).addScaledVector(right, fy);
      F.add(Fg); T.add(_rc.copy(rr).cross(Fg));
    }
    
    if (maxExcessPen > 0 && !this.gearBroken?.some(Boolean)) {
      this.pos.y += Math.min(0.25, maxExcessPen);
    }
    this.onGround = onGround;

    
    const a = F.multiplyScalar(1 / m);
    this.pos.addScaledVector(this.vel, dt).addScaledVector(a, 0.5 * dt * dt);
    this.vel.addScaledVector(a, dt);
    const tb = T.applyQuaternion(_qi).add(mb);
    const Iw = _Iw.set(I.x * this.w.x, I.y * this.w.y, I.z * this.w.z), gyro = _gyro.crossVectors(this.w, Iw), w0 = _w2.copy(this.w);
    this.w.x += (tb.x - gyro.x) / I.x * dt; this.w.y += (tb.y - gyro.y) / I.y * dt; this.w.z += (tb.z - gyro.z) / I.z * dt;
    const wm = _t.copy(w0).add(this.w).multiplyScalar(0.5), ang = wm.length() * dt;
    if (ang > 1e-9) { _dq.setFromAxisAngle(wm.normalize(), ang); this.quat.multiply(_dq).normalize(); }

    if (!this.unlimitedFuel) this.fuel = Math.max(0, this.fuel - this.ffTotal * dt);

    
    if (this.scrapeT) this.scrapeT = Math.max(0, this.scrapeT - dt);
    for (let hi = 0; hi < B738_HARD.length; hi++) {
      const name = B738_HARD[hi][0], rr = _r.copy(B738_HARD[hi][1]).sub(cgv).applyQuaternion(this.quat);
      const px = this.pos.x + rr.x, py = this.pos.y + rr.y, pz = this.pos.z + rr.z, gy = groundAt(px, pz);
      if (py < gy - 0.03) {
        if (this.damageState?.shouldDeferHardpoint(this, name, py, gy)) continue;
        if (onGround && gs < 6 && Math.abs(this.vel.y) < 1) { this.pos.y += gy - py + 0.03; continue; }
        if (name === 'tail' && gs < 100 && this.vel.y > -this.land.scrapeVs) {
          this.pos.y += gy - py + 0.03; if (this.w.z > 0) this.w.z *= 0.2;
          if (!this.scrapeT) this.events.push({ type: 'scrape', part: 'tail' });
          this.scrapeT = 1; continue;
        }
        if (dead) { this.absorb(gy - py + 0.03); continue; }
        this.crash(`${name} hit the ground`); if (this.crashed) return;
      }
    }

    const nz = fb.y / (m * grav) + (onGround ? this.contacts.reduce((s, c) => s + c, 0) / (m * grav) : 0);
    const nzAero = fb.y / (m * grav);
    
    const flapped = this.flaps > 1, nzUlt = 1.5 * (flapped ? B738.NZ_FLAP_LIMIT : B738.NZ_LIMIT) * mx.struct, nzNeg = Math.max(-1, 1.5 * (flapped ? -0.5 : B738.NZ_NEG_LIMIT) * mx.struct);
    if (!dead && (nzAero > nzUlt || nzAero < nzNeg || iasKt > B738.VMO * 1.2 * mx.struct)) { this.crash(iasKt > B738.VMO * 1.2 * mx.struct ? 'airframe failed past VMO' : `airframe overstressed (${nzAero.toFixed(1)} g)`, 'overstress'); return; }
    const z0 = zeroLiftAlpha(this.flaps, M);
    const aoaNorm = clamp((alpha - z0) / (as - z0), 0, 1);
    const vfe = vfeFor(this.flaps, this.slats) * mx.vlim;
    const buffet = 0.6 * smooth(as - 0.05, as + 0.03, alpha) + (onGround ? Math.min(1, gs / 60) * 0.15 : 0) + Math.max(0, iasKt - 300) / 40 * 0.2
      + this.gearPos * Math.max(0, iasKt - B738.VLE) / 20 * 0.3 + sp * Math.min(1, iasKt / 200) * 0.2;
    const Pde = CM_DE * pg * DE_UP * mx.ctrl;
    const n1m = this.rpm;
    this.out = { V, M, qbar, alpha, beta, rho: atm.rho, a: atm.a, T: atm.T, thrust: thrustSum, nz, nzAero, CL, CD, buffet, ff: this.ffTotal, eas, cas, ias, iasReference: 'CAS', rpm: n1m, flaps: this.flaps, slats: this.slats,
      cg: (MAC_LE_X - mp.cgx) / C, staticMargin: -CMA * mx.stab / CLA + (mp.cgx - B738_CG.x) / C, inletStress: 0, stall,
      aoaNorm, shaker: !onGround && aoaNorm > 0.85, pusher: false, n1: n1m, n2: this.engines.reduce((s, e) => s + e.n2, 0) / NE, itt: this.engines.reduce((s, e) => s + e.egt, 0) / NE,
      flapOverspeed: iasKt > vfe, gearOverspeed: gearOver, spoilers: sp, enginesOut: nOut,
      pitchPower: Pde * qS * C / I.z, rollPower: CL_DA * mx.ctrl * DA_MAX * qS * SPAN / I.x, yawPower: CN_DR * mx.ctrl * DR_MAX * qS * SPAN / I.y,
      dePerG: qS > 1 ? Math.min(1.5, Math.max(-CMA * mx.stab / CLA, 0.02) * m * grav / (qS * Pde)) : 1.5, vfe };
  }
}
