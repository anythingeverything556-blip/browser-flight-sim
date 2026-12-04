import assert from 'node:assert/strict';
import fs from 'node:fs';

const INVITE = 'https://discord.gg/weP7fUzyyn';
const html = fs.readFileSync('index.html', 'utf8');
const readme = fs.readFileSync('README.md', 'utf8');
const mainJs = fs.readFileSync('src/main.js', 'utf8');
const styleCss = fs.readFileSync('src/style.css', 'utf8');
const launchCss = fs.readFileSync('src/launch-deck.css', 'utf8');
const shellCss = fs.readFileSync('src/flight-shell.css', 'utf8');
const headers = fs.readFileSync('public/_headers', 'utf8');

assert.match(html, new RegExp(`<a id="rail-discord"[^>]*href="${INVITE}"[^>]*target="_blank"[^>]*rel="noopener noreferrer"`));
assert.match(html, new RegExp(`<a id="hero-discord"[^>]*href="${INVITE}"[^>]*target="_blank"[^>]*rel="noopener noreferrer"`));
assert.match(html, new RegExp(`<a id="flight-discord"[^>]*href="${INVITE}"[^>]*target="_blank"[^>]*rel="noopener noreferrer"`));
assert.ok(readme.includes(INVITE), 'README.md must link to the Discord invite');
assert.match(mainJs, /#rail button\[title\], #rail a\[title\]/);
assert.match(styleCss, /#rail a\.rail-link/);
assert.match(launchCss, /\.hero-discord/);
assert.match(shellCss, /#rail a\.rail-link/);

for (const [name, content] of [['index.html', html], ['src/main.js', mainJs], ['public/_headers', headers]]) {
  assert.doesNotMatch(content, /discord\.com\/api|widget\.json/i, `${name} must not fetch Discord widget API`);
}

console.log('Discord invite links verified across launch dash, in-game rail, help sheet, and README with no widget API requests');
