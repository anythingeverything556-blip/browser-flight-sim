import { IL76_AP } from './il76ap.js';
import { B738, b738Lift, stallAlpha } from './b738-flight.js';
const KT = 1.943844, FT = 3.28084, G = 9.80665;
// Generic Earthwing guidance with preliminary transport tuning. Not a PMDG
// or 737 MCP implementation; unvalidated and never for real-world use.
const prot = (fdm, M) => {
  const angle = stallAlpha(fdm.flaps || 0, fdm.slats || 0, M, fdm.mx?.clmax || 1);
  return { aOn: angle - 0.045, aMax: angle - 0.005, aSafe: angle - 0.08 };
};
export const B738_AP = {
  ...IL76_AP, iasLimit: B738.VMO / KT, machLimit: B738.MMO, ceiling: B738.CEILING, prot,
  vmin: (fdm, M) => Math.sqrt(2 * (fdm.mass || B738.MTOW) * G / (1.225 * B738.S * Math.max(0.3, b738Lift(prot(fdm, M).aOn, fdm.flaps || 0, fdm.slats || 0, M, fdm.mx?.clmax || 1)))),
  climbIas: () => 280 / KT,
  gsCaptureFromBelow: true, gsCommandTau: 1.6,
  target: { alt: 10000 / FT, hdg: 0, spd: 250 / KT, mach: B738.CRUISE_MACH, vsLimit: 2000 / 196.85, vs: 0 },
};
