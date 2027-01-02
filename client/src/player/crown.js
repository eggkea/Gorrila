import { BufferAttribute, Color, ConeGeometry, IcosahedronGeometry, LatheGeometry, OctahedronGeometry, SphereGeometry, TorusGeometry, Vector2, Vector3 } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const RADIUS = 0.118, FOOT = 0.062; // around the head, and where it starts above the head's joint
const METALS = [0x7a4a24, 0x9a6530, 0xa9adb5, 0xd3d8e2, 0xd79a24, 0xffbf2e]; // tin, bronze, silver, gold
const made = new Map();

/** A part in one color. Values above 1 look as if they glow. */
export function part(geometry, color, glow = 1, at = null) {
  const g = geometry.index ? geometry.toNonIndexed() : geometry, n = g.getAttribute('position').count, c = new Color(color).multiplyScalar(glow);
  g.setAttribute('color', new BufferAttribute(new Float32Array(Array.from({ length: n * 3 }, (_, i) => [c.r, c.g, c.b][i % 3])), 3));
  g.deleteAttribute('uv');
  return at ? g.translate(...at) : g;
}

/** Parts as one accessory: { geometry, middle, bottom }. */
export function finish(parts) {
  const geometry = mergeGeometries(parts);
  geometry.computeBoundingBox();
  return { geometry, middle: geometry.boundingBox.getCenter(new Vector3()), bottom: geometry.boundingBox.min.y };
}

/**
 * The crown after this many wins, around the joint of the head. Every win adds something:
 * better metal and taller points first, then pearls, rubies, more points, sapphires, a velvet cap with arches, and from
 * the tenth on glowing shards that float above it, one more each time, in another color.
 */
export function crownFor(wins) {
  const level = Math.max(1, wins), known = made.get(level);
  if (known) return known;
  const metal = METALS[Math.min(level, METALS.length) - 1], parts = [], points = level < 6 ? 5 : 8, tall = 0.03 + 0.008 * Math.min(level, 8), band = 0.026 + 0.0015 * Math.min(level, 8);
  const top = FOOT + band, around = (i, n, r = RADIUS, turn = 0) => [Math.sin(((i + turn) / n) * Math.PI * 2) * r, Math.cos(((i + turn) / n) * Math.PI * 2) * -r]; // the first one in front
  parts.push(part(new LatheGeometry([[RADIUS, FOOT], [RADIUS + 0.007, FOOT], [RADIUS + 0.004, top], [RADIUS - 0.002, top], [RADIUS, FOOT]].map((p) => new Vector2(...p)), 24), metal));
  for (let i = 0; i < points; i++) {
    const [x, z] = around(i, points), high = tall * (i % 2 && points > 5 ? 0.72 : 1), spike = new ConeGeometry(points > 5 ? 0.03 : 0.036, high, 4);
    spike.rotateY(Math.PI / 4).scale(1, 1, 0.3).rotateY(-Math.atan2(x, -z));
    parts.push(part(spike, metal, 1, [x, top + high / 2 - 0.002, z]));
    if (level >= 4) parts.push(part(new SphereGeometry(level >= 8 ? 0.0105 : 0.008, 7, 5), level >= 8 ? 0x3f7bff : 0xfff3d6, level >= 8 ? 1.6 : 1, [x, top + high, z]));
    if (level >= 5) {
      const [a, b] = around(i, points, RADIUS + 0.007);
      parts.push(part(new OctahedronGeometry(level >= 7 ? 0.0115 : 0.009), i % 2 && level >= 8 ? 0x3f7bff : 0xe0102a, 1.7, [a, FOOT + band / 2, b]));
    }
  }
  if (level >= 7) for (const y of [FOOT + 0.002, top]) parts.push(part(new TorusGeometry(RADIUS + 0.005, 0.0035, 5, 28).rotateX(Math.PI / 2), metal, 1.15, [0, y, 0]));
  if (level >= 9) {
    parts.push(part(new SphereGeometry(RADIUS - 0.006, 14, 6, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.62, 1), 0x5c0f33, 1, [0, top - 0.01, 0]));
    for (const turn of [0, Math.PI / 2]) parts.push(part(new TorusGeometry(RADIUS - 0.002, 0.006, 5, 14, Math.PI).scale(1, 0.72, 1).rotateY(turn), metal, 1.1, [0, top - 0.006, 0]));
    parts.push(part(new IcosahedronGeometry(0.017, 0), 0xe0102a, 2, [0, top + RADIUS * 0.72 + 0.012, 0]));
  }
  const shards = Math.min(12, level - 9);
  for (let i = 0; i < shards; i++) {
    const [x, z] = around(i, shards, RADIUS + 0.035), shard = new OctahedronGeometry(0.013).scale(0.7, 1.9, 0.7);
    parts.push(part(shard, new Color().setHSL((0.55 + level * 0.13 + (level > 21 ? i / shards : 0)) % 1, 1, 0.55), 2.2, [x, top + 0.085 + (i % 2) * 0.022, z]));
  }
  const crown = finish(parts);
  made.set(level, crown);
  return crown;
}
