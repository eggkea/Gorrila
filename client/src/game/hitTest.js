import { Matrix4, Vector3 } from 'three';
import { PART } from '../../../shared/weapons.js';
import { nearestSkin, pivotOf } from '../player/PlayerModel.js';

// Capsules around the resting body, one per bone. Rays are taken into each bone's resting space, so the answer is a
// rest-pose point, the same on every client whatever the pose.
const v = (x, y, z) => new Vector3(x, y, z);
const CAPSULES = [
  { bone: 'head', part: PART.head, a: v(0, 0.385, 0), b: v(0, 0.415, 0), r: 0.135 },
  { bone: 'torso', part: PART.torso, a: v(0, 0.03, 0), b: v(0, 0.14, 0), r: 0.135 },
  ...['L', 'R'].flatMap((s, i) => {
    const x = i ? 1 : -1, part = PART.armL + i;
    return [
      { bone: 'upper' + s, part, a: v(x * 0.15, 0.218, 0.01), b: v(x * 0.4, 0.22, 0.05), r: 0.068 },
      { bone: 'fore' + s, part, a: v(x * 0.4, 0.22, 0.05), b: v(x * 0.71, 0.223, 0.045), r: 0.058 },
      { bone: 'hand' + s, part, a: v(x * 0.73, 0.23, 0.043), b: v(x * 0.83, 0.23, 0.043), r: 0.04 },
    ];
  }),
];

const inverse = new Matrix4();
const o = new Vector3();
const d = new Vector3();
const ab = new Vector3();
const ao = new Vector3();
const point = new Vector3();

/** First body part the ray hits within `length`: { distance, part, at } or null. `reach` widens the body for blades. */
export function rayBody(model, origin, direction, length, reach = 0) {
  let best = null;
  const cut = model.damage.uCut.value;
  for (const { bone, part, a, b, r } of CAPSULES) {
    if (part === PART.head && cut.z) continue;
    inverse.copy(model.bones[bone].matrixWorld).invert();
    o.copy(origin).applyMatrix4(inverse).add(pivotOf(bone));
    d.copy(direction).transformDirection(inverse);
    // transformDirection normalizes; arms stretch only a little, so world and rest distances are treated as equal.
    const t = capsule(o, d, a, b, r + reach);
    if (t === null || t > (best?.distance ?? length)) continue;
    point.copy(o).addScaledVector(d, t);
    const limit = part === PART.armL ? cut.x : part === PART.armR ? cut.y : Infinity;
    if (Math.abs(point.x) > limit) continue;
    best = { distance: t, part, at: point.clone() };
  }
  if (!best) return null;
  const { part, at } = best;
  nearestSkin(at);
  // Snapping can step across the shoulder or neck; keep arm hits on the arm so cuts stay sensible.
  if (part >= PART.armL) at.x = Math.sign(at.x || 1) * Math.max(0.18, Math.abs(at.x));
  return best;
}

/** Distance along a unit ray to a capsule (0 when starting inside), or null. */
function capsule(origin, dir, a, b, r) {
  ab.subVectors(b, a);
  ao.subVectors(origin, a);
  const abab = ab.dot(ab), abd = ab.dot(dir), abo = ab.dot(ao);
  const k = Math.min(1, Math.max(0, abo / abab));
  if (ao.distanceToSquared(point.copy(ab).multiplyScalar(k)) < r * r) return 0;
  const A = abab - abd * abd, B = abab * ao.dot(dir) - abo * abd, C = abab * (ao.dot(ao) - r * r) - abo * abo;
  const disc = B * B - A * C;
  if (disc >= 0 && A > 1e-9) {
    const t = (-B - Math.sqrt(disc)) / A, along = abo + t * abd;
    if (t >= 0 && along > 0 && along < abab) return t;
  }
  let best = null;
  for (const end of [a, b]) {
    ao.subVectors(origin, end);
    const half = ao.dot(dir), q = half * half - ao.dot(ao) + r * r;
    if (q < 0) continue;
    const t = -half - Math.sqrt(q);
    if (t >= 0 && (best === null || t < best)) best = t;
  }
  return best;
}

