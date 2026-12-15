// Flight-director engine. It arbitrates pilot-selected modes and navigation
// captures into independent vertical-speed and heading commands. Aircraft-specific
// envelopes and servo gains are supplied by the selected profile; this is game
// guidance, not real or certified avionics.
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const wrap180 = a => ((a + 540) % 360) - 180;

export class FlightDirector {
  constructor() { this.reset(); }
  reset() { this.drift = null; this.navLossHeading = null; this.vsCommand = null; this.gsCommand = null; }

  // Route and localizer guidance describe a path over the ground, while HDG
  // mode deliberately controls the nose. Estimate the crab from heading and
  // ground track and filter it to avoid chasing transient turn dynamics. This
  // is simulator guidance, not the full PX4 NPFG implementation.
  trackHeading(course, state, dt, timeConstant = 10) {
    const vel = state.fdm?.vel;
    if (!vel || !Number.isFinite(vel.x) || !Number.isFinite(vel.z) || Math.hypot(vel.x, vel.z) < 25) {
      this.drift = null;
      return course;
    }
    const track = (Math.atan2(vel.x, -vel.z) * 180 / Math.PI + 360) % 360;
    const observed = clamp(wrap180(state.att.heading - track), -45, 45);
    if (this.drift === null) this.drift = observed;
    else this.drift += (observed - this.drift) * (1 - Math.exp(-dt / Math.max(0.1, timeConstant)));
    return (course + this.drift + 360) % 360;
  }

  advance(ap, { dt, state, nav, rec, flch }) {
    const c = ap.cfg, att = state.att;
    if (ap.altitudeCapture.update({enabled: c.vsCapture && ap.modes.vs && !rec,
      targetAltitude: ap.target.alt, selectedVs: ap.target.vs, altitude: state.alt, verticalSpeed: state.vs,
      leadSeconds: c.captureLeadSeconds ?? 5, minimumDistance: c.captureMinimumDistance ?? 8})) {
      ap.modes.vs = false; ap.modes.alt = true; ap.status.msg = 'ALT captured';
    }

    const id = nav.ilsId ?? nav.ilsIdent ?? null;
    if (id !== ap.approachId) {
      ap.status.loc = false; ap.status.gs = false; ap.locI = 0; ap.approachId = id; this.gsCommand = null;
    }
    // A lost or malformed signal cannot keep a captured approach alive, and
    // must never feed NaN into a flight-control servo.
    const locValid = !!(ap.modes.appr && nav.ilsValid && Number.isFinite(nav.locDev) &&
      (nav.locHdg == null || Number.isFinite(nav.locHdg)) &&
      (nav.locXtk == null || Number.isFinite(nav.locXtk)) && !rec);
    if (locValid) {
      const onIntercept = nav.locHdg == null || Math.abs(wrap180(att.heading - nav.locHdg)) < 75;
      if (!ap.status.loc && Math.abs(nav.locDev) < 2.5 && onIntercept) ap.status.loc = true;
      const gsValid = nav.gsSignal !== false && Number.isFinite(nav.gsDev) && Number.isFinite(nav.gsVs) &&
        (nav.thrDist == null || Number.isFinite(nav.thrDist));
      const aboveLimit = c.gsCaptureFromBelow ? 0.05 : 0.5;
      if (!gsValid) ap.status.gs = false;
      else if (ap.status.loc && !ap.status.gs && nav.gsDev > -0.5 && nav.gsDev < aboveLimit && (nav.thrDist == null || nav.thrDist > -250)) ap.status.gs = true;
    } else { ap.status.loc = false; ap.status.gs = false; }

    let vertical;
    if (rec) vertical = 0;
    else if (ap.status.gs) {
      vertical = clamp(nav.gsVs, -(c.maxVs ?? ap.target.vsLimit * 1.5), 5);
      if (c.gsCommandTau > 0) {
        this.gsCommand ??= state.vs;
        this.gsCommand += (vertical - this.gsCommand) * -Math.expm1(-dt / c.gsCommandTau);
        vertical = this.gsCommand;
      }
    }
    else if (ap.modes.flch && flch.active) vertical = flch.vs;
    else if (ap.modes.vs) {
      // Ease an abrupt V/S selection in from the actual rate rather than
      // demanding an instant pitch change. Capture and protection still use
      // the original selected target; other vertical modes are unaffected.
      const tau = c.vsCommandTau ?? 3;
      if (this.vsCommand === null) this.vsCommand = state.vs;
      this.vsCommand += (ap.target.vs - this.vsCommand) * (tau > 0 ? 1 - Math.exp(-dt / tau) : 1);
      vertical = this.vsCommand;
    }
    else if (ap.modes.alt) vertical = clamp((ap.target.alt - state.alt) * (c.altitudeGain ?? 0.06), -ap.target.vsLimit, ap.target.vsLimit);
    else { ap.holdVs ??= state.vs; vertical = ap.holdVs; }
    if (!ap.status.gs) this.gsCommand = null;
    if (!ap.modes.vs || ap.status.gs || rec) this.vsCommand = null;
    if (ap.status.gs || ap.modes.vs || ap.modes.alt) ap.holdVs = null;
    if (ap.vsOverride != null && !rec) vertical = ap.vsOverride;

    const routeLost = !!(ap.modes.nav && !Number.isFinite(nav.lnavHdg) && !ap.status.loc && !rec);
    if (routeLost) this.navLossHeading ??= att.heading;
    else this.navLossHeading = null;
    ap.status.navLost = routeLost;
    // NAV generally turns HDG off. On loss, latch the aircraft's present
    // heading instead of silently levelling the wings or turning toward a
    // stale heading bug. NAV remains armed and resumes if guidance returns.
    let heading = ap.modes.hdg && Number.isFinite(ap.target.hdg) ? ap.target.hdg :
      routeLost ? this.navLossHeading : null;
    if (ap.modes.nav && Number.isFinite(nav.lnavHdg) && !rec) heading = nav.lnavHdg;
    if (ap.status.loc && Number.isFinite(nav.locHdg)) {
      const x = nav.locXtk ?? 0;
      ap.locI = clamp((ap.locI || 0) - x * c.locKi * dt, -8, 8);
      heading = (nav.locHdg + ap.locI - clamp(x * c.locKp, -10, 10) + 360) % 360;
    } else ap.locI = 0;
    const tracksGround = !rec && ((ap.status.loc && Number.isFinite(nav.locHdg)) || (ap.modes.nav && Number.isFinite(nav.lnavHdg)));
    if (tracksGround && heading != null) heading = this.trackHeading(heading, state, dt, ap.status.loc ? (c.locDriftTau ?? 10) : 10);
    else this.drift = null;
    ap.status.lat = rec ? 'WLV' : ap.status.loc ? 'LOC' :
      (ap.modes.nav && Number.isFinite(nav.lnavHdg) ? 'LNAV' : (ap.modes.hdg || routeLost ? 'HDG' : 'WLV'));
    ap.status.vert = rec ? 'RECOVER' : ap.status.gs ? 'G/S' :
      (ap.modes.flch && flch.active) ? 'FLCH' : (ap.modes.vs ? 'V/S' : (ap.modes.alt ? 'ALT' : c.manualThrottle ? 'V/S HOLD' : 'PITCH'));
    ap.cmdHdg = heading;
    return { vertical, heading };
  }
}
