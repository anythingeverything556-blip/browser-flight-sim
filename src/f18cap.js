// Earthwing F/A-18C representative two-axis autopilot profile.
// Tuned to the browser model, not the aircraft's real flight-control software.
// Simplified opt-in cruise ATC is available; approach ATC and autoland are not modeled.
import { HORNET } from './f18c.js';

const KT = 1.943844, FT = 3.28084, G = 9.80665;
const modes = Object.freeze(['hdg', 'nav', 'appr', 'alt', 'vs', 'spd']);
const protection = () => ({ aOn: 0.30, aMax: 0.37, aSafe: 0.24 });

export const F18C_AP = {
  label: 'F/A-18C representative autopilot', manualThrottle: true, cruiseAutoThrottle: true, supportedModes: modes,
  cruiseThrottleLimit: HORNET.DETENT,
  ceiling: 50000 / FT, maxVs: 6000 / 196.85, minApAgl: 200 / FT,
  vsCapture: true,
  // Engage the attitude servos even above the gear/flap limit, so the pilot
  // can stabilize the jet; active overspeed relief still uses speedLimit.
  engageAboveConfigurationLimit: true,
  iasLimit: 650 / KT, machLimit: 1.8, citLimit: Infinity, iasMargin: 10 / KT,
  speedLimit: fdm => (fdm.gearPos > 0.05 || fdm.flaps > 0.5 ? 250 : 650) / KT,
  prot: protection,
  // Conservative, estimated 1 g speed at the protection AOA; not manufacturer data.
  vmin: fdm => Math.sqrt(2 * fdm.mass * G / (1.225 * HORNET.S * (fdm.flaps > 0.5 ? 1.5 : 1.15))),
  vFloor: 60, kiDiv: () => 15, bank: () => 25, locBank: 15,
  hdgGain: 0.045, locHdgGain: 0.06, rollKp: 0.8, rollKd: 1.6,
  // Simulator-tuned approach loops: the Hornet model uses alpha-hold with
  // gear down, requiring more pitch authority than the clean G-command mode.
  pitchAuthority: (fdm, out, status) => status.gs ?
    0.1 + 0.9 * Math.max(0, Math.min(1, ((fdm.gearPos || 0) - 0.15) / 0.7)) : (out.dePerG ?? 0.1),
  locRollKp: 1.5, locRollKd: 2, locKi: 0.000005, locKp: 0.001, locDriftTau: 0.5, protSink: 8,
  target: { alt: 10000 / FT, hdg: 0, spd: 250 / KT, mach: 0.8, vsLimit: 2000 / 196.85, vs: 0 },
};
