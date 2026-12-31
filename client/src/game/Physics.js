import { Vector3 } from 'three';
import { Hit } from './Collision.js';

export const GRAVITY = 12; // the reference uses 9.8; heavier keeps pushes from turning into long floaty jumps
export const HEAD_RADIUS = 0.15;
const BODY_RADIUS = 0.15;
const FRICTION = 0.6; // PhysX default; the reference rig assigns no physic material
const MAX_FALL = 25;
const JUMP = 9; // m/s, of whoever walks
const DOWN = new Vector3(0, -1, 0);
const MAX_STEP = 0.1; // below every radius, so a sphere's center can never cross a face within one sub-step

// Head sphere plus the reference body capsule (0.24 below / 0.06 behind the head, height 0.5) as three spheres.
const SPHERES = [
  { y: 0, back: 0, r: HEAD_RADIUS },
  { y: -0.14, back: 0.06, r: BODY_RADIUS },
  { y: -0.24, back: 0.06, r: BODY_RADIUS },
  { y: -0.34, back: 0.06, r: BODY_RADIUS },
];
export const BODY_BOTTOM = 0.49; // head center to the bottom of the body

const delta = new Vector3();
const center = new Vector3();
const push = new Vector3();
const hit = new Hit();

/** The rigidbody half of the player: gravity, momentum, friction, and head/body depenetration. */
export class PlayerBody {
  velocity = new Vector3();
  lastHead = new Vector3();
  grounded = false;
  scale = 1; // monsters are the same body, bigger
  fly = null; // velocity that replaces gravity and momentum
  walk = null; // { way: velocity, tall: height of the head above the ground, jump }

  constructor(world) {
    this.world = world;
  }

  reset(head) {
    this.velocity.set(0, 0, 0);
    this.lastHead.copy(head);
  }

  /** Legs, or tentacles: go where they want to and keep the head at its height, over steps and slopes. */
  #stride(dt) {
    const { velocity: v, walk: { way, tall, jump } } = this, k = 1 - Math.exp(-10 * dt);
    v.x += (way.x - v.x) * k;
    v.z += (way.z - v.z) * k;
    if (v.y > 3 || !this.world.sphereCast(this.lastHead, 0, DOWN, tall + 0.35, hit)) return;
    v.y = jump ? JUMP : Math.max(-4, Math.min(5, (tall - hit.distance) * 10));
  }

  /** One fixed step from the tracked world head position. Returns how far the rig must move (reused vector). */
  step(dt, head, headYaw) {
    const v = this.velocity;
    if (this.fly) v.copy(this.fly);
    else v.y = Math.max(-MAX_FALL, v.y - GRAVITY * dt);
    if (this.walk && !this.fly) this.#stride(dt);

    // Sweep from where the body last was, so hand-driven and real-world head movement is covered too.
    delta.copy(head).addScaledVector(v, dt).sub(this.lastHead);
    const steps = Math.max(1, Math.ceil(delta.length() / MAX_STEP));
    const bx = Math.sin(headYaw), bz = Math.cos(headYaw);
    push.set(0, 0, 0);
    this.grounded = false;

    for (let s = 1; s <= steps; s++) {
      for (let iteration = 0; iteration < 4; iteration++) {
        let touched = false;
        for (const sphere of SPHERES) {
          center.copy(this.lastHead).addScaledVector(delta, s / steps).add(push);
          center.x += bx * sphere.back * this.scale;
          center.y += sphere.y * this.scale;
          center.z += bz * sphere.back * this.scale;
          const depth = this.world.contact(center, sphere.r * this.scale, hit);
          if (depth <= 0) continue;
          touched = true;
          push.addScaledVector(hit.normal, depth + 1e-4);
          if (hit.normal.y > 0.5) this.grounded = true;
          const vn = v.dot(hit.normal);
          if (vn < 0) {
            v.addScaledVector(hit.normal, -vn);
            const slip = hit.object?.slip ?? 0;
            const speed = v.length();
            if (speed > 0) v.multiplyScalar(Math.max(0, 1 - (FRICTION * (1 - Math.min(1, slip)) * -vn) / speed));
          }
        }
        if (!touched) break;
      }
    }

    // lastHead + delta + push is the resolved head; shift the rig by the difference from the tracked head.
    this.lastHead.add(delta).add(push);
    return delta.subVectors(this.lastHead, head);
  }
}
