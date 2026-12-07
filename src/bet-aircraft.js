// Complete 3D Blade Element Theory geometry specifications for all 7 Earthwing aircraft:
//   c172, da40, f27, sf50, il76, a380x, sr71.
// Coordinates are in each aircraft's model frame (+x nose, +y up, +z right wing).

import { BladeElementModel } from './bet-engine.js';

const FT = 0.3048;

function mirrorWing(cfg) {
  const mk = (side) => ({
    ...cfg,
    name: `${cfg.name}_${side < 0 ? 'L' : 'R'}`,
    side,
    root: [cfg.root[0], cfg.root[1], side * cfg.root[2]],
    tip: [cfg.tip[0], cfg.tip[1], side * cfg.tip[2]],
    controls: (cfg.controls || []).map((c) => ({
      ...c,
      // +da (roll right) pushes left TE down (+1) and right TE up (-1)
      sign: (c.type === 'aileron' || c.type === 'elevon') ? -side * (c.sign ?? 1) : (c.sign ?? 1),
    })),
  });
  return [mk(-1), mk(1)];
}

export const BET_SPECS = {
  // Legacy Hornet surface-element approximation; polar and geometry estimates.
  f18c: {
    id: 'f18c', refS: 37.16, refB: 12.32, refC: 3.45, wingH: 0.45,
    cgModel: { x: 0, y: 0, z: 0 }, props: [],
    surfaces: [
      ...mirrorWing({name:'wing',role:'wing',airfoil:'HORNET_WING',root:[.52,.21,.85],tip:[-2.13,.42,6.16],cRoot:5.66,cTip:1.00,incRootDeg:1.8,incTipDeg:-1.3,nElem:11,arEff:4.08,oswald:.8,tipLoss:true,controls:[
        // The generic flap-camber gain made the landing configuration carry
        // its weight at negative AoA. Calibrate to a positive on-speed attitude.
        {type:'flap',eta0:.02,eta1:.65,cf:.33,maxDeg:35,gain:.27,dClMax:.53,dCd:.085,dCm:-.04},
        {type:'slat',eta0:.1,eta1:.95,maxDeg:25,dClMax:.28,dCd:.017,dAlphaStall:4*Math.PI/180},
        {type:'aileron',eta0:.62,eta1:.96,cf:.26,gain:.88},
      ]}),
      ...mirrorWing({name:'lex',role:'wing',airfoil:'HORNET_SYM',root:[3.01,.46,.53],tip:[.49,.46,1.57],cRoot:3.95,cTip:1.22,incRootDeg:0,incTipDeg:0,nElem:5,arEff:1.8,oswald:.76,tipLoss:true}),
      ...mirrorWing({name:'stab',role:'htail',airfoil:'HORNET_SYM',root:[-5.53,.08,1.03],tip:[-6.37,.28,3.62],cRoot:2.8,cTip:.91,nElem:6,arEff:3.16,oswald:.78,tipLoss:true,downwashReceives:true,controls:[{type:'elevator',eta0:0,eta1:1,cf:.98,gain:1.24}]}),
      ...[-1,1].map(side=>({name:`fin_${side}`,role:'vfin',side:0,airfoil:'HORNET_SYM',root:[-4.64,.23,side*.93],tip:[-6.16,3.31,side*1.86],cRoot:3.12,cTip:1.21,nElem:6,arEff:2.2,oswald:.78,tipLoss:true,controls:[{type:'rudder',eta0:.12,eta1:.94,cf:.39,gain:1.02}]})),
    ],
    fuselage:{length:17.07,frontArea:3.3,sideArea:18,planArea:27,wetArea:92,cd0:.0087,cdWaveK:.44,cdWaveM0:.85,cdCross:.68,munkPitch:.015,munkYaw:.025,gearCd:.045,gearX:-.65,gearY:-1.0},
  },

  // 1. Cessna 172SP Skyhawk — NACA 2412 high wing, 1.73° dihedral, 3° washout, 2-blade prop
  c172: {
    id: 'c172',
    refS: 16.2, refB: 11.0, refC: 1.49,
    wingH: 0.85,
    cgModel: { x: -1.0, y: 1.15, z: 0 },
    surfaces: [
      ...mirrorWing({
        name: 'wing', role: 'wing', airfoil: 'NACA_2412',
        root: [-0.88, 2.00, 0.0], tip: [-0.95, 2.166, 5.50],
        cRoot: 1.62, cTip: 1.33,
        incRootDeg: 1.8, incTipDeg: -1.2,
        nElem: 10, arEff: 7.47, oswald: 0.78, tipLoss: true,
        controls: [
          { type: 'flap', eta0: 0.08, eta1: 0.52, cf: 0.28, maxDeg: 30, gain: 0.88, dClMax: 0.82, dCd: 0.095, dCm: -0.09 },
          { type: 'aileron', eta0: 0.54, eta1: 0.96, cf: 0.22, gain: 0.36 },
        ],
      }),
      ...mirrorWing({
        name: 'htail', role: 'htail', airfoil: 'NACA_0012',
        root: [-5.55, 1.38, 0.0], tip: [-5.65, 1.38, 1.72],
        cRoot: 1.02, cTip: 0.72,
        incRootDeg: -1.6, incTipDeg: -1.6,
        nElem: 5, arEff: 3.95, oswald: 0.82, tipLoss: true, downwashReceives: true,
        controls: [{ type: 'elevator', eta0: 0.05, eta1: 0.96, cf: 0.42, gain: 1.12 }],
      }),
      {
        name: 'vfin', role: 'vfin', side: 0, airfoil: 'NACA_0012',
        root: [-5.45, 1.42, 0], tip: [-6.15, 2.95, 0],
        cRoot: 1.45, cTip: 0.72,
        incRootDeg: 0, incTipDeg: 0,
        nElem: 5, arEff: 1.85, oswald: 0.80, tipLoss: true,
        controls: [{ type: 'rudder', eta0: 0.08, eta1: 0.95, cf: 0.42, gain: 1.05 }],
      },
    ],
    fuselage: {
      length: 8.28, frontArea: 1.65, sideArea: 5.8, planArea: 5.4, wetArea: 21.0,
      cd0: 0.0270, cdCross: 0.45, munkPitch: 0.05, munkYaw: 0.05,
      gearCd: 0.0, gearX: -1.0, gearY: -1.1,
    },
    props: [{
      engineIndex: 0, hub: [1.35, 1.25, 0], radius: 0.9525, rHub: 0.14,
      nBlades: 2, dir: 1, inertia: 0.95, constantSpeed: false,
      chordRoot: 0.14, pitch75Deg: 19.5, airfoil: 'CLARK_Y_PROP', washSwirlGain: 0.22,
    }],
  },

  // 2. Diamond DA40 NG — Wortmann FX 63-137 wing, 5° dihedral, T-tail, 3-blade constant-speed prop
  da40: {
    id: 'da40',
    refS: 13.244, refB: 11.63, refC: 1.28,
    wingH: -0.15,
    cgModel: { x: -1.358, y: 0.79, z: 0 },
    surfaces: [
      ...mirrorWing({
        name: 'wing', role: 'wing', airfoil: 'FX_63_137',
        root: [-1.20, 0.64, 0.0], tip: [-1.30, 1.15, 5.815],
        cRoot: 1.38, cTip: 0.90,
        incRootDeg: 1.02, incTipDeg: -0.98,
        nElem: 10, arEff: 10.21, oswald: 0.84, tipLoss: true,
        controls: [
          { type: 'flap', eta0: 0.08, eta1: 0.52, cf: 0.25, maxDeg: 42, gain: 0.62, dClMax: 0.55, dCd: 0.11, dCm: -0.08 },
          { type: 'aileron', eta0: 0.55, eta1: 0.95, cf: 0.22, gain: 0.40 },
        ],
      }),
      ...mirrorWing({
        name: 'htail', role: 'htail', airfoil: 'NACA_0012',
        root: [-5.92, 2.38, 0.0], tip: [-6.00, 2.38, 1.48],
        cRoot: 0.84, cTip: 0.62,
        incRootDeg: -0.4, incTipDeg: -0.4,
        nElem: 5, arEff: 4.05, oswald: 0.84, tipLoss: true, downwashReceives: true, tTail: true,
        controls: [{ type: 'elevator', eta0: 0.05, eta1: 0.96, cf: 0.40, gain: 1.25 }],
      }),
      {
        name: 'vfin', role: 'vfin', side: 0, airfoil: 'NACA_0012',
        root: [-5.55, 0.95, 0], tip: [-6.05, 2.40, 0],
        cRoot: 1.32, cTip: 0.85,
        incRootDeg: 0, incTipDeg: 0,
        nElem: 5, arEff: 1.75, oswald: 0.82, tipLoss: true,
        controls: [{ type: 'rudder', eta0: 0.08, eta1: 0.94, cf: 0.38, gain: 1.05 }],
      },
    ],
    fuselage: {
      length: 8.06, frontArea: 1.35, sideArea: 4.9, planArea: 4.6, wetArea: 18.5,
      cd0: 0.0266, cdCross: 0.42, munkPitch: 0.045, munkYaw: 0.045,
      gearCd: 0.0, gearX: -1.35, gearY: -0.75,
    },
    props: [{
      engineIndex: 0, hub: [1.12, 0.86, 0], radius: 0.95, rHub: 0.14,
      nBlades: 3, dir: 1, inertia: 1.15, constantSpeed: true,
      betaMinDeg: 11, betaMaxDeg: 42, chordRoot: 0.13, pitch75Deg: 22,
      airfoil: 'CLARK_Y_PROP', washSwirlGain: 0.24,
    }],
  },

  // 3. Fokker F27 Mk500 — NACA 64-421 -> 64-415 high wing, Fowler flaps, twin 4-blade Dart props
  f27: {
    id: 'f27',
    refS: 754 * FT * FT, refB: 95.15 * FT, refC: 2.57,
    wingH: 1.0,
    cgModel: { x: 2.32 * FT, y: 2.29, z: 0 },
    surfaces: [
      ...mirrorWing({
        name: 'wing', role: 'wing', airfoil: 'NACA_64_421', airfoilTip: 'NACA_64_415',
        root: [1.46, 3.29, 0.0], tip: [1.21, 3.92, 14.50],
        cRoot: 3.45, cTip: 1.38,
        incRootDeg: 2.2, incTipDeg: -0.3,
        nElem: 10, arEff: 12.0, oswald: 0.82, tipLoss: true,
        controls: [
          { type: 'flap', eta0: 0.10, eta1: 0.62, cf: 0.30, maxDeg: 40, gain: 0.72, dClMax: 0.95, dCd: 0.115, dCm: -0.52 },
          { type: 'aileron', eta0: 0.64, eta1: 0.96, cf: 0.24, gain: 0.42 },
        ],
      }),
      ...mirrorWing({
        name: 'htail', role: 'htail', airfoil: 'NACA_0012',
        root: [-10.8, 3.05, 0.0], tip: [-11.3, 3.35, 4.90],
        cRoot: 2.10, cTip: 1.15,
        incRootDeg: 0.0, incTipDeg: 0.0,
        nElem: 5, arEff: 6.0, oswald: 0.84, tipLoss: true, downwashReceives: true,
        controls: [{ type: 'elevator', eta0: 0.05, eta1: 0.96, cf: 0.36, gain: 1.42 }],
      }),
      {
        name: 'vfin', role: 'vfin', side: 0, airfoil: 'NACA_0012',
        root: [-10.2, 2.95, 0], tip: [-11.8, 8.40, 0],
        cRoot: 3.35, cTip: 1.55,
        incRootDeg: 0, incTipDeg: 0,
        nElem: 6, arEff: 2.25, oswald: 0.82, tipLoss: true,
        controls: [{ type: 'rudder', eta0: 0.08, eta1: 0.95, cf: 0.36, gain: 1.05 }],
      },
    ],
    fuselage: {
      length: 23.77, frontArea: 5.8, sideArea: 48.0, planArea: 46.0, wetArea: 155.0,
      cd0: 0.0226, cdWaveK: 4.5, cdWaveM0: 0.48, cdCross: 0.52,
      munkPitch: 0.06, munkYaw: 0.06, gearCd: 0.022, gearX: 0.5, gearY: -1.8,
    },
    props: [
      {
        engineIndex: 0, hub: [3.25, 2.84, -3.6303], radius: 1.83, rHub: 0.28,
        nBlades: 4, dir: 1, inertia: 18.0, constantSpeed: true,
        betaMinDeg: 14, betaMaxDeg: 55, chordRoot: 0.26, pitch75Deg: 28,
        airfoil: 'NACA_16_PROP', washSwirlGain: 0.45,
      },
      {
        engineIndex: 1, hub: [3.25, 2.84, 3.6303], radius: 1.83, rHub: 0.28,
        nBlades: 4, dir: 1, inertia: 18.0, constantSpeed: true,
        betaMinDeg: 14, betaMaxDeg: 55, chordRoot: 0.26, pitch75Deg: 28,
        airfoil: 'NACA_16_PROP', washSwirlGain: 0.45,
      },
    ],
  },

  // 4. Cirrus Vision Jet SF50 G3 — NASA NLF-0414 low wing + genuine 34° V-tail ruddervators
  sf50: {
    id: 'sf50',
    refS: 18.18, refB: 11.8, refC: 1.54,
    wingH: -0.37,
    cgModel: { x: 1.135, y: 1.20, z: 0 },
    surfaces: [
      ...mirrorWing({
        name: 'wing', role: 'wing', airfoil: 'NASA_NLF_0414',
        root: [1.20, 0.83, 0.0], tip: [0.70, 1.30, 5.90],
        cRoot: 2.02, cTip: 1.06,
        incRootDeg: 3.6, incTipDeg: 1.2,
        nElem: 10, arEff: 6.45, oswald: 0.99, tipLoss: true,
        controls: [
          { type: 'flap', eta0: 0.10, eta1: 0.56, cf: 0.28, maxDeg: 39, gain: 0.84, dClMax: 1.15, dCd: 0.051, dCm: -0.75 },
          { type: 'aileron', eta0: 0.58, eta1: 0.96, cf: 0.24, gain: 0.30 },
        ],
      }),
      ...mirrorWing({
        name: 'vtail', role: 'vtail', airfoil: 'NACA_0009',
        root: [-3.80, 1.48, 0.18], tip: [-4.50, 2.79, 2.12],
        cRoot: 1.12, cTip: 0.68,
        incRootDeg: -1.1, incTipDeg: -1.1,
        nElem: 6, arEff: 4.4, oswald: 0.82, tipLoss: true, downwashReceives: true,
        controls: [{ type: 'ruddervator', eta0: 0.06, eta1: 0.95, cf: 0.38, gain: 0.95, yawGain: 1.55 }],
      }),
    ],
    fuselage: {
      length: 9.36, frontArea: 2.15, sideArea: 6.4, planArea: 8.2, wetArea: 30.0,
      cd0: 0.0182, cdWaveK: 2.2, cdWaveM0: 0.55, cdCross: 0.48,
      munkPitch: 0.05, munkYaw: 0.05, gearCd: 0.020, gearX: 1.0, gearY: -1.0,
    },
    props: [],
  },

  // 5. Ilyushin Il-76MD-90A — 25° swept anhedral high wing, slats/flaps/spoilers, swept T-tail
  il76: {
    id: 'il76',
    refS: 300, refB: 50.5, refC: 6.2,
    wingH: 1.2,
    cgModel: { x: 0.33, y: 3.8, z: 0 },
    surfaces: [
      ...mirrorWing({
        name: 'wing', role: 'wing', airfoil: 'TSAGI_P151',
        root: [3.20, 5.10, 0.0], tip: [-8.40, 3.78, 25.25],
        cRoot: 8.65, cTip: 3.22,
        incRootDeg: 1.6, incTipDeg: -1.2,
        nElem: 10, arEff: 8.50, oswald: 0.80, tipLoss: true,
        controls: [
          { type: 'slat', eta0: 0.12, eta1: 0.94, cf: 0.14, maxDeg: 25, dAlphaStall: 0.11, dClMax: 0.25, dCd: 0.012 },
          { type: 'flap', eta0: 0.10, eta1: 0.66, cf: 0.32, maxDeg: 43, gain: 0.78, dClMax: 1.25, dCd: 0.095, dCm: -0.10 },
          { type: 'spoiler', eta0: 0.12, eta1: 0.72, gain: 1.0 },
          { type: 'rollSpoiler', eta0: 0.42, eta1: 0.66, gain: 0.85 },
          { type: 'aileron', eta0: 0.68, eta1: 0.96, cf: 0.24, gain: 0.45 },
        ],
      }),
      ...mirrorWing({
        name: 'htail', role: 'htail', airfoil: 'NACA_0009',
        root: [-20.2, 13.8, 0.0], tip: [-24.0, 13.3, 8.6],
        cRoot: 4.5, cTip: 2.45,
        incRootDeg: -4.5, incTipDeg: -4.5,
        nElem: 5, arEff: 4.9, oswald: 0.82, tipLoss: true, downwashReceives: true, tTail: true,
        controls: [{ type: 'elevator', eta0: 0.05, eta1: 0.96, cf: 0.34, gain: 1.06 }],
      }),
      {
        name: 'vfin', role: 'vfin', side: 0, airfoil: 'NACA_0009',
        root: [-15.2, 5.2, 0], tip: [-21.4, 14.0, 0],
        cRoot: 6.8, cTip: 4.1,
        incRootDeg: 0, incTipDeg: 0,
        nElem: 6, arEff: 1.65, oswald: 0.82, tipLoss: true,
        controls: [{ type: 'rudder', eta0: 0.06, eta1: 0.94, cf: 0.36, gain: 1.10 }],
      },
    ],
    fuselage: {
      length: 46.6, frontArea: 22.0, sideArea: 185.0, planArea: 190.0, wetArea: 610.0,
      cd0: 0.0160, cdWaveK: 3.5, cdWaveM0: 0.745, cdCross: 0.55,
      munkPitch: 0.07, munkYaw: 0.07, gearCd: 0.024, gearX: 0.2, gearY: -3.4,
    },
    props: [],
  },

  // 6. Airbus A380-842 — 845 m² supercritical swept wing, slats/flaps/spoilers
  a380x: {
    id: 'a380x',
    refS: 845, refB: 79.75, refC: 12.3,
    wingH: -0.9,
    cgModel: { x: 0, y: 7.7, z: 0 },
    surfaces: [
      ...mirrorWing({
        name: 'wing', role: 'wing', airfoil: 'SUPERCRIT_A380',
        root: [10.6, 6.8, 0.0], tip: [-14.4, 10.6, 39.875],
        cRoot: 16.5, cTip: 4.65,
        incRootDeg: 2.5, incTipDeg: -0.8,
        nElem: 10, arEff: 7.53, oswald: 0.83, tipLoss: true,
        controls: [
          { type: 'slat', eta0: 0.10, eta1: 0.94, cf: 0.14, maxDeg: 23, dAlphaStall: 0.11, dClMax: 0.24, dCd: 0.010 },
          { type: 'flap', eta0: 0.10, eta1: 0.68, cf: 0.30, maxDeg: 33, gain: 0.84, dClMax: 1.12, dCd: 0.115, dCm: -0.16 },
          { type: 'spoiler', eta0: 0.16, eta1: 0.66, gain: 0.92 },
          { type: 'rollSpoiler', eta0: 0.38, eta1: 0.68, gain: 0.82 },
          { type: 'aileron', eta0: 0.66, eta1: 0.95, cf: 0.24, gain: 0.45 },
        ],
      }),
      ...mirrorWing({
        name: 'htail', role: 'htail', airfoil: 'NACA_0009',
        root: [-30.0, 9.2, 0.0], tip: [-38.5, 11.2, 15.2],
        cRoot: 9.2, cTip: 4.3,
        incRootDeg: -1.4, incTipDeg: -1.4,
        nElem: 5, arEff: 4.5, oswald: 0.82, tipLoss: true, downwashReceives: true,
        controls: [{ type: 'elevator', eta0: 0.05, eta1: 0.95, cf: 0.34, gain: 1.15 }],
      }),
      {
        name: 'vfin', role: 'vfin', side: 0, airfoil: 'NACA_0009',
        root: [-26.0, 10.5, 0], tip: [-35.5, 24.0, 0],
        cRoot: 12.2, cTip: 6.2,
        incRootDeg: 0, incTipDeg: 0,
        nElem: 6, arEff: 1.50, oswald: 0.82, tipLoss: true,
        controls: [{ type: 'rudder', eta0: 0.06, eta1: 0.94, cf: 0.36, gain: 1.08 }],
      },
    ],
    fuselage: {
      length: 72.72, frontArea: 52.0, sideArea: 480.0, planArea: 440.0, wetArea: 1580.0,
      cd0: 0.0155, cdWaveK: 3.2, cdWaveM0: 0.82, cdCross: 0.55,
      munkPitch: 0.065, munkYaw: 0.065, gearCd: 0.020, gearX: -1.0, gearY: -5.5,
    },
    props: [],
  },

  // 7. Lockheed SR-71A Blackbird — vortex chines + 60° delta wing + elevons + twin 15° canted fins
  sr71: {
    id: 'sr71',
    refS: 170, refB: 16.94, refC: 10.0,
    wingH: -0.4,
    cgModel: { x: -3.0, y: 2.3, z: 0 },
    surfaces: [
      ...mirrorWing({
        name: 'chine', role: 'wing', airfoil: 'BICONVEX_SR71',
        root: [5.5, 2.35, 0.45], tip: [0.2, 2.35, 1.55],
        cRoot: 11.0, cTip: 7.5,
        incRootDeg: 0.0, incTipDeg: 0.0,
        nElem: 4, arEff: 1.6, oswald: 0.75, vortexK: 0.85, tipLoss: false,
      }),
      ...mirrorWing({
        name: 'wing', role: 'wing', airfoil: 'BICONVEX_SR71',
        root: [-1.1, 2.15, 1.55], tip: [-8.5, 2.15, 8.47],
        cRoot: 16.8, cTip: 4.8,
        incRootDeg: 1.75, incTipDeg: 0.9,
        nElem: 10, arEff: 1.72, oswald: 0.76, vortexK: 1.8, tipLoss: true,
        controls: [
          { type: 'elevon', eta0: 0.08, eta1: 0.92, cf: 0.20, gain: 0.22, rollGain: 0.45, dCm: 1.05 },
        ],
      }),
      {
        name: 'vfin_L', role: 'vfin', side: -1, airfoil: 'BICONVEX_FIN',
        root: [-9.2, 2.5, -4.35], tip: [-11.8, 5.65, -3.50],
        cRoot: 5.2, cTip: 2.4,
        incRootDeg: 0, incTipDeg: 0,
        nElem: 5, arEff: 1.45, oswald: 0.76, tipLoss: true,
        controls: [{ type: 'allMoving', eta0: 0.0, eta1: 1.0, gain: 1.0, sign: 1 }],
      },
      {
        name: 'vfin_R', role: 'vfin', side: 1, airfoil: 'BICONVEX_FIN',
        root: [-9.2, 2.5, 4.35], tip: [-11.8, 5.65, 3.50],
        cRoot: 5.2, cTip: 2.4,
        incRootDeg: 0, incTipDeg: 0,
        nElem: 5, arEff: 1.45, oswald: 0.76, tipLoss: true,
        controls: [{ type: 'allMoving', eta0: 0.0, eta1: 1.0, gain: 1.0, sign: 1 }],
      },
    ],
    fuselage: {
      length: 32.74, frontArea: 4.8, sideArea: 42.0, planArea: 52.0, wetArea: 190.0,
      cd0: 0.0072, cdWaveK: 0.35, cdWaveM0: 0.83, cdCross: 0.65,
      munkPitch: 0.02, munkYaw: 0.03, gearCd: 0.018, gearX: -2.0, gearY: -2.0,
    },
    props: [],
  },
};

export function createBetModel(aircraftId) {
  const spec = BET_SPECS[aircraftId];
  if (!spec) throw new Error(`Unknown BET aircraft spec: ${aircraftId}`);
  return new BladeElementModel(spec);
}
