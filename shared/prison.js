// The prison, as axis-aligned boxes. The client builds the map from them; the server lets the cops walk and look
// between them. It lies far below the forest, so both maps share one collision world.
export const PRISON_Y = -50; // floor level
export const YARD = 20; // half size inside the walls
export const ESCAPED = YARD + 0.9; // beyond this on any side is freedom

const WALL = 'wall', BRICK = 'brick', STEEL = 'steel', WOOD = 'wood', DARK = 'dark', ROOF = 'roof';
const boxes = [];
/** Between two corners, heights above the floor. `open` boxes (bars) stop bodies but not eyes. */
const box = (x0, x1, y0, y1, z0, z1, kind, open = false) => boxes.push({ min: [x0, y0 + PRISON_Y, z0], max: [x1, y1 + PRISON_Y, z1], kind, open });
/** A wall along x (or z) with doorways [from, to, height, sill]. */
const wall = (axis, at, from, to, height, thick, kind, gaps = []) => {
  const put = (a, b, lo, hi) => b - a > 0.01 && hi - lo > 0.01 && (axis === 'x' ? box(a, b, lo, hi, at - thick / 2, at + thick / 2, kind) : box(at - thick / 2, at + thick / 2, lo, hi, a, b, kind));
  let last = from;
  for (const [a, b, top, sill = 0] of gaps) {
    put(last, a, 0, height);
    put(a, b, top, height);
    put(a, b, 0, sill);
    last = b;
  }
  put(last, to, 0, height);
};
const steps = (x, z, from, to, { along = 'x', size = 0.45 } = {}) => {
  for (let y = from, i = 0; y <= to; y += 0.52, i++) {
    const s = (i % 2 ? 0.28 : -0.28) - size / 2;
    if (along === 'x') box(x + s, x + s + size, y, y + 0.12, z - 0.24, z + 0.24, STEEL);
    else box(x - 0.24, x + 0.24, y, y + 0.12, z + s, z + s + size, STEEL);
  }
};

// Outer walls. South: the main gate. West: a drain hidden behind crates.
const H = 7, T = 0.8, W = YARD + T / 2;
wall('x', -W, -YARD - T, YARD + T, H, T, WALL);
wall('x', W, -YARD - T, YARD + T, H, T, WALL, [[-1.6, 1.6, 3]]);
wall('z', -W, -YARD, YARD, H, T, WALL, [[13, 14.1, 1.05]]);
wall('z', W, -YARD, YARD, H, T, WALL);

// Cell block: ten cells along the north side of a corridor, a roof you can reach.
const CELLS = 10, CELL = 2.4, X0 = -12, FRONT = -14.2;
wall('x', -17.9, -12.4, 12.4, 3.6, 0.4, BRICK);
wall('x', -7, -12.4, 12.4, 3.6, 0.4, BRICK, [[-7, -5, 2.5], [-1, 1, 2, 1.1], [5, 7, 2.5]]);
wall('z', -12.2, -17.7, -7.2, 3.6, 0.4, BRICK);
wall('z', 12.2, -17.7, -7.2, 3.6, 0.4, BRICK, [[-9.6, -8.2, 2.3]]);
for (let i = 1; i < CELLS; i++) box(X0 + i * CELL - 0.1, X0 + i * CELL + 0.1, 0, 3.6, -17.7, FRONT + 0.05, BRICK);
for (let i = 0; i < CELLS; i++) {
  const x = X0 + i * CELL + 0.1;
  box(x, x + 0.85, 0.42, 0.55, -17.65, -15.7, WOOD); // bunk
  for (let b = 0; b < 4; b++) box(x + 0.06 + b * 0.3, x + 0.13 + b * 0.3, 0, 3.6, FRONT - 0.05, FRONT + 0.02, STEEL, true);
  box(x + 1.02, x + 2.2, 2.4, 3.6, FRONT - 0.05, FRONT + 0.02, STEEL, true);
}
// The roof has a hatch over the east end of the corridor, with rungs below it.
box(-12.6, 9, 3.6, 3.9, -18.3, -6.6, ROOF);
box(11, 12.6, 3.6, 3.9, -18.3, -6.6, ROOF);
box(9, 11, 3.6, 3.9, -18.3, -11, ROOF);
box(9, 11, 3.6, 3.9, -9, -6.6, ROOF);
steps(10, -11.1, 0.5, 3.3);
steps(-10, -6.75, 0.5, 3.3);
// Water tank on the roof and a pipe from it over the east wall.
box(9.6, 12.2, 3.9, 6.3, -16.4, -13.8, DARK);
steps(10.9, -13.6, 4.3, 5.9);
box(12.2, YARD + 2.6, 6.75, 7.15, -15.4, -14.8, STEEL);

// Guard house beside the gate.
wall('x', 12.6, 5, 13, 3, 0.35, BRICK, [[7.5, 10.5, 2.2, 1.1]]);
wall('x', 18.4, 5, 13, 3, 0.35, BRICK);
wall('z', 5.17, 12.78, 18.22, 3, 0.35, BRICK, [[14.6, 16.4, 2.4]]);
wall('z', 12.83, 12.78, 18.22, 3, 0.35, BRICK);
box(4.8, 13.2, 3, 3.25, 12.2, 18.8, ROOF);
box(10.4, 12.4, 0, 0.75, 16.9, 17.9, WOOD);

// Mess hall with a kitchen counter.
wall('x', 1.6, -17, -8, 3, 0.35, BRICK, [[-13.6, -11.6, 2.4]]);
wall('x', 9.4, -17, -8, 3, 0.35, BRICK);
wall('z', -16.83, 1.78, 9.22, 3, 0.35, BRICK);
wall('z', -8.17, 1.78, 9.22, 3, 0.35, BRICK, [[4.6, 6.4, 2.4]]);
box(-17.4, -7.6, 3, 3.25, 1.2, 9.8, ROOF);
box(-16.4, -10.4, 0, 0.8, 7.7, 8.5, STEEL);
box(-14.4, -11, 0.5, 0.62, 4, 5, WOOD);
for (const x of [-14.2, -11.3]) box(x, x + 0.15, 0, 0.5, 4.2, 4.8, WOOD);

// Yard: crates to climb and hide behind, benches, two watchtowers.
for (const [x, z, s, h] of [
  [-18.4, 12.2, 1.4, 1.4], [-18.3, 15.4, 1.5, 1.5], [-16.8, 13.6, 1.2, 1.2], [-3, 3, 1.5, 1.5], [-1.4, 3.4, 1.1, 1.1], [4, -1.5, 1.6, 1.6], [4.2, 0.1, 1.1, 0.9],
  [14, 4, 1.6, 1.6], [15.7, 3.6, 1.4, 2.4], [15, 6, 1.2, 1.2], [-6, 14, 1.4, 1.4], [-4.4, 14.4, 1.2, 2], [17.5, -10, 1.5, 1.5], [-17, -4, 1.6, 1.6], [-17.2, -2.3, 1.2, 1.2],
]) box(x - s / 2, x + s / 2, 0, h, z - s / 2, z + s / 2, WOOD);
for (const [x, z] of [[0, -3.5], [8, 5], [-3, 9]]) box(x - 1.1, x + 1.1, 0.32, 0.45, z - 0.25, z + 0.25, WOOD);
for (const [x, z] of [[0, -3.5], [8, 5], [-3, 9]]) for (const s of [-0.9, 0.8]) box(x + s, x + s + 0.1, 0, 0.32, z - 0.2, z + 0.2, STEEL);
for (const [x, z] of [[17.6, 17.6], [-17.6, -17.6]]) {
  for (const a of [-1, 1]) for (const b of [-1, 1]) box(x + a * 1.1 - 0.12, x + a * 1.1 + 0.12, 0, 6.4, z + b * 1.1 - 0.12, z + b * 1.1 + 0.12, STEEL);
  box(x - 1.4, x + 1.4, 4.2, 4.4, z - 1.4, z + 1.4, WOOD);
  box(x - 1.5, x + 1.5, 6.4, 6.6, z - 1.5, z + 1.5, ROOF);
  steps(x, z - Math.sign(z) * 1.5, 0.5, 4);
}

export const BOXES = boxes;
const at = (x, z, y = 0) => [x, y + PRISON_Y, z];
export const PRISONER_SPAWNS = Array.from({ length: CELLS }, (_, i) => at(X0 + (i + 0.62) * CELL, -15.6));
export const COP_SPAWNS = [at(8, 15.5), at(10, 14.4), at(7, 14)];

/** Where weapons and band-aids wait in the prison, by mesh name. Anything else stays hidden. */
export const PRISON_HOMES = {
  Knife_02: at(-12, 8.1, 0.86), Pan: at(-14, 8.1, 0.86), Shovel: at(-5.2, 14.9, 0.1), PoliceBaton_02: at(11.2, 17.3, 0.82), BaseballBat: at(-3, 9, 0.52),
  Grenade: [at(17.2, 17.6, 4.48), at(-17.2, -17.6, 4.48)], Hammer_01: at(4, -1.5, 1.68), PickAxe: at(-17, -4, 1.68), M9: at(17.6, 17.6, 4.48), M1873: at(-17.6, -17.6, 4.48), FireAxe: at(12, -13.2, 3.98), Bandage: [at(-13, 4.5, 0.68), at(-12.2, 4.5, 0.68), at(10.8, 17.2, 0.82), at(0, -3.5, 0.5), at(8, 5, 0.5), at(-15.8, 8.1, 0.86)],
};

/** Does the segment pass every box? `grow` widens them for bodies; bars only count for bodies. */
export function clear(a, b, grow = 0) {
  return !boxes.some((o) => {
    if (o.open && !grow) return false;
    let t0 = 0, t1 = 1;
    for (let k = 0; k < 3; k++) {
      const lo = o.min[k] - (k === 1 ? 0 : grow), hi = o.max[k] + (k === 1 ? 0 : grow), d = b[k] - a[k];
      if (Math.abs(d) < 1e-9) {
        if (a[k] < lo || a[k] > hi) return false;
        continue;
      }
      const u = (lo - a[k]) / d, v = (hi - a[k]) / d;
      t0 = Math.max(t0, Math.min(u, v));
      t1 = Math.min(t1, Math.max(u, v));
      if (t0 > t1) return false;
    }
    return true;
  });
}

/** Corners the cops walk between. */
const WALK = [
  [-6, -5], [6, -5], [-6, -9], [6, -9], [-11, -10.5], [0, -10.5], [8, -12], [11, -8.9], [14.5, -8.9], [14.5, -13], [15.5, -2], [10, -3], [0.5, -1], [-9, -3], [-14, -1], [-14.5, -9], [-14.5, -14.5],
  [-12.6, 0], [-12.6, 3], [-9.5, 5.5], [-6, 5.5], [-6, 10.5], [-13, 11.5], [0, 6.5], [0, 12], [0, 18], [3.6, 15.5], [7.5, 15.5], [3, 9.5], [11, 8.5], [17.5, 9], [15.5, 15], [-10, 17], [-15.5, 17.5], [-14.5, 13.5],
];
export const NODES = WALK.map(([x, z]) => at(x, z, 0.5));
export const EDGES = NODES.map((a, i) => NODES.flatMap((b, j) => (i !== j && Math.hypot(a[0] - b[0], a[2] - b[2]) < 16 && clear(a, b, 0.3) ? [j] : [])));
