import { Box3, Triangle, Vector3 } from 'three';
import { MeshBVH } from 'three-mesh-bvh';

// Stand-in for the parts of Unity's Physics.SphereCast / Raycast that GorillaLocomotion relies on:
//  - an object the sphere already overlaps at the start is ignored
//  - back faces are ignored
// Unlike a stepped test these sweeps are continuous, so nothing tunnels however fast a hand moves.

// The world is static and queries are small and clustered (two hands, one body), so nearby triangles are copied
// into a few flat caches and most queries never touch the BVH.
const MARGIN = 0.3;
const STRIDE = 12; // a, b, c, unit normal
const CACHES = 6;

const box = new Box3();
const dir = new Vector3();
const p = new Vector3();
const closest = new Vector3();
const ab = new Vector3();
const ao = new Vector3();
const tri = new Triangle();
const normal = new Vector3();
const skip = new Set();
const EPS = 1e-9;

export class Hit {
  point = new Vector3();
  normal = new Vector3();
  distance = 0;
  object = null;
  copy(h) {
    this.point.copy(h.point);
    this.normal.copy(h.normal);
    this.distance = h.distance;
    this.object = h.object;
    return this;
  }
}

// Barycentric test of (x, y, z), already on the plane of the triangle at d[o].
function inTriangle(x, y, z, d, o) {
  const abx = d[o + 3] - d[o], aby = d[o + 4] - d[o + 1], abz = d[o + 5] - d[o + 2];
  const acx = d[o + 6] - d[o], acy = d[o + 7] - d[o + 1], acz = d[o + 8] - d[o + 2];
  const px = x - d[o], py = y - d[o + 1], pz = z - d[o + 2];
  const d00 = abx * abx + aby * aby + abz * abz, d01 = abx * acx + aby * acy + abz * acz, d11 = acx * acx + acy * acy + acz * acz;
  const d20 = px * abx + py * aby + pz * abz, d21 = px * acx + py * acy + pz * acz;
  const inv = 1 / (d00 * d11 - d01 * d01);
  const v = (d11 * d20 - d01 * d21) * inv, w = (d00 * d21 - d01 * d20) * inv;
  return v >= -1e-6 && w >= -1e-6 && v + w <= 1 + 1e-6;
}

const loadTriangle = (d, o) => {
  tri.a.fromArray(d, o);
  tri.b.fromArray(d, o + 3);
  tri.c.fromArray(d, o + 6);
};

// Distance along the unit ray (o, d) to the capsule a-b of radius r, or Infinity. Assumes o is outside it.
function rayCapsule(o, d, a, b, r) {
  ab.subVectors(b, a);
  ao.subVectors(o, a);
  const baba = ab.dot(ab), bard = ab.dot(d), baoa = ab.dot(ao), rdoa = d.dot(ao);
  const oaoa = ao.dot(ao);
  const qa = baba - bard * bard;
  let y = -1;
  if (qa > EPS) {
    const qb = baba * rdoa - baoa * bard;
    const h = qb * qb - qa * (baba * oaoa - baoa * baoa - r * r * baba);
    if (h < 0) return Infinity;
    const t = (-qb - Math.sqrt(h)) / qa;
    y = baoa + t * bard;
    if (y > 0 && y < baba) return t >= 0 ? t : Infinity;
  } else {
    y = bard > 0 ? 0 : baba; // ray runs along the axis: only the near cap matters
  }
  ao.subVectors(o, y <= 0 ? a : b);
  const cb = d.dot(ao);
  const h = cb * cb - (ao.dot(ao) - r * r);
  if (h < 0) return Infinity;
  const t = -cb - Math.sqrt(h);
  return t >= 0 ? t : Infinity;
}

export class CollisionWorld {
  /**
   * @param geometry triangle soup with an `objectId` attribute (one id per vertex)
   * @param objects  objectId -> { slip?: number, material?: string }  (slip is GorillaLocomotion's Surface.slipPercentage)
   */
  constructor(geometry, objects, bvh = new MeshBVH(geometry, { maxLeafSize: 4 })) {
    this.geometry = geometry;
    this.objects = objects;
    this.ids = geometry.getAttribute('objectId');
    this.bvh = bvh;
    this.index = geometry.index;
    this.caches = Array.from({ length: CACHES }, () => ({ box: new Box3(), count: 0, data: new Float64Array(STRIDE * 64), ids: new Uint16Array(64) }));
    this.next = 0;
  }

  /** The same world with its own caches, for things that are not near the player. */
  fork() {
    return new CollisionWorld(this.geometry, this.objects, this.bvh);
  }

  /** Triangles near the module-level `box`. */
  #near() {
    for (const c of this.caches) if (c.box.containsBox(box)) return c;
    const c = this.caches[this.next];
    this.next = (this.next + 1) % CACHES;
    c.box.copy(box).expandByScalar(MARGIN);
    c.count = 0;
    this.bvh.shapecast({
      intersectsBounds: (b) => b.intersectsBox(c.box),
      intersectsTriangle: (t, i) => {
        if (c.count === c.ids.length) {
          const data = new Float64Array(c.data.length * 2), ids = new Uint16Array(c.ids.length * 2);
          data.set(c.data);
          ids.set(c.ids);
          c.data = data;
          c.ids = ids;
        }
        const o = c.count * STRIDE;
        t.a.toArray(c.data, o);
        t.b.toArray(c.data, o + 3);
        t.c.toArray(c.data, o + 6);
        t.getNormal(normal).toArray(c.data, o + 9);
        c.ids[c.count++] = this.ids.getX(this.index.getX(i * 3));
        return false;
      },
    });
    return c;
  }

  /** Sweep a sphere (radius 0 = ray) along `movement` for `length`. Fills `out` and returns true on a hit. */
  sphereCast(start, radius, movement, length, out) {
    const len = movement.length();
    if (len < EPS || length <= 0) return false;
    dir.copy(movement).multiplyScalar(1 / len);
    box.makeEmpty().expandByPoint(start).expandByPoint(p.copy(start).addScaledVector(dir, length)).expandByScalar(radius + 1e-4);
    const { data, ids, count } = this.#near();
    const { x, y, z } = start;
    if (radius > 0) this.#overlaps(start, radius, data, ids, count);

    let best = length, found = -1, onFace = false;
    for (let i = 0, o = 0; i < count; i++, o += STRIDE) {
      const nx = data[o + 9], ny = data[o + 10], nz = data[o + 11];
      const dn = dir.x * nx + dir.y * ny + dir.z * nz;
      if (dn >= 0) continue;
      const d0 = (x - data[o]) * nx + (y - data[o + 1]) * ny + (z - data[o + 2]) * nz;
      if (d0 < 0) continue;
      let t = Math.max(0, (d0 - radius) / -dn);
      if (t > best || (radius > 0 && skip.has(ids[i]))) continue;
      const face = inTriangle(x + dir.x * t - nx * radius, y + dir.y * t - ny * radius, z + dir.z * t - nz * radius, data, o);
      if (!face) {
        if (radius === 0) continue;
        loadTriangle(data, o);
        t = Math.min(
          rayCapsule(start, dir, tri.a, tri.b, radius),
          rayCapsule(start, dir, tri.b, tri.c, radius),
          rayCapsule(start, dir, tri.c, tri.a, radius),
        );
        if (t > best) continue;
      }
      best = t;
      found = i;
      onFace = face;
    }
    if (found < 0) return false;

    out.distance = best;
    out.object = this.objects[ids[found]];
    p.copy(start).addScaledVector(dir, best);
    if (onFace) {
      out.normal.fromArray(data, found * STRIDE + 9);
      out.point.copy(p).addScaledVector(out.normal, -radius);
    } else {
      loadTriangle(data, found * STRIDE);
      tri.closestPointToPoint(p, out.point);
      out.normal.subVectors(p, out.point).normalize();
    }
    return true;
  }

  #overlaps(center, radius, data, ids, count) {
    skip.clear();
    for (let i = 0, o = 0; i < count; i++, o += STRIDE) {
      const d = (center.x - data[o]) * data[o + 9] + (center.y - data[o + 1]) * data[o + 10] + (center.z - data[o + 2]) * data[o + 11];
      if (Math.abs(d) >= radius) continue;
      loadTriangle(data, o);
      if (tri.closestPointToPoint(center, closest).distanceToSquared(center) < radius * radius) skip.add(ids[i]);
    }
  }

  /** Deepest contact of a sphere with front faces. Returns penetration depth (0 = none) and fills `out`. */
  contact(center, radius, out) {
    box.min.copy(center).subScalar(radius);
    box.max.copy(center).addScalar(radius);
    const { data, ids, count } = this.#near();
    let deepest = 0;
    for (let i = 0, o = 0; i < count; i++, o += STRIDE) {
      const plane = (center.x - data[o]) * data[o + 9] + (center.y - data[o + 1]) * data[o + 10] + (center.z - data[o + 2]) * data[o + 11];
      if (plane < 0 || plane >= radius - deepest) continue;
      loadTriangle(data, o);
      tri.closestPointToPoint(center, closest);
      const d = closest.distanceTo(center), depth = radius - d;
      if (depth <= deepest || d < EPS) continue;
      deepest = depth;
      out.point.copy(closest);
      out.normal.subVectors(center, closest).multiplyScalar(1 / d);
      out.object = this.objects[ids[i]];
    }
    return deepest;
  }
}
