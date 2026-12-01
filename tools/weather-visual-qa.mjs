import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { chromeExecutable, listenLoopback, puppeteer } from './qa-browser-support.mjs';
const output=path.resolve(process.env.WEATHER_OUT ?? '.scratch/weather-qa');
const dir=path.resolve(process.env.WEATHER_DIST ?? 'dist');
const baseline=process.env.WEATHER_BASELINE==='1';
const headless=process.env.WEATHER_HEADLESS==='1';
const gfx=process.env.WEATHER_GFX==='low'?'low':'normal';
const display=process.env.DISPLAY || ':97';
const modes=(process.env.WEATHER_MODES||'afternoon,sunset,night,scattered,storm,fog,overcast-above').split(',');
await fs.mkdir(output,{recursive:true});
const types={'.js':'application/javascript','.html':'text/html','.json':'application/json','.css':'text/css','.wasm':'application/wasm','.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp','.svg':'image/svg+xml','.woff2':'font/woff2','.glb':'model/gltf-binary'};
const server=createServer(async(req,res)=>{
  const url=new URL(req.url,'http://127.0.0.1');const filename=path.resolve(dir,'.'+(url.pathname==='/'?'/index.html':decodeURIComponent(url.pathname)));
  if (!filename.startsWith(dir+path.sep))return res.writeHead(403).end();
  if (url.pathname.startsWith('/api/'))return res.writeHead(200,{'Content-Type':'application/json'}).end('[]');
  try{const b=await fs.readFile(filename);res.writeHead(200,{'Content-Type':types[path.extname(filename)]??'application/octet-stream','Cache-Control':'no-store'}).end(b);}
  catch{res.writeHead(404).end('Not found');}
});
const origin=await listenLoopback(server);
const report={status:'running',baseline,gfx,local:true,realTerrainProviders:true,views:[],errors:[],shaders:[]};
const save=()=>fs.writeFile(path.join(output,'qa.json'),JSON.stringify(report,null,2)+'\n');
await save();let browser;
try {
 browser=await puppeteer.launch({executablePath:chromeExecutable(),headless,defaultViewport:null,protocolTimeout:65000,env:{PATH:process.env.PATH,HOME:process.env.HOME,DISPLAY:display},args:['--no-sandbox','--disable-dev-shm-usage','--disable-gpu-watchdog','--use-angle=swiftshader','--enable-unsafe-swiftshader','--window-size=1400,760','--no-first-run']});
 const [initial]=await browser.pages();const page=initial??await browser.newPage();await page.setViewport({width:1310,height:548,deviceScaleFactor:1});
 page.on('pageerror',e=>report.errors.push(e.message));page.on('console',m=>{if(/WebGLProgram|VALIDATE_STATUS|Shader Error|is not defined|compilation failed/i.test(m.text()))report.errors.push(m.text().slice(0,3600));});
 await page.evaluateOnNewDocument(gfx=>{localStorage.setItem('sr71sim.settings',JSON.stringify({gfx,gfxV3:true,rscale:.76,dynres:false,metarAuto:false,buildings:false,trees:false,clouds:0,cmap:false,traffic:false,voiceWarn:false}));},gfx);
 await page.goto(origin+'/?aircraft=c172',{waitUntil:'domcontentloaded'});
 await page.waitForFunction(()=>window.__simReady&&window.__sim,{timeout:85000});
 await page.evaluate(()=>{
   __sim.state.fastSpawn=true;window.weatherShaderErrors=[];const original=__sim.renderer.debug.onShaderError;
   __sim.renderer.debug.onShaderError=(gl,program,vertex,fragment)=>{weatherShaderErrors.push([gl.getProgramInfoLog(program),gl.getShaderInfoLog(vertex),gl.getShaderInfoLog(fragment)]);original?.(gl,program,vertex,fragment);};
 });
 await page.click('#just-fly');await page.waitForFunction(()=>__sim.state.started&&!__sim.state.pending,{timeout:75000});
 await page.evaluate(()=>{const s=__sim;s.state.paused=true;s.spawn({lat:37.78,lon:-122.48,alt:1100,hdg:250,speed:43,ground:false,gamma:0});});
 await page.waitForFunction(()=>!__sim.state.pending,{timeout:45000});
 await page.evaluate(()=>{const s=__sim;s.state.paused=true;s.setView('orbit',true);Object.assign(s.rig.orbit,{az:1.05,dist:29,el:-.04});});
 await page.waitForFunction(()=>__sim.renderer.info.render.frame>17,{timeout:60000});
 await page.bringToFront();
 // Native X11 shot of the actual running WebGL viewport. During QA we close the
 // weather sheet after operating its real controls, to compare unobstructed skies.
 async function capture(name){
  if (headless) return;
  // A browser surface snapshot forces the compositor to present the exact state before the X11 proof.
  await page.screenshot({path:path.join(output,name+'-viewport.png'),timeout:25000});
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const native=path.join(output,name+'-screen.png');execFileSync('import',['-display',display,'-window','root',native],{timeout:12000});
 }
 for (const mode of modes){
  await page.evaluate(({mode,baseline})=>{
   const s=__sim;const kind=mode==='scattered'?'scattered':mode==='storm'?'storm':mode==='fog'?'fog':mode==='overcast-above'?'overcast':'clear';
   s.openSheet('env',true);document.querySelector('#wx-presets [data-v="'+kind+'"]').click();
   const tod=document.querySelector('#tod');tod.value= mode==='night'?0:mode==='sunset'?19.35:mode==='dawn'?4.55:15;tod.dispatchEvent(new Event('input',{bubbles:true}));
   s.env.day=mode==='night'?181:172;
   // Settle the same preset values in both builds; not a renderer mock. The
   // transition itself is exercised separately through normal real UI ticks.
   const base=mode==='overcast-above'?850:mode==='storm'?1500:mode==='scattered'?1700:1900;
   s.settings.cloudBase=base;s.cloudEff.base=base;s.cloudEff.cover=s.settings.clouds;
   if (baseline) s.weather.set({rain:s.weather.rainTarget,gloom:s.weather.gloomTarget,fog:s.weather.fogTarget,bolts:s.weather.bolts},true);
   const altitude=mode==='overcast-above'?3750:mode==='fog'?145:mode==='storm'?710:mode==='scattered'?2650:1100;
   s.fdm.pos.y=altitude;s.state.paused=true;
   Object.assign(s.rig.orbit,{az:1.08,dist:28,el:mode==='overcast-above'?.15:mode==='scattered'?.12:-.035});
   s.openSheet(null,true);
  },{mode,baseline});
  await page.waitForFunction(()=>!__sim.state.pending&&!window.__frameErr,{timeout:35000});
  if (mode==='sunset'||mode==='night'||mode==='dawn'){
   await page.evaluate(mode=>{const s=__sim, v=mode==='night'?s.env.moonDir:s.env.sunDir;
     if(mode==='night'&&v.y>0){s.rig.orbit.az=Math.atan2(-v.x,-v.z)+.08;s.rig.orbit.el=-Math.asin(v.y)+.19;}
     else {s.rig.orbit.az=Math.atan2(-v.x,-v.z)+.14;s.rig.orbit.el=-.07;}
   },mode);
  }
  const first=await page.evaluate(()=>__sim.renderer.info.render.frame);
  await page.waitForFunction(f=>__sim.renderer.info.render.frame>f+(Number(__sim.settings.clouds)>0?26:12),{timeout:58000},first);
  if(!baseline&&mode==='storm')await page.waitForFunction(()=>__sim.rainField.uniforms.uInten.value>.65,{timeout:18000});
  if(!baseline&&mode==='fog')await page.waitForFunction(()=>__sim.rainField.uniforms.uInten.value<.025&&__sim.weather.fogV>.75,{timeout:18000});
  const state=await page.evaluate(()=>{const s=__sim;return {hour:s.env.hour,day:s.env.day,solarElevation:s.env.elev,moon:s.env.moonDir.toArray(),moonPhase:s.env.moonPhase??s.env.moonIlluminated??null,moonScreen:s.env.moonDir.clone().multiplyScalar(1e5).project(s.camera).toArray().slice(0,2),daylight:s.env.daylight,night:s.env.night,overcast:s.env.overcast,cover:s.cloudEff.cover,base:s.cloudEff.base,precip:s.weather.eff,rainRendered:s.rainField?.uniforms.uInten.value??null,reported:s.settings.weather,phase:document.querySelector('#tod-phase')?.textContent,visibleTiles:s.terrain.drawn.length,clouds:!!s.post.clouds,frame:s.renderer.info.render.frame,shaderErrors:weatherShaderErrors,frameError:window.__frameErr||null};});
  report.views.push({name:mode,...state});await save();console.log(mode,JSON.stringify(state));
  assert.equal(state.frameError,null);assert.equal(state.shaderErrors.length,0);assert(state.visibleTiles>0);
  if(mode==='night'){assert(state.night>.85,'test location must be dark at midnight');if(!baseline)assert(state.moonPhase>.8&&state.moon[1]>.28&&state.moonScreen.every(v=>Math.abs(v)<.75),'nearly full moon above the test horizon');}
  if(mode==='storm')assert(state.precip>.3&&state.cover>.85&&(baseline||state.rainRendered>.4),'storm must render actual rain geometry and cloud');
  if(mode==='scattered')assert(state.clouds===(gfx==='normal')&&state.cover>.4&&state.cover<.8,'scattered must honor the selected cloud renderer tier');
  await capture(mode);
 }
 if(!baseline){
  const clock=await page.evaluate(async()=>{
   const s=__sim;s.setView('orbit',true);s.openSheet('env',true);
   const weather=document.querySelector('#wx-presets [data-v="clear"]');weather.click();
   const dawn=document.querySelector('[data-solar="dawn"]');dawn.click();const dawnHour=s.env.hour;
   const sunset=document.querySelector('[data-solar="sunset"]');sunset.click();const sunsetHour=s.env.hour;
   document.querySelector('[data-hour="15"]').click();
   const tod=document.querySelector('#tod');tod.value=23.9;tod.dispatchEvent(new Event('input',{bubbles:true}));
   const speed=document.querySelector('#tod-rate');speed.value='1200';speed.dispatchEvent(new Event('change',{bubbles:true}));
   const before={hour:s.env.hour,day:s.env.day,enabled:s.settings.runClock};
   const pausedHour=s.env.hour;
   await new Promise(resolve=>setTimeout(resolve,450));const pausedStill=s.env.hour===pausedHour;
   s.state.paused=false;
   const until=performance.now()+8000;while(performance.now()<until&&s.env.day===before.day)await new Promise(resolve=>requestAnimationFrame(resolve));
   s.state.paused=true;const after={hour:s.env.hour,day:s.env.day};
   document.querySelector('button[data-hour="15"]').click();
   const selected=document.querySelector('[data-hour="15"]').getAttribute('aria-pressed');
   return {before,after,pausedStill,selected,dawnHour,sunsetHour,afternoon:s.env.hour,phase:document.querySelector('#tod-phase').textContent};
  });
  report.clock=clock;await save();assert(clock.dawnHour<7&&clock.sunsetHour>18&&clock.before.enabled&&clock.pausedStill&&clock.after.day===clock.before.day+1&&clock.after.hour<1&&clock.afternoon===15&&clock.selected==='true','Clock controls/pause/rollover failed');
  await capture('time-weather-panel');
 }
 assert.deepEqual(report.errors,[]);report.status='pass';await save();
} catch(error){report.status='failed';report.errors.push(error.stack||String(error));await save();throw error;}
finally {if(browser)await browser.close().catch(()=>{});await new Promise(resolve=>server.close(resolve));}
