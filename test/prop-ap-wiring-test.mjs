import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { Autopilot, attitude, SR71_AP } from '../src/autopilot.js';
import { C172_AP, DA40_AP, F27_AP, supportsApMode } from '../src/propap.js';
import { configurePropApUi, describeAp } from '../src/propap-ui.js';
import { SF50_AP } from '../src/sf50ap.js';
import { IL76_AP } from '../src/il76ap.js';
import { F18C_AP } from '../src/f18cap.js';
const src=fs.readFileSync(new URL('../src/main.js',import.meta.url),'utf8');
const html=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
function fakeDocument(){
 const nodes=new Map();
 function node(id) {
  if(nodes.has(id))return nodes.get(id);
  const n={id,style:{},dataset:{},value:'',classList:{toggle(){}},querySelector(selector){return node(id+selector);},closest(){return node(id+'-dial');}};
  n.parentElement={style:{},querySelector(){return node(id+'-label');}};
  nodes.set(id,n);return n;
 }
 const modes=['hdg','nav','appr','flch','alt','vs','spd','mach'].map(m=>Object.assign(node('mode-'+m),{dataset:{m}}));
 node('ap-modes').querySelectorAll=()=>modes;
 return {getElementById:node,nodes,modes};
}
for(const cfg of [C172_AP,DA40_AP,F27_AP]){
 const doc=fakeDocument();configurePropApUi(doc,cfg);
 assert.equal(doc.getElementById('ap-aircraft-fit').textContent,cfg.label);
 for(const b of doc.modes)assert.equal(b.disabled,!supportsApMode(cfg,b.dataset.m));
 assert.equal(doc.getElementById('ap-mach').disabled,true);assert.notEqual(doc.getElementById('ap-spd').disabled,true); // SPD stays for the optional A/THR
 for(const k of ['ap-takeoff','ap-cruise','ap-goaround']){assert.equal(doc.getElementById(k).disabled,true);assert.equal(doc.getElementById(k).hidden,true);}
 assert.match(doc.getElementById('tp-ap-label').textContent,/manual throttle/);
 const ap=new Autopilot(cfg);
 const fdm={onGround:false,crashed:false,pos:{y:1800},ctrl:{de:0,da:0,dr:0},throttle:0.41,mass:cfg===F27_AP?17000:1100,flaps:0,w:{x:0,z:0},out:{M:0.2,V:80,T:280,alpha:0,beta:0,pitchPower:2,rollPower:2,dePerG:0.2}};
 let speed=80;
 const messages=[];
 const context=vm.createContext({ap,fdm,state:{lastGround:0},CG_H:1,apIas:()=>speed,takeoff:{stop(){}},syncApTargets(){},apEdited:new Set(),approachSpeedFloor(){},syncAp(){},toast:m=>messages.push(m)});
 vm.runInContext(src.slice(src.indexOf('function engageAp() {'),src.indexOf('let lastApProt')),context);
 vm.runInContext(src.slice(src.indexOf('function toggleAp() {'),src.indexOf("$('ap-master').addEventListener")),context);
 assert.equal(vm.runInContext('engageAp()',context),true);
 assert.equal(ap.on,true);assert.equal(fdm.throttle,0.41);assert.equal(ap.modes.spd,false);assert.equal(ap.modes.mach,false);
 vm.runInContext('toggleAp()',context);assert.equal(ap.on,false);
 fdm.onGround=true;assert.equal(vm.runInContext('engageAp()',context),false);fdm.onGround=false;
 fdm.crashed=true;assert.equal(vm.runInContext('engageAp()',context),false);fdm.crashed=false;
 fdm.pos.y=40;assert.equal(vm.runInContext('engageAp()',context),false);fdm.pos.y=1800;
 speed=20;assert.equal(vm.runInContext('engageAp()',context),false);
 speed=cfg.iasLimit+1;assert.equal(vm.runInContext('engageAp()',context),false);speed=80;
 // The actual production panel callback rejects unavailable modes and selects available ones.
 const apInputs={vs:{value:'0'}};const nav={wps:[],arrival:null};
 Object.assign(context,{apInputs,nav,supportsApMode,MODE_GROUPS:{hdg:['hdg','nav'],nav:['hdg','nav']},readAp(){},approachSpeedFloor(){}});
 const begin=src.indexOf("document.querySelectorAll('#ap-modes button').forEach");
 const callback=src.slice(begin,src.indexOf('function syncApTargets',begin));
 let handler;
 context.document={querySelectorAll:()=>[{addEventListener:(_,f)=>{handler=f;}}]};
 context.b={dataset:{m:'spd'}};context.document.querySelectorAll=()=>[context.b];context.b.addEventListener=(_,f)=>{handler=f;};
 vm.runInContext(callback,context);handler();assert.equal(ap.modes.spd,false);
 context.b.dataset.m='hdg';handler();assert.equal(ap.modes.hdg,false);
 context.b.dataset.m='nav';handler();assert.equal(ap.modes.nav,false);assert.equal(ap.modes.hdg,true);
 for(const [ias,alpha] of [[15,0.5],[cfg.iasLimit+10,0],[80,0]]){
  const c=ap.update(1/60,{fdm,out:{...fdm.out,alpha},att:{bank:0,pitch:0,heading:90},vs:0,alt:1800,ias,nav:{}});
  assert.equal(c.th,0.41);assert.equal(c.thrOverride,false);
 }
 ap.target.alt=1e6;ap.target.vs=1e5;ap.target.vsLimit=1e5;
 ap.update(1/60,{fdm,out:fdm.out,att:{bank:0,pitch:0,heading:90},vs:0,alt:1800,ias:80,nav:{}});
 assert.equal(ap.target.alt,cfg.ceiling);assert.equal(ap.target.vs,cfg.maxVs);assert.equal(ap.target.vsLimit,cfg.maxVs);
 console.log('PASS panel / engage / disconnect / power envelope',cfg.label);
}
{
 const doc=fakeDocument();configurePropApUi(doc,F18C_AP);
 assert.equal(doc.getElementById('ap-spd').disabled,false);
 assert.equal(doc.getElementById('ap-mach').disabled,true);
 assert.equal(doc.modes.find(b=>b.dataset.m==='spd').disabled,false);
 assert.match(doc.getElementById('sheet-ap.panel-summary').textContent,/cruise ATC/);
 console.log('PASS Hornet panel exposes only supported cruise ATC');
}
assert.match(src,/controls\.on\('autopilot', toggleAp\)/);
assert.match(src,/\$\('ap-master'\)\.addEventListener\('click', toggleAp\)/);
assert.match(src,/const AP0 = new Autopilot\(AP_CONFIG\)/);
assert.match(src,/hold = \$\('tp-ap'\)\.checked;/);
assert.match(src,/\$\('tp-ap'\)\.checked = flying && ap\.on;/);
assert.match(src,/else if \(state\.apAfterSpawn\) \{ state\.apAfterSpawn = false; engageAp\(\); syncAp\(\); \}/);
assert.match(src,/ap\.cfg\.manualThrottle && \(controls\.trimUp \|\| controls\.trimDown\)/);
assert.match(src,/else if \(ap\.cfg\.manualThrottle && !fdm\.onGround\) apTrimServo/);
assert.match(src,/state\.navOut\.agl < \(ap\.cfg\.minApAgl/);
assert.match(src,/settings\.metric \? 1 : FT/);
assert.match(html,/id="ap-vs"[^>]*aria-label="Vertical speed target"/);
assert.match(html,/id="ap-spd-u"/);
console.log('PASS keyboard / teleport / metric-altitude / manual-trim / minimums wiring');

// Plain-language state must reflect director output, not just selected modes.
{
 const ap={on:false,cfg:F27_AP,modes:{nav:true,appr:true},status:{lat:'HDG',vert:'ALT',loc:false}};
 assert.match(describeAp(ap).detail,/You are flying/);
 ap.on=true;ap.status.navLost=true;assert.match(describeAp(ap).detail,/signal lost/);
 ap.status.navLost=false;ap.status.lat='LNAV';assert.match(describeAp(ap).detail,/Following your route/);
 ap.status.lat='LOC';ap.status.vert='G/S';assert.match(describeAp(ap).detail,/runway glide path/);
 assert.match(describeAp(ap).power,/You control the throttle/);
 ap.status.prot='LOW SPEED';ap.status.warn='CHECK SPEED';assert.match(describeAp(ap).warning,/LOW SPEED.*CHECK SPEED/);
 ap.cfg=F18C_AP;ap.modes.spd=true;assert.match(describeAp(ap).power,/Moving the throttle turns it off/);
 assert.match(html,/id="b-instruments"[^>]*aria-keyshortcuts="I"/);
 assert.match(src,/controls\.on\('instruments', toggleFlightInfo\)/);
 assert.match(src,/settings\.strip && state\.started \? 'flex' : 'none'/);
 console.log('PASS simple AP guidance and accessible flight-info toggle wiring');
}

// Run the actual simulate() AP branch, including its update arguments and FDM
// assignments. Calling Autopilot.update with a hand-built rudder field alone
// misses a disconnected production input (B05).
const simulateStart = src.indexOf('function simulate(dt) {');
const apFrameStart = src.indexOf('  if (ap.on) {', simulateStart);
const apFrameEnd = src.indexOf('  // SR-71 elevon display:', apFrameStart);
assert.ok(simulateStart >= 0 && apFrameStart > simulateStart && apFrameEnd > apFrameStart);
const apFrame = src.slice(apFrameStart, apFrameEnd);
for (const cfg of [C172_AP, DA40_AP, F27_AP, SF50_AP, IL76_AP, SR71_AP]) {
 const ap = new Autopilot(cfg);
 const fdm = {onGround:false, pos:{y:1800}, vel:{y:0}, ctrl:{de:0.1,da:0.2,dr:0.3},
  throttle:0.41, mass:cfg === F27_AP ? 17000 : 1100, flaps:0, gearDown:false,
  w:{x:0.02,z:0.01}, out:{M:0.2,V:80,T:280,alpha:0,beta:0.08,pitchPower:2,rollPower:2,dePerG:0.2}};
 Object.assign(ap.target,{alt:1800,hdg:95});
 ap.engage(fdm);
 if (!cfg.manualThrottle) { ap.modes.spd=true; ap.target.spd=120; }
 const controls = {manual:false,trimUp:false,trimDown:false,axes:{yaw:0},throttle:fdm.throttle};
 let output;
 const update = ap.update.bind(ap);
 ap.update = (...args) => (output = update(...args));
 const context = vm.createContext({ap,fdm,controls,dt:1/60,att:{bank:0,pitch:0,heading:90},
  state:{navOut:{agl:1000},lastGround:0},CG_H:1,apIas:()=>80,
  IS_F18C:false,IS_SF50:cfg === SF50_AP,IS_HEAVY:cfg === IL76_AP,
  autoland:{armed:false,disarm(){}},lastApProt:'',apTrimServo(){},sf50ApFrame(){},syncAp(){},toast(){}});
 for (const yaw of [0.75,-0.75,0,2,-2,0.25,0]) {
  controls.axes.yaw = yaw;
  vm.runInContext(apFrame,context);
  const expected = cfg.manualThrottle ? Math.max(-1,Math.min(1,yaw)) : 1.5 * fdm.out.beta;
  assert.equal(fdm.ctrl.dr,expected,`${cfg.label || 'servo AP'}: pilot yaw ${yaw}`);
  assert.equal(ap.on,true,'rudder alone does not disconnect the two-axis autopilot');
  assert.equal(fdm.ctrl.de,output.de,'pitch servo remains authoritative');
  assert.equal(fdm.ctrl.da,output.da,'roll servo remains authoritative');
  if (cfg.manualThrottle) assert.equal(fdm.throttle,0.41,'pilot throttle is untouched');
  else { assert.equal(fdm.throttle,output.th,'speed-mode command reaches the throttle'); assert.equal(controls.throttle,output.th,'control lever follows autothrottle'); assert.notEqual(fdm.throttle,0.41,'autothrottle responds to a speed shortfall'); }
 }
 console.log('PASS production simulate AP yaw and throttle delegation',cfg.label || 'servo AP');
}

// Exercise the actual sheet's input, dial, master and V/S mode callbacks together.
// A pilot-entered rate must survive AP engagement and the subsequent mode selection.
{
 const inputs=Object.fromEntries(['hdg','alt','vs','spd','mach','vsl'].map(k=>[k,{value:k==='vs'?'0':'100',listeners:{},addEventListener(n,f){this.listeners[n]=f;}}]));
 const mode={dataset:{m:'vs'},addEventListener(_,f){this.click=f;}};
 const plus={dataset:{d:'100'},setAttribute(){},addEventListener(_,f){this.click=f;}};
 const dial={dataset:{k:'vs'},querySelectorAll:()=>[plus],querySelector:()=>inputs.vs};
 const ap={on:false,cfg:{},modes:{alt:true,hdg:true,vs:false,flch:false,spd:false,mach:false},target:{},engage(){this.on=true;}};
 const fdm={onGround:false,crashed:false,vel:{y:1},ctrl:{},throttle:0.7,out:{M:0.2}};
 const c=vm.createContext({ap,fdm,state:{},apInputs:inputs,apEdited:new Set(),apVsEdited:false,IS_B738:false,
  document:{querySelectorAll:s=>s==='.dial'?[dial]:[mode]},supportsApMode:()=>true,nav:{wps:[],arrival:null},
  takeoff:{stop(){}},syncApTargets(){},approachSpeedFloor(){},syncAp(){},toast(){},
  readAp(){ap.target.vs=Number(inputs.vs.value)/196.85;}});
 const listeners=src.slice(src.indexOf('Object.entries(apInputs).forEach'),src.indexOf('const MODE_GROUPS ='));
 const modes=src.slice(src.indexOf('const MODE_GROUPS ='),src.indexOf('function syncApTargets'));
 const engage=src.slice(src.indexOf('function engageAp() {'),src.indexOf('let lastApProt'));
 vm.runInContext(listeners+'\n'+modes+'\n'+engage,c);
 inputs.vs.value='1200'; inputs.vs.listeners.change();
 vm.runInContext('engageAp()',c); assert.equal(ap.on,true); assert.equal(c.apEdited.size,0);
 mode.click(); assert.equal(Number(inputs.vs.value),1200,'preselected V/S survives AP engagement and selecting the mode');
 assert.ok(Math.abs(ap.target.vs*196.85-1200)<1e-9);
 mode.click(); mode.click(); assert.equal(Number(inputs.vs.value),1200,'reselecting V/S must retain the displayed selected rate');
 mode.click(); plus.click(); mode.click(); assert.equal(Number(inputs.vs.value),1300,'dialled V/S survives selecting the mode');
 mode.click(); inputs.vs.value='-800'; inputs.vs.listeners.change(); mode.click(); assert.equal(Number(inputs.vs.value),-800,'negative selected V/S is retained');
 mode.click(); inputs.vs.value='0'; inputs.vs.listeners.change(); mode.click(); assert.equal(Number(inputs.vs.value),0,'an intentional zero V/S is retained');
 console.log('PASS production V/S input, dial and mode selection');
 for (const [isB738, mach, useMach] of [[true,.785,true],[true,.68,false],[false,.785,false],[false,1.1,true]]) {
  c.IS_B738=isB738; fdm.out.M=mach;
  ap.on=false; ap.modes.spd=ap.modes.mach=false;
  assert.equal(vm.runInContext('engageAp()',c),true);
  assert.equal(ap.modes.mach,useMach);
  assert.equal(ap.modes.spd,!useMach);
 }
 console.log('PASS production AP uses Mach mode at 737 cruise without changing other fleet thresholds');
}

// F27 may engage above a flap/gear limit while still inside VMO: the
// warning and protective pitch relief remain, and power stays with the pilot.
{
 const cfg=F27_AP, ap=new Autopilot(cfg), messages=[];
 const fdm={onGround:false,crashed:false,pos:{y:1000},ctrl:{de:0,da:0,dr:0},throttle:0.6,
  mass:17000,flaps:10,gearPos:1,w:{x:0,z:0},out:{M:0.2,V:160/1.943844,T:280,alpha:0,beta:0,pitchPower:2,rollPower:2,dePerG:0.2}};
 let speed=160/1.943844;
 const ctx=vm.createContext({ap,fdm,state:{lastGround:0},CG_H:1,apIas:()=>speed,takeoff:{stop(){}},syncApTargets(){},apEdited:new Set(),approachSpeedFloor(){},toast:m=>messages.push(m)});
 vm.runInContext(src.slice(src.indexOf('function engageAp() {'),src.indexOf('let lastApProt')),ctx);
 assert.equal(vm.runInContext('engageAp()',ctx),true);
 assert.match(messages.at(-1),/gear\/flaps overspeed/);
 const out=ap.update(1/60,{fdm,out:fdm.out,att:{bank:0,pitch:0,heading:90},vs:0,alt:1000,ias:speed,nav:{}});
 assert.match(ap.status.prot,/HIGH SPEED/);assert.equal(out.thrOverride,false);assert.equal(out.th,fdm.throttle);
 ap.disengage(); speed=20/1.943844; assert.equal(vm.runInContext('engageAp()',ctx),false);
 assert.match(messages.at(-1),/20 KIAS; accelerate above \d+ KIAS/);
 speed=250/1.943844; assert.equal(vm.runInContext('engageAp()',ctx),false);
 assert.match(messages.at(-1),/250 KIAS; slow below 227 KIAS/);
 console.log('PASS F27 configured overspeed engagement, low/high speed gates and manual power');
}

// Run Hornet SPD button and flight-frame callbacks, not a stand-in controller.
{
 const ap=new Autopilot(F18C_AP), messages=[];
 const fdm={onGround:false,flapCmd:0,throttle:.4,leverTrim:[0,0],engines:[{fuelOn:true,spoolUp:1},{fuelOn:true,spoolUp:1}]};
 const button={dataset:{m:'spd'},addEventListener(_,f){this.click=f;}};
 const context=vm.createContext({ap,fdm,document:{querySelectorAll:()=>[button]},supportsApMode,
  nav:{wps:[],arrival:null},readAp(){},approachSpeedFloor(){},syncAp(){},toast:m=>messages.push(m),
  syncApTargets(keys){assert.equal(keys[0],'spd');ap.target.spd=125;}});
 vm.runInContext(src.slice(src.indexOf('const MODE_GROUPS ='),src.indexOf('function syncApTargets')),context);
 button.click();assert.equal(ap.modes.spd,false,'ATC requires AP on');
 ap.on=true;fdm.flapCmd=1;button.click();assert.equal(ap.modes.spd,false,'ATC requires flaps AUTO');
 fdm.flapCmd=0;fdm.leverTrim[0]=.1;button.click();assert.equal(ap.modes.spd,false,'ATC requires matched levers');
 fdm.leverTrim[0]=0;button.click();assert.equal(ap.modes.spd,true);assert.equal(ap.target.spd,125);assert.equal(ap.thI,.4);
 button.click();assert.equal(ap.modes.spd,false,'SPD button turns ATC off');
 console.log('PASS Hornet SPD button interlocks and speed capture');
}
{
 const ap=new Autopilot(F18C_AP);ap.on=true;ap.modes.spd=true;
 const controls={manual:false,trimUp:false,trimDown:false,axes:{yaw:0},throttle:.5};
 const fdm={onGround:false,throttle:.4,ctrl:{},pos:{y:1000},vel:{y:0},out:{}};
 let duringUpdate;
 ap.update=()=>{duringUpdate=ap.modes.spd;return {de:0,da:0,dr:0,th:fdm.throttle,thrOverride:false};};
 const ctx=vm.createContext({ap,fdm,controls,dt:1/60,att:{},state:{navOut:{agl:1000},lastGround:0},CG_H:1,apIas:()=>100,
  IS_F18C:true,IS_SF50:false,IS_HEAVY:false,autoland:{armed:false,disarm(){}},lastApProt:'',apTrimServo(){},syncAp(){},toast(){}});
 vm.runInContext(apFrame,ctx);assert.equal(duringUpdate,false,'manual throttle input disconnects before control update');
 assert.equal(ap.on,true,'throttle input need not disconnect attitude AP');
 console.log('PASS Hornet manual throttle input disconnects cruise ATC');
}
