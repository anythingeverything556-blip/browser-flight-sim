// Synthetic virtual ILS approaches in the two fast production flight models.
// This tests tracking only; neither profile provides an automatic landing.
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { FlightModel } from '../src/flight.js';
import { HornetModel } from '../src/f18c.js';
import { Autopilot, SR71_AP, attitude } from '../src/autopilot.js';
import { F18C_AP } from '../src/f18cap.js';
import { apTrimServo } from '../src/sf50ap.js';
import { isa } from '../src/atmosphere.js';
import { airData, trueAirspeedFromCas } from '../src/airdata.js';
import { Navigation } from '../src/nav.js';
import { Runway } from '../src/airportdb.js';
import { Geo, destination } from '../src/geo.js';
const FT=3.28084, KT=1.943844, dt=1/60, flat=()=>0;
const geo=new Geo(39,-121), end=destination(39,-121,90,1800);
const runway=new Runway({ident:'KTST'},['09','27',39,-121,end.lat,end.lon,0,0,30,1,1]);
const failures=[];
for(const [name,Model,base,speeds] of [['SR-71',FlightModel,SR71_AP,[220,250]],['F/A-18C',HornetModel,F18C_AP,[145,155,175,200]]])
 for(const z of [-400,-150,150,400]) for(const crosswind of [-10,0,10]) for(const fuelFraction of [.3,1]) for(const kias of speeds) for(const landing of [false,true]) for(const transition of [false,true]) for(const gust of [false,true]){
  if(name==='F/A-18C' && !landing && kias<175)continue;
  if(transition && (name!=='F/A-18C'||landing))continue;
  const cfg=base;
  const f=new Model(), alt=2600/FT, wind=new THREE.Vector3(0,0,crosswind);
  f.unlimitedFuel=true; f.fuel*=fuelFraction;
  f.reset(new THREE.Vector3(-15000,alt,z),90,trueAirspeedFromCas(kias/KT,isa(alt)),false,-3,
    {gearDown:landing,flapNotch:landing?2:0});
  f.vel.add(wind);f.step(dt,flat,wind);
  let expectedPower=f.throttle;
  const ap=new Autopilot(cfg),nav=new Navigation(); nav.setArrival(runway,0);
  Object.assign(ap.target,{alt,hdg:90,spd:kias/KT}); Object.assign(ap.modes,{hdg:true,alt:true,appr:true,spd:!cfg.manualThrottle});
  ap.engage({ctrl:f.ctrl,throttle:expectedPower}); let state,captured=false;
  for(let i=0;i<400/dt;i++){
    if(transition && i===45/dt){
      // Simulated pilot configures for landing and resets power to the trim
      // for that configuration. The manual-throttle AP must not change it.
      const reference=new Model();reference.fuel=f.fuel;reference.unlimitedFuel=true;
      reference.reset(new THREE.Vector3(0,f.pos.y,0),90,f.out.V,false,-3,{gearDown:true,flapNotch:2});
      f.gearDown=true;f.setFlaps(2);expectedPower=reference.throttle;f.throttle=expectedPower;
    }
    if(gust)wind.set(0,1.5*Math.sin(i*dt/11),crosswind+2*Math.sin(i*dt/17));
    const att=attitude(f.quat);state=nav.update(geo.toLatLon(f.pos.x,f.pos.z),f.pos.y,Math.hypot(f.vel.x,f.vel.z),cfg.bank(f.out.M||0,true));
    const out=ap.update(dt,{fdm:f,out:f.out,att,alt:f.pos.y,vs:f.vel.y,ias:name==='SR-71'?f.out.ias:airData(f.out).cas,nav:state,rudder:0});
    Object.assign(f.ctrl,{de:out.de,da:out.da,dr:out.dr}); if(ap.modes.spd||ap.modes.mach||out.thrOverride)f.throttle=out.th;
    if(cfg.manualThrottle)apTrimServo(ap,f,dt,.6);f.step(dt,flat,wind); if(ap.status.gs)captured=true;
    if(!ap.on||f.crashed||f.pos.y*FT<100)break;
  }
  // An angular deviation very near the threshold can exaggerate a tiny
  // height error, so check actual distance from the 3-degree glide path.
  const heightError=(Math.tan((3+state.gsDev)*Math.PI/180)-Math.tan(3*Math.PI/180))*Math.max(0,state.thrDist+300);
  const data={name,z,crosswind,fuelFraction,landing,transition,gust,initialKias:kias,captured,loc:ap.status.loc,gs:ap.status.gs,gsDev:state.gsDev,heightError,
    xtk:state.locXtk,alt:f.pos.y*FT,kias:(name==='SR-71'?f.out.ias:airData(f.out).cas)*KT,on:ap.on,crashed:f.crashed,
    manualPowerUnchanged:!cfg.manualThrottle||f.throttle===expectedPower};
  console.log('FAST_JET_ILS',JSON.stringify(data));
  if(![state.gsDev,state.locXtk,f.pos.y,heightError].every(Number.isFinite)||!captured||!ap.status.loc||!ap.status.gs||Math.abs(heightError)>8||Math.abs(state.locXtk)>15||f.pos.y*FT>=105||!ap.on||f.crashed||!data.manualPowerUnchanged)failures.push(data);
 }
assert.deepEqual(failures,[],'fast jets should track the virtual ILS in these simulator cases');
console.log('PASS SR-71 and Hornet virtual ILS tracking');
