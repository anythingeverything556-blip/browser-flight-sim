// Mouse stick response curve and its use by the real Controls class.
import assert from 'node:assert/strict';
const listeners = {};
globalThis.window = { addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); } };
globalThis.innerWidth = 1000; globalThis.innerHeight = 800;
const { Controls, mouseCurve } = await import('../src/controls.js');

// continuous at the deadzone: no jump from 0
assert.equal(mouseCurve(0), 0);
assert.equal(mouseCurve(0.015), 0);
assert.ok(mouseCurve(0.0151) < 1e-3, 'no step at the deadzone edge');
// odd-symmetric, monotonic, full at reach and beyond
assert.equal(mouseCurve(-0.4), -mouseCurve(0.4));
let prev = -Infinity;
for (let p = -1; p <= 1.0001; p += 0.01) { const v = mouseCurve(p); assert.ok(v >= prev - 1e-12, `monotonic at ${p}`); prev = v; }
assert.equal(mouseCurve(0.8), 1);
assert.equal(mouseCurve(1), 1);
// micro-movements: near the centre the slope is well under the old linear x1.3
const slope = (mouseCurve(0.06) - mouseCurve(0.04)) / 0.02;
assert.ok(slope < 0.5 * 1.3, `centre slope ${slope.toFixed(3)}`);
// faster outside: slope at 0.8 exceeds the centre slope by 2x
const outer = (mouseCurve(0.72) - mouseCurve(0.68)) / 0.04;
assert.ok(outer > 2 * slope, `outer slope ${outer.toFixed(3)}`);
// the tuning reaches full stick sooner
assert.equal(mouseCurve(0.6, { reach: 0.6 }), 1);

// the real Controls: a small cursor offset gives a small, smoothed stick, then holds
const c = new Controls(); c.enabled = true; c.mouseStick = true;
const move = (x, y) => (listeners.mousemove || []).forEach((fn) => fn({ target: { id: 'view' }, clientX: (x + 1) * 500, clientY: (y + 1) * 400 }));
move(0.05, 0); c.update(1 / 60);
const first = c.axes.roll;
for (let i = 0; i < 60; i++) c.update(1 / 60);
assert.ok(first > 0 && first < c.axes.roll, 'smoothed towards the target');
assert.ok(Math.abs(c.axes.roll - mouseCurve(0.05)) < 1e-3, `settles on the curve (${c.axes.roll})`);
assert.ok(c.axes.roll < 0.03, 'a 5 % cursor offset is a fine input');
c.centerMouse(); c.update(1 / 60);
assert.equal(c.axes.roll, 0);
console.log('PASS mouse-curve-test');
