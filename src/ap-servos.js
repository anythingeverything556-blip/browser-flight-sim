// Aircraft-profiled attitude servos for the Earthwing flight director.
// Dynamic pressure, elevator/roll authority and pitch/roll damping come from the
// currently selected flight model; gains can be scheduled by its AP profile.
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const wrap180 = a => ((a + 540) % 360) - 180;
const G = 9.80665;

export class AttitudeServos {
  pitch(ap, {dt, fdm, out, att, vs, vsCommand, vmin, ias, speed, rec, stall, severity, alpha, prot, flare, flarePitchMax}) {
    const c = ap.cfg;
    let error = clamp(vsCommand - vs, -60, 60);
    if (flare && att.pitch > flarePitchMax) error = Math.min(error, -(att.pitch - flarePitchMax) * 40);
    const authority = c.pitchAuthority?.(fdm, out, ap.status) ?? out.dePerG ?? 0.1;
    const power = Math.max(0.05, out.pitchPower ?? 1);
    const tau = ap.tauV ?? (ap.status.gs ? 2.5 : (ap.status.vert === 'V/S' && c.vsVerticalTau != null ? c.vsVerticalTau : (c.verticalTauAtMach?.(out.M ?? 0) ?? c.verticalTau ?? 5)));
    const damping = -(c.pitchDamping ?? 0.3) / power * fdm.w.z;
    const p = authority * clamp(error / (tau * G), -1, 1);
    // In a coordinated bank, holding altitude requires more than 1 g. Give
    // the pitch loop a bounded feed-forward rather than waiting for a descent.
    const bankFactor = c.bankFeedAtMach?.(out.M ?? 0) ?? c.bankFeedForward ?? 0;
    const bankFeed = !rec && !flare && !stall ? authority * (1 / Math.max(0.5, Math.cos(att.bank)) - 1) * bankFactor : 0;
    const divisor = ap.kiDiv ?? (ap.status.vert === 'V/S' && c.vsKiDiv != null ? c.vsKiDiv : c.kiDiv(speed) * (c.kiDivScaleAtMach?.(out.M ?? 0) ?? 1));
    let recovery = 0;
    if (rec) {
      const gamma = Math.asin(clamp(vs / speed, -1, 1));
      const gammaCmd = -0.08 * clamp((vmin * 1.15 - ias) / (vmin * 0.1), 0, 1);
      const nzCmd = Math.abs(att.bank) > 1.05 ? 0 : clamp(Math.cos(gamma) + (gammaCmd - gamma) * speed / (G * 4), 0, c.recNz(ias));
      const nzError = nzCmd - (out.nz ?? 1);
      ap.deI = clamp(ap.deI + authority * nzError * 0.5 * dt, -0.8, 0.8);
      recovery = authority * 0.6 * nzError;
    } else if (!(stall && error > 0)) {
      const delta = authority * error / (G * divisor) * dt;
      const next = clamp(ap.deI + delta, -0.8, 0.8);
      const demand = next + p + damping + bankFeed;
      // Do not wind up the integrator into a saturated servo. Allow integration
      // in the opposite direction immediately so control can recover.
      if (!((demand > 1 && delta > 0) || (demand < -1 && delta < 0))) ap.deI = next;
    }
    let de = clamp(ap.deI + (rec ? recovery : p) + damping + bankFeed, -1, 1);
    if (stall) de = Math.min(de, ap.deI + damping - 1.2 * authority * severity);
    if (!fdm.onGround && ias > 25) de -= 8 * authority * Math.max(0, alpha - prot.aOn);
    return clamp(de, -1, 1);
  }

  roll(ap, {fdm, out, att, heading, mach, rec, stall, severity, flare, flareGain}) {
    const c = ap.cfg, bankLim = c.bank(mach, ap.modes.nav) * Math.PI / 180;
    const isNav = ap.modes.nav && !ap.status.loc;
    const gain = ap.status.loc ? c.locHdgGain : isNav ? (c.navHdgGain ?? c.hdgGain) : c.hdgGain;
    let bankTarget = heading != null && !rec ? clamp(wrap180(heading - att.heading) * gain, -1, 1) *
      (ap.status.loc ? Math.min(bankLim, c.locBank * Math.PI / 180) : bankLim) : 0;
    if (stall) bankTarget *= 1 - severity;
    const error = rec ? wrap180(-att.bank * 180 / Math.PI) * Math.PI / 180 : bankTarget - att.bank;
    const kp = ap.status.loc ? (c.locRollKp ?? c.rollKp) : isNav ? (c.navRollKp ?? c.rollKp) : c.rollKp;
    const kd = ap.status.loc ? (c.locRollKd ?? c.rollKd) : isNav ? (c.navRollKd ?? c.rollKd) : c.rollKd;
    return clamp(((rec ? 0.9 : flare ? flareGain : kp) * error - kd * fdm.w.x) / Math.max(0.05, out.rollPower ?? 1), -1, 1);
  }
}
