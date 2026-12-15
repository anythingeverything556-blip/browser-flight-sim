// Selected altitude capture for V/S guidance. Units are metres and seconds.
// This is a simulator guidance component, not certified avionics.
export class AltitudeCapture {
  constructor() { this.reset(); }
  reset() { this.armed = false; this.altitude = null; this.direction = 0; }

  update({ enabled, targetAltitude, selectedVs, altitude, verticalSpeed, leadSeconds = 5, minimumDistance = 8 }) {
    if (!enabled || ![targetAltitude, selectedVs, altitude, verticalSpeed].every(Number.isFinite)) {
      this.reset(); return false;
    }
    const direction = Math.sign(selectedVs);
    if (targetAltitude !== this.altitude || direction !== this.direction) {
      this.armed = false; this.altitude = targetAltitude; this.direction = direction;
    }
    if (!direction) return false;
    const ahead = (targetAltitude - altitude) * direction;
    // An altitude must be selected ahead of the commanded path. This prevents
    // V/S cancelling when engaged at the existing altitude with no new target.
    if (ahead > 1) this.armed = true; // ignore display-rounding near the current altitude
    if (!this.armed) return false;
    const distance = Math.max(minimumDistance, Math.abs(verticalSpeed) * leadSeconds);
    // Include a skipped-over target: a coarse frame must not miss capture forever.
    if (ahead <= distance) { this.armed = false; return true; }
    return false;
  }
}
