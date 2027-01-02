import { Quaternion, Vector3 } from 'three';
import { PRISON_Y } from '../../../shared/prison.js';
import { SPAWN } from '../../../shared/protocol.js';
import { Locomotion } from '../game/Locomotion.js';
import { BODY_BOTTOM, PlayerBody } from '../game/Physics.js';
import { groundHeight } from '../game/World.js';
import { newTracked } from './VRInput.js';

const UP = new Vector3(0, 1, 0);
const forward = new Vector3();
const q3 = new Vector3();
const q = new Quaternion();
const before = [new Vector3(), new Vector3()];

/** Heading of a head rotation, still defined when looking straight up or down. */
export function headingOf(rotation) {
  forward.set(0, 0, -1).applyQuaternion(rotation);
  if (Math.abs(forward.y) > 0.95) forward.set(0, forward.y > 0 ? -1 : 1, 0).applyQuaternion(rotation);
  return Math.atan2(-forward.x, -forward.z);
}

export const newPose = () => ({ flags: 0, parts: [0, 1, 2].map(() => ({ p: new Vector3(), q: new Quaternion() })) });

/** The local player: turns tracked head and hands into motion. */
export class Player {
  yaw = 0;
  rotation = new Quaternion();
  tracked = newTracked(); // latest input, rig space
  lost = [false, false]; // arms that were cut off
  spawn = SPAWN; // { x, z, radius }, and perhaps y and the yaw to look along
  zone = 'forest';
  scale = 1;
  fly = null; // velocity of a player who flies; hands hold on to nothing then
  walk = null; // { way, tall, jump } of a monster with legs of its own; its hands are free as well
  #numb = 0; // seconds until the hands hold on again after a shove
  pose = newPose(); // world space, for rendering and the network
  #previous = newTracked();
  #lastTouch = [0, 0];

  /** onTouch(side, speed, surface) fires when a hand lands on something. */
  constructor(world, onTouch) {
    this.body = new PlayerBody(world);
    this.loco = new Locomotion(world, this.body);
    this.onTouch = onTouch;
    this.respawn();
  }

  respawn() {
    const { spawn } = this, a = Math.random() * Math.PI * 2, r = Math.random() * spawn.radius;
    const x = spawn.x + Math.cos(a) * r, z = spawn.z + Math.sin(a) * r;
    this.loco.head.set(x, (spawn.y ?? (this.zone === 'prison' ? PRISON_Y : groundHeight(x, z))) + BODY_BOTTOM * this.scale + 0.35, z);
    this.rebase();
  }

  /** Become another size and go to a place. */
  place({ spawn, zone, scale = 1, push = 1 }) {
    Object.assign(this, { spawn, zone, scale });
    this.loco.scale = this.body.scale = scale;
    this.loco.push = push;
    if (spawn.yaw !== undefined) this.turn(spawn.yaw - this.yaw - headingOf(this.tracked.head.q));
    this.respawn();
  }

  /** Knocked away: hands on the ground would stop that at once, so they let go for a moment. */
  shove(velocity) {
    this.body.velocity.copy(velocity);
    this.#numb = 0.35;
  }

  /** Carried up by one's own hit, without losing speed along the ground. */
  lift(up) {
    const { velocity } = this.body;
    this.shove(velocity.setY(Math.max(velocity.y, up)));
  }

  /** Held by a monster: hang from a point instead of moving by oneself. */
  carry(to) {
    const { loco } = this;
    this.#place(1);
    loco.shift(q3.subVectors(to, loco.head));
    loco.reset();
    this.#keep();
    this.#updatePose();
  }

  /** Keep the head where it is in the world while tracking origin, input device or spawn point change. */
  rebase() {
    const { loco, tracked } = this;
    loco.rig.copy(tracked.head.p).multiplyScalar(this.scale).applyQuaternion(this.rotation).negate().add(loco.head);
    this.#place(1);
    loco.reset();
    this.#keep();
  }

  turn(radians) {
    if (!radians) return;
    const { loco } = this;
    this.yaw += radians;
    this.rotation.setFromAxisAngle(UP, this.yaw);
    loco.rig.sub(loco.head).applyQuaternion(q.setFromAxisAngle(UP, radians)).add(loco.head);
    loco.lastRig.copy(loco.rig); // turning is not momentum
    loco.turn(radians);
  }

  /** Run `steps` fixed steps, spreading this frame's tracked motion evenly over them. */
  advance(steps) {
    const { loco, body, tracked } = this;
    body.fly = this.fly;
    body.walk = this.walk;
    this.#numb -= steps * loco.dt;
    for (let s = 1; s <= steps; s++) {
      this.#place(s / steps);
      loco.hands.forEach((h, i) => before[i].copy(h.position));
      const was = loco.hands.map((h) => h.touching);
      loco.shift(body.step(loco.dt, loco.head, headingOf(tracked.head.q) + this.yaw));
      loco.step();
      loco.hands.forEach((h, i) => {
        this.#lastTouch[i] += loco.dt;
        if (!h.touching) return;
        const speed = before[i].distanceTo(h.target) * loco.hz;
        if (!was[i] && this.#lastTouch[i] > 0.09) this.onTouch(i, speed, h.object, h.position);
        this.#lastTouch[i] = 0;
      });
    }
    if (steps) this.#keep();
    this.#updatePose();
  }

  #place(t) {
    const { loco, tracked } = this, was = this.#previous;
    const toWorld = (out, from, to) => out.lerpVectors(from, to, t).multiplyScalar(this.scale).applyQuaternion(this.rotation).add(loco.rig);
    toWorld(loco.head, was.head.p, tracked.head.p);
    tracked.hands.forEach((hand, i) => {
      loco.hands[i].active = hand.active && !this.lost[i] && !this.fly && !this.walk && this.#numb <= 0;
      toWorld(loco.hands[i].target, was.hands[i].p, hand.p);
    });
  }

  #keep() {
    this.#previous.head.p.copy(this.tracked.head.p);
    this.tracked.hands.forEach((h, i) => this.#previous.hands[i].p.copy(h.p));
  }

  #updatePose() {
    const { loco, pose, tracked, rotation } = this;
    const [head, ...hands] = pose.parts;
    head.p.copy(tracked.head.p).multiplyScalar(this.scale).applyQuaternion(rotation).add(loco.rig);
    head.q.multiplyQuaternions(rotation, tracked.head.q);
    hands.forEach((h, i) => {
      h.p.copy(loco.hands[i].position);
      h.q.multiplyQuaternions(rotation, tracked.hands[i].q);
    });
    pose.flags = (loco.hands[0].touching ? 1 : 0) | (loco.hands[1].touching ? 2 : 0);
  }
}
