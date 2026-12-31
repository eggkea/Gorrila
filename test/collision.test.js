import test from 'node:test';
import assert from 'node:assert/strict';
import { Triangle, Vector3 } from 'three';
import { Hit } from '../client/src/game/Collision.js';
import { boxWorld } from './helpers.js';

let seed = 7;
const rnd = (a = -1, b = 1) => {
  seed = (seed * 16807) % 2147483647;
  return a + ((b - a) * seed) / 2147483647;
};

test('sphere cast matches brute-force marching over random boxes', () => {
  const world = boxWorld(Array.from({ length: 12 }, () => ({
    at: [rnd(-3, 3), rnd(-3, 3), rnd(-3, 3)], size: [rnd(0.2, 2), rnd(0.2, 2), rnd(0.2, 2)], rot: [rnd(-3, 3), rnd(-3, 3), rnd(-3, 3)],
  })));
  const pos = world.bvh.geometry.getAttribute('position');
  const tris = [];
  for (let i = 0; i < pos.count; i += 3) {
    tris.push(new Triangle(...[0, 1, 2].map((k) => new Vector3().fromBufferAttribute(pos, i + k))));
  }
  const q = new Vector3();
  const distance = (p) => Math.min(...tris.map((t) => t.closestPointToPoint(p, q).distanceTo(p)));
  const hit = new Hit();
  let hits = 0, tested = 0;
  while (tested < 250) {
    const start = new Vector3(rnd(-5, 5), rnd(-5, 5), rnd(-5, 5));
    const radius = rnd(0.02, 0.3);
    const inside = new Hit();
    if (distance(start) < radius) continue;
    // A start inside a solid sees only back faces, which are ignored by design.
    if (world.sphereCast(start, 0, new Vector3(0, 1, 0), 0.001, inside) || isInside(tris, start)) continue;
    tested++;
    const dir = new Vector3(rnd(-3, 3), rnd(-3, 3), rnd(-3, 3)).sub(start).normalize();
    let t = 0, brute = Infinity;
    for (let i = 0; i < 400 && t < 6; i++) {
      const gap = distance(q.clone().copy(start).addScaledVector(dir, t)) - radius;
      if (gap < 1e-5) { brute = t; break; }
      t += gap;
    }
    const got = world.sphereCast(start, radius, dir, 6, hit);
    if (brute < 5.99) {
      hits++;
      assert.ok(got, `missed a hit at ${brute}`);
      assert.ok(Math.abs(hit.distance - brute) < 2e-2, `distance ${hit.distance} vs ${brute}`);
      assert.ok(Math.abs(hit.normal.length() - 1) < 1e-5);
    } else if (brute === Infinity && t >= 6) assert.ok(!got, 'false hit');
  }
  assert.ok(hits > 40, `only ${hits} hits exercised`);
});

function isInside(tris, p) {
  const ray = new Vector3(0.3, 0.8, 0.52).normalize(), n = new Vector3(), q = new Vector3();
  let nearest = Infinity, back = false;
  for (const t of tris) {
    t.getNormal(n);
    const dn = ray.dot(n);
    if (Math.abs(dn) < 1e-9) continue;
    const d = q.subVectors(t.a, p).dot(n) / dn;
    if (d > 0 && d < nearest && t.containsPoint(q.copy(p).addScaledVector(ray, d))) { nearest = d; back = dn > 0; }
  }
  return back;
}

test('an object overlapped at the start is ignored, others still hit', () => {
  const world = boxWorld([{ at: [0, -0.5, 0], size: [10, 1, 10] }, { at: [2, 1, 0], size: [1, 2, 4] }]);
  const hit = new Hit();
  assert.ok(!world.sphereCast(new Vector3(0, 0.04, 0), 0.05, new Vector3(0, -1, 0), 1, hit));
  assert.ok(world.sphereCast(new Vector3(0, 0.04, 0), 0.05, new Vector3(1, 0, 0), 3, hit));
  assert.ok(Math.abs(hit.distance - 1.45) < 1e-4);
  assert.ok(Math.abs(hit.normal.x + 1) < 1e-4);
});

test('a fork answers like the original', () => {
  const world = boxWorld([{ at: [0, -0.5, 0], size: [10, 1, 10] }]), copy = world.fork();
  const hit = new Hit();
  assert.ok(copy.sphereCast(new Vector3(0, 1, 0), 0, new Vector3(0, -1, 0), 2, hit));
  assert.ok(Math.abs(hit.distance - 1) < 1e-6);
  assert.ok(copy.contact(new Vector3(0, 0.05, 0), 0.1, hit) > 0.04);
  assert.notEqual(copy.caches, world.caches);
});
