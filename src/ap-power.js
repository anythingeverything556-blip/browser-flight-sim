// Power management is a separate actuator from attitude guidance. Two-axis
// profiles never move the pilot's throttle, even during envelope protection,
// unless the pilot engages the game's optional A/THR (ap.athr).
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export class PowerController {
  update(ap, {dt, fdm, out, ias, mach, iasLimit, vmin, airborne, stall, over, overSeverity, rec, flch, flare, agl, flareAgl, flarePower}) {
    const c = ap.cfg;
    if (c.manualThrottle && !(ap.athr && !c.cruiseAutoThrottle)) {
      // The Hornet's separate, opt-in cruise ATC is intentionally limited to
      // clean, twin-engine flight. The game's simplified model does not yet
      // simulate the real approach (AoA) mode or independent ATC operation.
      if (!c.cruiseAutoThrottle || !ap.modes.spd) return {th:fdm.throttle, override:false};
      const available = airborne && (fdm.flapCmd ?? 0) === 0 &&
        (!fdm.engines || (fdm.engines.length === 2 && fdm.engines.every(e => e.fuelOn && (e.spoolUp ?? 1) > 0.95))) &&
        (!fdm.leverTrim || fdm.leverTrim.every(x => Math.abs(x) < 0.001));
      if (!available) {
        ap.modes.spd = false;
        ap.cruiseAtcDisconnect = true;
        return {th:fdm.throttle, override:false};
      }
      const max = c.cruiseThrottleLimit;
      const e = clamp((ap.target.spd - ias) / 20, -1, 1);
      const delta = 0.035 * e * dt;
      const next = clamp(ap.thI + delta, 0, max);
      const raw = next + 0.16 * e;
      if (!((raw > max && delta > 0) || (raw < 0 && delta < 0))) ap.thI = next;
      // Slew limiting prevents a sudden power step during mode engagement or gusts.
      const desired = clamp(ap.thI + 0.16 * e, 0, max);
      const th = clamp(desired, fdm.throttle - 0.12 * dt, fdm.throttle + 0.12 * dt);
      return {th:clamp(th, 0, max), override:true};
    }
    let th = fdm.throttle, override = false;
    if ((ap.modes.mach || ap.modes.spd) && ap.athr !== false) {
      const target = Math.max(ap.target.spd, vmin * 1.03);
      let e = Math.min(ap.modes.mach ? (ap.target.mach - mach) * 4 : (target - ias) / c.spdGain, (iasLimit - ias) / 20);
      // acceleration feedback (props): damps the slow speed / altitude exchange that a pure PI loop rings with
      if (c.athrKd) {
        const acc = ap.lastIas == null || !(dt > 0) ? 0 : (ias - ap.lastIas) / dt;
        ap.accF = (ap.accF ?? 0) + (acc - (ap.accF ?? 0)) * Math.min(1, dt / 1.5);
        e -= c.athrKd * ap.accF / c.spdGain;
      }
      ap.lastIas = ias;
      const delta = (c.throttleKi ?? 0.3) * e * dt;
      const kp = c.throttleKp ?? 0.8;
      const next = clamp(ap.thI + delta, 0, 1), raw = next + kp * e;
      // Conditional integration prevents a saturated demand accumulating a
      // throttle bias that would persist after a large speed change.
      if (!((raw > 1 && delta > 0) || (raw < 0 && delta < 0))) ap.thI = next;
      th = clamp(ap.thI + kp * e, 0, 1);
    }
    const lowDemand = clamp((vmin * 1.1 - ias) / (vmin * 0.1), 0, 1);
    const need = stall ? 1 : (airborne ? lowDemand : 0);
    if (need > 0 && need > th - 0.001) { th = Math.max(th, need); ap.thI = Math.max(ap.thI, th); override = true; }
    if (flch.active) { th = flch.th; ap.thI = th; override = true; }
    if (rec) { th = 1; override = true; }
    if (flare) {
      if (ap.lastTh != null && Math.abs(fdm.throttle - ap.lastTh) > 0.03) ap.pilotThr = true;
      ap.lastTh = null;
      if (!ap.pilotThr && agl != null && agl < flareAgl) {
        th = agl > 3 ? flarePower * clamp((vmin * 1.1 - ias) / (vmin * 0.08), 0, 1) : 0;
        ap.lastTh = th; override = true;
      }
    }
    if (over && !stall && !rec) { th = Math.min(th, 1 - overSeverity); ap.thI = Math.min(ap.thI, th); override = true; }
    return {th, override};
  }
}
