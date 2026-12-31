import { Hit } from './Collision.js';
import { GRAVITY } from './Physics.js';

export const FLY_STEP = 1 / 60;
const hit = new Hit();

/**
 * One step of something thrown or launched, the same on every client and on the server. It bounces off walls. Returns
 * whether it came down, or with `bursts` whether it touched anything.
 */
export function flyStep(world, at, v, bursts = false) {
  v.y -= GRAVITY * FLY_STEP;
  if (!world.sphereCast(at, 0, v, v.length() * FLY_STEP, hit)) {
    at.addScaledVector(v, FLY_STEP);
    return at.y < -8;
  }
  at.copy(hit.point).addScaledVector(hit.normal, 0.03);
  if (bursts || hit.normal.y > 0.5) return true;
  v.addScaledVector(hit.normal, -1.2 * v.dot(hit.normal)).multiplyScalar(0.4);
  return false;
}
