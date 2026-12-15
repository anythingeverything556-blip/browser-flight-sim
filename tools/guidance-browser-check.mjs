import puppeteer from 'puppeteer-core';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'node:http';
import { deflateSync } from 'node:zlib';
import { waitForEvidence, listenLoopback, writeCheckpointAround, chromeExecutable } from './qa-browser-support.mjs';
import { SECURITY_HEADERS } from '../functions/_lib/embed-policy.js';

const outDir=process.env.SMOKE_OUTPUT_DIR || '/tmp/earthwing-guidance-check';
await fs.mkdir(outDir,{recursive:true});
const injected=process.argv.includes('--inject-failure');
const aircraft=process.env.SMOKE_AIRCRAFT || 'c172';
if(!['c172','sf50','sr71','il76','da40','f27'].includes(aircraft))throw new Error('Unknown SMOKE_AIRCRAFT');
const modelRequests=new Set();
const root=path.resolve(process.env.SMOKE_DIST_DIR||'dist');const missingLocal=[];
const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.webmanifest':'application/manifest+json','.png':'image/png','.webp':'image/webp','.jpg':'image/jpeg','.svg':'image/svg+xml','.woff2':'font/woff2','.wasm':'application/wasm','.glb':'model/gltf-binary','.gltf':'model/gltf+json','.m4a':'audio/mp4','.webm':'audio/webm','.ogg':'audio/ogg','.bin':'application/octet-stream','.dds':'application/octet-stream','.xml':'application/xml','.txt':'text/plain'};
// Local static Pages-convention fixture (copied from browser-smoke.mjs), not a claim of a live Cloudflare deployment.
const server=createServer(async(req,res)=>{
  try {
    const url=new URL(req.url,'http://fixture');const requested=decodeURIComponent(url.pathname);
    if(requested.startsWith(aircraft==='f27'?'/models/f27/':'/models/da40/'))modelRequests.add(requested);
    if(url.pathname==='/api/traffic'||url.pathname==='/api/metar'){res.writeHead(200,{...SECURITY_HEADERS,'Content-Type':'application/json'});res.end(url.pathname==='/api/traffic'?JSON.stringify({ac:[]}):'[]');return;}
    let file=path.resolve(root,'.'+requested);if(!file.startsWith(root+path.sep)&&file!==root){res.writeHead(403);res.end();return;}
    try{if((await fs.stat(file)).isDirectory())file=path.join(file,'index.html');}catch{}
    let status=200,body;try{body=await fs.readFile(file);}catch{status=404;missingLocal.push(requested);file=path.join(root,'404.html');body=await fs.readFile(file);}
    res.writeHead(status,{...SECURITY_HEADERS,'Content-Type':mime[path.extname(file)]||'application/octet-stream'});res.end(body);
  }catch{res.writeHead(500);res.end();}
});
const origin=await listenLoopback(server);
function png(){
 const crc=b=>{let n=0xffffffff;for(const v of b){n^=v;for(let k=0;k<8;k++)n=(n>>>1)^((n&1)?0xedb88320:0);}return (n^0xffffffff)>>>0;};
 const chunk=(name,data)=>{const n=Buffer.from(name),len=Buffer.alloc(4),sum=Buffer.alloc(4);len.writeUInt32BE(data.length);sum.writeUInt32BE(crc(Buffer.concat([n,data])));return Buffer.concat([len,n,data,sum]);};
 const head=Buffer.alloc(13);head.writeUInt32BE(256);head.writeUInt32BE(256,4);head[8]=8;head[9]=2;
 const raw=Buffer.alloc(256*(1+256*3));for(let y=0;y<256;y++)for(let x=0;x<256;x++)raw[y*769+1+x*3]=128; // zero-metre Terrarium, synthetic red imagery
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',head),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]).toString('base64');
}
const screenshotEvidence=[];
async function captureEvidence(options) {
  const entry={path:options.path,status:'pending'};screenshotEvidence.push(entry);
  return writeCheckpointAround(path.join(outDir,'smoke-checkpoint.json'),
    ()=>({aircraft,report,panels:panelResults,gameplay:gameplayChecks,f27:f27Checks,da40Motion,errors,missingLocal,modelRequests:[...modelRequests],screenshotEvidence}),
    async()=>{
      if(process.env.SMOKE_SKIP_SCREENSHOTS==='1'){entry.status='skipped';return;}
      try {const image=await page.screenshot({...options,timeout:30000});entry.status='captured';return image;}
      catch(error){entry.status='failed';entry.error=error.message;throw error;}
    });
}
let browser, page;let panelResults=[],gameplayChecks=[],da40Motion;const errors=[],requests=[],expectedCancellations=[];let report, f27ExteriorRequests, f27Checks={};
try {
 browser=await puppeteer.launch({executablePath:chromeExecutable(),headless:true,dumpio:process.env.SMOKE_GPU_LOG==='1',protocolTimeout:180000,args:['--no-sandbox','--disable-gpu-watchdog','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage']});
 page=await browser.newPage();await page.setViewport({width:1280,height:800});
 page.on('pageerror',e=>errors.push({kind:'page',detail:e.message}));
 page.on('console',m=>{if(m.type()==='error')errors.push({kind:'console',detail:m.text(),url:m.location().url});});
 await page.evaluateOnNewDocument(()=>{window.__smokeShaderErrors=[];window.__smokeContextEvents=[];document.addEventListener('webglcontextlost',()=>window.__smokeContextEvents.push('lost'),true);document.addEventListener('webglcontextrestored',()=>window.__smokeContextEvents.push('restored'),true);});
 page.on('requestfailed',r=>{const entry={kind:'request',detail:r.url(),reason:r.failure()?.errorText};if(new URL(r.url()).origin===origin&&new URL(r.url()).pathname==='/api/traffic'&&entry.reason==='net::ERR_ABORTED')expectedCancellations.push(entry);else errors.push(entry);});
 await page.setRequestInterception(true);
 page.on('request',async r=>{try{if(new URL(r.url()).origin===origin||/^(data:|blob:)/.test(r.url()))await r.continue();else{requests.push(r.resourceType());await r.respond({status:200,headers:{'Access-Control-Allow-Origin':'*'},contentType:'image/png',body:Buffer.from(png(),'base64')});}}catch(e){errors.push({kind:'harness',detail:e.message});if(page){report??=await page.evaluate(()=>({load:document.querySelector('#loadmsg')?.textContent,events:window.__earthwingDebug?.events(),shaderErrors:window.__smokeShaderErrors,contextEvents:window.__smokeContextEvents,frameError:window.__frameErr||null,partial:window.__sim?{started:__sim.state.started,pending:!!__sim.state.pending,view:__sim.rig.view,viewStatus:__sim.visual.viewStatus,modelTriangles:__sim.visual.stats?.tris,frame:__sim.renderer.info.render.frame,drawCalls:__sim.renderer.info.render.calls}:null})).catch(()=>null);await captureEvidence({path:path.join(outDir,'smoke-failed.png')}).catch(()=>{});}}});
 await page.evaluateOnNewDocument(({origin,png,aircraft})=>{
   localStorage.setItem('sr71sim.settings',JSON.stringify({gfx:'low',gfxV3:true,rscale:['da40','f27'].includes(aircraft)?0.85:0.5,...(['da40','f27'].includes(aircraft)?{cmap:false}:{}),metarAuto:false,buildings:false,trees:false,clouds:0,traffic:false,...(aircraft==='f27'?{dynres:false}:{})}));
   const fixture=`const nativeFetch=self.fetch;self.fetch=(input,options)=>{const url=new URL(typeof input==='string'?input:input.url,${JSON.stringify(origin)});if(url.origin===${JSON.stringify(origin)})return nativeFetch(input,options);if(url.href.endsWith('/planet'))return Promise.resolve(new Response(JSON.stringify({tiles:['https://tiles.openfreemap.org/fixture/{z}/{x}/{y}.pbf']}),{headers:{'Content-Type':'application/json'}}));if(url.pathname.endsWith('.pbf'))return Promise.resolve(new Response(new Uint8Array()));return Promise.resolve(new Response(Uint8Array.from(atob(${JSON.stringify(png)}),c=>c.charCodeAt(0)),{headers:{'Content-Type':'image/png'}}));};`;
   const NativeWorker=window.Worker;window.Worker=class extends NativeWorker{constructor(url,options){if(!String(url).includes('terrain-worker')){super(url,options);return;}const resolved=new URL(url,location.href).href;const blob=URL.createObjectURL(new Blob([fixture+`await import(${JSON.stringify(resolved)});`],{type:'text/javascript'}));super(blob,{...options,type:'module'});}};
 },{origin,png:png(),aircraft});
 await page.goto(origin+'/?aircraft='+aircraft,{waitUntil:'domcontentloaded'});await page.waitForFunction(()=>window.__sim,{timeout:120000});
 await page.evaluate(()=>{const previous=__sim.renderer.debug.onShaderError;__sim.renderer.debug.onShaderError=(gl,program,vertex,fragment)=>{window.__smokeShaderErrors.push({contextLost:gl.isContextLost(),program:gl.getProgramInfoLog(program),linked:gl.getProgramParameter(program,gl.LINK_STATUS),error:gl.getError(),shaders:[vertex,fragment].map(shader=>({type:gl.getShaderParameter(shader,gl.SHADER_TYPE),compiled:gl.getShaderParameter(shader,gl.COMPILE_STATUS),log:gl.getShaderInfoLog(shader),source:gl.getShaderSource(shader)}))});previous?.(gl,program,vertex,fragment);};});
 await page.waitForFunction(()=>window.__simReady,{timeout:180000});

 // ---- guidance, ATC, autopilot and mouse checks on the production build ----
 const out={}, fail=(m)=>errors.push({kind:'verification',detail:m});
 const settle=(s)=>new Promise(r=>setTimeout(r,s*1000));
 await page.click('#just-fly');await page.waitForFunction(()=>window.__sim?.state.started&&!window.__sim.state.pending,{timeout:150000});
 await page.evaluate(()=>{const a=__sim.atc,o=a.say.bind(a);window.__atcLog=[];a.say=(f,t,sp,y)=>{window.__atcLog.push(f+': '+t);return o(f,t,sp,y);};});
 // 1. mouse stick: 5 % right of centre is a fine input; the reticle shows
 await page.evaluate(()=>{__sim.controls.mouseStick=true;__sim.state.paused=false;});
 const view=await page.evaluate(()=>{const r=document.getElementById('view').getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2,w:r.width};});
 const hold=async(x,y)=>{for(let i=0;i<8;i++){await page.mouse.move(x+(i%2),y);await settle(0.12);}}; // a held hand still twitches: keep the pointer events coming
 await hold(view.x+view.w*0.5*0.05,view.y);
 out.mouse=await page.evaluate(({x,y})=>({roll:__sim.controls.axes.roll,reticle:!document.getElementById('mouse-reticle').hidden,at:document.elementFromPoint(x,y)?.id||document.elementFromPoint(x,y)?.className,mouse:{...__sim.controls.mouse},enabled:__sim.controls.enabled,locked:__sim.controls.locked,stick:__sim.controls.mouseStick}),{x:view.x+view.w*0.5*0.05,y:view.y});
 if(!(out.mouse.roll>0&&out.mouse.roll<0.05))fail('mouse: 5 % offset should give a small roll, got '+out.mouse.roll);
 if(!out.mouse.reticle)fail('mouse reticle hidden');
 await hold(view.x+view.w*0.5*0.84,view.y-view.w*0.05); // full stick at 80 % of the half-screen (the throttle lever sits at the very edge)
 out.mouse.edge=await page.evaluate(()=>__sim.controls.axes.roll);
 out.mouse.edgeAt=await page.evaluate(({x,y})=>{const e=document.elementFromPoint(x,y);const r=e?.getBoundingClientRect();return {id:e?.id,cls:String(e?.className||''),tag:e?.tagName,rect:r&&[r.left,r.top,r.width,r.height].map(Math.round)};},{x:view.x+view.w*0.5*0.84,y:view.y-view.w*0.05});if(!(out.mouse.edge>0.99))fail('mouse: edge should be full roll, got '+out.mouse.edge);
 await page.evaluate(()=>{__sim.controls.mouseStick=false;__sim.controls.centerMouse();});
 // 2. custom callsign, virtual copilot, airborne 18 NM out and 7 NM right of the arrival centreline at 5,000 ft above the field
 await page.evaluate(()=>{const cs=document.getElementById('atc-callsign');cs.value='BAW123';cs.dispatchEvent(new Event('change'));const f=document.getElementById('opt-atc-follow');if(!f.checked)f.click();});
 out.callsign=await page.evaluate(()=>document.getElementById('atc-callsign-say').textContent);
 if(!/Speedbird one two three/.test(out.callsign))fail('callsign not spoken as telephony: '+out.callsign);
 await page.evaluate(()=>{const s=__sim,m=s.state.lastSpawn.meta,end=m.rwy.ends[m.end],R=Math.PI/180;
   const mv=(p,b,nm)=>({lat:p.lat+nm/60*Math.cos(b*R),lon:p.lon+nm/60*Math.sin(b*R)/Math.cos(p.lat*R)});
   const p=mv(mv(end.start,(end.hdg+180)%360,18),(end.hdg+90)%360,7);
   s.spawn({lat:p.lat,lon:p.lon,alt:end.elev+1524,hdg:(end.hdg+200)%360,speed:55,ground:false,gamma:0},{rwy:m.rwy,end:m.end});});
 await page.waitForFunction(()=>__sim.state.started&&!__sim.state.pending,{timeout:150000});
 await settle(1);
 await page.evaluate(()=>{__sim.toggleAp();__sim.setAthr(true);});
 out.engaged=await page.evaluate(()=>({ap:__sim.ap.on,ap1:__sim.ap.ap1,athr:__sim.ap.athr,thr:__sim.fdm.throttle}));
 if(!out.engaged.ap||!out.engaged.athr)fail('AP / A/THR did not engage: '+JSON.stringify(out.engaged));
 await page.waitForFunction(()=>window.__atcLog.some(l=>/heading \d{3}/.test(l)),{timeout:90000}).catch(()=>fail('no ATC vector within 90 s'));
 await settle(6); // the copilot acts after the readback
 out.atc=await page.evaluate(()=>({log:window.__atcLog.slice(),clr:{...__sim.atc.clr},text:__sim.atc.clearanceText(),apHdg:__sim.ap.target.hdg,apAltFt:Math.round(__sim.ap.target.alt*3.28084),modes:{...__sim.ap.modes},thr:__sim.fdm.throttle,status:{...__sim.ap.status}}));
 if(!out.atc.log.some(l=>/Speedbird 123, radar contact/.test(l)))fail('no radar contact call with the custom callsign');
 if(out.atc.clr.hdg!=null&&Math.abs(((out.atc.apHdg-out.atc.clr.hdg+540)%360)-180)>1)fail('copilot did not set the ATC heading '+out.atc.clr.hdg+' (AP '+out.atc.apHdg+')');
 if(out.atc.clr.altFt!=null&&Math.abs(out.atc.apAltFt-out.atc.clr.altFt)>60)fail('copilot did not set the ATC altitude');
 if(!Number.isFinite(out.atc.thr))fail('throttle not finite under A/THR');
 // 3. dock, HUD and moving map in each style, on a short final with the ILS live
 await page.evaluate(()=>{const s=__sim,m=s.state.lastSpawn.meta;s.spawnAt(s.state.startApt,s.state.startApt.runways.indexOf(m.rwy),m.end,'final');});
 await page.waitForFunction(()=>__sim.state.started&&!__sim.state.pending,{timeout:150000});
 await page.evaluate(()=>{document.querySelector('#guide-dock [data-v="tr"]').click();__sim.cmap.toggle(true);__sim.hud.visible=true;__sim.setView('cockpit');__sim.openSheet(null);__sim.toggleAp();});
 await settle(3);
 for(const skin of ['boeing','airbus','garmin']){
   await page.evaluate(k=>document.querySelector(`#guide-skin [data-v="${k}"]`).click(),skin);await settle(2);
   const g=await page.evaluate(()=>{const s=__sim.guidanceSnapshot(performance.now());return {ils:s.ils,ap:s.ap,skin:s.skin};});
   out['snap_'+skin]=g; if(!g.ils?.valid)fail(skin+': ILS not live on final');
   const blank=await page.evaluate(()=>{const c=document.getElementById('gd-pfd'),d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;let n=0;for(let i=0;i<d.length;i+=16)if(d[i]+d[i+1]+d[i+2]>60)n++;return n;});
   if(blank<200)fail(skin+': docked display looks blank ('+blank+')');
   await page.screenshot({path:path.join(outDir,'main-'+skin+'.png')});
 }
 // 5. moving map in the US: real FAA fixes load and are drawn (approach to San Francisco)
 await page.evaluate(()=>{const s=__sim,a=s.db.get('KSFO');s.spawnAt(a,0,0,'approach');__sim.openSheet(null);});
 await page.waitForFunction(()=>__sim.state.started&&!__sim.state.pending,{timeout:150000});
 await page.evaluate(()=>{__sim.setView('chase');__sim.cmap.toggle(true);__sim.cmap.setRange(20);});
 await page.waitForFunction(()=>__sim.cmap.fixes?.ready&&__sim.cmap.navaids?.ready,{timeout:60000}).catch(()=>fail('US fixes / navaids did not load'));
 await settle(3);
 out.usMap=await page.evaluate(()=>({fixes:__sim.cmap.fixes.count,near:__sim.cmap._fix?.items.length||0,navaids:__sim.cmap._nav?.items.length||0}));
 if(!(out.usMap.near>0&&out.usMap.navaids>0))fail('no fixes or navaids drawn near KSFO: '+JSON.stringify(out.usMap));
 await page.screenshot({path:path.join(outDir,'map-us.png')});
 // 4. the linked window: receives the flight, then shows NO DATA once the simulator page is gone
 const popupTarget=browser.waitForTarget(t=>t.url().includes('guidance.html'),{timeout:30000});
 await page.evaluate(()=>__sim.openGuideWindow());
 const popup=await (await popupTarget).page();await popup.setViewport({width:1040,height:560});
 await popup.waitForFunction(()=>/Linked/.test(document.getElementById('gt-status').textContent),{timeout:30000}).catch(()=>fail('guidance window never linked'));
 await settle(2);await popup.screenshot({path:path.join(outDir,'window-linked.png')});
 out.window=await popup.evaluate(()=>document.getElementById('gt-status').textContent);
 await page.close();await settle(2.5);
 out.windowAfterClose=await popup.evaluate(()=>document.getElementById('gt-status').textContent);
 if(!/NO DATA/.test(out.windowAfterClose))fail('window did not show NO DATA after the simulator closed: '+out.windowAfterClose);
 await popup.screenshot({path:path.join(outDir,'window-nodata.png')});
 out.frameError=null;
 console.log(JSON.stringify({out,errors},null,1));
 process.exitCode=errors.filter(e=>e.kind!=='console'||!/favicon|net::ERR/.test(e.detail)).length?1:0;
} finally { await browser?.close(); server.close(); }
