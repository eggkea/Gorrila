import { Quaternion, Vector3 } from 'three';
import { Hit } from './Collision.js';
import { GRAVITY, HEAD_RADIUS } from './Physics.js';

// Port of Player.cs from https://github.com/Another-Axiom/GorillaLocomotion
// Copyright (c) 2021 Another-Axiom, MIT License (see THIRD_PARTY.md).
// Constants are the values serialized in that repo's Gorilla Rig prefab, except for the launch: hands push harder
// along the ground and lift less, so moving fast does not mean flying high.
const VELOCITY_WINDOW = 8 / 72; // seconds: 8 samples at the 72 Hz the values were tuned for
const MAX_ARM_LENGTH = 1.5;
const UNSTICK_DISTANCE = 1;
const VELOCITY_LIMIT = 0.4;
const MAX_JUMP_SPEED = 8; // reference 6.5
const JUMP_MULTIPLIER = 1.45; // reference 1.1
const LIFT = 0.6; // share of that launch kept when it points up, while the hands still push; more would outrun them
const JUMP = 1.7, TOP_JUMP = 10; // upward speed once they let go: times the speed of the push, and m/s at most
const HAND_RADIUS = 0.05;
const SLIDE_FACTOR = 0.03;
const SINGLE_HAND_SLIDE = 0.001;
const PRECISION = 0.995;

const UP = new Vector3(0, 1, 0);
const travel = new Vector3();
const final = new Vector3();
const current = new Vector3();
const move = new Vector3();
const headMove = new Vector3();
const slide = new Vector3();
const first = new Vector3();
const slid = new Vector3();
const target = new Vector3();
const toFinal = new Vector3();
const a = new Vector3();
const b = new Vector3();
const turnQ = new Quaternion();
const outer = new Hit();
const inner = new Hit();
const unstick = new Hit();

class Hand {
  target = new Vector3(); // tracked controller position in world space
  position = new Vector3(); // where the hand actually is; stays on surfaces
  offset = new Vector3(); // first-iteration correction
  normal = new Vector3(0, 1, 0);
  object = null;
  touching = false;
  colliding = false;
  active = true;
}

export class Locomotion {
  hands = [new Hand(), new Hand()];
  rig = new Vector3();
  head = new Vector3();
  lastHead = new Vector3();
  lastRig = new Vector3();
  average = new Vector3();
  enabled = true;
  scale = 1; // of the body: longer arms, bigger hands
  push = 1; // launch strength

  constructor(world, body, hz = 72) {
    this.world = world;
    this.body = body;
    this.setRate(hz);
  }

  /** The step length is fixed; it only changes when the display refresh rate does. */
  setRate(hz) {
    this.hz = hz;
    this.dt = 1 / hz;
    this.slideScale = 72 / hz; // slides are per-step fractions, tuned at 72 Hz
    const samples = Math.max(2, Math.round(VELOCITY_WINDOW * hz));
    this.history = Array.from({ length: samples }, () => this.average.clone());
    this.historyIndex = 0;
  }

  /** Forget all motion, e.g. after a respawn. Call once rig/head/targets hold their new values. */
  reset() {
    this.lastHead.copy(this.head);
    this.lastRig.copy(this.rig);
    this.average.set(0, 0, 0);
    for (const v of this.history) v.set(0, 0, 0);
    for (const h of this.hands) {
      this.#current(h, h.position);
      h.touching = h.colliding = false;
    }
    this.body.reset(this.head);
  }

  /** Rotate remembered momentum along with the rig (snap/smooth turn). */
  turn(radians) {
    turnQ.setFromAxisAngle(UP, radians);
    this.average.applyQuaternion(turnQ);
    for (const v of this.history) v.applyQuaternion(turnQ);
  }

  #current(hand, out) {
    out.copy(hand.target);
    a.subVectors(out, this.head);
    if (a.length() >= MAX_ARM_LENGTH * this.scale) out.copy(this.head).add(a.setLength(MAX_ARM_LENGTH * this.scale));
    return out;
  }

  /** Move the rig and everything tracked inside it. */
  shift(v) {
    this.rig.add(v);
    this.head.add(v);
    for (const h of this.hands) h.target.add(v);
  }

  /** One fixed step, run after the body step. rig, head and hands[].target must hold this step's world values. */
  step() {
    const { hands, body, dt, scale } = this, HAND = HAND_RADIUS * scale, HEAD = HEAD_RADIUS * scale;
    const [left, right] = hands;

    for (const h of hands) {
      h.colliding = false;
      h.offset.set(0, 0, 0);
      if (!h.active) {
        h.touching = false;
        continue;
      }
      this.#current(h, current);
      travel.subVectors(current, h.position);
      travel.y -= 2 * GRAVITY * dt * dt;
      if (this.#iterativeCast(h.position, HAND, travel, final, true, h)) {
        // While a hand keeps touching, its contact point is the zero point the body moves around.
        h.offset.subVectors(h.touching ? h.position : final, current);
        body.velocity.set(0, 0, 0);
        h.colliding = true;
      }
    }

    move.addVectors(left.offset, right.offset);
    if ((left.colliding || left.touching) && (right.colliding || right.touching)) move.multiplyScalar(0.5);

    // Keep the head out of geometry. The correction is relative to lastHead on purpose: a head pressed against a
    // wall keeps the motion gravity gave it this step instead of sticking.
    headMove.addVectors(this.head, move).sub(this.lastHead);
    if (this.#iterativeCast(this.lastHead, HEAD, headMove, final, false, null)) {
      move.subVectors(final, this.lastHead);
      headMove.subVectors(this.head, this.lastHead).add(move);
      if (this.world.sphereCast(this.lastHead, 0, headMove, headMove.length() + HEAD * PRECISION * 0.999, outer)) {
        move.subVectors(this.lastHead, this.head);
      }
    }
    this.shift(move);
    this.lastHead.copy(this.head);

    for (const h of hands) {
      this.#current(h, current);
      if (!h.active) {
        h.position.copy(current);
        continue;
      }
      const both = (left.colliding || left.touching) && (right.colliding || right.touching);
      travel.subVectors(current, h.position);
      if (this.#iterativeCast(h.position, HAND, travel, final, !both, h)) {
        h.position.copy(final);
        h.colliding = true;
      } else {
        h.position.copy(current);
      }
    }

    this.#storeVelocity();

    if ((left.colliding || right.colliding) && this.enabled) {
      const speed = this.average.length();
      if (speed > VELOCITY_LIMIT) {
        body.velocity.copy(this.average).multiplyScalar(Math.min(JUMP_MULTIPLIER, (MAX_JUMP_SPEED * this.push) / speed));
        if (body.velocity.y > 0) body.velocity.y *= LIFT;
      }
    } else if ((left.touching || right.touching) && this.enabled) {
      body.velocity.y = Math.max(body.velocity.y, Math.min(TOP_JUMP, this.average.y * JUMP));
    }

    for (const h of hands) {
      if (h.colliding) {
        this.#current(h, current);
        if (current.distanceTo(h.position) > UNSTICK_DISTANCE * scale) {
          travel.subVectors(current, this.head);
          if (!this.world.sphereCast(this.head, HAND * PRECISION, travel, travel.length() - HAND, unstick)) {
            h.position.copy(current);
            h.colliding = false;
          }
        }
      }
      h.touching = h.colliding;
    }
  }

  #storeVelocity() {
    this.historyIndex = (this.historyIndex + 1) % this.history.length;
    const slot = this.history[this.historyIndex];
    a.subVectors(this.rig, this.lastRig).multiplyScalar(this.hz);
    this.average.addScaledVector(b.subVectors(a, slot), 1 / this.history.length);
    slot.copy(a);
    this.lastRig.copy(this.rig);
  }

  // IterativeCollisionSphereCast: move, then slide a little along whatever was hit.
  #iterativeCast(start, radius, movement, end, singleHand, hand) {
    if (this.#cast(start, radius * PRECISION, movement, PRECISION, end, outer)) {
      if (hand) {
        hand.normal.copy(outer.normal);
        hand.object = outer.object;
      }
      first.copy(end);
      const slip = outer.object?.slip ?? (singleHand ? SINGLE_HAND_SLIDE : SLIDE_FACTOR);
      target.addVectors(start, movement);
      slide.subVectors(target, first).projectOnPlane(outer.normal).multiplyScalar(Math.min(1, slip * this.slideScale));
      if (this.#cast(first, radius, slide, PRECISION ** 2, end, outer)) return true;
      slid.addVectors(first, slide);
      if (this.#cast(slid, radius, target.sub(slid), PRECISION ** 3, end, outer)) return true;
      end.copy(first);
      return true;
    }
    // The start may already touch a surface, which the full-size cast ignores: retry smaller.
    const length = movement.length();
    if (length === 0) return false;
    slide.copy(movement).multiplyScalar((length + radius * PRECISION * 0.34) / length);
    if (this.#cast(start, radius * PRECISION * 0.66, slide, PRECISION * 0.66, end, outer)) {
      if (hand) {
        hand.normal.copy(outer.normal);
        hand.object = outer.object;
      }
      end.copy(start);
      return true;
    }
    return false;
  }

  // CollisionsSphereCast: a sphere cast that ends a full radius away from whatever it hit.
  #cast(start, radius, movement, precision, end, hit) {
    const world = this.world;
    const length = movement.length();
    if (world.sphereCast(start, radius * precision, movement, length + radius * (1 - precision), hit)) {
      end.copy(hit.point).addScaledVector(hit.normal, radius);
      toFinal.subVectors(end, start);
      const dist = toFinal.length();
      const p2 = precision * precision;
      if (world.sphereCast(start, radius * p2, toFinal, dist + radius * (1 - p2), inner)) {
        end.copy(start);
        if (dist > 0) end.addScaledVector(toFinal, Math.max(0, hit.distance - radius * (1 - p2)) / dist);
        hit.copy(inner);
      } else if (world.sphereCast(start, 0, toFinal, dist + radius * p2 * 0.999, inner)) {
        end.copy(start);
        hit.copy(inner);
      }
      return true;
    }
    if (world.sphereCast(start, 0, movement, length + radius * precision * 0.999, hit)) {
      end.copy(start);
      return true;
    }
    return false;
  }
}
