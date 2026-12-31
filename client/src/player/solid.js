import { Box3, Data3DTexture, LinearFilter, RedFormat, Triangle, Vector3 } from 'three';

const VOXELS = 220000, FINEST = 0.012, BAND = 2.2; // the distance is known this many cells from the skin

const p = new Vector3();
const near = new Vector3();
const normal = new Vector3();
const box = new Box3();
const triangle = new Triangle();

/** Where a body, closed by these meshes together, is solid: a texture of signed distances to its skin (above 0.5 is inside). */
export function solidOf(geometries) {
  const bounds = new Box3();
  for (const g of geometries) {
    g.computeBoundingBox();
    bounds.union(g.boundingBox);
  }
  const size = bounds.getSize(new Vector3());
  const cell = Math.max(FINEST, Math.cbrt((size.x * size.y * size.z) / VOXELS)), pad = cell * 3;
  const min = bounds.min.clone().subScalar(pad), n = size.addScalar(pad * 2).divideScalar(cell).ceil().toArray();
  const distance = new Float32Array(n[0] * n[1] * n[2]).fill(Infinity), facing = new Float32Array(distance.length);
  const corners = [triangle.a, triangle.b, triangle.c];
  for (const { index, attributes: { position } } of geometries) for (let i = 0; i < index.count; i += 3) {
    corners.forEach((v, k) => v.fromBufferAttribute(position, index.getX(i + k)));
    if (triangle.getArea() < 1e-10) continue;
    triangle.getNormal(normal);
    box.setFromPoints(corners).expandByScalar(BAND * cell);
    const from = box.min.sub(min).divideScalar(cell).floor().toArray(), to = box.max.sub(min).divideScalar(cell).ceil().toArray();
    for (let z = from[2]; z < to[2]; z++) for (let y = from[1]; y < to[1]; y++) for (let x = from[0]; x < to[0]; x++) {
      p.set(x + 0.5, y + 0.5, z + 0.5).multiplyScalar(cell).add(min);
      const d = triangle.closestPointToPoint(p, near).distanceTo(p), at = x + n[0] * (y + n[1] * z);
      const side = p.sub(near).dot(normal) / (d || 1);
      // At a shared edge the triangle that is seen most squarely knows the side.
      if (d < distance[at] - 1e-6 || (d < distance[at] + 1e-6 && Math.abs(side) > Math.abs(facing[at]))) [distance[at], facing[at]] = [d, side];
    }
  }
  const data = new Uint8Array(distance.length);
  for (let row = 0; row < data.length; row += n[0]) {
    let inside = false;
    for (let at = row; at < row + n[0]; at++) {
      const known = distance[at] < BAND * cell;
      if (known) inside = facing[at] < 0;
      const d = known ? distance[at] / (BAND * cell) : 1;
      data[at] = Math.round(127.5 + (inside ? 127.5 : -127.5) * d);
    }
  }
  const texture = new Data3DTexture(data, ...n);
  Object.assign(texture, { format: RedFormat, minFilter: LinearFilter, magFilter: LinearFilter, unpackAlignment: 1, needsUpdate: true });
  return { texture, min, size: new Vector3(...n).multiplyScalar(cell) };
}
