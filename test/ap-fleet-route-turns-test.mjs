// Seven production flight models fly a synthetic three-leg route with two turns.
// Fixed initial power on manual-throttle aircraft is not a substitute for a pilot.
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { FlightModel } from '../src/flight.js';
import { HornetModel } from '../src/f18c.js';
import { C172Model } from '../src/c172.js';
import { DA40Model } from '../src/da40.js';
import { SF50Model } from '../src/sf50.js';
import { F27Model } from '../src/f27.js';
import { IL76Model } from '../src/il76.js';
import { Autopilot, SR71_AP, attitude } from '../src/autopilot.js';
import { C172_AP, DA40_AP, F27_AP } from '../src/propap.js';
import { SF50_AP, apTrimServo } from '../src/sf50ap.js';
import { IL76_AP } from '../src/il76ap.js';
import { F18C_AP } from '../src/f18cap.js';
import { isa } from '../src/atmosphere.js';
import { airData, trueAirspeedFromCas } from '../src/airdata.js';
import { Navigation } from '../src/nav.js';
import { Geo, destination } from '../src/geo.js';
const FT=3.28084, KT=1.943844, dt=1/60, flat=()=>0;
const fleet=[['SR-71',FlightModel,SR71_AP,300,12000],['F/A-18C',HornetModel,F18C_AP,250,8000],
 ['C172',C172Model,C172_AP,105,5000],['DA40',DA40Model,DA40_AP,125,5000],
 ['SF50',SF50Model,SF50_AP,180,10000],['F27',F27Model,F27_AP,180,5000],['Il-76',IL76Model,IL76_AP,250,10000]];
// Both turn directions and crosswinds for each aircraft; additionally vary the
// Blackbird's speed. Fixed power still requires pilot management in real use.
for (const entry of [...fleet]) for (const wind of [-10,10]) for (const turn of [0,180])
 fleet.push([...entry,wind,turn,.3,true]); // 30% of starting fuel and deterministic gusts
for (const entry of [...fleet].slice(1,7)) for (const wind of [-10,10]) for (const turn of [0,180])
 fleet.push([...entry,wind,turn]);
for (const speed of [260,300,360]) for (const wind of [-10,10]) for (const turn of [0,180])
 fleet.push(['SR-71',FlightModel,SR71_AP,speed,12000,wind,turn]);
for (const entry of [...fleet].slice(0,7)) fleet.push([...entry,8,0,1,false,true]);
const failures=[];
for(const [name,Model,cfg,kias,altFt,windZ=8,turn=0,fuelFraction=1,gust=false,navDrop=false] of fleet){
 const origin={lat:39,lon:-121},geo=new Geo(origin.lat,origin.lon),nav=new Navigation(),f=new Model();
 const a=destination(origin.lat,origin.lon,90,20000),b=destination(a.lat,a.lon,turn,20000),c=destination(b.lat,b.lon,90,20000);
 for(const [label,p] of [['EAST',a],['NORTH',b],['FINAL',c]])nav.add({...p,name:label});nav.activate(0,origin);
 const alt=altFt/FT,wind=new THREE.Vector3(0,0,windZ);
 f.fuel *= fuelFraction; if(f.setMode)f.setMode('realistic');f.reset(new THREE.Vector3(0,alt,0),90,trueAirspeedFromCas(kias/KT,isa(alt)),false,0,{gearDown:false,flapNotch:0});
 f.unlimitedFuel=true;if(f.setFlaps)f.setFlaps(0);if('flaps'in f)f.flaps=0;if('slats'in f)f.slats=0;
 if('gearPos'in f){f.gearDown=false;f.gearPos=0;}if(f.trimLevel&&name!=='F/A-18C')f.trimLevel(0);
 f.vel.add(wind);f.step(dt,flat,wind);
 const power=f.throttle,ap=new Autopilot(cfg);Object.assign(ap.target,{alt,hdg:90,spd:kias/KT});
 Object.assign(ap.modes,{alt:true,hdg:false,nav:true,spd:!cfg.manualThrottle});ap.engage({ctrl:f.ctrl,throttle:f.throttle});
 const visited=new Set();let maxAlt=0,minSpeed=Infinity,maxBank=0,result=null,lossSeen=false,reacquired=false;
 for(let i=0;i<1800/dt;i++){
  if(gust)wind.set(0,1.5*Math.sin(i*dt/11),windZ+2*Math.sin(i*dt/17));
  const att=attitude(f.quat),ias=name==='SR-71'?f.out.ias:airData(f.out).cas;
  result=nav.update(geo.toLatLon(f.pos.x,f.pos.z),f.pos.y,Math.hypot(f.vel.x,f.vel.z),cfg.bank(f.out.M||0,true));visited.add(nav.active);
  const lost=navDrop && i*dt>=95 && i*dt<115;
  const ctl=ap.update(dt,{fdm:f,out:f.out,att,alt:f.pos.y,vs:f.vel.y,ias,nav:lost?{...result,lnavHdg:NaN}:result,rudder:0});
  if(lost && ap.status.lat==='HDG' && ap.status.navLost)lossSeen=true;
  if(navDrop && i*dt>=115 && ap.status.lat==='LNAV' && !ap.status.navLost)reacquired=true;
  if(!ap.on||f.crashed)break;
  Object.assign(f.ctrl,{de:ctl.de,da:ctl.da,dr:ctl.dr});if(ap.modes.spd||ap.modes.mach||ctl.thrOverride)f.throttle=ctl.th;
  if((cfg.manualThrottle||name==='SF50')&&!f.onGround)apTrimServo(ap,f,dt,.6);f.step(dt,flat,wind);
  maxAlt=Math.max(maxAlt,Math.abs(f.pos.y-alt)*FT);minSpeed=Math.min(minSpeed,ias*KT);maxBank=Math.max(maxBank,Math.abs(att.bank)*180/Math.PI);
  if(result.routeComplete)break;
 }
 const data={name,kias,windZ,turn,fuelFraction,gust,navDrop,lossSeen,reacquired,visited:[...visited],complete:result?.routeComplete,xtk:result?.xtkNm,maxAlt,minSpeed,maxBank,finalAlt:f.pos.y*FT,crashed:f.crashed,on:ap.on,manualPowerUnchanged:!cfg.manualThrottle||f.throttle===power};
 console.log('FLEET_TURN_ROUTE',JSON.stringify(data));
 if(!result?.routeComplete||visited.size!==3||f.crashed||!ap.on||maxAlt>500||Math.abs(result.xtkNm)>0.15||!data.manualPowerUnchanged||(navDrop&&(!lossSeen||!reacquired)))failures.push(data);
}
assert.deepEqual(failures,[],'all aircraft must sequence the route, finish near the final leg, stay within 500 ft and preserve manual power');
console.log('PASS seven-aircraft routes, turns, wind, light fuel and NAV signal-loss recovery');
