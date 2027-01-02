import { FrontSide, Ray, Vector3 } from 'three';
import { Hit } from '../client/src/game/Collision.js';
import { GRAVITY } from '../client/src/game/Physics.js';
import { ACCESSORIES, COLORS, CROWN, inBounds } from '../shared/protocol.js';
import { HEAD, holdPose, turnBetween } from './cops.js';

const MAX = 6; // per room; Quest 2 has to draw them all
const RANGE = 40, SIZE = 0.22; // meters: how far the gun reaches, and how close to a wall they get
const STEP = 0.35; // higher than this in one tick is a wall
const WALK = 1.8, RUN = 5, SCARED_MS = 5000;
const NAMES = ['Mango', 'Bongo', 'Coco', 'Peanut', 'Chunky', 'Noodle', 'Gizmo', 'Waffles', 'Pickle', 'Bubbles'];
const WEARS = [0, 0, ...ACCESSORIES.map((_, i) => 1 << i).filter((bit) => bit !== CROWN)];
const DOWN = new Vector3(0, -1, 0);

const ray = new Ray(), hit = new Hit(), next = new Vector3();
const rand = (a, b) => a + Math.random() * (b - a);
const pick = (list) => list[Math.floor(Math.random() * list.length)];

/** Capuchins out of the spawner gun: they wander about, and run from whoever hurts them. */
export class Crowd {
  #all = []; // { player, at: where the head is, v, yaw, goal, step, hp, turnAt, resting, scaredUntil }
  #tickAt = 0;

  constructor(room) {
    this.room = room;
  }

  get #world() {
    return this.room.referee?.world;
  }

  /** One more, where a shot lands. The oldest makes room for the seventh. */
  spawn(from, d, now) {
    if (!this.#world) return;
    ray.origin.fromArray(from);
    ray.direction.fromArray(d).normalize();
    const wall = this.#world.bvh.raycastFirst(ray, FrontSide, 0, RANGE);
    const at = wall ? wall.point.clone().addScaledVector(wall.face.normal, 0.35) : ray.at(RANGE, new Vector3());
    if (!inBounds('forest', ...at)) return;
    if (this.#all.length >= MAX) this.room.remove(this.#all.shift().player);
    const player = this.room.addNpc(pick(NAMES), null, { color: pick(COLORS), wear: pick(WEARS) }), yaw = Math.atan2(d[0], d[2]); // facing whoever made them
    player.body.safeUntil = 0;
    this.#all.push({ player, at, v: new Vector3(), yaw, goal: yaw, step: 0, hp: player.body.hp, turnAt: now + 1200, resting: true, scaredUntil: 0 });
  }

  clear() {
    for (const { player } of this.#all.splice(0)) this.room.remove(player);
  }

  /** Knocked away. Returns false for someone who is not one of them. */
  push(player, v) {
    const one = this.#all.find((c) => c.player === player);
    one?.v.fromArray(v);
    return Boolean(one);
  }

  tick(now) {
    const dt = Math.min(0.2, (now - (this.#tickAt || now)) / 1000);
    this.#tickAt = now;
    this.#all = this.#all.filter((one) => {
      const { player, at } = one;
      if (this.room.players.get(player.id) !== player) return false;
      if (!player.body.dead && inBounds('forest', ...at)) {
        this.#move(one, dt, now);
        return true;
      }
      this.room.remove(player); // clients keep the corpse
      return false;
    });
  }

  #below(at) {
    return this.#world.bvh.raycastFirst(ray.set(at, DOWN), FrontSide)?.distance ?? Infinity;
  }

  #move(one, dt, now) {
    const { player, at, v } = one, { body } = player, below = this.#below(at), scared = now < one.scaredUntil;
    if (body.hp < one.hp) {
      const threat = this.room.players.get(body.attacker)?.lastHead;
      if (threat && !scared) one.goal = Math.atan2(threat.x - at.x, threat.z - at.z); // the other way
      Object.assign(one, { scaredUntil: now + SCARED_MS, resting: false });
    }
    one.hp = body.hp;
    const standing = below < HEAD + 0.08 && v.y < 0.5;
    if (standing) {
      at.y += Math.min(HEAD - below, 3 * dt);
      if (!scared && now > one.turnAt) Object.assign(one, { goal: rand(-Math.PI, Math.PI), turnAt: now + rand(1500, 5000), resting: Math.random() < 0.3 });
      const turn = turnBetween(one.yaw, one.goal), speed = one.resting ? 0 : scared ? RUN : WALK;
      one.yaw += Math.max(-6 * dt, Math.min(6 * dt, turn));
      v.set(-Math.sin(one.yaw) * speed, 0, -Math.cos(one.yaw) * speed);
      one.step = (one.step + speed * dt * 0.7) % 1;
    } else v.y -= GRAVITY * dt;

    const length = v.length() * dt;
    if (length > 0) {
      next.copy(at).addScaledVector(v, dt);
      const wall = this.#world.sphereCast(at, SIZE, v, length, hit);
      if (!standing) {
        if (wall) v.addScaledVector(hit.normal, -1.2 * v.dot(hit.normal));
        else at.copy(next);
      } else if (wall || Math.abs(next.y - this.#below(next) - (at.y - below)) > STEP) Object.assign(one, { goal: one.yaw + Math.PI + rand(-1, 1), turnAt: now + 2000 }); // a wall or a drop
      else at.copy(next);
    }
    const swing = Math.sin(one.step * Math.PI * 2), lift = Math.cos(one.step * Math.PI * 2);
    holdPose(player, [at.x, at.y - HEAD, at.z], one.yaw, [[0, HEAD + 0.03 * Math.abs(swing), 0, 0], [-0.28, 0.07 + 0.14 * Math.max(0, lift), 0.1 + 0.3 * swing, Math.PI / 2], [0.28, 0.07 + 0.14 * Math.max(0, -lift), 0.1 - 0.3 * swing, Math.PI / 2]], 0, now);
  }
}
