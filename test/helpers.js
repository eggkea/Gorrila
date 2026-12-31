import { BoxGeometry, BufferAttribute, BufferGeometry, Euler, Matrix4, Quaternion, Vector3 } from 'three';
import { CollisionWorld } from '../client/src/game/Collision.js';
import { PlayerBody } from '../client/src/game/Physics.js';
import { Locomotion } from '../client/src/game/Locomotion.js';

/** boxes: [{ at, size, rot?, slip? }] */
export function boxWorld(boxes) {
  const pos = [], ids = [];
  boxes.forEach((b, id) => {
    const g = new BoxGeometry(...b.size).toNonIndexed();
    g.applyMatrix4(new Matrix4().compose(new Vector3(...b.at), new Quaternion().setFromEuler(new Euler(...(b.rot ?? [0, 0, 0]))), new Vector3(1, 1, 1)));
    pos.push(...g.getAttribute('position').array);
    for (let i = 0; i < g.getAttribute('position').count; i++) ids.push(id);
  });
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  geo.setAttribute('objectId', new BufferAttribute(new Uint16Array(ids), 1));
  return new CollisionWorld(geo, boxes.map((b) => ({ slip: b.slip })));
}

/** Drives body + locomotion the way Player does. pose(t, sim) -> { head, left, right } in rig space. */
export class Sim {
  constructor(world, start, pose, hz = 72) {
    this.pose = pose;
    this.body = new PlayerBody(world);
    this.loco = new Locomotion(world, this.body, hz);
    this.t = 0;
    this.loco.rig.copy(start);
    this.track();
    this.loco.reset();
  }
  track() {
    const { loco } = this;
    const p = this.pose(this.t, this);
    loco.head.fromArray(p.head).add(loco.rig);
    loco.hands[0].target.fromArray(p.left).add(loco.rig);
    loco.hands[1].target.fromArray(p.right).add(loco.rig);
  }
  run(seconds, each) {
    const { loco, body } = this;
    for (let i = Math.round(seconds * loco.hz); i > 0; i--) {
      this.t += loco.dt;
      this.track();
      loco.shift(body.step(loco.dt, loco.head, 0));
      loco.step();
      each?.(this);
    }
    return this;
  }
}
