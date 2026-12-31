import test from 'node:test';
import assert from 'node:assert/strict';
import { Box3, FrontSide, Ray, Vector3 } from 'three';
import { buildWorld, groundHeight } from '../client/src/game/World.js';
import { Hit } from '../client/src/game/Collision.js';
import { ARENA_Y, START, boxSpawn, dealtAt, standSpawn } from '../shared/arena.js';
import { BOUNDS, SPAWN } from '../shared/protocol.js';
import { STANDS, WARDROBE } from '../shared/wardrobe.js';
import { Sim } from './helpers.js';

const t0 = performance.now();
const data = buildWorld();
const world = data.collision;

test('map stays inside its Quest 2 triangle budget', (t) => {
  const tris = data.prisonAt, prison = data.arenaAt - tris, arena = data.positions.length / 9 - data.arenaAt;
  t.diagnostic(`${tris} triangles in the forest, ${prison} in the prison, ${arena} in the arena, ${world.objects.length} objects, built in ${(performance.now() - t0).toFixed(0)} ms`);
  assert.ok(tris < 60000 && prison < 30000 && arena < 30000);
});

test('the arena: boxes with a door, a table with every weapon on it, stands behind glass, no way out', () => {
  const hit = new Hit(), down = new Vector3(0, -1, 0);
  const falls = (x, y, z) => (assert.ok(world.sphereCast(new Vector3(x, y, z), 0, down, 8, hit), `nothing under ${x},${z}`), hit.point.y);
  for (let i = 0; i < START.boxes; i++) {
    const s = boxSpawn(i), head = new Vector3(s.x, s.y + 0.84, s.z), out = new Vector3(-Math.sin(s.yaw), 0, -Math.cos(s.yaw));
    assert.equal(world.contact(head, 0.3, hit), 0, `box ${i} is blocked`);
    assert.ok(!world.sphereCast(head, 0.3, out, 3.5, hit), `the door of box ${i} is shut`);
    for (const way of [[1, 0], [-1, 0], [0, 1]]) assert.ok(world.sphereCast(head, 0, new Vector3(way[0] * Math.cos(s.yaw) - way[1] * out.x, 0, -way[0] * Math.sin(s.yaw) - way[1] * out.z), 3, hit), `box ${i} has a hole`);
    for (const slot of [0, 1, 2, 3]) {
      const at = dealtAt([0, i, slot]);
      assert.ok(Math.abs(falls(at.x, at.y + 0.3, at.z) - (at.y - 0.34)) < 0.01, `slot ${slot} of box ${i} is not on the table`);
    }
    const watch = standSpawn(i), eyes = new Vector3(watch.x, watch.y + 0.84, watch.z);
    assert.equal(world.contact(eyes, 0.3, hit), 0);
    assert.ok(Math.abs(falls(watch.x, watch.y + 0.5, watch.z) - watch.y) < 0.01);
    assert.ok(world.sphereCast(eyes, 0, new Vector3(-watch.x, 0, -watch.z), 5, hit), 'no glass');
    // From the floor: wall, then glass, up to where the map ends.
    for (let y = 0.5; y < 14.5; y += 1) assert.ok(world.sphereCast(new Vector3(head.x, ARENA_Y + y + (y < 3 ? 3 : 0), head.z).multiply(new Vector3(1.12, 1, 1.12)), 0, new Vector3(head.x, 0, head.z), 5, hit), `a way out at ${y}`);
  }
  for (let r = 0.5; r < 39.5; r += 1.3) for (let a = 0; a < 6.28; a += 0.13) assert.ok(falls(Math.cos(a) * r, ARENA_Y + 7, Math.sin(a) * r) > ARENA_Y - 0.01);
});

test('military bases stand on the ground with their tables in reach', async () => {
  const { BASES } = await import('../shared/weapons.js');
  for (const { x, y, z, half } of BASES) {
    for (let a = -half; a <= half; a += 0.5) for (let b = -half; b <= half; b += 0.5) {
      const h = groundHeight(x + a, z + b);
      assert.ok(h < y && h > y - 2.4, `ground ${h.toFixed(2)} under a pad at ${y}`);
    }
  }
});

test('the prison can be escaped: gate, drain, and every spawn is clear', async () => {
  const { COP_SPAWNS, PRISONER_SPAWNS, PRISON_Y } = await import('../shared/prison.js');
  const hit = new Hit(), at = (x, y, z) => new Vector3(x, PRISON_Y + y, z);
  for (const [x, , z] of [...PRISONER_SPAWNS, ...COP_SPAWNS]) {
    assert.ok(world.sphereCast(at(x, 1, z), 0, new Vector3(0, -1, 0), 2, hit) && Math.abs(hit.point.y - PRISON_Y) < 0.01, `no floor at ${x},${z}`);
    assert.equal(world.contact(at(x, 0.84, z), 0.3, hit), 0, `blocked at ${x},${z}`);
  }
  // A body fits through: head sphere at crawling and walking height.
  assert.ok(!world.sphereCast(at(0, 0.7, 16), 0.3, new Vector3(0, 0, 1), 6, hit), 'main gate');
  assert.ok(!world.sphereCast(at(-18.9, 0.55, 13.5), 0.3, new Vector3(-1, 0, 0), 4, hit), 'drain');
  assert.ok(world.sphereCast(at(8, 1, 10), 0.15, new Vector3(1, 0, 0), 14, hit), 'but walls are walls');
});

test('the wardrobe can be walked into, by gorillas and monsters, and has no holes', () => {
  const { hole, floor, ceiling, half, front, back } = WARDROBE, hit = new Hit(), down = new Vector3(0, -1, 0);
  let last = null;
  for (let z = hole.from - 1; z < back - 0.5; z += 0.25) {
    assert.ok(world.sphereCast(new Vector3(0, z < hole.to ? 2 : ceiling - 0.1, z), 0, down, 12, hit));
    const { y } = hit.point;
    assert.ok(last === null || Math.abs(y - last) < 0.2, `a step of ${(y - last).toFixed(2)} at ${z}`);
    last = y;
    for (const r of [0.15, 0.32]) assert.equal(world.contact(new Vector3(0, y + 0.49 * (r / 0.15) + 0.2, z), r, hit), 0, `no room at ${z}`);
  }
  assert.ok(Math.abs(last - floor) < 1e-6);
  // From inside, every direction ends at something that belongs to the room.
  const middle = new Vector3(1.2, (floor + ceiling) / 2, (front + back) / 2 + 1);
  for (let i = 0; i < 600; i++) {
    const y = 1 - (2 * i + 1) / 600, a = i * 2.39996, r = Math.sqrt(1 - y * y), to = new Vector3(Math.cos(a) * r, y, Math.sin(a) * r);
    const { point } = world.bvh.raycastFirst(new Ray(middle, to), FrontSide) ?? assert.fail(`a hole toward ${to.toArray()}`);
    assert.ok(Math.abs(point.x) < half + 0.01 && point.z < back + 0.01, `a gap toward ${point.toArray()}`);
  }
  for (const s of STANDS) assert.ok(world.sphereCast(new Vector3(s.x, s.top + 1, s.z), 0, down, 2, hit) && Math.abs(hit.point.y - s.top) < 0.01);
});

test('every solid faces outward (back faces do not collide)', () => {
  const volume = new Float64Array(world.objects.length);
  const { positions } = data, ids = world.ids.array;
  const a = new Vector3(), b = new Vector3(), c = new Vector3();
  for (let i = 0; i < positions.length; i += 9) {
    a.fromArray(positions, i); b.fromArray(positions, i + 3); c.fromArray(positions, i + 6);
    volume[ids[i / 3]] += a.dot(b.cross(c)) / 6;
  }
  for (let id = 1; id < volume.length; id++) assert.ok(volume[id] > 0, `object ${id} (${world.objects[id].material}) volume ${volume[id]}`);
});

test('the ground is solid everywhere and spawn is clear', () => {
  const hit = new Hit();
  for (let x = -34; x <= 34; x += 1.7) {
    for (let z = -34; z <= 34; z += 1.7) {
      if (Math.hypot(x, z) > 34) continue;
      assert.ok(world.sphereCast(new Vector3(x, 40, z), 0, new Vector3(0, -1, 0), 60, hit), `hole at ${x},${z}`);
    }
  }
  for (let a = 0; a < 6.3; a += 0.3) {
    const x = SPAWN.x + Math.cos(a) * SPAWN.radius, z = SPAWN.z + Math.sin(a) * SPAWN.radius;
    assert.equal(world.contact(new Vector3(x, groundHeight(x, z) + 1, z), 0.4, hit), 0, `spawn blocked at ${x},${z}`);
  }
});

// Wild arm flailing from many places on the real map: the head must never end up inside anything.
const spots = [[0, 9], [-20.75, 22.5], [3, -26], [24, -10], [12, 9], [0, 0], [-14, -8], [26, 2]];
for (const [index, [x, z]] of spots.entries()) {
  test(`no clipping while flailing near ${x},${z}`, () => {
    const start = new Vector3(x, groundHeight(x, z) - 1.6 + (index === 2 || index === 4 ? 0.9 : 1.2), z);
    const pose = (t) => {
      const s = t + index * 13;
      return {
        head: [0, 1.6, 0],
        left: [-0.25 + 0.6 * Math.sin(s * 8.3), 1.25 + 0.6 * Math.sin(s * 10.1), 0.7 * Math.sin(s * 7.1)],
        right: [0.25 + 0.6 * Math.sin(s * 7.7), 1.25 + 0.6 * Math.sin(s * 11.9 + 1), 0.7 * Math.sin(s * 9.3 + 2)],
      };
    };
    const hit = new Hit();
    let far = 0;
    new Sim(world, start, pose).run(12, ({ loco: { head } }) => {
      far = Math.max(far, Math.hypot(head.x - x, head.z - z));
      const r = Math.hypot(head.x, head.z);
      if (r > BOUNDS.forest.radius) return;
      const { floor, hole, half, back } = WARDROBE, below = Math.abs(head.x) < half && head.z > hole.from - 0.2 && head.z < back;
      assert.ok(head.y > (below ? floor + 0.1 : groundHeight(head.x, head.z) - 0.1), `under the map at ${head.toArray()}`);
      const depth = world.contact(head, 0.15, hit);
      assert.ok(depth < 0.06, `head ${depth.toFixed(3)} m deep in ${hit.object?.material} at ${head.toArray().map((n) => n.toFixed(2))}`);
    });
    assert.ok(far > 0.5, 'never moved');
  });
}

test('a map tree can be climbed hand over hand on its shelf mushrooms', () => {
  // Shelves are the 0.13 m tall, 0.8 m wide objects around this trunk.
  const boxes = world.objects.map(() => new Box3()), v = new Vector3();
  for (let i = 0; i < data.positions.length; i += 3) boxes[world.ids.array[i / 3]].expandByPoint(v.fromArray(data.positions, i));
  const trunk = new Vector3(-21, 0, 7);
  const holds = boxes.filter((b) => {
    const c = b.getCenter(new Vector3()), s = b.getSize(new Vector3());
    return Math.abs(s.y - 0.13) < 0.01 && s.x < 1 && Math.hypot(c.x - trunk.x, c.z - trunk.z) < 1.6;
  }).map((b) => {
    const c = b.getCenter(new Vector3());
    const out = c.clone().sub(trunk).setY(0).normalize();
    return { out, grip: c.addScaledVector(out, 0.2).setY(b.max.y) };
  }).sort((a, b) => a.grip.y - b.grip.y);
  assert.ok(holds.length > 10);

  const HALF = 0.8, headLocal = new Vector3(0, 1.6, 0);
  // Interpolate around the trunk, not through it.
  const around = (a, b, t) => {
    const p = a.clone().sub(trunk), q = b.clone().sub(trunk);
    const angle = Math.atan2(p.z, p.x), sweep = Math.atan2(p.x * q.z - p.z * q.x, p.x * q.x + p.z * q.z);
    const radius = Math.hypot(p.x, p.z) * (1 - t) + Math.hypot(q.x, q.z) * t;
    return new Vector3(Math.cos(angle + sweep * t) * radius, p.y + (q.y - p.y) * t, Math.sin(angle + sweep * t) * radius).add(trunk);
  };
  const perch = ({ grip, out }) => grip.clone().addScaledVector(out, 0.42).add(new Vector3(0, 0.3, 0));
  let from, half = -1;
  const pose = (t, sim) => {
    const rig = sim.loco.rig;
    const n = Math.floor(t / HALF), k = (t % HALF) / HALF;
    if (n !== half) {
      half = n;
      from = t ? { head: sim.loco.head.clone(), hands: sim.loco.hands.map((h) => h.position.clone()) } : { head: perch(holds[0]), hands: [holds[0].grip.clone().add(new Vector3(0, 0.08, 0)), holds[0].grip.clone().addScaledVector(holds[0].out, 0.5)] };
    }
    const held = holds[Math.min(n, holds.length - 2)], next = holds[Math.min(n + 1, holds.length - 1)];
    // Holding hand: put the body where it wants to be relative to the hold. It aims slightly into the shelf to keep contact.
    const pull = Math.min(1, k * 1.15); // eased, or the pull's own momentum throws the player off
    const headGoal = around(from.head, perch(held), pull * pull * (3 - 2 * pull));
    const holding = held.grip.clone().add(new Vector3(0, n || k > 0.2 ? 0.03 : 0.08, 0)).sub(headGoal).add(headLocal);
    // Free hand: let go outward, swing around the outside, over the next hold, then down onto it.
    const above = next.grip.clone().add(new Vector3(0, 0.2, 0)), outside = above.clone().addScaledVector(next.out, 0.4);
    const start = from.hands[(n + 1) % 2], clear = start.clone().addScaledVector(holds[Math.max(0, n - 1)].out, 0.4);
    const path = [start, clear, outside, above, next.grip], times = [0, 0.18, 0.55, 0.8, 1];
    const leg = Math.max(1, times.findIndex((x) => x > k));
    const free = around(path[leg - 1], path[leg], (k - times[leg - 1]) / (times[leg] - times[leg - 1]));
    free.sub(rig);
    const hands = n % 2 ? [free, holding] : [holding, free];
    return { head: headLocal.toArray(), left: hands[0].toArray(), right: hands[1].toArray() };
  };
  let top = 0;
  new Sim(world, perch(holds[0]).sub(headLocal), pose).run(HALF * (holds.length - 1), (s) => (top = Math.max(top, s.loco.head.y)));
  const climbed = top - perch(holds[0]).y;
  assert.ok(climbed > 4, `climbed ${climbed.toFixed(2)} m of ${(holds.at(-1).grip.y - holds[0].grip.y).toFixed(2)}`);
});

test('every weapon has a model', async () => {
  const { readFileSync } = await import('node:fs');
  const { WEAPONS } = await import('../shared/weapons.js');
  const glb = readFileSync(new URL('../client/src/assets/weapons.glb', import.meta.url));
  const names = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12))).nodes.map((n) => n.name);
  assert.equal(new Set(names).size, names.length);
  assert.deepEqual(WEAPONS.map((w) => w.mesh).filter((n) => !names.includes(n)), []);
});
