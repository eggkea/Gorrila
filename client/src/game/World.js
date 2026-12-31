import {
  BackSide, BoxGeometry, BufferAttribute, BufferGeometry, Color, ConeGeometry, CylinderGeometry, DataTexture, DoubleSide, Euler, FrontSide, Group,
  IcosahedronGeometry, InstancedMesh, LinearFilter, LinearMipmapLinearFilter, Matrix4, Mesh, MeshBasicMaterial, Quaternion, Ray, RepeatWrapping,
  LatheGeometry, SphereGeometry, SRGBColorSpace, Vector2, Vector3,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { ARENA, ARENA_Y, PILLARS, START, boxAt, inBox } from '../../../shared/arena.js';
import { BOXES, PRISON_Y } from '../../../shared/prison.js';
import { MIRROR, STANDS, TERRAIN, WARDROBE, overHole } from '../../../shared/wardrobe.js';
import { BASES, PLINTHS, STUMP } from '../../../shared/weapons.js';
import { CollisionWorld } from './Collision.js';

// The map is generated from a fixed seed so every client builds the same one. What you see is exactly what you
// collide with, except leaves, grass and the backdrop beyond the rim. Lighting is baked into vertex colors at load.

export const SUN = new Vector3(0.45, 0.8, 0.35).normalize();
export const SKY = new Color(0x4b5552); // a low, dirty overcast
const v3 = (x, y, z) => new Vector3(x, y, z);

let seed = 1;
const rnd = (a = 0, b = 1) => {
  seed = (seed * 16807) % 2147483647;
  return a + ((b - a) * seed) / 2147483647;
};
const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const wave = (x, z) => Math.sin(x * 0.17 + 1.3) * Math.cos(z * 0.21) + 0.5 * Math.sin(x * 0.41 + z * 0.33) + 0.25 * Math.sin(z * 0.83 - x * 0.57);

/** The room computer against the stump's back wall. Keyboard and screen are drawn by Computer.js. */
export const COMPUTER = { keyboard: [0, 0.47, -1.95], tilt: -0.95, screen: [0, 0.98, -2.27], screenSize: [0.92, 0.575] };

const MESA = { x: 24, z: -12, r: 7.5, h: 4.4 };

export function groundHeight(x, z) {
  const r = Math.hypot(x, z);
  let y = wave(x, z) * 0.45 * smooth(4, 16, r);
  y += 1.6 * smooth(14, 32, r) * (0.5 + 0.5 * Math.sin(Math.atan2(z, x) * 3 + 1));
  const m = Math.hypot(x - MESA.x, z - MESA.z) + 0.6 * Math.sin(Math.atan2(z - MESA.z, x - MESA.x) * 5);
  const top = smooth(MESA.r + 1.6, MESA.r - 0.4, m);
  y = y * (1 - top) + MESA.h * top;
  return y + 15 * smooth(35, 43, r + wave(x * 2, z * 2));
}

class Builder {
  positions = [];
  colors = [];
  ids = [];
  objects = [];
  leaves = []; // { at, size, color }

  /** Add a geometry as one collision object. */
  add(geometry, color, { material = 'stone', slip, jitter = 0.08, object = null } = {}) {
    const g = geometry.index ? geometry.toNonIndexed() : geometry;
    const p = g.getAttribute('position').array;
    let id = object;
    if (id === null) id = this.objects.push({ material, slip }) - 1;
    const c = new Color();
    for (let i = 0; i < p.length; i += 9) {
      const base = typeof color === 'function' ? color(p, i) : color;
      c.set(base).multiplyScalar(1 + rnd(-jitter, jitter));
      for (let k = 0; k < 3; k++) {
        this.positions.push(p[i + k * 3], p[i + k * 3 + 1], p[i + k * 3 + 2]);
        this.colors.push(c.r, c.g, c.b);
        this.ids.push(id);
      }
    }
    return id;
  }

  box(size, at, rot, color, options) {
    const g = new BoxGeometry(...size);
    g.applyMatrix4(new Matrix4().compose(at, new Quaternion().setFromEuler(new Euler(...rot)), v3(1, 1, 1)));
    return this.add(g, color, options);
  }
}

/** Rings of vertices along a path. radius(i, angle) may vary per vertex. inner > 0 makes it a hollow pipe. */
function tube(path, radius, sides, inner = 0) {
  const pos = [];
  const rings = (rad) => path.map((c, i) => {
    const t = path[Math.min(i + 1, path.length - 1)].clone().sub(path[Math.max(i - 1, 0)]).normalize();
    const side = Math.abs(t.y) > 0.9 ? v3(1, 0, 0) : v3(0, 1, 0);
    const u = side.cross(t).normalize(), w = t.clone().cross(u);
    return Array.from({ length: sides }, (_, s) => {
      const a = (s / sides) * Math.PI * 2, r = rad(i, a);
      return c.clone().addScaledVector(u, Math.cos(a) * r).addScaledVector(w, Math.sin(a) * r);
    });
  });
  const tri = (a, b, c) => pos.push(...a.toArray(), ...b.toArray(), ...c.toArray());
  const quad = (a, b, c, d) => (tri(a, b, c), tri(a, c, d));
  const skin = (r, flip) => {
    for (let i = 0; i + 1 < r.length; i++) {
      for (let s = 0; s < sides; s++) {
        const n = (s + 1) % sides;
        if (flip) quad(r[i][s], r[i + 1][s], r[i + 1][n], r[i][n]);
        else quad(r[i][s], r[i][n], r[i + 1][n], r[i + 1][s]);
      }
    }
  };
  const outer = rings(radius), last = path.length - 1;
  skin(outer, false);
  if (inner > 0) {
    const hole = rings(() => inner);
    skin(hole, true);
    for (let s = 0; s < sides; s++) {
      const n = (s + 1) % sides;
      quad(outer[0][n], outer[0][s], hole[0][s], hole[0][n]);
      quad(outer[last][s], outer[last][n], hole[last][n], hole[last][s]);
    }
  } else {
    for (let s = 0; s < sides; s++) {
      const n = (s + 1) % sides;
      tri(path[0], outer[0][n], outer[0][s]);
      tri(path[last], outer[last][s], outer[last][n]);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  return g;
}

const BARK = 0x8a5a38, PLANK = 0xc08a4e, STONE = 0x9a9a94, MOSS = 0x7f9a62;
const LEAF = [0x4c5a40, 0x59633f, 0x3f4e3c, 0x666848];

function terrain(b) {
  const { size, cells } = TERRAIN, step = size / cells;
  const pos = [];
  const at = (i, j) => {
    const x = -size / 2 + i * step, z = -size / 2 + j * step;
    return [x, groundHeight(x, z), z];
  };
  for (let i = 0; i < cells; i++) {
    for (let j = 0; j < cells; j++) {
      const p00 = at(i, j), p10 = at(i + 1, j), p01 = at(i, j + 1), p11 = at(i + 1, j + 1);
      if ((i + j) % 2) pos.push(...p00, ...p01, ...p11, ...p00, ...p11, ...p10);
      else pos.push(...p00, ...p01, ...p10, ...p10, ...p01, ...p11);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  const n = v3(), e = v3();
  b.add(g, (p, i) => {
    n.set(p[i + 3] - p[i], p[i + 4] - p[i + 1], p[i + 5] - p[i + 2]);
    e.set(p[i + 6] - p[i], p[i + 7] - p[i + 1], p[i + 8] - p[i + 2]);
    if (n.cross(e).normalize().y < 0.74) return 0xa08f78;
    const x = p[i], z = p[i + 2];
    if (BASES.some((o) => Math.max(Math.abs(x - o.x), Math.abs(z - o.z)) < o.half + 1.5)) return 0x7b6a4c;
    if (Math.hypot(x - SPAWN_PATCH.x, z - SPAWN_PATCH.z) + wave(x * 3, z * 3) < 7) return 0xc9a56a;
    return wave(x * 1.4 + 9, z * 1.4) > 0.5 ? 0x8fcf57 : 0x74bb4c;
  }, { material: 'grass', jitter: 0.05 });
  // Cut the opening afterwards: leaving triangles out would reshuffle every random number after them.
  const { positions, colors, ids } = b;
  for (let i = positions.length - 9; i >= 0; i -= 9) {
    if (!overHole((positions[i] + positions[i + 3] + positions[i + 6]) / 3, (positions[i + 2] + positions[i + 5] + positions[i + 8]) / 3)) continue;
    positions.splice(i, 9);
    colors.splice(i, 9);
    ids.splice(i / 3, 3);
  }
}
const SPAWN_PATCH = { x: 0, z: 0 };

function tree(b, x, z, { height = 12, radius = 0.6, decks = [], shelves = true, branches = 7 }) {
  const y0 = groundHeight(x, z);
  const lean = rnd(-0.7, 0.7), lean2 = rnd(-0.7, 0.7);
  const center = (y) => {
    const t = y / height;
    return v3(x + lean * t * t, y0 + y, z + lean2 * t * t);
  };
  const girth = (y) => radius * (1 - 0.55 * (y / height)) + radius * 0.7 * Math.exp(-Math.max(0, y) * 1.6);
  const rings = 9;
  const path = Array.from({ length: rings + 1 }, (_, i) => center(-1 + ((height + 1) * i) / rings));
  const twist = rnd(0, 6);
  b.add(tube(path, (i, a) => girth(-1 + ((height + 1) * i) / rings) * (1 + 0.1 * Math.sin(a * 4 + twist)), 10), BARK, { material: 'wood' });

  // Shelf mushrooms wind up the trunk as handholds.
  if (shelves) {
    let a = rnd(0, 6);
    for (let y = 0.7; y < height * 0.72; y += 0.5) {
      a += 0.75;
      if (decks.some((d) => Math.abs(d - y) < 0.3)) continue;
      const c = center(y), r = girth(y);
      const g = new CylinderGeometry(0.4, 0.26, 0.13, 9);
      g.translate(c.x + Math.cos(a) * r, c.y, c.z + Math.sin(a) * r);
      b.add(g, (p, i) => (Math.min(p[i + 1], p[i + 4], p[i + 7]) > c.y ? 0xe8743b : 0xf3dfb6), { material: 'wood' });
    }
  }

  let a = rnd(0, 6);
  for (let i = 0; i < branches; i++) {
    a += 2.4;
    const y = 2.4 + ((height - 3.4) * i) / branches;
    const c = center(y), len = rnd(2.2, 3.6) * (1 - 0.35 * (i / branches));
    const end = (t) => v3(c.x + Math.cos(a) * len * t, c.y + 0.7 * t * t + 0.12 * Math.sin(t * 7), c.z + Math.sin(a) * len * t);
    b.add(tube([0, 0.33, 0.66, 1].map(end), (k) => 0.19 - 0.035 * k, 7), BARK, { material: 'wood' });
    if (y > 3.5) b.leaves.push({ at: end(1.05), size: rnd(0.8, 1.25), color: LEAF[i % 4] });
  }
  const top = center(height);
  for (let i = 0; i < 6; i++) {
    b.leaves.push({ at: v3(top.x + Math.cos(i * 1.05) * 1.7, top.y + rnd(-0.6, 0.5), top.z + Math.sin(i * 1.05) * 1.7), size: rnd(1.4, 2), color: LEAF[i % 4] });
  }
  b.leaves.push({ at: top.clone().add(v3(0, 1.3, 0)), size: 2.1, color: LEAF[1] });

  for (const d of decks) {
    const c = center(d);
    const r = girth(d) + 1.7;
    const g = new CylinderGeometry(r, r - 0.12, 0.2, 12);
    g.translate(c.x, c.y, c.z);
    b.add(g, PLANK, { material: 'wood', jitter: 0.14 });
    for (let k = 0; k < 5; k++) {
      const q = k * 1.257, from = center(d - 1.3);
      b.add(tube([v3(from.x + Math.cos(q) * girth(d) * 0.6, from.y, from.z + Math.sin(q) * girth(d) * 0.6), v3(c.x + Math.cos(q) * (r - 0.35), c.y - 0.09, c.z + Math.sin(q) * (r - 0.35))], () => 0.09, 6), BARK, { material: 'wood' });
    }
  }
}

function bridge(b, from, to, sag = 0.7) {
  const length = from.distanceTo(to), count = Math.round(length / 0.62);
  const yaw = Math.atan2(to.x - from.x, to.z - from.z);
  for (let i = 0; i <= count; i++) {
    const t = i / count;
    const at = from.clone().lerp(to, t);
    at.y -= sag * 4 * t * (1 - t);
    b.box([1.25, 0.1, 0.46], at, [0, yaw + rnd(-0.05, 0.05), rnd(-0.04, 0.04)], PLANK, { material: 'wood', jitter: 0.12 });
  }
  const side = v3(Math.cos(yaw), 0, -Math.sin(yaw));
  for (const s of [-0.68, 0.68]) {
    const path = Array.from({ length: 9 }, (_, i) => {
      const t = i / 8, p = from.clone().lerp(to, t).addScaledVector(side, s);
      p.y += 0.05 - sag * 4 * t * (1 - t);
      return p;
    });
    b.add(tube(path, () => 0.06, 5), 0xd9c08c, { material: 'wood' });
  }
}

function rock(b, x, z, sx, sy, sz, sink = 0.35) {
  const g = new IcosahedronGeometry(1, 2), p = g.getAttribute('position'), s = rnd(0, 50);
  for (let i = 0; i < p.count; i++) {
    const X = p.getX(i), Y = p.getY(i), Z = p.getZ(i);
    const k = 1 + 0.13 * Math.sin(3.1 * X + s) * Math.cos(2.7 * Z - s) + 0.09 * Math.sin(5.3 * Y + s * 2);
    p.setXYZ(i, X * k * sx, Y * k * sy, Z * k * sz);
  }
  g.rotateY(s);
  const y = groundHeight(x, z) + sy * (1 - 2 * sink);
  g.translate(x, y, z);
  b.add(g, (q, i) => (q[i + 1] + q[i + 4] + q[i + 7] > 3 * (y + sy * 0.55) ? MOSS : STONE), { material: 'stone', jitter: 0.1 });
}

/** A block wall along +x (rotated by yaw). Some blocks stick out as handholds. */
function wall(b, x, z, yaw, length, height, gap = () => false) {
  const y0 = groundHeight(x, z) - 0.5, bw = 1.1, bh = 0.62;
  const cols = Math.round(length / bw), rows = Math.round((height + 0.5) / bh);
  const id = b.objects.push({ material: 'stone' }) - 1;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const u = (c + 0.5 + (r % 2 ? 0.25 : -0.25)) * bw - length / 2, h = (r + 0.5) * bh;
      if (gap(u, h - 0.5)) continue;
      if (r === rows - 1 && rnd() < 0.35) continue;
      const out = rnd() < 0.24 ? rnd(-0.16, 0.16) : 0;
      const at = v3(x + Math.cos(yaw) * u + Math.sin(yaw) * out, y0 + h, z - Math.sin(yaw) * u + Math.cos(yaw) * out);
      b.box([bw - 0.02, bh - 0.02, 0.55], at, [0, yaw, 0], rnd() < 0.2 ? MOSS : STONE, { object: id, jitter: 0.12 });
    }
  }
}

function pillar(b, x, z, height, radius = 0.6) {
  const y = groundHeight(x, z);
  const shaft = new CylinderGeometry(radius * 0.88, radius, height + 1, 8);
  shaft.translate(x, y + height / 2 - 0.5, z);
  b.add(shaft, STONE);
  b.box([radius * 2.5, 0.25, radius * 2.5], v3(x, y + height + 0.1, z), [0, rnd(0, 1), 0], 0xb7b2a2);
}

/** Closed solid between two radii over an arc. outer(y, angle) and top(angle) may vary. */
function arc(from, to, inner, outer, bottom, top) {
  const n = Math.max(2, Math.ceil((to - from) / 0.16)), rows = 7, pos = [];
  const at = (i, j, k) => {
    const a = from + ((to - from) * i) / n, y = bottom + (top(a) - bottom) * (j / rows) ** 1.4, r = k ? outer(y, a) : inner;
    return v3(Math.cos(a) * r, y, Math.sin(a) * r);
  };
  const quad = (a, b, c, d) => pos.push(...a, ...c, ...b, ...a, ...d, ...c);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < rows; j++) {
      quad(at(i, j, 1), at(i + 1, j, 1), at(i + 1, j + 1, 1), at(i, j + 1, 1));
      quad(at(i, j, 0), at(i, j + 1, 0), at(i + 1, j + 1, 0), at(i + 1, j, 0));
    }
    quad(at(i, rows, 0), at(i, rows, 1), at(i + 1, rows, 1), at(i + 1, rows, 0));
    quad(at(i, 0, 0), at(i + 1, 0, 0), at(i + 1, 0, 1), at(i, 0, 1));
  }
  for (let j = 0; j < rows; j++) {
    quad(at(n, j, 0), at(n, j + 1, 0), at(n, j + 1, 1), at(n, j, 1));
    quad(at(0, j, 0), at(0, j, 1), at(0, j + 1, 1), at(0, j + 1, 0));
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  return g;
}

function shelf(b, x, y, z, radius = 0.36) {
  const g = new CylinderGeometry(radius, radius * 0.65, 0.13, 9);
  g.translate(x, y, z);
  b.add(g, (p, i) => (Math.min(p[i + 1], p[i + 4], p[i + 7]) > y ? 0xe8743b : 0xf3dfb6), { material: 'wood' });
}

/** The hollow stump everyone starts in: two doorways, growth rings on the floor, a computer desk, an open top. */
function stump(b) {
  const { inner, outer, height, doors, doorHalf, doorHeight, floor } = STUMP;
  const rim = (a) => height + 0.22 * Math.sin(a * 5) + 0.14 * Math.sin(a * 11 + 1);
  const bark = (y, a) => outer + 0.85 * Math.exp(-Math.max(0, y) * 2) * (0.55 + 0.45 * Math.sin(a * 9)) + 0.07 * Math.sin(a * 23);
  const color = (p, i) => {
    const r = Math.max(Math.hypot(p[i], p[i + 2]), Math.hypot(p[i + 3], p[i + 5]), Math.hypot(p[i + 6], p[i + 8]));
    if (r < inner + 0.01) return 0xb98350;
    return Math.min(p[i + 1], p[i + 4], p[i + 7]) > height - 0.5 && Math.min(Math.hypot(p[i], p[i + 2]), Math.hypot(p[i + 3], p[i + 5]), Math.hypot(p[i + 6], p[i + 8])) < inner + 0.01 ? 0xe2bd84 : BARK;
  };
  const [right, left] = doors, turn = Math.PI * 2;
  b.add(arc(right + doorHalf, left - doorHalf, inner, bark, -0.5, rim), color, { material: 'wood' });
  b.add(arc(left + doorHalf, right - doorHalf + turn, inner, bark, -0.5, rim), color, { material: 'wood' });
  for (const d of doors) b.add(arc(d - doorHalf, d + doorHalf, inner, bark, doorHeight, rim), color, { material: 'wood' });
  for (let ring = 0; ring < 6; ring++) {
    const r0 = Math.max(0.01, (ring * (inner + 0.1)) / 6), r1 = ((ring + 1) * (inner + 0.1)) / 6;
    b.add(arc(0, turn, r0, () => r1, -0.3, () => floor), ring % 2 ? 0xc99a62 : 0xe0b97f, { material: 'wood', jitter: 0.05 });
  }
  for (let i = 0; i < 7; i++) {
    const a = i % 2 ? 1.33 : 1.8, y = 0.55 + i * 0.42;
    shelf(b, Math.cos(a) * (inner - 0.06), y, Math.sin(a) * (inner - 0.06));
    for (const o of [3.55, 5.85]) {
      const c = o + (i % 2 ? 0.07 : -0.07);
      shelf(b, Math.cos(c) * (bark(y, c) + 0.05), y, Math.sin(c) * (bark(y, c) + 0.05));
    }
  }

  const [kx, ky, kz] = COMPUTER.keyboard, { tilt } = COMPUTER, [sx, sy, sz] = COMPUTER.screen, [sw, sh] = COMPUTER.screenSize;
  const sunk = v3(0, 0, -0.065).applyEuler(new Euler(tilt, 0, 0));
  b.box([1.3, 0.09, 0.72], v3(0, 0.36, -2.28), [0, 0, 0], PLANK, { material: 'wood' });
  for (const x of [-0.55, 0.55]) b.box([0.12, 0.32, 0.5], v3(x, 0.17, -2.28), [0, 0, 0], BARK, { material: 'wood' });
  const up = v3(0, 0.037, 0).applyEuler(new Euler(tilt, 0, 0)); // the row of game modes sits above the letters
  b.box([0.82, 0.42, 0.07], v3(kx, ky + sunk.y + up.y, kz + sunk.z + up.z), [tilt, 0, 0], 0xcfc6ae, { jitter: 0.02 });
  b.box([sw + 0.12, sh + 0.12, 0.3], v3(sx, sy, sz - 0.156), [0, 0, 0], 0xcfc6ae, { jitter: 0.02 });
  b.box([0.3, 0.32, 0.22], v3(0, 0.52, -2.45), [0, 0, 0], 0xb5ab92, { jitter: 0.02 });
}

/** A low stone for every weapon to stand on. */
function plinths(b) {
  for (const { x, z, angle } of PLINTHS) {
    const y = groundHeight(x, z), g = new CylinderGeometry(0.17, 0.23, 0.62, 7);
    g.rotateY(-angle);
    g.translate(x, y + 0.05, z);
    b.add(g, STONE);
  }
}

// Two lamps under the ceiling of the wardrobe, and how far down daylight reaches.
export const LAMPS = [[-2.5, WARDROBE.ceiling - 0.28, 23.6], [2.5, WARDROBE.ceiling - 0.28, 23.6], [0, WARDROBE.ceiling - 0.28, 18]].map((at) => v3(...at));

/** The room under the meadow. Its walls have many corners, because light is stored in corners. */
function wardrobe(b) {
  const { hole, floor, ceiling, half, front, back } = WARDROBE, wall = 0.4, step = TERRAIN.size / TERRAIN.cells, inner = hole.x - 0.15, edge = 0.28;
  const slab = ([x0, y0, z0], [x1, y1, z1], color, segments = [1, 1, 1], options) => {
    const g = new BoxGeometry(x1 - x0, y1 - y0, z1 - z0, ...segments);
    g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    b.add(g, color, options);
  };
  const highest = (...points) => Math.max(...points.map(([x, z]) => groundHeight(x, z)));

  // Down: a step at the top, then planks.
  const top = highest([-inner, hole.from], [0, hole.from], [inner, hole.from]) + 0.02, start = hole.from + 0.15, run = front + 0.5 - start, fall = top - floor;
  slab([-hole.x - 0.35, top - 1.6, hole.from - 0.35], [hole.x + 0.35, top, start], STONE);
  const angle = Math.atan2(fall, run), length = Math.hypot(run, fall), planks = 22, ramp = new BoxGeometry(inner * 2 + 0.2, 0.4, length, 3, 1, planks);
  ramp.applyMatrix4(new Matrix4().makeRotationX(angle).setPosition(0, (top + floor) / 2 - 0.2 * Math.cos(angle), start + run / 2 - 0.2 * Math.sin(angle)));
  b.add(ramp, (p, i) => (Math.floor(((Math.max(p[i + 2], p[i + 5], p[i + 8]) - start) / run) * planks - 0.05) % 2 ? PLANK : 0xa06f42), { material: 'wood', jitter: 0.05 });
  for (const s of [-1, 1]) {
    const across = [s * inner, s * (inner + 0.5)].sort((p, q) => p - q);
    for (let z = hole.from; z < hole.to - 0.1; z += step) {
      const x = s * (hole.x + 0.35);
      slab([across[0], floor - 0.3, z], [across[1], highest([x, z], [x, z + step], [s * hole.x, z], [s * hole.x, z + step]) + edge, z + step], STONE, [1, 5, 1]);
    }
    slab([across[0], floor - 0.3, hole.to], [across[1], ceiling, front], STONE, [1, 4, 2]);
  }
  slab([-inner - 0.5, ceiling, hole.to - 0.1], [inner + 0.5, highest([-hole.x, hole.to], [0, hole.to], [hole.x, hole.to]) + edge, hole.to + 0.35], STONE);

  slab([-half - wall, floor - 0.4, front - wall], [half + wall, floor, back + wall], (p, i) => (Math.abs(p[i] + p[i + 3] + p[i + 6]) / 3 < 1.3 ? 0x74403a : CONCRETE), [10, 1, 10]);
  slab([-half - wall, ceiling, hole.to + 0.3], [half + wall, ceiling + 0.45, back + wall], CONCRETE, [9, 1, 9]);
  for (const s of [-1, 1]) {
    const [x0, x1] = [s * half, s * (half + wall)].sort((p, q) => p - q), [d0, d1] = [s * inner, s * half].sort((p, q) => p - q);
    slab([x0, floor, front - wall], [x1, ceiling, back + wall], CONCRETE, [1, 4, 9]);
    slab([d0, floor, front - wall], [d1, ceiling, front], CONCRETE, [3, 4, 1]);
    slab([s * hole.x - 0.13 + s * 0.45, top - 1, hole.from - 0.3], [s * hole.x + 0.13 + s * 0.45, top + 3.2, hole.from - 0.04], BARK, [1, 1, 1], { material: 'wood' });
  }
  slab([-half, floor, back], [half, ceiling, back + wall], CONCRETE, [9, 4, 1]);
  slab([-hole.x - 0.9, top + 2.75, hole.from - 0.36], [hole.x + 0.9, top + 3.45, hole.from - 0.3], PLANK, [1, 1, 1], { material: 'wood' });

  // The mirror's frame and the stands.
  const { w, h, y, z } = MIRROR, rim = 0.12;
  for (const s of [-1, 1]) {
    slab([s * (w / 2 + rim / 2) - rim / 2, y - h / 2 - rim, z - 0.06], [s * (w / 2 + rim / 2) + rim / 2, y + h / 2 + rim, back], PLANK, [1, 1, 1], { material: 'wood' });
    slab([-w / 2, y + s * (h / 2 + rim / 2) - rim / 2, z - 0.06], [w / 2, y + s * (h / 2 + rim / 2) + rim / 2, back], PLANK, [1, 1, 1], { material: 'wood' });
  }
  for (const at of STANDS) {
    const g = new CylinderGeometry(0.12, 0.17, at.top - floor + 0.05, 8);
    g.translate(at.x, (at.top + floor - 0.05) / 2, at.z);
    b.add(g, STONE);
  }
}

const CONCRETE = 0x84857d, SAND = 0x9b8a63, OLIVE = 0x4f5a37, RUST = 0x6e4a33, IRON = 0x50565a;

/** A small army post on a concrete pad: bunker, sandbags, crates, a mast and a watchtower to climb. */
function base(b, { x, y, z, half }, turn) {
  const quarter = (turn * Math.PI) / 2, c = Math.round(Math.cos(quarter)), s = Math.round(Math.sin(quarter));
  const put = (size, dx, dy, dz, color, options = {}) => b.box(size, v3(x + c * dx + s * dz, y + dy, z - s * dx + c * dz), [0, quarter + (options.yaw ?? 0), 0], color, options);
  put([half * 2, 2.6, half * 2], 0, -1.3, 0, CONCRETE, { jitter: 0.05 });
  // Bunker: three walls, a doorway, a firing slit, a roof.
  const w = half * 1.25, d = half * 0.95, bz = -half + d / 2 + 0.1;
  put([w, 2, 0.3], 0, 1, bz - d / 2 + 0.15, CONCRETE);
  for (const side of [-1, 1]) put([0.3, 2, d - 0.6], (side * (w - 0.3)) / 2, 1, bz, CONCRETE);
  put([w * 0.32, 2, 0.3], -w * 0.34, 1, bz + d / 2 - 0.15, CONCRETE);
  put([w * 0.32, 0.9, 0.3], w * 0.34, 0.45, bz + d / 2 - 0.15, CONCRETE);
  put([w * 0.32, 0.55, 0.3], w * 0.34, 1.725, bz + d / 2 - 0.15, CONCRETE);
  put([w * 0.36, 0.3, 0.3], 0, 1.85, bz + d / 2 - 0.15, CONCRETE);
  put([w + 0.5, 0.3, d + 0.5], 0, 2.15, bz, 0x6f7068);
  // Table for the band-aids, in the middle of the pad.
  b.box([1.3, 0.09, 0.6], v3(x, y + 0.76, z + 0.4), [0, 0, 0], OLIVE, { material: 'wood' });
  for (const side of [-0.55, 0.55]) b.box([0.1, 0.72, 0.5], v3(x + side, y + 0.36, z + 0.4), [0, 0, 0], IRON);
  // Sandbags along the front.
  for (let row = 0; row < 3; row++) for (let i = 0; i < 6 - row; i++) put([0.72, 0.26, 0.42], -half + 0.75 + i * 0.76 + row * 0.38, 0.13 + row * 0.25, half - 0.5, SAND, { yaw: ((i * 7 + row * 3) % 5) * 0.03 - 0.06 });
  put([1, 0.9, 1], half - 0.8, 0.45, half - 1.2, OLIVE, { material: 'wood' });
  put([0.8, 0.7, 0.8], half - 0.8, 1.25, half - 1.2, OLIVE, { material: 'wood', yaw: 0.3 });
  put([0.9, 0.8, 0.9], -half + 0.7, 0.4, 0.9, OLIVE, { material: 'wood', yaw: 0.1 });
  for (const dx of [0, 0.62]) {
    const barrel = new CylinderGeometry(0.28, 0.28, 0.85, 9);
    barrel.translate(x + c * (half - 0.5 - dx) + s * 0.3, y + 0.42, z - s * (half - 0.5 - dx) + c * 0.3);
    b.add(barrel, RUST);
  }
  // Watchtower on the bunker roof with rungs up its side.
  const tx = w * 0.18, tz = bz - 0.1;
  for (const a of [-0.8, 0.8]) for (const e of [-0.8, 0.8]) put([0.14, 3.4, 0.14], tx + a, 4, tz + e, IRON);
  put([2, 0.14, 2], tx, 4.3, tz, OLIVE, { material: 'wood' });
  put([2.3, 0.14, 2.3], tx, 5.75, tz, 0x3d4530, { material: 'wood' });
  for (const e of [-0.95, 0.95]) put([2, 0.5, 0.08], tx, 4.62, tz + e, OLIVE, { material: 'wood' });
  for (let i = 0; i < 9; i++) put([0.62, 0.1, 0.34], -w / 2 - 0.14 + (i > 3 ? w * 0.18 + 0.5 : 0), 0.4 + i * 0.45, bz + (i % 2 ? 0.22 : -0.22), IRON);
  put([0.09, 5.5, 0.09], half - 0.4, 2.75, -half + 0.4, IRON);
  put([0.05, 0.05, 1.3], half - 0.4, 5.2, -half + 0.4, IRON);
}

const PRISON_COLORS = { wall: 0x7a7d7b, brick: 0x7b5a4b, steel: 0x4a5258, wood: 0x6b5a42, dark: 0x3c4246, roof: 0x55585a };

function prison(b) {
  const flat = (w, h, d, at, color, cells) => {
    const g = new BoxGeometry(w, h, d, cells, 1, cells);
    g.translate(...at);
    b.add(g, color, { jitter: 0.05 });
  };
  flat(68, 1, 68, [0, PRISON_Y - 0.5, 0], (p, i) => (Math.max(Math.abs(p[i]), Math.abs(p[i + 2])) > 21 ? 0x4c5340 : 0x6d6e68), 40);
  for (const [w, d, x, z] of [[68, 1, 0, -33], [68, 1, 0, 33], [1, 65, -33, 0], [1, 65, 33, 0]]) b.box([w, 11, d], v3(x, PRISON_Y + 5.5, z), [0, 0, 0], 0x3a4233);
  const size = v3();
  for (const { min, max, kind } of BOXES) {
    size.set(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
    // Large faces get more corners, so light and shadow fall on them properly.
    const cells = (n) => Math.max(1, Math.min(14, Math.round(n / 2.4)));
    const g = new BoxGeometry(size.x, size.y, size.z, cells(size.x), cells(size.y), cells(size.z));
    g.translate((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
    b.add(g, PRISON_COLORS[kind], { material: kind === 'wood' ? 'wood' : 'stone', jitter: kind === 'brick' ? 0.12 : 0.06 });
  }
}

/** A ring around the middle with this cross-section: [radius, height], going around it so that the solid is on the left. */
function ring(b, profile, color, options) {
  const g = new LatheGeometry([...profile, profile[0]].map(([r, y]) => new Vector2(r, y)), 48);
  g.translate(0, ARENA_Y, 0);
  g.deleteAttribute('normal');
  b.add(g, color, options);
}

function arena(b) {
  const SANDY = 0xa8906a, WALLS = 0x8d8778, Y = ARENA_Y, { radius, stand, outer } = ARENA;
  const floor = [];
  const spot = (r, a) => [Math.cos(a) * r, Y, Math.sin(a) * r];
  for (let i = 0, rings = 14, n = 56; i < rings; i++) for (let k = 0; k < n; k++) {
    const r0 = (i / rings) * (radius + 0.6), r1 = ((i + 1) / rings) * (radius + 0.6), a = (k / n) * Math.PI * 2, c = ((k + 1) / n) * Math.PI * 2;
    if (i) floor.push(...spot(r0, a), ...spot(r0, c), ...spot(r1, c));
    floor.push(...spot(r0, a), ...spot(r1, c), ...spot(r1, a));
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(floor), 3));
  b.add(g, (p, i) => {
    const r = Math.hypot(p[i], p[i + 2]);
    return r < 9 ? 0x7f7a6c : wave(p[i] * 1.7, p[i + 2] * 1.7) > 0.95 ? 0x8c6650 : SANDY; // old blood
  }, { material: 'grass', jitter: 0.06 });
  // The wall and three rows to watch from.
  ring(b, [[outer, -1], [outer, 15], [outer - 1, 15], [outer - 1, stand + 1.8], [47.5, stand + 1.8], [47.5, stand + 0.9], [44, stand + 0.9], [44, stand], [radius, stand], [radius, 5.4], [radius, 2.7], [radius, -1]], (p, i) => (Math.min(p[i + 1], p[i + 4], p[i + 7]) > Y + stand - 0.01 ? 0x9a9384 : WALLS), { jitter: 0.1 });

  // The middle: steps up to a throne of a rock.
  for (const [r, h] of [[6, 1.1], [4, 2.3], [2, 3.7]]) {
    const step = new CylinderGeometry(r - 0.25, r, h + 0.5, 12, 2);
    step.translate(0, Y + h / 2 - 0.25, 0);
    b.add(step, STONE, { jitter: 0.1 });
  }
  PILLARS.forEach(({ x, z, angle }, i) => {
    const tall = i % 2 ? 6.5 : 5, shaft = new CylinderGeometry(0.75, 0.95, tall + 0.5, 9, 3);
    shaft.translate(x, Y + tall / 2 - 0.25, z);
    b.add(shaft, WALLS);
    b.box([2.3, 0.3, 2.3], v3(x, Y + tall + 0.1, z), [0, -angle, 0], 0xb7b2a2);
    for (let y = 0.8, k = 0; y < tall - 0.6; y += 0.55, k++) shelf(b, x + Math.cos(angle + 2.6 + (k % 2) * 0.5) * 0.98, Y + y, z + Math.sin(angle + 2.6 + (k % 2) * 0.5) * 0.98);
    // Beams from pillar to pillar to swing along.
    const next = PILLARS[(i + 1) % PILLARS.length];
    if (i % 2 === 0) b.add(tube([v3(x, Y + 3.2, z), v3(next.x, Y + 3.2, next.z)], () => 0.17, 7), BARK, { material: 'wood' });
  });
  // Cover: low walls, crates, and platforms with a ramp.
  for (let i = 0; i < 10; i++) {
    const a = ((i + 0.5) / 10) * Math.PI * 2, x = Math.cos(a), z = Math.sin(a);
    if (i % 2) {
      b.box([0.6, 1.5, 5], v3(x * 20.5, Y + 0.7, z * 20.5), [0, -a, 0], 0x7b7466);
      b.box([1.3, 1.3, 1.3], v3(x * 27, Y + 0.6, z * 27), [0, a * 3, 0], PLANK, { material: 'wood' });
      b.box([1.1, 1.1, 1.1], v3(x * 27 - z * 1.6, Y + 0.5, z * 27 + x * 1.6), [0, a, 0], PLANK, { material: 'wood' });
    } else {
      b.box([3.6, 2.3, 4], v3(x * 23.5, Y + 1.05, z * 23.5), [0, -a, 0], 0x6e695d);
      b.box([4.8, 0.3, 2.4], v3(x * 19.75, Y + 0.95, z * 19.75), [0, -a, 0.5], PLANK, { material: 'wood' });
    }
  }
  const { boxes, half, deep, height, wall: t, door, lintel, table } = START;
  for (let i = 0; i < boxes; i++) {
    const { yaw } = boxAt(i), paint = i % 2 ? 0x6b3a30 : 0x46525a;
    const put = (w, h, d, across, y, back, color, options) => {
      const { x, z } = inBox(i, across, back);
      b.box([w, h, d], v3(x, Y + y + h / 2, z), [0, yaw, 0], color, options);
    };
    for (const s of [-1, 1]) {
      put(t, height, deep * 2 + t * 2, s * (half + t / 2), 0, 0, paint);
      put(half - door, height, t, s * (half + door) / 2, 0, -deep - t / 2, paint);
    }
    put(half * 2, height, t, 0, 0, deep + t / 2, paint);
    put(door * 2, height - lintel, t, 0, lintel, -deep - t / 2, paint);
    put(half * 2 + t * 2 + 0.3, t, deep * 2 + t * 2 + 0.3, 0, height, 0, 0x3a3f42);
    put(half * 2, 0.12, 0.8, 0, table - 0.12, deep - 0.4, PLANK, { material: 'wood' });
    for (const s of [-1, 1]) put(0.14, table - 0.12, 0.6, s * (half - 0.2), 0, deep - 0.4, BARK, { material: 'wood' });
  }
}

/** The pane that keeps those who watch out of the fight, and everything that flies out of the stands. */
function pane(b) {
  const { radius, stand, glass } = ARENA;
  ring(b, [[radius + 0.3, stand - 0.1], [radius + 0.3, glass], [radius, glass], [radius, stand - 0.1]], 0xffffff, { jitter: 0 });
}

/** Pure geometry, so it can be tested without a browser. The other maps start at triangles `prisonAt` and `arenaAt`, the arena's pane at `paneAt`. */
export function buildWorld() {
  seed = 20261;
  const b = new Builder();
  terrain(b);

  // The great tree in the middle, joined to its neighbors by bridges.
  tree(b, 0, -7, { height: 17, radius: 1.35, decks: [4.6, 10], branches: 9 });
  tree(b, -15, -5, { height: 12, radius: 0.75, decks: [4.2] });
  tree(b, 14, -4, { height: 12, radius: 0.75, decks: [5.2] });
  tree(b, 7, -19, { height: 13, radius: 0.8, decks: [6.6] });
  tree(b, -10, -18, { height: 11, radius: 0.6 });
  tree(b, -21, 7, { height: 12, radius: 0.65 });
  tree(b, -9, 19, { height: 10, radius: 0.55 });
  tree(b, 8, 19, { height: 11, radius: 0.6, decks: [3.6] });
  tree(b, 11.5, 21.5, { height: 10, radius: 0.5, shelves: false });
  tree(b, 22, 14, { height: 12, radius: 0.7 });
  tree(b, -26, -15, { height: 11, radius: 0.65 });
  tree(b, 27, -15, { height: 9, radius: 0.55, branches: 6 });

  const deck = (x, z, y, tx, tz, r) => {
    const a = Math.atan2(tz - z, tx - x);
    return v3(x + Math.cos(a) * r, groundHeight(x, z) + y + 0.02, z + Math.sin(a) * r);
  };
  bridge(b, deck(0, -7, 4.6, -15, -5, 2.8), deck(-15, -5, 4.2, 0, -7, 2.2));
  bridge(b, deck(0, -7, 4.6, 14, -4, 2.8), deck(14, -4, 5.2, 0, -7, 2.2));
  bridge(b, deck(0, -7, 10, 7, -19, 2.4), deck(7, -19, 6.6, 0, -7, 2.2), 0.9);
  bridge(b, deck(14, -4, 5.2, 18, -8, 2.2), v3(18.4, MESA.h + 0.12, -8.6), 0.15);

  // Slick chute off the mesa: hands barely grip it.
  const chute = Array.from({ length: 8 }, (_, i) => {
    const t = i / 7;
    const x = 24 + 3 * Math.sin(t * 2.4), z = -5.6 + 12 * t;
    return { x, z, y: MESA.h + 0.05 - (MESA.h - groundHeight(27, 6.4) - 0.15) * smooth(0, 1, t) };
  });
  const slab = [];
  for (let i = 0; i + 1 < chute.length; i++) {
    const section = (c) => [[-1.35, 0.5], [-0.8, 0.02], [0.8, 0.02], [1.35, 0.5], [1.35, -0.7], [-1.35, -0.7]].map(([dx, dy]) => [c.x + dx, c.y + dy, c.z]);
    const p = section(chute[i]), q = section(chute[i + 1]);
    for (let s = 0; s < 6; s++) {
      const n = (s + 1) % 6;
      slab.push(...p[s], ...q[s], ...q[n], ...p[s], ...q[n], ...p[n]);
    }
    const cap = (r, flip) => {
      for (const [x, y, z] of [[0, 1, 5], [1, 4, 5], [1, 2, 4], [2, 3, 4]]) slab.push(...r[x], ...(flip ? r[z] : r[y]), ...(flip ? r[y] : r[z]));
    };
    if (i === 0) cap(p, false);
    if (i + 2 === chute.length) cap(q, true);
  }
  const slide = new BufferGeometry();
  slide.setAttribute('position', new BufferAttribute(new Float32Array(slab), 3));
  b.add(slide, 0x6fc7dd, { material: 'slick', slip: 0.6 });

  // Ruins: a narrow corridor for wall bouncing, a gate, and pillars of rising height.
  wall(b, -21, 21.6, 0.25, 10, 5.5);
  wall(b, -20.5, 23.5, 0.25, 10, 5.5);
  wall(b, -14, 13.5, 1.15, 7.7, 4.4, (u, h) => Math.abs(u) < 1.2 && h < 2.4);
  b.box([3.6, 0.45, 0.9], v3(-14, groundHeight(-14, 13.5) + 2.75, 13.5), [0, 1.15, 0], 0xb7b2a2);
  [[-7, 11, 1], [-9.4, 9, 1.7], [-12, 7.2, 2.5], [-14.8, 5.2, 3.2], [-17.6, 3, 4]].forEach(([x, z, h]) => pillar(b, x, z, h));
  // Beams to swing over between the corridor walls and the gate.
  for (const t of [-3, 0, 3]) {
    const x = -20.75 + Math.cos(0.25) * t, z = 22.55 - Math.sin(0.25) * t;
    const y = groundHeight(x, z) + 3.6;
    b.add(tube([v3(x - 0.35, y, z - 1.35), v3(x + 0.35, y, z + 1.35)], () => 0.13, 7), BARK, { material: 'wood' });
  }

  // A hollow log and a rock tunnel to crawl through.
  const log = Array.from({ length: 6 }, (_, i) => {
    const x = 7.5 + i * 1.7, z = 7 + i * 0.7;
    return v3(x, groundHeight(x, z) + 0.95, z);
  });
  b.add(tube(log, (i, a) => 1.3 + 0.07 * Math.sin(a * 5 + i), 12, 1.05), BARK, { material: 'wood' });
  const cave = Array.from({ length: 11 }, (_, i) => {
    const t = i / 10, x = -7 + 19 * t, z = -28.5 + 3.2 * Math.sin(t * Math.PI);
    return v3(x, groundHeight(x, z) + 0.7, z);
  });
  b.add(tube(cave, (i, a) => 2.9 + 0.5 * Math.sin(a * 3 + i * 1.7) + 0.3 * Math.sin(a * 5 - i), 12, 1.75), STONE, { jitter: 0.1 });

  [
    [9.4, 2, 1.2, 0.9, 1.1], [-9.6, 1.4, 1.5, 1.2, 1.3], [-4, 14, 1, 0.8, 1.2], [6, 13.5, 1.1, 0.7, 1.3], [17, 3, 1.9, 1.7, 1.6], [19.5, 5.5, 1.3, 1, 1.4],
    [-8, -11, 1.4, 1.1, 1.7], [-6, -13.5, 1, 0.8, 1], [-19, -11, 2.2, 2, 1.9], [-21.5, -8.5, 1.4, 1.2, 1.3], [1, -15, 1.6, 1.4, 1.4], [13, -13, 2, 2.2, 1.8],
    [-28, 2, 2.6, 2.8, 2.3], [-30, 12, 2, 2.2, 2.4], [2, 27, 2.8, 2.6, 2.4], [-2, 30, 2, 1.9, 2.2], [17, 25, 2.2, 2.4, 2], [30, 4, 2.6, 2.8, 2.6],
    [-15, -27, 2.4, 2.6, 2.2], [18, -26, 2.4, 2.2, 2.6], [31, 12, 1.7, 1.5, 1.6], [-3, -24, 1.3, 1.1, 1.4],
  ].forEach((r) => rock(b, ...r));

  // Floating-height stepping logs around the east side.
  [[3.5, 22.5, 1.4], [5.5, 24.5, 2.3], [24, 20, 1.5], [26.5, 17.5, 2.4], [28, 14.5, 3.2]].forEach(([x, z, h]) => {
    const y = groundHeight(x, z);
    b.add(tube([v3(x, y - 0.5, z), v3(x, y + h, z)], () => 0.55, 9), (p, i) => (Math.min(p[i + 1], p[i + 4], p[i + 7]) > y + h - 0.01 ? 0xe2bd84 : BARK), { material: 'wood' });
  });

  // Last, so changing them never reshuffles the forest.
  stump(b);
  plinths(b);
  BASES.forEach((at, i) => base(b, at, [0, 2, 1][i]));
  wardrobe(b);
  const prisonAt = b.positions.length / 9;
  prison(b);
  const arenaAt = b.positions.length / 9;
  arena(b);
  const paneAt = b.positions.length / 9;
  pane(b);

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(b.positions), 3));
  geometry.setAttribute('objectId', new BufferAttribute(new Uint16Array(b.ids), 1));
  return { collision: new CollisionWorld(geometry, b.objects), positions: b.positions, colors: b.colors, leaves: b.leaves, prisonAt, arenaAt, paneAt };
}

/** Most of the color washed out. */
function drab(r, g, b) {
  const grey = 0.3 * r + 0.59 * g + 0.11 * b;
  return [r, g, b].map((v) => (grey + (v - grey) * 0.36) * 0.74);
}

function bakeLight({ collision, positions, colors, leaves }) {
  const ray = new Ray(v3(), SUN), o = v3(), n = v3(), a = v3(), b = v3(), c = v3();
  const lit = new Map(); // shared vertices cast one shadow ray
  const sunlight = (x, y, z) => {
    const key = Math.round((x + 60) * 50) * 2 ** 26 + Math.round((y + 20) * 50) * 2 ** 13 + Math.round((z + 60) * 50);
    let s = lit.get(key);
    if (s !== undefined) return s;
    o.set(x, y, z).addScaledVector(SUN, 0.04);
    ray.origin.copy(o);
    s = collision.bvh.raycastFirst(ray, FrontSide, 0, y < -30 ? 14 : 34) ? 0 : 1; // the forest hangs over the prison, and the arena over both
    for (let i = 0; s > 0.25 && y > -30 && i < leaves.length; i++) {
      a.subVectors(leaves[i].at, o);
      const along = a.dot(SUN);
      if (along > 0 && a.lengthSq() - along * along < leaves[i].size ** 2 * 0.8) s = 0.25;
    }
    lit.set(key, s);
    return s;
  };
  const out = new Float32Array(colors.length), { hole, ceiling, half } = WARDROBE;
  /** Below ground the sky fades away and lamps take over. Returns the share of the sky and fills `glow`. */
  const glow = [0, 0, 0], lanterns = Array.from({ length: START.boxes }, (_, i) => v3(boxAt(i).x, ARENA_Y + START.height - 0.35, boxAt(i).z));
  const indoors = (x, y, z) => {
    glow.fill(0);
    if (y > 40) {
      // A lamp in every box of the arena.
      const near = y < ARENA_Y + START.height + 0.01 && lanterns.find((at) => Math.hypot(at.x - x, at.z - z) < 2.6);
      if (!near) return 1;
      const d = o.subVectors(near, a.set(x, y, z)).lengthSq(), lamp = (Math.max(0, o.dot(n) / Math.sqrt(d)) + 0.1) / (1 + d * 0.3);
      [1, 0.78, 0.5].forEach((v, i) => (glow[i] = v * lamp * 0.95));
      return 1;
    }
    if (y > -0.5 || y < -30 || Math.abs(x) > half + 0.5 || z < hole.from - 0.4 || z > WARDROBE.back + 0.5) return 1;
    let lamp = 0;
    for (const at of LAMPS) {
      o.subVectors(at, a.set(x, y, z));
      const d = o.lengthSq();
      lamp += (Math.max(0, o.dot(n) / Math.sqrt(d)) + 0.12) / (1 + d * 0.3);
    }
    [1, 0.78, 0.5].forEach((v, i) => (glow[i] = v * lamp * 2.1));
    return 0.12 + 0.88 * (1 - smooth(-0.6, ceiling - 1.6, y)) * (1 - smooth(hole.to - 1, hole.to + 1.5, z));
  };
  for (let i = 0; i < positions.length; i += 9) {
    a.fromArray(positions, i);
    b.fromArray(positions, i + 3);
    c.fromArray(positions, i + 6);
    n.copy(c).sub(b).cross(o.copy(a).sub(b)).normalize();
    const sun = Math.max(0, n.dot(SUN));
    const sky = 0.5 + 0.5 * n.y;
    for (let k = 0; k < 9; k += 3) {
      const s = sun > 0 ? 0.42 * sun * sunlight(positions[i + k], positions[i + k + 1], positions[i + k + 2]) : 0;
      const rgb = [colors[i + k], colors[i + k + 1], colors[i + k + 2]];
      const [r, g, bl] = positions[i + 1] > 40 ? rgb : drab(...rgb).map((v) => (positions[i + 1] < -30 ? v * 1.5 : v)); // grey prison walls need more light
      const open = indoors(positions[i + k], positions[i + k + 1], positions[i + k + 2]);
      out[i + k] = r * ((0.15 + 0.15 * sky) * open + s + glow[0]);
      out[i + k + 1] = g * ((0.155 + 0.17 * sky) * open + s * 0.98 + glow[1]);
      out[i + k + 2] = bl * ((0.17 + 0.19 * sky) * open + s * 0.92 + glow[2]);
    }
  }
  return out;
}

// A small tiling grain keeps depth and speed readable on otherwise flat colors.
function grainTexture() {
  const n = 64, data = new Uint8Array(n * n * 4);
  for (let i = 0; i < n * n; i++) {
    const blotch = Math.sin(((i % n) / n) * Math.PI * 4) * Math.sin((Math.floor(i / n) / n) * Math.PI * 4);
    const v = 226 + blotch * 8 + rnd(-20, 20);
    data.set([v, v, v, 255], i * 4);
  }
  const t = new DataTexture(data, n, n);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.magFilter = LinearFilter;
  t.minFilter = LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 2;
  t.colorSpace = SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}

const SECTORS = 4;

function staticMeshes({ positions, colors }, from, to, material) {
  const buckets = Array.from({ length: SECTORS * SECTORS }, () => ({ p: [], c: [], uv: [] }));
  const a = v3(), b = v3();
  for (let i = from; i < to; i += 9) {
    const cell = (k) => Math.min(SECTORS - 1, Math.max(0, Math.floor(((positions[i + k] + positions[i + k + 3] + positions[i + k + 6]) / 300 + 0.5) * SECTORS)));
    const bucket = buckets[cell(0) * SECTORS + cell(2)];
    a.fromArray(positions, i + 3).sub(b.fromArray(positions, i));
    b.fromArray(positions, i + 6).sub(new Vector3().fromArray(positions, i));
    a.cross(b);
    const ax = Math.abs(a.x), ay = Math.abs(a.y), az = Math.abs(a.z);
    const [u, w] = ay >= ax && ay >= az ? [0, 2] : ax >= az ? [2, 1] : [0, 1];
    for (let k = 0; k < 9; k += 3) {
      bucket.p.push(positions[i + k], positions[i + k + 1], positions[i + k + 2]);
      bucket.c.push(colors[i + k], colors[i + k + 1], colors[i + k + 2]);
      bucket.uv.push(positions[i + k + u] * 0.6, positions[i + k + w] * 0.6);
    }
  }
  return buckets.filter((s) => s.p.length).map((s) => {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(s.p), 3));
    g.setAttribute('color', new BufferAttribute(new Float32Array(s.c), 3));
    g.setAttribute('uv', new BufferAttribute(new Float32Array(s.uv), 2));
    const mesh = new Mesh(g, material);
    mesh.matrixAutoUpdate = false;
    return mesh;
  });
}

/** Shade a decoration by height and facing so it needs no lights. */
function shaded(geometry, low, high) {
  const g = geometry.index ? geometry.toNonIndexed() : geometry;
  g.computeVertexNormals();
  g.computeBoundingBox();
  const p = g.getAttribute('position'), n = g.getAttribute('normal'), { min, max } = g.boundingBox;
  const colors = new Float32Array(p.count * 3), c = new Color(), lo = new Color(low), hi = new Color(high);
  for (let i = 0; i < p.count; i++) {
    const facing = 0.5 + 0.5 * (n.getX(i) * SUN.x + n.getY(i) * SUN.y + n.getZ(i) * SUN.z);
    c.copy(lo).lerp(hi, 0.5 * facing + (0.5 * (p.getY(i) - min.y)) / (max.y - min.y));
    drab(c.r, c.g, c.b).forEach((v, k) => (colors[i * 3 + k] = v * 0.5));
  }
  g.setAttribute('color', new BufferAttribute(colors, 3));
  g.deleteAttribute('normal');
  g.deleteAttribute('uv');
  return g;
}

function instances(geometry, material, list) {
  const mesh = new InstancedMesh(geometry, material, list.length);
  const m = new Matrix4(), q = new Quaternion(), e = new Euler(), c = new Color();
  list.forEach(({ at, scale, yaw = 0, color }, i) => {
    mesh.setMatrixAt(i, m.compose(at, q.setFromEuler(e.set(0, yaw, 0)), scale));
    if (color !== undefined) mesh.setColorAt(i, c.set(color));
  });
  mesh.computeBoundingSphere();
  mesh.matrixAutoUpdate = false;
  return mesh;
}

/** All maps, and the materials that night dims: { forest, prison, arena, sky, materials }. */
export function createWorldView(data) {
  const view = new Group(), prison = new Group(), arena = new Group();
  const ground = new MeshBasicMaterial({ vertexColors: true, map: grainTexture() });
  const lit = { positions: data.positions, colors: bakeLight(data) };
  view.add(...staticMeshes(lit, 0, data.prisonAt * 9, ground));
  prison.add(...staticMeshes(lit, data.prisonAt * 9, data.arenaAt * 9, ground));
  arena.add(...staticMeshes(lit, data.arenaAt * 9, data.paneAt * 9, ground));
  arena.add(...staticMeshes(lit, data.paneAt * 9, data.positions.length, new MeshBasicMaterial({ color: 0xa9d4e6, transparent: true, opacity: 0.07, depthWrite: false })));

  const plain = new MeshBasicMaterial({ vertexColors: true });
  view.add(instances(shaded(new IcosahedronGeometry(1, 1), 0x6f7f78, 0xffffff), plain, data.leaves.map(({ at, size, color }) => ({ at, scale: v3(size, size * 0.72, size), yaw: rnd(0, 6), color }))));

  const blade = new BufferGeometry();
  const blades = [];
  for (let i = 0; i < 4; i++) {
    const a = i * 1.7, x = Math.cos(a), z = Math.sin(a);
    blades.push(x * 0.05 - z * 0.035, 0, z * 0.05 + x * 0.035, x * 0.05 + z * 0.035, 0, z * 0.05 - x * 0.035, x * 0.17, 0.3 + 0.05 * i, z * 0.17);
  }
  blade.setAttribute('position', new BufferAttribute(new Float32Array(blades), 3));
  const grass = [];
  while (grass.length < 1300) {
    const x = rnd(-35, 35), z = rnd(-35, 35);
    if (Math.hypot(x, z) > 35 || overHole(x, z, 0.8) || Math.hypot(x - SPAWN_PATCH.x, z - SPAWN_PATCH.z) < 7.5 || Math.abs(groundHeight(x + 0.4, z) - groundHeight(x - 0.4, z)) > 0.5) continue;
    const s = rnd(0.7, 1.4);
    grass.push({ at: v3(x, groundHeight(x, z) - 0.03, z), scale: v3(s, s, s), yaw: rnd(0, 6) });
  }
  view.add(instances(shaded(blade, 0x3f8a35, 0xa9e066), new MeshBasicMaterial({ vertexColors: true, side: DoubleSide }), grass));

  // Dead flowers around the clearing and across the meadow.
  const petals = shaded(new ConeGeometry(0.075, 0.05, 6).rotateX(Math.PI).translate(0, 0.27, 0), 0xb0b0b0, 0xffffff);
  const stem = shaded(new CylinderGeometry(0.008, 0.012, 0.25, 4).translate(0, 0.125, 0), 0x2f6a2a, 0x4f9a3e);
  const flowers = [];
  while (flowers.length < 260) {
    const a = rnd(0, 6.283), r = rnd(7.5, 30), x = Math.cos(a) * r, z = Math.sin(a) * r;
    if (overHole(x, z, 0.8) || Math.abs(groundHeight(x + 0.4, z) - groundHeight(x - 0.4, z)) > 0.4) continue;
    const s = rnd(0.7, 1.5);
    flowers.push({ at: v3(x, groundHeight(x, z) - 0.02, z), scale: v3(s, s, s), yaw: a * 5, color: [0xb8ad98, 0x9a8458, 0x8c6a62, 0x7f7787][flowers.length % 4] });
  }
  view.add(instances(mergeGeometries([petals, stem]), plain, flowers));

  // Backdrop forest on the rim, out of reach.
  const pine = mergeGeometries([
    shaded(new CylinderGeometry(0.35, 0.5, 4, 5).translate(0, 1, 0), 0x4a3322, 0x7d5638),
    shaded(new ConeGeometry(2.4, 5, 7).translate(0, 4.6, 0), 0x2c6a44, 0x58a457),
    shaded(new ConeGeometry(1.7, 4.4, 7).translate(0, 7.6, 0), 0x327549, 0x6cb75f),
  ]);
  const rim = Array.from({ length: 130 }, (_, i) => {
    const a = i * 2.39996, r = rnd(45, 49.5), s = rnd(0.8, 1.5);
    const x = Math.max(-49, Math.min(49, Math.cos(a) * r)), z = Math.max(-49, Math.min(49, Math.sin(a) * r));
    return { at: v3(x, groundHeight(x, z) - 0.3, z), scale: v3(s, s * rnd(0.9, 1.3), s), yaw: a };
  });
  view.add(instances(pine, plain, rim));

  const dome = new SphereGeometry(180, 16, 10);
  const colors = [], c = new Color(), zenith = new Color(0x262c2e);
  const p = dome.getAttribute('position');
  for (let i = 0; i < p.count; i++) c.copy(SKY).lerp(zenith, smooth(0, 0.8, p.getY(i) / 180)).toArray(colors, i * 3);
  dome.setAttribute('color', new BufferAttribute(new Float32Array(colors), 3));
  const sky = new Mesh(dome, new MeshBasicMaterial({ vertexColors: true, side: BackSide, fog: false, depthWrite: false }));
  sky.renderOrder = 1; // after the opaque world, so hidden sky pixels are never shaded
  return { forest: view, prison, arena, sky, materials: [ground, plain, sky.material] };
}
