import { Matrix4, Vector3 } from 'three';
import { TORSO_HALF } from '../../../shared/cuts.js';
import { PART } from '../../../shared/weapons.js';

// Rays are taken into each bone's resting space, so the answer is a rest-pose point, the same on every client whatever
// the pose.
const inverse = new Matrix4();
const o = new Vector3();
const d = new Vector3();
const ab = new Vector3();
const ao = new Vector3();
const point = new Vector3();

/** First body part the ray hits within `length`: { distance, part, at } or null. `reach` widens the body for blades. */
export function rayBody(model, origin, direction, length, reach = 0) {
  let best = null;
  const { capsules, pivots, nearestSkin, monster } = model.asset;
  for (const { bone, part, a, b, r } of capsules) {
    inverse.copy(model.bones[bone].matrixWorld).invert();
    o.copy(origin).applyMatrix4(inverse).add(pivots[bone]);
    d.copy(direction).transformDirection(inverse);
    // transformDirection normalizes; arms stretch only a little, so world and rest distances are treated as equal.
    const t = capsule(o, d, a, b, r + reach);
    if (t === null || t > (best?.distance ?? length)) continue;
    point.copy(o).addScaledVector(d, t);
    if (model.hidden(point)) continue;
    best = { distance: t, part, at: point.clone() };
  }
  if (!best) return null;
  best.entry = best.at.clone(); // where the blade really is; `at` is the skin next to it
  nearestSkin(best.at);
  // Snapping can step across the shoulder; keep arm hits on the arm so cuts stay sensible.
  if (!monster && best.part >= PART.armL) for (const p of [best.at, best.entry]) p.x = (best.part === PART.armL ? -1 : 1) * Math.max(TORSO_HALF + 0.03, Math.abs(p.x));
  return best;
}

/** The part of a body closest to a world point: { part, distance } from its surface, skipping what is gone. */
export function nearestPart(model, at) {
  let best = { part: null, distance: Infinity };
  for (const { bone, part, a, b, r } of model.asset.capsules) {
    if (model.hidden(point.copy(a).add(b).multiplyScalar(0.5))) continue;
    inverse.copy(model.bones[bone].matrixWorld).invert();
    o.copy(at).applyMatrix4(inverse).add(model.asset.pivots[bone]);
    ab.subVectors(b, a);
    const k = Math.min(1, Math.max(0, ao.subVectors(o, a).dot(ab) / ab.lengthSq())), distance = point.copy(a).addScaledVector(ab, k).distanceTo(o) - r;
    if (distance < best.distance) best = { part, distance };
  }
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

