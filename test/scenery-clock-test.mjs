import assert from 'node:assert/strict';
import { celestialState } from '../src/celestial-math.js';
import { advanceSceneryClock, clockRate, formatSceneryTime, lightPhase, solarShortcut, wrapHour } from '../src/scenery-clock.js';
const clock={hour:23.5,day:365};
advanceSceneryClock(clock,3,600);assert.deepEqual(clock,{hour:0,day:366});
advanceSceneryClock(clock,144,1200);assert.deepEqual(clock,{hour:0,day:368});
advanceSceneryClock(clock,3600,1,false);advanceSceneryClock(clock,NaN,1200);assert.deepEqual(clock,{hour:0,day:368});
const live={hour:12,day:12};for(let i=0;i<60;i++)advanceSceneryClock(live,1/60,1);assert(Math.abs(live.hour-12-1/3600)<1e-11);
assert.equal(formatSceneryTime(24),'00:00');assert.equal(formatSceneryTime(23.9999),'23:59');assert.equal(formatSceneryTime(15.25),'15:15');assert.equal(wrapHour(-1),23);assert.equal(clockRate('60'),60);assert.equal(clockRate(17),1);
assert(solarShortcut('sunset',52,172)>solarShortcut('sunset',52,355));
assert(solarShortcut('dawn',52,172)<solarShortcut('dawn',52,355));
assert.equal(solarShortcut('sunset',80,172),null);assert.equal(solarShortcut('dawn',80,355),null);
assert.equal(lightPhase(0,48,80),'Night');assert.equal(lightPhase(12,48,80),'Daylight');assert.equal(lightPhase(solarShortcut('dawn',48,80),48,80),'Dawn');
const grazing = solarShortcut('sunset', 70, 17);
assert(grazing >= 12 && grazing <= 13, 'a real Arctic sunset must not report polar night');
for (const lat of [-78, -66, -25, 0, 37, 66, 70, 82]) for (const day of [17, 58, 80, 172, 266, 348]) for (const [name, el] of [['dawn', -4], ['sunset', -.83]]) {
  const hour = solarShortcut(name, lat, day);
  if (hour !== null) assert(Math.abs(celestialState(lat, day, hour).elevation * 180 / Math.PI - el) < 1e-6);
}
console.log('PASS scenery clock: real/accelerated rates, pause, midnight/date continuity, local solar shortcuts, polar fallback and formatting');
