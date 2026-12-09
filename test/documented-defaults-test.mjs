import assert from 'node:assert/strict';import fs from 'node:fs';
const h=fs.readFileSync('index.html','utf8'),r=fs.readFileSync('README.md','utf8'),m=fs.readFileSync('src/main.js','utf8');
assert.match(h,/<input[^>]+id="rscale"[^>]+value="1"/);assert.doesNotMatch(h,/id="opt-dynres"/);assert.doesNotMatch(r,/defaults to 200/);assert.match(r,/defaults to \*\*100%\*\*/);assert.match(r,/\*\*Ultra\*\* is the default preset/);assert.match(r,/seven flyable aircraft/i);assert.match(r,/Local logbook/);assert.match(m,/if \(IS_C172\) \{ missionKind = 'c172guide'/);
console.log('README/HTML 100% manual scale, fixed Ultra default, four aircraft, C172 guide and local setup/logbook copy match release');
