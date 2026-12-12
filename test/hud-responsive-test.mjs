import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const hudCss = fs.readFileSync(new URL('../src/flight-hud.css', import.meta.url), 'utf8');
const shellCss = fs.readFileSync(new URL('../src/flight-shell.css', import.meta.url), 'utf8');
const styleCss = fs.readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
const headers = fs.readFileSync(new URL('../public/_headers', import.meta.url), 'utf8');

// viewport-fit=cover makes env(safe-area-inset-*) non-zero on notched phones.
assert.match(html, /name="viewport"[^>]*content="[^"]*viewport-fit=cover/);
for (const inset of ['top', 'right', 'bottom', 'left']) {
  assert.match(hudCss, new RegExp(`env\\(safe-area-inset-${inset}`));
}

// Production CSP: no inline handlers, inline styles or inline scripts in index.html.
assert.match(headers, /Content-Security-Policy:.*script-src 'self'/);
assert.doesNotMatch(headers, /script-src[^;]*'unsafe-inline'/);
assert.doesNotMatch(html, /\son(click|load|error|input|change|submit|keydown|keyup|pointerdown|pointerup|touchstart|touchend|mousedown|mouseup|focus|blur)\s*=/i, 'no inline event handlers');
assert.doesNotMatch(html, /\sstyle\s*=\s*["']/i, 'no inline style attributes');
assert.doesNotMatch(html, /<script\b(?![^>]*\bsrc=)[^>]*>/i, 'no inline <script> blocks');

// Readability over bright sunlit cumulus: HUD text carries a dark text-shadow pill.
assert.match(hudCss, /text-shadow:[^;]*rgba\(4,\s*10,\s*16/);
const idleRail = styleCss.match(/body\.idle:not\(\.sheet-open\):not\(\.intro\) #rail\s*\{[^}]*opacity:\s*([\d.]+)/);
assert.ok(idleRail && Number(idleRail[1]) >= 0.65, 'idle controls stay visible over bright scenery');
assert.match(styleCss, /body\.idle #rail:focus-within\s*\{\s*opacity:\s*1/, 'keyboard focus restores full rail contrast');

// Coarse pointers get >= 44px touch targets in both stylesheets.
const coarse = hudCss.match(/@media \(pointer: coarse\) \{[\s\S]*?\n\}/);
assert.ok(coarse, 'flight-hud.css has a pointer:coarse touch-target block');
assert.match(coarse[0], /min-height:\s*44px/);
const shellCoarse = shellCss.match(/@media \(max-width: 760px\) and \(pointer: coarse\) \{[\s\S]*?\n\}/);
assert.ok(shellCoarse, 'flight-shell.css has a mobile coarse-pointer block');
assert.match(shellCoarse[0], /min-height:\s*44px/);

// Narrow-portrait and landscape breakpoints keep HUD clusters non-overlapping.
assert.match(hudCss, /@media \(max-width: 760px\)/);
assert.match(hudCss, /@media \(max-height: 500px\)/);
assert.match(hudCss, /@media \(max-width: 360px\)/);
console.log('PASS HUD responsive/CSP: cover-fit viewport, safe-area insets, coarse-pointer touch targets, contrast pills, zero inline CSP violations');
