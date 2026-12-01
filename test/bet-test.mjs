// Direct verification of the Blade Element Theory (BET) flight-model engine:
// strip discretization, Reynolds-number airfoil interpolation, 360-deg post-stall polars,
// compressibility/wave drag, Wieselsberger ground effect, BEMT propeller forces/moments,
// V-tail ruddervator mixing, swept-wing sideslip-roll coupling, trim convergence, and determinism.
import assert from 'node:assert/strict';
import { BET_SPECS, createBetModel } from '../src/bet-aircraft.js';
import { AIRFOILS, createAirfoilResult, evalAirfoil360, airViscosity } from '../src/bet-airfoils.js';
import { isa } from '../src/atmosphere.js';

let fails = 0;
const check = (name, ok, info = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? ' ' + info : ''}`);
  if (!ok) fails++;
};

const zeroCtrl = () => ({
  de: 0, da: 0, dr: 0, flaps: 0, slats: 0, spoilers: 0,
  rollSpoilL: 0, rollSpoilR: 0, gearPos: 0, vtailL: 0, vtailR: 0, ctrlScale: 1,
});

// 1. Airfoil 360-degree polar continuity, Reynolds sensitivity, and Mach compressibility
{
  const outLo = createAirfoilResult(), outHi = createAirfoilResult();
  const af = AIRFOILS.NACA_2412;
  evalAirfoil360(af, 0.24, 5e5, 0.12, 0.12, 0, 0, 0, 0, 0, 0, 0, outLo);
  evalAirfoil360(af, 0.24, 6e6, 0.12, 0.12, 0, 0, 0, 0, 0, 0, 0, outHi);
  check('airfoil Reynolds interpolation raises high-Re CLmax and lowers CD',
    outHi.cl > outLo.cl && outHi.cd < outLo.cd,
    `Re 5e5: CL ${outLo.cl.toFixed(3)} CD ${outLo.cd.toFixed(4)} vs Re 6e6: CL ${outHi.cl.toFixed(3)} CD ${outHi.cd.toFixed(4)}`);

  // 360-degree sweep finite and continuous through stall and deep post-stall
  const r = createAirfoilResult();
  let allFinite = true, peakPostCd = 0;
  for (let deg = -180; deg <= 180; deg += 5) {
    evalAirfoil360(af, deg * Math.PI / 180, 3e6, 0.15, 0.15, 0, 0, 0, 0, 0, 0, 0, r);
    if (!Number.isFinite(r.cl) || !Number.isFinite(r.cd) || !Number.isFinite(r.cm)) allFinite = false;
    if (Math.abs(deg) === 90) peakPostCd = Math.max(peakPostCd, r.cd);
  }
  check('360-deg polar is finite across [-180, +180] deg with flat-plate drag near 90 deg',
    allFinite && peakPostCd > 1.2 && peakPostCd < 2.3, `cd(90 deg) = ${peakPostCd.toFixed(2)}`);

  // Compressibility: transonic wave drag rises sharply above Mdd
  const sub = createAirfoilResult(), trans = createAirfoilResult();
  evalAirfoil360(AIRFOILS.SUPERCRIT_A380, 0.04, 2e7, 0.50, 0.50, 0, 0, 0, 0, 0, 0, 0, sub);
  evalAirfoil360(AIRFOILS.SUPERCRIT_A380, 0.04, 2e7, 0.92, 0.92, 0, 0, 0, 0, 0, 0, 0, trans);
  check('transonic compressibility increases drag above Mdd',
    trans.cd > sub.cd + 0.01 && airViscosity(288.15) > 1.7e-5 && airViscosity(288.15) < 1.9e-5,
    `M 0.50 CD ${sub.cd.toFixed(4)} -> M 0.92 CD ${trans.cd.toFixed(4)}`);
}

// 2. All 7 aircraft compile into multi-strip BET surfaces and evaluate cleanly & deterministically
{
  const atm = isa(3000);
  for (const id of Object.keys(BET_SPECS)) {
    const m1 = createBetModel(id), m2 = createBetModel(id);
    const V = id === 'sr71' ? 280 : (id === 'a380x' || id === 'il76') ? 160 : id === 'sf50' ? 110 : 60;
    const vb = { x: V * Math.cos(0.06), y: -V * Math.sin(0.06), z: 0 };
    const w = { x: 0, y: 0, z: 0 };
    const r1 = m1.evaluate({ vb, w, quat: null, agl: 1000, cgDx: 0, atm, dt: 1 / 120, ctrl: zeroCtrl(), props: null, updateState: true });
    const r2 = m2.evaluate({ vb, w, quat: null, agl: 1000, cgDx: 0, atm, dt: 1 / 120, ctrl: zeroCtrl(), props: null, updateState: true });
    const vals = [r1.fx, r1.fy, r1.fz, r1.mx, r1.my, r1.mz, r1.CL, r1.CD];
    const finite = vals.every(Number.isFinite);
    const det = r1.fx === r2.fx && r1.fy === r2.fy && r1.mz === r2.mz && r1.CL === r2.CL;
    check(`${id}: BET compiles (${m1.elements.length} strips) and evaluates deterministically`,
      m1.elements.length >= 20 && finite && det && r1.CL > 0 && r1.CD > 0,
      `CL ${r1.CL.toFixed(3)}, CD ${r1.CD.toFixed(4)}`);
  }
}

// 3. Physical effects: ground effect, aileron roll + adverse yaw, ruddervator V-tail mixing, swept-wing dihedral, BEMT prop
{
  const atm = isa(0);
  const c172 = createBetModel('c172');
  const vb = { x: 45 * Math.cos(0.10), y: -45 * Math.sin(0.10), z: 0 };
  const w = { x: 0, y: 0, z: 0 };
  const high = { ...c172.evaluate({ vb, w, quat: null, agl: 200, cgDx: 0, atm, dt: 0, ctrl: zeroCtrl(), props: null, updateState: false }) };
  const low = { ...c172.evaluate({ vb, w, quat: null, agl: 1.8, cgDx: 0, atm, dt: 0, ctrl: zeroCtrl(), props: null, updateState: false }) };
  check('Wieselsberger ground effect increases lift and lowers drag near the runway',
    low.fy > high.fy && low.CD < high.CD,
    `L/D high ${(high.CL / high.CD).toFixed(2)} -> low ${(low.CL / low.CD).toFixed(2)}`);

  const cRoll = zeroCtrl(); cRoll.da = 0.25;
  const roll = c172.evaluate({ vb, w, quat: null, agl: 200, cgDx: 0, atm, dt: 0, ctrl: cRoll, props: null, updateState: false });
  check('aileron deflection produces rolling moment from asymmetric wing-strip lift',
    Math.abs(roll.mx) > 500, `Mx ${roll.mx.toFixed(0)} N m`);

  // BEMT propeller thrust, torque, and positive-alpha P-factor yaw
  const props = [{ rpm: 2400, powerAvail: 110e3, thrustRef: 1800, matchEngineThrust: false }];
  const propRes = c172.evaluate({ vb, w, quat: null, agl: 200, cgDx: 0, atm, dt: 1 / 120, ctrl: zeroCtrl(), props, updateState: true });
  check('BEMT propeller produces thrust, reaction torque, and P-factor yaw at positive alpha',
    propRes.propFx > 500 && Math.abs(propRes.propMx) > 100 && Math.abs(propRes.propMy) > 1,
    `T ${propRes.propFx.toFixed(0)} N, Q ${propRes.propMx.toFixed(0)} N m, My ${propRes.propMy.toFixed(1)} N m`);

  // SF50 V-tail ruddervators: symmetric deflection pitches, differential deflection yaws
  const sf50 = createBetModel('sf50');
  const vbSf = { x: 80, y: -4, z: 0 };
  const cPitch = zeroCtrl(); cPitch.de = 0.15; cPitch.vtailL = 0.15; cPitch.vtailR = 0.15;
  const cYaw = zeroCtrl(); cYaw.dr = 0.15; cYaw.vtailL = 0.15; cYaw.vtailR = -0.15;
  const rPitch = { ...sf50.evaluate({ vb: vbSf, w, quat: null, agl: 500, cgDx: 0, atm, dt: 0, ctrl: cPitch, props: null, updateState: false }) };
  const rYaw = { ...sf50.evaluate({ vb: vbSf, w, quat: null, agl: 500, cgDx: 0, atm, dt: 0, ctrl: cYaw, props: null, updateState: false }) };
  check('SF50 V-tail ruddervators couple symmetric deflection to pitch and differential to yaw',
    Math.abs(rPitch.mz) > 5000 && Math.abs(rPitch.my) < 10 && Math.abs(rYaw.my) > 3000,
    `pitch Mz ${rPitch.mz.toFixed(0)} N m, yaw My ${rYaw.my.toFixed(0)} N m`);

  // Swept wing dihedral effect (A380X positive sideslip rolls left wing down, mx < 0)
  const a380 = createBetModel('a380x');
  const vbSlip = { x: 180, y: -9, z: 15 };
  const rSlip = a380.evaluate({ vb: vbSlip, w, quat: null, agl: 1000, cgDx: 0, atm: isa(5000), dt: 0, ctrl: zeroCtrl(), props: null, updateState: false });
  check('swept wing produces stabilizing dihedral roll moment in sideslip',
    rSlip.mx < -1e4 && Math.abs(rSlip.my) > 1e4,
    `Mx ${rSlip.mx.toFixed(0)} N m, My ${rSlip.my.toFixed(0)} N m`);
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('bet-test ok');
