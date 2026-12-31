import { Quaternion, Vector3 } from 'three';
import { headingOf } from './Player.js';

const UP = new Vector3(0, 1, 0), Z = new Vector3(0, 0, 1);
const q = new Quaternion();

/** How a closed hand is held compared with where it points (-Z), in the axes of a WebXR grip (fingers -Y, thumb -Z): thumb up. */
export const FIST = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI / 2);

/** An empty hand that points straight ahead, palm down. By side. */
export const FLAT = [-1, 1].map((inward) => new Quaternion().setFromAxisAngle(Z, (inward * Math.PI) / 2).multiply(FIST));

/**
 * An empty hand: fingers exactly along the ray, palm down whether the controller is held upright or already turned palm
 * down, as arms are when they push off the ground. Turned further either way, the hand follows, up to palm up.
 */
export function flat(out, ray, side, head) {
  const inward = side ? 1 : -1;
  // How far the controller is rolled around its own axis: 0 upright, 90 degrees with the palm down.
  q.setFromAxisAngle(UP, -headingOf(head)).multiply(ray);
  const roll = Math.atan2(Math.sin(2 * Math.atan2(q.z, q.w)), Math.cos(2 * Math.atan2(q.z, q.w))) * inward, down = Math.PI / 2;
  const shown = roll > down || roll < -down ? roll : down + 2 * Math.min(0, roll);
  return out.copy(ray).multiply(q.setFromAxisAngle(Z, (shown - roll) * inward)).multiply(FIST);
}
