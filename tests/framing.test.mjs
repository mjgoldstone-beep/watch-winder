import test from 'node:test';
import assert from 'node:assert/strict';
import { fromPoints, normAngle, plain, toneRange, limit } from '../js/framing.js';

// The positions a perfect answer would give for a watch at (cx, cy) turned by deg.
export const points = (cx, cy, r, deg) => {
  const a = (deg * Math.PI) / 180, dx = r * Math.sin(a), dy = -r * Math.cos(a);
  return { watch_visible: true, center: { x: cx, y: cy }, twelve: { x: cx + dx, y: cy + dy }, six: { x: cx - dx, y: cy - dy }, case_box: { left: cx - r, top: cy - r, right: cx + r, bottom: cy + r } };
};
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} is not ${b}`);

test('position, size and tilt are read correctly at every angle', () => {
  for (const deg of [0, 12, 90, 135, 179, -30, -90, -170]) {
    const f = fromPoints(points(300, 900, 200, deg), 1200, 1600);
    near(f.x, 0.25); near(f.y, 0.75); near(f.r, 200 / 1200); near(f.angle, deg);
  }
});

test('answers that disagree with themselves are rejected', () => {
  const ok = points(500, 500, 200, 10);
  assert.equal(fromPoints({ ...ok, watch_visible: false }, 1000, 1000), null);
  assert.equal(fromPoints({ ...ok, center: { x: 800, y: 500 } }, 1000, 1000), null);
  assert.equal(fromPoints({ ...ok, six: ok.twelve }, 1000, 1000), null);
  assert.equal(fromPoints({ ...ok, case_box: { left: 0, top: 0, right: 1000, bottom: 1000 } }, 1000, 1000), null);
  assert.equal(fromPoints({ ...ok, twelve: {} }, 1000, 1000), null);
});

test('angles wrap, limits hold, and light correction stays gentle', () => {
  assert.equal(normAngle(270), -90); assert.equal(normAngle(-190), 170);
  assert.equal(limit({ x: 3, y: -1, r: 0 }, 100, 200).x, 1);
  assert.equal(plain(1000, 500).y, 0.25);
  const flat = new Uint8ClampedArray(40 * 40 * 4).fill(120);
  const [low, high] = toneRange(flat, 40, 16);
  assert.ok(low <= 36 && high - low >= 175);
});
