// Closed loop on Earthwing's actual F/A-18C model and production AP callbacks.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import * as THREE from 'three';
import { HornetModel } from '../src/f18c.js';
import { F18C_AP } from '../src/f18cap.js';
import { Autopilot, attitude } from '../src/autopilot.js';
import { airData, trueAirspeedFromCas } from '../src/airdata.js';
import { isa } from '../src/atmosphere.js';
import { apTrimServo } from '../src/sf50ap.js';
import { supportsApMode } from '../src/propap.js';

const FT=3.28084, KT=1.943844, dt=1/120, wind=new THREE.Vector3(), flat=()=>0;
const model=new HornetModel(), startAlt=8000/FT;
model.setMode('realistic');
model.reset(new THREE.Vector3(0,startAlt,0),90,trueAirspeedFromCas(250/KT,isa(startAlt)),false,0,{gearDown:false,flapNotch:0});
model.unlimitedFuel=true; model.step(dt,flat,wind);
const ap=new Autopilot(F18C_AP); Object.assign(ap.target,{alt:startAlt,hdg:90});
// This invokes the real production engagement path, including the speed envelope.
const source=fs.readFileSync(new URL('../src/main.js',import.meta.url),'utf8');
const engage=source.slice(source.indexOf('function engageAp() {'),source.indexOf('let lastApProt'));
const ctx=vm.createContext({ap,fdm:model,state:{lastGround:0},CG_H:1.78,apIas:()=>airData(model.out).cas,
 takeoff:{stop(){}},syncApTargets(){},apEdited:new Set(),approachSpeedFloor(){},toast(){}});
vm.runInContext(engage,ctx); assert.equal(vm.runInContext('engageAp()',ctx),true);
assert.ok(Object.values(ap.target).every(Number.isFinite),'engagement must not poison targets');
assert.ok(supportsApMode(F18C_AP,'spd')&&!supportsApMode(F18C_AP,'flch'),'optional cruise ATC, no FLCH');
function fly(seconds) {
 let maxBank=0;
 for(let i=0;i<Math.round(seconds/dt);i++) {
  const att=attitude(model.quat), c=ap.update(dt,{fdm:model,out:model.out,att,vs:model.vel.y,alt:model.pos.y,ias:airData(model.out).cas,nav:{},rudder:0});
  assert.equal(c.thrOverride,false); assert.equal(c.th,model.throttle);
  Object.assign(model.ctrl,{de:c.de,da:c.da,dr:0}); apTrimServo(ap,model,dt,0.6);
  model.step(dt,flat,wind); assert.equal(model.crashed,null);
  assert.ok(Number.isFinite(model.pos.y+model.vel.y)); maxBank=Math.max(maxBank,Math.abs(att.bank*180/Math.PI));
 }
 return maxBank;
}
fly(120); assert.ok(Math.abs(model.pos.y*FT-8000)<60,'altitude hold');
ap.target.hdg=140; const bank=fly(120);
assert.ok(Math.abs(attitude(model.quat).heading-140)<3,'heading capture'); assert.ok(bank<30,'bounded turn');
model.throttle=0.30; Object.assign(ap.modes,{alt:false,vs:true}); Object.assign(ap.target,{alt:8500/FT,vs:500/196.85});
fly(180); assert.equal(ap.status.vert,'ALT'); assert.ok(Math.abs(model.pos.y*FT-8500)<80,'selected climb altitude');
model.throttle=0.26; Object.assign(ap.modes,{alt:false,vs:true}); Object.assign(ap.target,{alt:8000/FT,vs:-500/196.85});
fly(180); assert.equal(ap.status.vert,'ALT'); assert.ok(Math.abs(model.pos.y*FT-8000)<80,'selected descent altitude');
assert.ok(airData(model.out).cas*KT>175,'manual power maintained a useful speed');
console.log('PASS F/A-18C actual engage, hold, turn, V/S climb/descent capture, manual throttle');

// Recreate the reported high-speed engagement scenario. Gear or flaps may have
// been left out; the two-axis servo should still be available to stabilize the
// airplane, while overspeed protection and manual throttle remain authoritative.
for (const [gearDown, flapNotch] of [[false, 0], [true, 0], [false, 1]]) {
 const jet=new HornetModel(), alt=9831/FT, messages=[];
 jet.setMode('realistic'); jet.reset(new THREE.Vector3(0,alt,0),90,trueAirspeedFromCas(489/KT,isa(alt)),false,0,{gearDown,flapNotch});
 jet.unlimitedFuel=true;jet.step(dt,flat,wind);
 const pilotPower=jet.throttle, controller=new Autopilot(F18C_AP);
 const c=vm.createContext({ap:controller,fdm:jet,state:{lastGround:0},CG_H:1.78,apIas:()=>airData(jet.out).cas,
  takeoff:{stop(){}},syncApTargets(){},apEdited:new Set(),approachSpeedFloor(){},toast:m=>messages.push(m)});
 vm.runInContext(engage,c);
 assert.equal(vm.runInContext('engageAp()',c),true,`489 KIAS: gear=${gearDown}, flaps=${flapNotch}`);
 const out=controller.update(dt,{fdm:jet,out:jet.out,att:attitude(jet.quat),vs:jet.vel.y,alt:jet.pos.y,ias:airData(jet.out).cas,nav:{},rudder:0});
 assert.ok([out.de,out.da,out.dr,out.th].every(Number.isFinite));
 assert.equal(out.thrOverride,false);assert.equal(out.th,pilotPower);
 if(gearDown || flapNotch) {
  assert.match(messages.at(-1),/gear|flaps/i,'explain the actual configuration limit');
  assert.match(controller.status.prot,/HIGH SPEED/,'configuration overspeed protection remains active');
 }
}
console.log('PASS F/A-18C high-speed engage with configuration overspeed protection');
