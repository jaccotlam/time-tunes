import test from 'node:test';
import assert from 'node:assert/strict';
import { flickDecision, flickLimits, spinButtonInner } from '../../app/js/screens/swipe-spin.js';

const touch = flickLimits('touch', { width: 390 });
const mouse = flickLimits('mouse', { width: 1440, ball: 230 });
/** Samples every 16 ms through the points [ms, x]. */
function path(...points) {
  const out = [];
  for (let i = 1; i < points.length; i++) {
    const [t0, x0] = points[i - 1], [t1, x1] = points[i];
    for (let t = t0; t < t1; t += 16) out.push({ x: x0 + (x1 - x0) * ((t - t0) / (t1 - t0)), y: 0, t });
  }
  const [t, x] = points[points.length - 1];
  return [...out, { x, y: 0, t }];
}

test('snelle zwiep naar rechts en naar links telt, met richting en vaart', () => {
  const r = flickDecision(path([0, 100], [120, 220]), touch);
  assert.equal(r.start, true);
  assert.equal(r.dir, 1);
  assert.ok(Math.abs(r.speed - 1) < 0.05, String(r.speed));
  const l = flickDecision(path([0, 300], [120, 180]), touch);
  assert.deepEqual([l.start, l.dir], [true, -1]);
});

test('te zacht of te kort: niets', () => {
  assert.equal(flickDecision(path([0, 100], [600, 190]), touch).start, false, '0,15 px/ms');
  assert.equal(flickDecision(path([0, 100], [40, 135]), touch).start, false, '35 px');
  assert.equal(flickDecision([], touch).start, false);
  assert.equal(flickDecision([{ x: 1, y: 1, t: 0 }], touch).start, false);
});

test('ver genoeg slepen telt ook zonder vaart bij het loslaten', () => {
  assert.equal(flickDecision(path([0, 50], [600, 290], [900, 290]), touch).start, true, '240 px is meer dan 55% van 390');
  assert.equal(flickDecision(path([0, 50], [600, 250], [900, 250]), touch).start, false, '200 px niet');
});

test('stilhouden voor het loslaten haalt de vaart eruit', () => {
  assert.equal(flickDecision(path([0, 100], [100, 220], [400, 220]), touch).start, false);
});

test('terugvegen annuleert', () => {
  assert.equal(flickDecision(path([0, 50], [300, 330], [500, 270]), touch).start, false, 'ver, maar terug');
  assert.equal(flickDecision(path([0, 100], [200, 220], [300, 150]), touch).start, false, 'snel terug');
});

test('de muis heeft hogere drempels', () => {
  const slow = path([0, 100], [200, 200]); // 0,5 px/ms
  assert.equal(flickDecision(slow, touch).start, true);
  assert.equal(flickDecision(slow, mouse).start, false);
  assert.equal(flickDecision(path([0, 100], [40, 150]), mouse).start, false, 'snel maar 50 px');
  assert.equal(flickDecision(path([0, 100], [100, 190]), mouse).start, true, '0,9 px/ms over 90 px');
});

test('de ver-genoeg-grens van de muis hangt aan de bal, niet aan het scherm', () => {
  assert.equal(mouse.farDist, 368);
  assert.equal(flickLimits('mouse', { width: 1440, ball: 400 }).farDist, 420);
  assert.equal(Math.round(flickLimits('pen', { width: 400 }).farDist), 220);
  assert.equal(flickDecision(path([0, 100], [2000, 500], [2300, 500]), mouse).start, true);
  assert.equal(flickDecision(path([0, 100], [2000, 440], [2300, 440]), mouse).start, false);
});

test('de knop houdt zijn tekst', () => {
  const html = spinButtonInner('Draai de discobal');
  assert.equal(html.replace(/<[^>]+>/g, '').trim(), 'Draai de discobal');
});
