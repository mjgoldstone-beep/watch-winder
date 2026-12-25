import test from 'node:test';
import assert from 'node:assert/strict';
import { refine, needsFixing, fromPoints, normAngle, plain, toneRange, limit } from '../js/framing.js';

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

test('no watch gives nothing; unreliable points still center from the box', () => {
  const ok = points(500, 500, 200, 10);
  assert.equal(fromPoints({ ...ok, watch_visible: false }, 1000, 1000), null);
  assert.equal(fromPoints({ ...ok, case_box: {} }, 1000, 1000), null);
  for (const bad of [{ center: { x: 800, y: 500 } }, { six: ok.twelve }, { twelve: {} }]) {
    const f = fromPoints({ ...ok, ...bad }, 1000, 1000);
    near(f.x, 0.5); near(f.r, 0.2); assert.equal(f.angle, 0);
  }
});

test('the second look corrects a wrong first look', () => {
  // Truth on a 1200 wide photo, and a first answer that is off in every way.
  const truth = { x: 0.52, y: 0.61, r: 0.2, angle: 100 };
  const first = { x: 0.47, y: 0.66, r: 0.24, angle: 78, tone: true, backdrop: true, v: 2 };
  // Where the true watch appears in the close-up drawn from the first answer.
  const unit = first.r / 0.4, a = (first.angle * Math.PI) / 180;
  const ex = truth.x - first.x, ey = truth.y - first.y;
  const px = 960 * (0.5 + (ex * Math.cos(a) + ey * Math.sin(a)) / unit), py = 960 * (0.5 + (-ex * Math.sin(a) + ey * Math.cos(a)) / unit);
  const f = refine(first, fromPoints(points(px, py, (truth.r / unit) * 960, 22), 960, 960));
  for (const k of ['x', 'y', 'r', 'angle']) near(f[k], truth[k]);
  assert.equal(refine(first, null), first);
});

test('old photos are redone, hand-adjusted ones are left alone', () => {
  assert.ok(needsFixing(undefined)); assert.ok(needsFixing({ skipped: true })); assert.ok(needsFixing({ r: 0.2 }));
  assert.ok(!needsFixing({ r: 0.2, v: 2 })); assert.ok(!needsFixing({ hand: true })); assert.ok(!needsFixing({ original: true }));
});

test('angles wrap, limits hold, and light correction stays gentle', () => {
  assert.equal(normAngle(270), -90); assert.equal(normAngle(-190), 170);
  assert.equal(limit({ x: 3, y: -1, r: 0 }, 100, 200).x, 1);
  assert.equal(plain(1000, 500).y, 0.25);
  const flat = new Uint8ClampedArray(40 * 40 * 4).fill(120);
  const [low, high] = toneRange(flat, 40, 16);
  assert.ok(low <= 36 && high - low >= 175);
});
