// Authored exterior BW LOD0 keys (not the PMDG/MSFS behavior variables).
export const B738_WING_FLEX = ['7X7X_left_wing_flex', '7X7X_right_wing_flex'];
const AILERONS = ['l_aileron_percent_key', 'r_aileron_percent_key'];
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const finite = v => Number.isFinite(v) ? v : 0;

export function b738RudderFraction(input) {
  const rudder = clamp(finite(input), -1, 1);
  // Left: keys 0–49 (neutral to full left). Key 50 resets to neutral;
  // keys 50–100 move right. Never interpolate across the authored reset.
  return rudder < 0 ? -rudder * .49 : .5 + rudder * .5;
}

export function b738AileronFraction(input) {
  // These clips are already mirrored; decreasing their common phase raises
  // the right trailing edge and lowers the left trailing edge.
  const roll = clamp(finite(input), -1, 1);
  const neutral = 49 / 99;
  return roll > 0 ? neutral * (1 - roll) : neutral - roll * (1 - neutral);
}

export class B738SurfaceMotion {
  wingLoad = 0;

  update(controller, fdm, spoilerClips, dt) {
    const surf = fdm.surfN;
    const aileron = b738AileronFraction(surf?.ail);
    for (const name of AILERONS) controller.setClipFraction(name, aileron);
    controller.setClipFraction('rudder_percent_key', b738RudderFraction(surf?.rud));

    const speedbrake = clamp(finite(fdm.spoilers), 0, 1);
    for (let i = 0; i < spoilerClips.length; i++) {
      const bank = i % 6;
      // Panels at either end of each bank are not roll spoilers. Preserve
      // the existing symmetric speedbrake path and don't double the travel.
      const roll = bank > 0 && bank < 5 ? .55 * clamp(finite(i < 6 ? fdm.rollSpoil?.l : fdm.rollSpoil?.r), 0, 1) : 0;
      controller.setClipFraction(spoilerClips[i], Math.max(speedbrake, roll));
    }

    // Use aerodynamic load, not the ground-reaction accelerometer reading.
    // Scrub only the smooth near-level/upward range of the authored clip.
    // This bounded, damped deflection is visual, not a structural simulation.
    const target = clamp(finite(fdm.out?.nzAero), -.5, 1.8);
    this.wingLoad += (target - this.wingLoad) * -Math.expm1(-4 * dt);
    const flex = .3125 + .115 * this.wingLoad;
    for (const name of B738_WING_FLEX) controller.setClipFraction(name, flex);
  }
}
