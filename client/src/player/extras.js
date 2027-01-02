import { BoxGeometry, CylinderGeometry, Quaternion, SphereGeometry, TorusGeometry, Vector3 } from 'three';
import { finish, part } from './crown.js';

const UP = new Vector3(0, 1, 0);

/** A curved, tapering thing through points: [[x, y, z, radius], ...]. */
function horn(points, color, glow = 1) {
  return points.slice(1).map(([x, y, z, r], i) => {
    const [x0, y0, z0, r0] = points[i], way = new Vector3(x - x0, y - y0, z - z0), length = way.length();
    const g = new CylinderGeometry(r, r0, length * 1.06, 8, 1, i < points.length - 2).applyQuaternion(new Quaternion().setFromUnitVectors(UP, way.divideScalar(length)));
    return part(g, color, glow, [(x + x0) / 2, (y + y0) / 2, (z + z0) / 2]);
  });
}
const both = (make) => [-1, 1].flatMap(make);

/** Accessories made from simple shapes, like the crown around the joint of the head. */
export const extras = {
  halo: finish([part(new TorusGeometry(0.1, 0.011, 8, 32).rotateX(Math.PI / 2), 0xffd75a, 2.2, [0, 0.215, 0.01])]),

  helmet: finish([
    part(new SphereGeometry(0.139, 18, 8, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.72, 1), 0x8d939b, 1, [0, 0.06, 0]),
    part(new CylinderGeometry(0.144, 0.144, 0.026, 20, 1, true), 0x8a5a24, 1.2, [0, 0.066, 0]),
    part(new TorusGeometry(0.139, 0.009, 5, 18, Math.PI).rotateY(Math.PI / 2).scale(1, 0.72, 1), 0x8a5a24, 1.2, [0, 0.06, 0]),
    part(new BoxGeometry(0.02, 0.07, 0.012), 0x8d939b, 1, [0, 0.035, -0.146]),
    ...Array.from({ length: 10 }, (_, i) => part(new SphereGeometry(0.008, 6, 4), 0xe2b44a, 1.3, [Math.sin((i + 0.5) * 0.628) * 0.146, 0.066, Math.cos((i + 0.5) * 0.628) * 0.146])),
    ...both((s) => horn([[s * 0.125, 0.09, 0, 0.034], [s * 0.175, 0.098, -0.004, 0.031], [s * 0.215, 0.128, -0.01, 0.025], [s * 0.232, 0.172, -0.018, 0.016], [s * 0.228, 0.215, -0.03, 0.002]], 0xe9dfc4)),
  ]),

  headphones: finish([
    part(new TorusGeometry(0.15, 0.011, 6, 22, Math.PI), 0x1d1f24, 1, [0, 0.01, 0.01]),
    ...both((s) => [
      part(new CylinderGeometry(0.05, 0.05, 0.03, 16).rotateZ(Math.PI / 2), 0x1d1f24, 1, [s * 0.15, 0.0, 0.01]),
      part(new TorusGeometry(0.042, 0.016, 6, 16).rotateY(Math.PI / 2), 0x3a3d45, 1, [s * 0.135, 0.0, 0.01]),
      part(new TorusGeometry(0.034, 0.005, 6, 18).rotateY(Math.PI / 2), 0x2ee6ff, 2, [s * 0.167, 0.0, 0.01]),
    ]),
  ]),

  mustache: finish(both((s) => horn([[0, -0.052, -0.14, 0.012], [s * 0.022, -0.056, -0.143, 0.0165], [s * 0.048, -0.066, -0.136, 0.014], [s * 0.072, -0.064, -0.124, 0.009], [s * 0.086, -0.046, -0.117, 0.006], [s * 0.083, -0.03, -0.119, 0.001]], 0x2b1a10))),
};
