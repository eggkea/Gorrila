import test from 'node:test';
import assert from 'node:assert/strict';
import { Vector3 } from 'three';
import { boxWorld, Sim } from './helpers.js';
import { BODY_BOTTOM } from '../client/src/game/Physics.js';

const FLOOR = { at: [0, -0.5, 0], size: [60, 1, 60] };
const V = (x, y, z) => new Vector3(x, y, z);
const HEAD = [0, 1.6, 0];
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const idle = () => ({ head: HEAD, left: [-0.3, 1.5, 0], right: [0.3, 1.5, 0] });
// Rig y that rests the body on a floor at 0.
const REST = BODY_BOTTOM - 1.6;

/** Both hands go from `from` to `to` (rig space) between t0 and t0 + time, then lift off. */
const push = (from, to, t0, time) => (t) => {
  const k = clamp01((t - t0) / time);
  const lift = t > t0 + time ? Math.min(0.5, (t - t0 - time) * 4) : 0;
  const at = (x) => [x, from[0] + (to[0] - from[0]) * k + lift, from[1] + (to[1] - from[1]) * k];
  return { head: HEAD, left: at(-0.3), right: at(0.3) };
};

test('falls and rests on the floor without hands', () => {
  const sim = new Sim(boxWorld([FLOOR]), V(0, 2, 0), idle).run(3);
  assert.ok(Math.abs(sim.loco.head.y - BODY_BOTTOM) < 0.01, `head at ${sim.loco.head.y}`);
  assert.ok(sim.body.velocity.length() < 0.2);
});

function jumpHeight(hz, speed = 3, length = 0.45) {
  let top = 0;
  // Hands start 0.42 below the head, just off the floor, and drive `length` down.
  new Sim(boxWorld([FLOOR]), V(0, REST + 0.002, 0), push([1.2, 0], [1.2 - length, 0], 0.5, length / speed), hz)
    .run(2.5, (s) => (top = Math.max(top, s.loco.head.y)));
  return top - BODY_BOTTOM;
}

test('pushing down launches the player and faster pushes go higher', () => {
  const slow = jumpHeight(72, 2), fast = jumpHeight(72, 4);
  assert.ok(slow > 0.4, `slow ${slow}`);
  assert.ok(fast > slow + 0.15, `fast ${fast} slow ${slow}`);
});

test('a long push goes higher the harder it is, up to where a hard one clears three meters', () => {
  const heights = [2, 3, 4, 5, 6].map((speed) => jumpHeight(72, speed, 0.75));
  assert.ok(heights.every((h, i) => !i || h > heights[i - 1] + 0.3), heights.map((h) => h.toFixed(2)).join(' '));
  assert.ok(heights[0] > 1 && heights.at(-1) > 3 && heights.at(-1) < 5.5, 'and never over the prison wall');
});

test('jump height is about the same at every headset refresh rate', () => {
  const heights = [60, 72, 90, 120].map((hz) => jumpHeight(hz));
  const spread = Math.max(...heights) - Math.min(...heights);
  assert.ok(spread < 0.15 * Math.max(...heights), heights.map((h) => h.toFixed(3)).join(' '));
});

test('pushing hands backward moves the body forward and keeps momentum after release', () => {
  const sim = new Sim(boxWorld([FLOOR]), V(0, REST + 0.002, 0), push([1.25, -0.35], [1.0, 0.35], 0.3, 0.2));
  sim.run(0.5);
  assert.ok(sim.loco.head.z < -0.3, `moved ${sim.loco.head.z}`);
  sim.run(0.1);
  assert.ok(sim.body.velocity.z < -2, `velocity ${sim.body.velocity.z}`);
});

test('launch speed never exceeds the jump cap', () => {
  let top = 0;
  new Sim(boxWorld([FLOOR]), V(0, REST + 0.002, 0), push([1.2, 0], [0.5, 0], 0.3, 0.04)).run(1, (s) => (top = Math.max(top, s.body.velocity.length())));
  assert.ok(top > 4 && top <= 10 + 1e-6, `top speed ${top}`);
});

test('pushing off a wall throws the player away from it', () => {
  const world = boxWorld([FLOOR, { at: [0, 3, -1.05], size: [10, 6, 1] }]); // face at z = -0.55
  const sim = new Sim(world, V(0, 2, 0), push([1.5, -0.45], [1.5, -0.95], 0.1, 0.15)).run(0.35);
  assert.ok(sim.body.velocity.z > 2, `velocity ${sim.body.velocity.z}`);
});

test('climbs by alternating hands over ledges', () => {
  const rungs = Array.from({ length: 14 }, (_, i) => ({ at: [0, 0.6 + i * 0.35, -0.45], size: [3, 0.1, 0.3] }));
  const world = boxWorld([FLOOR, ...rungs]);
  // One hand pulls down while the other swings out, up and onto a rung picked at the start of the swing, then they swap.
  const HALF = 0.4;
  let from = [[-0.25, 1.5, -0.1], [0.25, 1.5, -0.1]];
  let last = from, half = -1, hold = 0;
  const pose = (t, sim) => {
    const now = Math.floor(t / HALF), k = (t % HALF) / HALF;
    const rig = sim ? sim.loco.rig : V(0, REST, 0);
    if (now !== half) {
      half = now;
      from = last;
      hold = 0.65 + 0.35 * Math.floor((rig.y + 1.6 + 0.85 - 0.65) / 0.35);
    }
    const hand = (i) => {
      const [x, y, z] = from[i];
      if (now % 2 === i) return [x, y - 0.65 * k, z];
      const up = Math.min(1, k / 0.6), inward = Math.max(0, (k - 0.6) / 0.4);
      return [x, y + (hold + 0.12 - rig.y - y) * up, -0.1 + (-0.35 - rig.z) * inward];
    };
    last = [hand(0), hand(1)];
    return { head: HEAD, left: last[0], right: last[1] };
  };
  const sim = new Sim(world, V(0, REST + 0.01, 0), pose);
  let top = 0;
  sim.run(6, (s) => (top = Math.max(top, s.loco.head.y)));
  assert.ok(top > 2.5, `climbed to ${top}`);
});

test('two hands gripping and holding still is stable', () => {
  const world = boxWorld([FLOOR, { at: [0, 2, -0.45], size: [3, 0.1, 0.3] }]);
  const grip = (t) => {
    const y = 1.75 - 0.35 * clamp01((t - 0.05) / 0.3);
    return { head: HEAD, left: [-0.25, y, -0.45], right: [0.25, y, -0.45] };
  };
  const sim = new Sim(world, V(0, 0.4, 0), grip).run(0.8);
  const y = sim.loco.head.y;
  let drift = 0;
  sim.run(3, (s) => (drift = Math.max(drift, Math.abs(s.loco.head.y - y), Math.abs(s.loco.head.x))));
  assert.ok(sim.loco.hands[0].touching && sim.loco.hands[1].touching);
  assert.ok(drift < 0.05, `drifted ${drift}`);
});

test('flailing in a closed room never escapes or clips', () => {
  const wall = (at, size) => ({ at, size });
  const world = boxWorld([
    wall([0, -0.05, 0], [6, 0.1, 6]), wall([0, 4.05, 0], [6, 0.1, 6]),
    wall([-3.05, 2, 0], [0.1, 4.2, 6.2]), wall([3.05, 2, 0], [0.1, 4.2, 6.2]),
    wall([0, 2, -3.05], [6.2, 4.2, 0.1]), wall([0, 2, 3.05], [6.2, 4.2, 0.1]),
    { at: [0.8, 0.6, 0.5], size: [1, 1.2, 1], rot: [0, 0.6, 0] },
  ]);
  for (const phase of [0, 1.7, 4.1]) {
    const pose = (t) => {
      const s = t + phase * 10;
      return {
        head: [0.2 * Math.sin(s * 1.3), 1.6 + 0.1 * Math.sin(s * 2.1), 0.2 * Math.cos(s * 1.1)],
        left: [-0.3 + 0.7 * Math.sin(s * 9), 1.3 + 0.7 * Math.sin(s * 11.3), 0.8 * Math.sin(s * 7.7)],
        right: [0.3 + 0.7 * Math.sin(s * 8.1), 1.3 + 0.7 * Math.sin(s * 10.7 + 1), 0.8 * Math.sin(s * 9.9 + 2)],
      };
    };
    let moved = 0;
    new Sim(world, V(-1, 0.2, -1), pose).run(40, ({ loco: { head }, t }) => {
      moved = Math.max(moved, head.y);
      // Walls are at 3 and the head is 0.15 wide: like the reference, it may dip up to 7 cm into them for a frame.
      const inside = Math.abs(head.x) < 2.92 && Math.abs(head.z) < 2.92 && head.y > 0.08 && head.y < 3.92;
      assert.ok(inside, `head at ${head.toArray().map((n) => n.toFixed(2))} t=${t.toFixed(2)}`);
    });
    assert.ok(moved > 1.5, 'expected the flailing to actually launch the player');
  }
});

test('monsters are faster than gorillas with the same arm movement', async () => {
  const { MONSTERS } = await import('../shared/modes.js');
  const distance = (scale, strength, speed) => {
    const gait = (t) => {
      const k = clamp01(((t - 0.5) * speed) / 0.7), lift = t > 0.5 + 0.7 / speed ? 0.4 : 0;
      const at = (x) => [x * scale, (1.1 + lift) * scale, (-0.4 + 0.8 * k) * scale];
      return { head: [0, 1.6 * scale, 0], left: at(-0.3), right: at(0.3) };
    };
    const sim = new Sim(boxWorld([FLOOR]), V(0, (REST + 0.11) * scale, 0), gait);
    sim.body.scale = sim.loco.scale = scale;
    sim.loco.push = strength;
    return -sim.run(2.5).loco.head.z;
  };
  for (const { scale, push: strength } of Object.values(MONSTERS)) {
    for (const speed of [2, 4, 6]) assert.ok(distance(scale, strength, speed) > 1.3 * distance(1, 1, speed), `at ${speed} m/s`);
  }
});
