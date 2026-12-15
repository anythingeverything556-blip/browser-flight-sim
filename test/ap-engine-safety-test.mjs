// New flight-director and servo safety regressions, using the production AP.
import assert from 'node:assert/strict';
import { makeRig } from './ap-rig.mjs';
import { attitude } from '../src/autopilot.js';

function fixture() {
 const r=makeRig({altM:3000,kt:250}); r.fdm.step(1/120,()=>0,r.wind);
 r.engage({alt:true,hdg:true,spd:true,appr:true});
 const state=()=>({fdm:r.fdm,out:r.fdm.out,att:attitude(r.fdm.quat),alt:r.fdm.pos.y,vs:r.fdm.vel.y,ias:r.fdm.out.ias,
  nav:{ilsId:'TEST09',ilsValid:true,locDev:0.2,locHdg:90,locXtk:10,gsDev:0.1,gsVs:-3,thrDist:3000}});
 return {...r,state};
}
{
 const r=fixture(),s=r.state(); let result=r.ap.update(1/60,s);
 assert.equal(r.ap.status.loc,true); assert.equal(r.ap.status.gs,true);
 assert.ok(Object.values(result).filter(x=>typeof x==='number').every(Number.isFinite));
 s.nav.gsVs=NaN; result=r.ap.update(1/60,s);
 assert.equal(r.ap.status.loc,true,'localizer remains valid'); assert.equal(r.ap.status.gs,false,'invalid glideslope released');
 assert.equal(r.ap.status.vert,'ALT'); assert.ok(Number.isFinite(result.de));
 s.nav.locDev=NaN; result=r.ap.update(1/60,s);
 assert.equal(r.ap.status.loc,false,'invalid localizer released'); assert.equal(r.ap.status.gs,false); assert.ok(Number.isFinite(result.da));
 s.nav.ilsValid=false; s.nav.lnavHdg=NaN; r.ap.modes.nav=true; r.ap.update(1/60,s);
 assert.equal(r.ap.status.lat,'HDG'); assert.equal(r.ap.cmdHdg,90);
}
// NAV normally makes HDG false. Losing route guidance must not silently
// command wings level: hold the heading at loss and warn until it returns.
{
 const r=fixture(),s=r.state();
 Object.assign(r.ap.modes,{nav:true,hdg:false,appr:false});
 s.nav={lnavHdg:110};r.ap.update(1/60,s);assert.equal(r.ap.status.lat,'LNAV');
 s.nav={lnavHdg:NaN};s.att={...s.att,heading:83};r.ap.update(1/60,s);
 assert.equal(r.ap.status.lat,'HDG');assert.equal(r.ap.cmdHdg,83);
 assert.equal(r.ap.status.warn,'NAV SIGNAL LOST — HOLDING HEADING');
 s.att={...s.att,heading:80};r.ap.update(1/60,s);assert.equal(r.ap.cmdHdg,83,'loss heading is latched');
 s.nav={lnavHdg:110};r.ap.update(1/60,s);assert.equal(r.ap.status.lat,'LNAV');
 assert.notEqual(r.ap.status.warn,'NAV SIGNAL LOST — HOLDING HEADING');
}
for (const key of ['alt','vs','ias']) {
 const r=fixture(),s=r.state(), initial={...r.fdm.ctrl},throttle=r.fdm.throttle; s[key]=NaN;
 const result=r.ap.update(1/60,s);
 assert.equal(r.ap.on,false,`${key} disconnects AP`);
 assert.equal(r.ap.status.warn,`AUTOPILOT SENSOR FAULT — ${{alt:'ALTITUDE',vs:'VERTICAL SPEED',ias:'AIRSPEED'}[key]}`);
 assert.equal(result.thrOverride,false); assert.equal(result.th,throttle);
 for(const k of ['de','da','dr']) assert.equal(result[k],initial[k]);
}
{
 const r=fixture(),s=r.state(); r.ap.target.spd=NaN;
 const result=r.ap.update(1/60,s); assert.equal(r.ap.on,false,'invalid selected speed disconnects AP');
 assert.ok(Number.isFinite(result.th));
}
{
 const r=fixture(),s=r.state(); s.out={...s.out,rollPower:NaN};
 const result=r.ap.update(1/60,s); assert.equal(r.ap.on,false,'invalid servo output disconnects AP');
 assert.ok([result.de,result.da,result.dr,result.th].every(Number.isFinite));
}
// Equal animation timestamps are a valid zero-time frame, not a sensor failure.
// No controller state or commands should change, but invalid sensors remain unsafe.
{
 const r=fixture(),s=r.state();r.ap.update(1/60,s);
 const before={ctrl:{...r.fdm.ctrl},th:r.fdm.throttle,deI:r.ap.deI,thI:r.ap.thI,modes:{...r.ap.modes}};
 const result=r.ap.update(0,s);
 assert.equal(r.ap.on,true,'zero-time frame must not disconnect autopilot');
 assert.deepEqual(result,{de:before.ctrl.de,da:before.ctrl.da,dr:before.ctrl.dr,th:before.th,thrOverride:false});
 assert.equal(r.ap.deI,before.deI);assert.equal(r.ap.thI,before.thI);assert.deepEqual(r.ap.modes,before.modes);
 s.ias=NaN;r.ap.update(0,s);assert.equal(r.ap.on,false,'invalid sensor still disconnects even on zero-time frame');
}
{
 const r=fixture(),s=r.state();r.ap.target.spd=NaN;r.ap.update(1/60,s);
 assert.match(r.ap.status.warn,/TARGET.*SPEED/,'bad target should not be called a sensor fault');
}
{
 const r=fixture(),s=r.state();s.out={...s.out,rollPower:NaN};r.ap.update(1/60,s);
 assert.match(r.ap.status.warn,/CONTROL OUTPUT/,'bad servo command should not be called a sensor fault');
}
console.log('PASS director signal loss, zero-time frames and safe sensor/target disconnect');
