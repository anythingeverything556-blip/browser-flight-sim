import * as THREE from 'three';
import { liftCoef, SPEC } from './flight.js';
import { sanitizeApModes } from './propap.js';
import { AltitudeCapture } from './ap-capture.js';
import { FlightDirector } from './ap-director.js';
import { AttitudeServos } from './ap-servos.js';
import { PowerController } from './ap-power.js';

const IAS_LIMIT = 228; // m/s indicated (~443 kt)
const MACH_LIMIT = 3.25; // protection ramps in from M3.23 (the default cruise target is M3.2, which used to sit on the old M3.20 onset) to full at M3.30
// Angle-of-attack envelope (rad). The chine vortex keeps lift growing to ~27 deg, but the elevons lose bite and buffet is heavy well before
// that, and the approach AOA at 180 kt is ~13 deg. Protection starts at aOn (stop climbing, add thrust, ease the nose down), is full push at
// aMax, and stays latched until the AOA is back under aSafe.
export const PROT = { aOn: 0.23, aMax: 0.31, aSafe: 0.19 };
// 1 g equivalent airspeed (m/s) at the protection AOA: below it the jet cannot hold altitude without exceeding the protected AOA.
export const minSpeedEas = (mass, M) => Math.sqrt(2 * mass * 9.80665 / (1.225 * SPEC.S * Math.max(0.2, liftCoef(PROT.aOn, M))));
// touchdown reference (EAS): the landing aid's own flare floor, 1.1x the protection speed, ~11 deg AOA and ~10 deg of pitch on a 2 m/s sink. The nozzles
// strike at 16 deg level and 15 with 6 deg of bank, minus the strut compression: a fixed 160 kt target needed 15-17 deg AOA at landing weights.
export const vrefEas = (mass) => 1.1 * minSpeedEas(mass, 0.25);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

// Per-aircraft autopilot limits and gains (speeds m/s, equivalent / calibrated). The Blackbird's are the original constants; the Vision Jet's are in sf50ap.js.
export const SR71_AP = {
  vsCapture: true,
  iasLimit: IAS_LIMIT, machLimit: MACH_LIMIT, citLimit: 420,
  prot: () => PROT,
  vmin: (fdm, M) => minSpeedEas(fdm.mass || 55000, M),
  climbIas: () => 196,          // FLCH climb speed when no speed target is set (~380 KEAS)
  vFloor: 60,                   // speed floor for the loop gains
  kiDiv: (V) => clamp(20 + (V - 130) * (40 / 120), 20, 60),
  bank: (M, nav) => (M > 1 ? (nav ? 35 : 25) : 30), // deg
  locBank: 20,
  hdgGain: 0.03, locHdgGain: 0.06, // bank per degree of heading error (share of the bank limit)
  rollKp: 0.5, rollKd: 1.2,     // roll loop: rad/s^2 per rad of bank error and per rad/s of roll rate, over the roll power
  // NAV needs a more responsive roll loop than heading hold on this simulated
  // airframe; the slower loop produces large S-turns after route changes.
  navHdgGain: 0.06, navRollKp: 2, navRollKd: 2,
  // Simulator-derived scheduling: the original low-altitude pitch loop is too
  // slow and oscillatory in long, high-altitude Mach 3 turns. Blend smoothly.
  verticalTauAtMach: M => 5 - 3 * clamp((M - 1) / 1.3, 0, 1),
  kiDivScaleAtMach: M => 1 - 0.5 * clamp((M - 1) / 1.3, 0, 1),
  bankFeedAtMach: M => clamp((M - 1) / 1.3, 0, 1),
  // Simulator-tuned localizer gains; the earlier integral-only loop oscillated
  // around the runway after capturing the signal.
  locKi: 0.000003, locKp: 0.002, locDriftTau: 0.5,
  spdGain: 40,                  // m/s of speed error for a full throttle step
  protSink: 12,                 // m/s of descent the stall protection trades for AOA
  recNz: (ias) => (ias > 190 ? 3 : 2.5), recSpdMax: 200,
  gaSpd: [120, 160], gaClimb: 600,
  target: { alt: 9144, hdg: 341, spd: 205, mach: 3.2, vsLimit: 30, vs: 0 },
};

// Attitude helpers shared with the HUD.
export function attitude(quat) {
  const fwd = new THREE.Vector3(1, 0, 0).applyQuaternion(quat);
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(quat);
  const right = new THREE.Vector3(0, 0, 1).applyQuaternion(quat);
  const pitch = Math.asin(clamp(fwd.y, -1, 1));
  const heading = (Math.atan2(fwd.x, -fwd.z) * 180 / Math.PI + 360) % 360;
  // bank: angle of the right wing below the horizon, positive = right wing down
  const bank = Math.atan2(-right.y, up.y);
  return { pitch, heading, bank, fwd, up, right };
}

// Climb speed schedule: the commanded speed if a speed mode is set, otherwise ~380 KEAS (the real climb schedule is 450 KEAS up to M3,
// kept lower here for margin against the inlet and CIT limits). Returns { active, vs, th }.
export function flightLevelChange(ap, s, ias, vmin, rec) {
  const off = { active: false, vs: 0, th: 0 }, c = ap.cfg || SR71_AP;
  if (!ap.modes.flch || rec) return off;
  const err = ap.target.alt - s.alt, vc = clamp(ap.modes.spd ? ap.target.spd : c.climbIas(s.alt), vmin * 1.25, c.iasLimit * 0.9);
  const capture = 150 + 4 * Math.abs(s.vs);
  if (Math.abs(err) < capture) { // capture: retain selected speed; otherwise hold current speed
    ap.modes.flch = false; ap.modes.alt = true; ap.modes.vs = false;
    if (!ap.modes.mach && !ap.modes.spd) { ap.modes.spd = true; ap.target.spd = Math.round(clamp(ias, vmin * 1.25, c.iasLimit * 0.9)); }
    ap.status.msg = 'ALT captured'; ap.ga = false;
    return off;
  }
  // Honour the selected limit rather than doubling it and forcing at least 3,937 fpm.
  // This bounds guidance; aircraft inertia and envelope protections can still exceed it.
  const vsMax = clamp(ap.target.vsLimit, 100 / 196.85, 70), agl = s.nav?.agl ?? 1e9;
  if (err > 0) {
    // below the climb speed it levels or accelerates, but close to the ground it keeps a positive climb
    const floor = agl < 300 ? Math.min(6, vsMax) : -3;
    // with a Mach target the climb speed is the equivalent airspeed that gives that Mach here, and the thrust eases off as the Mach target is reached
    // (full power through the target overshoots it into the overspeed protection)
    const M = s.out?.M || 0;
    const vcm = ap.modes.mach && s.out?.rho ? Math.min(vc, ap.target.mach * s.out.a * Math.sqrt(s.out.rho / 1.225)) : vc;
    let th = ap.modes.mach ? clamp(1 - 25 * (M - ap.target.mach), 0.3, 1) : 1;
    // When the pilot's climb-rate ceiling prevents pitching up to manage energy,
    // reduce thrust rather than accelerate indefinitely into overspeed protection.
    const speedExcess = ias - vcm - Math.max(0, (vsMax - 6) / 2.5);
    if (speedExcess > 0) th = Math.min(th, clamp(1 - speedExcess / 10, 0.12, 1));
    return { active: true, vs: clamp(6 + 2.5 * (ias - vcm), floor, vsMax), th };
  }
  const vd = Math.min(vc * 1.12, c.iasLimit * 0.9); // descending, the speed may float up a little: idle thrust and a steeper path
  return { active: true, vs: -clamp(8 + 2.5 * (vd - ias), Math.min(2, vsMax), vsMax), th: 0.12 };
}

export class Autopilot {
  constructor(cfg = SR71_AP) {
    // AP1 / AP2 channels (Airbus AP1/AP2, Boeing CMD A/B) drive one controller; `on` is either channel. A/THR is separate: on the jets
    // the speed modes always moved the throttle, so a bare controller keeps that; main.js starts it off and engages it like the real switch.
    this.ap1 = false; this.ap2 = false; this.cfg = cfg; this.athr = !cfg.manualThrottle;
    this.modes = { alt: true, hdg: true, spd: false, mach: false, nav: false, appr: false, vs: false, flch: false };
    this.target = { ...cfg.target };
    this.status = { lat: 'HDG', vert: 'ALT', loc: false, gs: false, prot: '', warn: '', recover: false, thr: '' };
    this.stallHold = 0; this.overHold = 0; this.recovering = false; this.recT = 0; this.altErrT = 0;
    this.deI = 0; this.thI = 0.6; this.locI = 0; this.holdVs = null; this.approachId = null;
    this.altitudeCapture = new AltitudeCapture(); this.director = new FlightDirector(); this.servos = new AttitudeServos(); this.power = new PowerController();
    this.kiDiv = null; // elevator integrator time scale override; normally scheduled with speed (see update)
  }
  get on() { return this.ap1 || this.ap2; }
  set on(v) { if (!v) this.ap1 = this.ap2 = false; else if (!this.on) this.ap1 = true; }
  // Both channels only with the approach armed or captured (LAND / CAT 3 DUAL); otherwise engaging one hands over from the other.
  get dualAllowed() { return !!this.modes.appr; }
  engageChannel(n, state) {
    const was = this.on;
    if (!was) this.engage(state);
    const mine = n === 2 ? 'ap2' : 'ap1', other = n === 2 ? 'ap1' : 'ap2';
    this[mine] = true;
    if (!this.dualAllowed) this[other] = false;
    return true;
  }
  engage(state) {
    sanitizeApModes(this);
    if (!this.on) this.ap1 = true;
    this.lastTh = null; this.pilotThr = false;
    this.deI = state.ctrl.de; this.thI = state.throttle;
    this.reset();
  }
  disengage() { this.on = false; this.ga = false; if (this.cfg.cruiseAutoThrottle) this.modes.spd = false; this.reset(); }
  // A/THR without the autopilot: speed or Mach to thrust through the same power controller, never below the minimum-speed floor. s = { fdm, out, ias }.
  thrustFor(dt, s) {
    const c = this.cfg, M = s.out.M || 0;
    if (!this.modes.mach && !this.modes.spd) this.modes.spd = true;
    this.status.thr = this.modes.mach ? 'MACH' : 'SPEED';
    return this.power.update(this, { dt, fdm: s.fdm, out: s.out, ias: s.ias, mach: M, iasLimit: c.speedLimit?.(s.fdm) ?? c.iasLimit, vmin: c.vmin(s.fdm, M),
      airborne: true, stall: false, over: false, overSeverity: 0, rec: false, flch: { active: false }, flare: false }).th;
  }
  // Go-around (TO/GA): full power, wings level on the present heading, climb at the best-climb speed to 600 m above the present altitude, gear up in the climb.
  startGoAround(state, att, alt, ias) {
    if (this.cfg.manualThrottle) return false;
    if (!this.on) this.engage(state);
    Object.keys(this.modes).forEach((k) => { this.modes[k] = false; });
    Object.assign(this.modes, { flch: true, hdg: true, spd: true });
    const c = this.cfg;
    Object.assign(this.target, { alt: alt + c.gaClimb, hdg: Math.round(att.heading), spd: Math.max(c.gaSpd[0], Math.min(c.gaSpd[1], ias + 15)), vsLimit: c.target.vsLimit });
    this.ga = true; this.status.msg = 'GO AROUND';
  }
  // drop approach latches and the PITCH-hold target so nothing stale survives a re-engage or respawn
  reset() {
    this.vsOverride = null; this.approachId = null;
    this.status.loc = false; this.status.gs = false; this.status.navLost = false; this.locI = 0; this.holdVs = null;
    this.stallHold = 0; this.overHold = 0; this.recovering = false; this.status.recover = false; this.status.prot = ''; this.status.warn = ''; this.altErrT = 0; this.lowEnergyT = 0; this.unableVsT = 0;
    this.altitudeCapture.reset(); this.director.reset();
  }
  // Unusual-attitude / stall recovery: unload, level the wings, full power, then level off and hold the altitude it ends at.
  startRecovery(state) {
    if (this.cfg.manualThrottle) return false;
    if (!this.on) this.engage(state);
    this.recovering = true; this.recT = 0; this.status.recover = true;
    this.modes.vs = false; this.modes.appr = false; this.modes.nav = false;
  }

  // Disconnect on invalid essential data or output. Preserve finite controls and
  // never command power: the pilot resumes control on the next simulation frame.
  sensorFault(fdm, reason = 'AUTOPILOT SENSOR FAULT') {
    const finite = n => Number.isFinite(n) ? clamp(n, -1, 1) : 0;
    this.disengage(); this.status.warn = reason;
    this.status.lat = this.status.vert = 'OFF';
    return {de:finite(fdm?.ctrl?.de), da:finite(fdm?.ctrl?.da), dr:finite(fdm?.ctrl?.dr),
      th:Number.isFinite(fdm?.throttle) ? clamp(fdm.throttle, 0, 1) : 0, thrOverride:false};
  }
  // returns control commands; s = { fdm, out, att, vs, alt, ias, nav }. th is the throttle to apply when thrOverride is set (or a speed mode is on).
  update(dt, s) {
    const { fdm, out, att } = s;
    sanitizeApModes(this);
    if (this.ap1 && this.ap2 && !this.dualAllowed) this.ap2 = false; // leaving the approach (or a go-around) drops back to one channel
    const sensors = [['ALTITUDE', s.alt], ['VERTICAL SPEED', s.vs], ['AIRSPEED', s.ias],
      ['TRUE AIRSPEED', out?.V], ['HEADING', att?.heading], ['PITCH', att?.pitch], ['BANK', att?.bank],
      ['ROLL RATE', fdm?.w?.x], ['PITCH RATE', fdm?.w?.z]];
    const invalidSensor = sensors.find(([, value]) => !Number.isFinite(value))?.[0];
    if (invalidSensor) return this.sensorFault(fdm, `AUTOPILOT SENSOR FAULT — ${invalidSensor}`);
    if (!Number.isFinite(fdm?.throttle)) return this.sensorFault(fdm, 'AUTOPILOT THROTTLE INPUT FAULT');
    const targets = [['ALTITUDE', this.target.alt], ['VERTICAL SPEED', this.target.vs], ['CLIMB LIMIT', this.target.vsLimit]];
    if (this.modes.spd) targets.push(['SPEED', this.target.spd]);
    if (this.modes.mach) targets.push(['MACH', this.target.mach]);
    const invalidTarget = targets.find(([, value]) => !Number.isFinite(value))?.[0] || (this.target.vsLimit <= 0 ? 'CLIMB LIMIT' : '');
    if (invalidTarget) return this.sensorFault(fdm, `AUTOPILOT TARGET FAULT — ${invalidTarget}`);
    if (!Number.isFinite(dt) || dt < 0) return this.sensorFault(fdm, 'AUTOPILOT TIMING FAULT');
    // Two browser frames can have identical timestamps. No time has passed,
    // so hold the current commands and do not advance controller integrators.
    // Still reject invalid sensor/target values above, even on this frame.
    if (dt === 0) {
      const valid = n => Number.isFinite(n) ? clamp(n, -1, 1) : 0;
      return {de:valid(fdm?.ctrl?.de), da:valid(fdm?.ctrl?.da), dr:valid(fdm?.ctrl?.dr),
        th:clamp(fdm.throttle, 0, 1), thrOverride:false};
    }
    const c = this.cfg, PROT = c.prot(fdm, out.M || 0), IAS_LIMIT = c.speedLimit?.(fdm) ?? c.iasLimit, MACH_LIMIT = c.machLimit;
    const V = Math.max(c.vFloor, out.V);
    const nav = s.nav || {};
    const ias = s.ias, M = out.M || 0;

    // ---- protections: stall / minimum speed / overspeed ----
    const alpha = (out.alpha || 0) + 0.2 * (fdm.alphaDot || 0); // lead term: react to a fast-growing AOA before it gets there
    const sev = clamp((alpha - PROT.aOn) / (PROT.aMax - PROT.aOn), 0, 1);
    const vmin = c.vmin(fdm, M);
    const airborne = !fdm.onGround && ias > 25;
    if (sev > 0.02 && airborne) this.stallHold = 2;
    else if (this.stallHold > 0 && (out.alpha || 0) > PROT.aSafe) this.stallHold = Math.max(this.stallHold, 0.5);
    else this.stallHold = Math.max(0, this.stallHold - dt);
    const flare = this.tauV != null;
    const stallProt = airborne && !flare && (this.stallHold > 0 || ias < vmin * 0.97);
    const cit = (out.T ?? 216) * (1 + 0.2 * M * M) - 273.15;
    const overSev = airborne ? Math.max(clamp((ias - (IAS_LIMIT - (c.iasMargin ?? 10))) / (c.iasMargin ?? 10), 0, 1), clamp((M - (MACH_LIMIT - 0.02)) / 0.07, 0, 1), clamp((cit - c.citLimit) / 12, 0, 1)) : 0;
    if (overSev > 0) this.overHold = 2; else this.overHold = Math.max(0, this.overHold - dt);
    const overProt = this.overHold > 0;

    // ---- recovery mode (unusual attitude / stall): wings level, unload, power, then level off ----
    const rec = this.recovering;
    if (rec) {
      this.recT += dt;
      const done = (out.alpha || 0) < PROT.aSafe && Math.abs(att.bank) < 0.2 && Math.abs(att.pitch) < 0.4 && ias > vmin * 1.05 && Math.abs(s.vs) < 25;
      if (done || this.recT > 90 || fdm.onGround) {
        this.recovering = false; this.status.recover = false;
        this.modes.alt = true; this.modes.vs = false; this.modes.hdg = true;
        this.target.alt = s.alt; this.target.hdg = Math.round(att.heading); this.deI = clamp(this.deI, -0.4, 0.4);
        if (!this.modes.mach) { this.modes.spd = true; this.target.spd = clamp(ias, vmin * 1.25, c.recSpdMax); }
        this.thI = fdm.throttle;
      }
    }

    // flight level change: thrust sets the energy (full power to climb, idle to descend) and the pitch holds the climb speed, so the jet climbs as
    // fast as its speed allows and never trades its airspeed for height. At 150 m (plus a lead on the climb rate) from the target it captures ALT.
    const flch = flightLevelChange(this, s, ias, vmin, rec);
    // The director owns mode arbitration, signal captures, and command generation.
    // Protection and servo layers below have final authority over its requests.
    const guidance = this.director.advance(this, { dt, state: s, nav, rec, flch });
    let vsT = guidance.vertical;
    // speed protection: this delta wing is on the back side of the power curve near the minimum speed, so a climb (or holding the glideslope)
    // that costs airspeed ends in a stall. Fade climbs out between 1.17 and 1.02 x the minimum speed and trade height for speed below it.
    const vLo = vmin * 1.02, vHi = vmin * 1.17;
    if (vsT > 0) vsT *= clamp((ias - vLo) / (vHi - vLo), 0, 1);
    if (ias < vLo) vsT = Math.min(vsT, -(vLo - ias) * 0.6);
    // energy: with a speed mode on, a climb only goes as fast as the speed allows. Climbing at full rate while well below the commanded speed
    // trades all the airspeed for height and ends hanging on the minimum speed (the jet then needs minutes to accelerate), so the climb rate
    // fades out when the speed is more than ~10 % below the climb speed (the target, or ~370 KEAS when a Mach target is set).
    if (vsT > 2 && (this.modes.spd || this.modes.mach) && !this.status.gs && !flch.active) { // small altitude corrections are left alone; only a real climb is scheduled
      // with a Mach target the climb speed is the equivalent airspeed that gives that Mach at this height (it falls as the jet climbs: ~341 kt at 81,000 ft), not a fixed
      // 381 kt: the fixed value stopped every Mach-hold climb at ~81,000 ft, below the 85,000 ft the jet can hold
      const machEas = this.modes.mach && out.rho && out.a ? this.target.mach * out.a * Math.sqrt(out.rho / 1.225) : 1e9;
      const vc = this.modes.mach ? Math.min(IAS_LIMIT * 0.86, c.climbIas(s.alt), machEas) : Math.max(this.target.spd, vmin * 1.2);
      vsT = 2 + (vsT - 2) * clamp((ias - vc * 0.9) / (vc * 0.08), -0.3, 1); // below it the jet levels off and then trades a little height for speed
    }
    if (stallProt) vsT = Math.min(vsT, -Math.max(sev, 0.15) * c.protSink); // stop commanding a climb, then trade height for AOA
    // overspeed: allow a gentle zoom climb to bleed energy instead of holding level into the limit
    if (overProt && !stallProt) vsT = Math.max(vsT, overSev * 8);
    this.vsCmd = vsT; // flight director: the commanded vertical speed (the director sets cmdHdg)
    // Each selected aircraft drives the same servo interface through its own
    // aerodynamic response and scheduled gains. Protection outranks guidance.
    const de = this.servos.pitch(this, {dt, fdm, out, att, vs:s.vs, vsCommand:vsT,
      vmin, ias, speed:V, rec, stall:stallProt, severity:sev, alpha, prot:PROT, flare, flarePitchMax:FLARE_PITCH_MAX});
    const da = this.servos.roll(this, {fdm, out, att, heading:guidance.heading, mach:M,
      rec, stall:stallProt, severity:sev, flare, flareGain:FLARE_ROLL_GAIN});
    // positive rudder yaws the nose right, toward air arriving from the right (beta > 0)
    // The representative two-axis fits have no yaw servo: the pilot retains rudder authority.
    const dr = c.manualThrottle ? clamp(s.rudder ?? 0, -1, 1) : clamp(1.5 * (out.beta || 0), -1, 1);

    const power = this.power.update(this, {dt, fdm, out, ias, mach:M, iasLimit:IAS_LIMIT, vmin,
      airborne, stall:stallProt, over:overProt, overSeverity:overSev, rec, flch, flare,
      agl:s.agl, flareAgl:FLARE_THR_AGL, flarePower:FLARE_POWER});
    let th = power.th, thrOverride = power.override;

    // ---- status line and cue before a target can no longer be held ----
    this.status.prot = rec ? 'RECOVERING' : stallProt ? 'STALL PROTECT' : overProt ? (cit > c.citLimit ? 'CIT LIMIT' : 'OVERSPEED PROTECT') : '';
    let warn = '';
    const altHold = this.modes.alt && !this.modes.vs && !this.status.gs && !rec;
    // A speed demand may be impossible at the current altitude/weight, even
    // well before the stall threshold. Warn rather than silently giving up the
    // selected altitude or initiating an uncommanded descent near terrain.
    const speedShortfall = this.modes.mach ? this.target.mach - M > 0.04 : this.modes.spd && this.target.spd - ias > 5;
    const lowEnergy = !c.manualThrottle && altHold && airborne && !flare && !overProt && th >= 0.98 && speedShortfall;
    this.lowEnergyT = lowEnergy ? Math.min((this.lowEnergyT || 0) + dt, 20) : 0;
    if (this.lowEnergyT >= 20 && !stallProt) warn = 'LOW ENERGY — CHECK SPEED / ALTITUDE';
    else if (altHold && airborne && Math.abs(this.target.alt - s.alt) > 150 && Math.abs(s.vs) < 1 && (stallProt || ias < vHi)) warn = 'CANNOT CLIMB — LOW SPEED';
    else if (!rec && !stallProt && airborne && ias < vHi * 1.02 && (this.modes.alt || this.status.gs)) warn = 'SPEED LOW';
    else if (!rec && airborne && this.modes.nav && M > 1 && cit > c.citLimit - 10) warn = 'CIT NEAR LIMIT';
    this.status.thr = !this.athr && !thrOverride ? '' : rec ? 'TOGA' : flch.active ? (flch.th > 0.5 ? 'THR CLB' : 'THR IDLE') : flare && thrOverride ? 'RETARD' : this.modes.mach ? 'MACH' : this.modes.spd ? 'SPEED' : thrOverride ? 'A.FLOOR' : '';
    if (c.manualThrottle && !this.athr) {
      // No physical thrust servo exists on these fits unless A/THR is engaged. This final gate also covers stall/overspeed,
      // recovery and stale targets: even a protection must never write the pilot's power lever.
      if (!c.cruiseAutoThrottle || !this.modes.spd) { th = fdm.throttle; thrOverride = false; }
      const unableVs = airborne && this.modes.vs && !this.status.gs && this.target.vs > 1 &&
        s.vs < this.target.vs * 0.5 && ias < vHi;
      this.unableVsT = unableVs ? Math.min((this.unableVsT || 0) + dt, 10) : 0;
      if (stallProt) warn = 'SPEED LOW — SET POWER';
      else if (this.unableVsT >= 10) warn = 'V/S UNABLE — ADD POWER / REDUCE RATE';
      else if (ias < vHi) warn = 'SPEED LOW — SET POWER';
      else if (overProt) warn = 'SPEED HIGH — REDUCE POWER';
      this.status.prot = stallProt ? 'LOW SPEED — PITCH RELIEF' : overProt ? 'HIGH SPEED — PITCH RELIEF' : '';
    }
    // Keep envelope warnings above a navigation advisory in priority.
    if (!warn && this.status.navLost) warn = 'NAV SIGNAL LOST — HOLDING HEADING';
    this.status.warn = warn;
    if (![de, da, dr, th].every(Number.isFinite)) return this.sensorFault(fdm, 'AUTOPILOT CONTROL OUTPUT FAULT');
    return { de, da, dr, th, thrOverride };
  }
}

// Landing aid: below 150 ft with the gear down, the sink rate is eased toward a flare profile (an exponential: 0.11 per second of height, never gentler
// than 0.6 m/s so the jet does settle onto the runway). The pilot's own pitch input switches it off.
export const AID_AGL = 46;
export const FLARE_PITCH_MAX = 11 * Math.PI / 180, FLARE_THR_AGL = 12, FLARE_POWER = 0.45, FLARE_ROLL_GAIN = 2;
export const flareSink = (agl) => -Math.max(0.6, 0.11 * agl);
// Landing aid engage rule. s: { enabled, onGround, crashed, gearPos, agl, vs, iasKt, pitch (stick), latched (the aid is already flying) }. Entry needs a
// sink rate; once engaged (always below AID_AGL) it stays latched until touchdown, a go-around or pilot pitch input. Its own flare, or a gust, slows the
// sink past the entry test at about 13 m: it used to let go there with the nose up and power on, and the jet climbed away.
export function landingAidOn(s) {
  // the 260 kt gate is for entry only: a gust (seen at 261 kt) or power left on mid-flare must not hand a nose-up jet back to a neutral stick
  if (!s.enabled || s.onGround || s.crashed || !(s.gearPos > 0.9) || !(s.agl > 0) || !(s.agl < AID_AGL) || (!s.latched && !(s.iasKt < 260)) || Math.abs(s.pitch) >= 0.25) return false;
  return !!s.latched || s.vs < -0.2;
}
