import { PART, PART_DAMAGE, WEAPONS, weaponIndex } from '../shared/weapons.js';
import { COP_SPAWNS, EDGES, NODES, PRISON_Y, clear } from '../shared/prison.js';
import { writePose } from '../shared/protocol.js';
import { newPose } from './players.js';

export const HEAD = 0.8; // above the floor
const SPEED = 3, CHASE = 3.7; // meters, meters per second
const SIGHT = 21, NIGHT_SIGHT = 4.5, CLOSE = 3.5;
const HALF_VIEW = Math.PI / 2.6;
const REACTION = 650, MEMORY = 9000;
const DAMAGE = 9;
const GUNS = ['M4A1', 'MiniUzi', 'G18'].map(weaponIndex);
const GUN_AIM = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2]; // barrel along the fingers

const rand = (a, b) => a + Math.random() * (b - a);
const flat = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]);
const angleTo = (a, b) => Math.atan2(-(b[0] - a[0]), -(b[2] - a[2]));
export const turnBetween = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a));
const list = ({ x, y, z }) => [x, y, z];
const pose = newPose();

/** Put a computer-controlled player somewhere. parts: [right, up, ahead, tilt] of head and hands, from the point on the floor below them. */
export function holdPose(player, [x, y, z], yaw, parts, flags, now) {
  const sin = Math.sin(yaw), cos = Math.cos(yaw), a = Math.sin(yaw / 2), b = Math.cos(yaw / 2);
  parts.forEach(([right, up, ahead, tilt], i) => {
    const part = pose.parts[i], c = Math.sin(tilt / 2), d = Math.cos(tilt / 2);
    Object.assign(part.p, { x: x + cos * right - sin * ahead, y: y + up, z: z - sin * right - cos * ahead });
    Object.assign(part.q, { x: b * c, y: a * d, z: -a * c, w: b * d });
  });
  pose.flags = flags;
  writePose(new DataView(player.pose.buffer, player.pose.byteOffset, player.pose.length), 0, pose);
  const [head, ...hands] = pose.parts.map((part) => ({ ...part.p }));
  Object.assign(player, { lastHead: head, lastHands: hands, headYaw: yaw, poseTime: now, fresh: true });
}

/** Shortest way through the corners the cops know, as points ending at `to`. */
export function route(from, to) {
  if (clear(from, to, 0.3)) return [to];
  const near = (p) => NODES.map((n, i) => ({ i, d: flat(p, n) + (clear(p, n, 0.3) ? 0 : 100) })).sort((a, b) => a.d - b.d)[0].i;
  const start = near(from), goal = near(to);
  const cost = new Map([[start, 0]]), came = new Map(), open = new Set([start]);
  while (open.size) {
    let at = null;
    for (const n of open) if (at === null || cost.get(n) < cost.get(at)) at = n;
    if (at === goal) break;
    open.delete(at);
    for (const next of EDGES[at]) {
      const c = cost.get(at) + flat(NODES[at], NODES[next]);
      if (c >= (cost.get(next) ?? Infinity)) continue;
      cost.set(next, c);
      came.set(next, at);
      open.add(next);
    }
  }
  const path = clear(NODES[goal], to, 0.3) ? [to] : [];
  for (let n = goal; n !== undefined; n = came.get(n)) path.unshift(NODES[n]);
  return path;
}

/** Computer-controlled cops. They are ordinary players to everyone else, moved and fired by the server. */
export class Cops {
  constructor(room) {
    this.room = room;
    this.all = COP_SPAWNS.map((_, i) => {
      const player = room.addNpc(`Officer ${i + 1}`, 'cop');
      return { player, gun: GUNS[i], at: null, yaw: 0, pitch: 0, path: [], step: rand(0, 1), target: null, seenAt: 0, reactAt: 0, nextShot: 0, lastSeen: null };
    });
  }

  /** Back to the guard house with a loaded gun. */
  spawn(player) {
    const i = this.all.findIndex((c) => c.player === player), cop = this.all[i];
    Object.assign(cop, { at: [...COP_SPAWNS[i]], yaw: 0, path: [], target: null, lastSeen: null });
    cop.at[1] = PRISON_Y + 0.5;
    this.room.combat.give(player, cop.gun, 1, GUN_AIM);
  }

  update(dt, now, night) {
    for (const cop of this.all) if (cop.at && !cop.player.body.dead) this.#think(cop, dt, now, night);
  }

  #sees(cop, prisoner, night) {
    const eye = [cop.at[0], PRISON_Y + HEAD, cop.at[2]], head = list(prisoner.lastHead), far = Math.hypot(...eye.map((v, k) => v - head[k]));
    if (far > (night ? NIGHT_SIGHT : SIGHT) || !clear(eye, head)) return Infinity;
    return far < CLOSE || Math.abs(turnBetween(cop.yaw, angleTo(eye, head))) < HALF_VIEW ? far : Infinity;
  }

  #think(cop, dt, now, night) {
    let target = null, best = Infinity;
    for (const p of this.room.players.values()) {
      if (p.role !== 'prisoner' || p.body.dead || !p.lastHead || now < p.body.safeUntil) continue;
      const far = this.#sees(cop, p, night);
      if (far < best) [target, best] = [p, far];
    }
    if (target && (cop.target !== target || now - cop.seenAt > 1500)) cop.reactAt = now + REACTION * rand(0.8, 1.4);
    cop.target = target;
    let goal = null, wishPitch = 0;
    if (target) {
      const head = list(target.lastHead);
      cop.seenAt = now;
      cop.lastSeen = [head[0], PRISON_Y + 0.5, head[2]];
      goal = angleTo(cop.at, head);
      wishPitch = Math.atan2(head[1] - 0.15 - PRISON_Y - HEAD, Math.max(0.3, flat(cop.at, head)));
      if (now > cop.reactAt && now > cop.nextShot && Math.abs(turnBetween(cop.yaw, goal)) < 0.3) this.#shoot(cop, target, best, now, night);
      if (best > 8) this.#walk(cop, cop.lastSeen, CHASE, dt);
    } else if (cop.lastSeen && now - cop.seenAt < MEMORY) {
      if (this.#walk(cop, cop.lastSeen, CHASE, dt)) cop.lastSeen = null;
    } else {
      if (!cop.path.length) cop.goal = NODES[Math.floor(rand(0, NODES.length))];
      if (this.#walk(cop, cop.goal, SPEED, dt)) cop.path = [];
    }
    goal ??= cop.heading ?? cop.yaw;
    cop.yaw += Math.max(-5 * dt, Math.min(5 * dt, turnBetween(cop.yaw, goal)));
    cop.pitch += (wishPitch - cop.pitch) * Math.min(1, dt * 8);
    this.#pose(cop, now);
  }

  /** One step toward a point. Returns true on arrival. */
  #walk(cop, to, speed, dt) {
    const last = cop.path.at(-1);
    if (!last || cop.goalAt !== to) {
      if (!cop.goalAt || !last || flat(cop.goalAt, to) > 1) cop.path = route(cop.at, to);
      cop.goalAt = to;
    }
    let left = speed * dt;
    while (left > 0 && cop.path.length) {
      const next = cop.path[0], far = flat(cop.at, next);
      if (far > 0.05) cop.heading = angleTo(cop.at, next);
      if (far > left) {
        cop.at[0] += ((next[0] - cop.at[0]) / far) * left;
        cop.at[2] += ((next[2] - cop.at[2]) / far) * left;
        cop.step = (cop.step + left * 0.9) % 1;
        return false;
      }
      [cop.at[0], cop.at[2]] = [next[0], next[2]];
      left -= far;
      cop.path.shift();
    }
    return !cop.path.length;
  }

  #pose(cop, now) {
    const { player, at, yaw, pitch, step } = cop, swing = Math.sin(step * Math.PI * 2);
    holdPose(player, [at[0], PRISON_Y, at[2]], yaw, [
      [0, HEAD + 0.03 * Math.abs(swing), 0, pitch * 0.7],
      [-0.26, 0.09 + 0.12 * Math.max(0, Math.cos(step * Math.PI * 2)), 0.1 + 0.3 * swing, Math.PI / 2],
      [0.16, HEAD - 0.2 + Math.sin(pitch) * 0.45, 0.45 * Math.cos(pitch), pitch + Math.PI / 2],
    ], swing < 0 ? 1 : 0, now);
  }

  #shoot(cop, target, far, now, night) {
    const weapon = WEAPONS[cop.gun], held = this.room.combat.weapons[cop.gun];
    if (held.holder !== cop.player.id) return; // disarmed: that arm is gone
    cop.nextShot = now + rand(380, 700);
    const from = list(cop.player.lastHands[1]), to = list(target.lastHead);
    const luck = Math.random(), part = luck < 0.1 ? PART.head : luck < 0.7 ? PART.torso : luck < 0.85 ? PART.armL : PART.armR;
    const hits = Math.random() < Math.max(0.15, 0.72 - far * 0.028) * (night ? 0.5 : 1);
    if (part === PART.torso) to[1] -= 0.2;
    if (!hits) for (let k = 0; k < 3; k++) to[k] += rand(0.25, 0.6) * (Math.random() < 0.5 ? -1 : 1);
    const length = Math.hypot(...to.map((v, k) => v - from[k])) || 1, dir = to.map((v, k) => Math.round(((v - from[k]) / length) * 1000) / 1000);
    this.room.broadcast({ t: 'fire', id: cop.player.id, w: cop.gun, o: from.map((v) => Math.round(v * 1000) / 1000), d: dir });
    if (!hits) return;
    // Where that bullet meets the resting body, seen from the side it comes from.
    const s = Math.sin(target.headYaw), c = Math.cos(target.headYaw), x = -(dir[0] * c - dir[2] * s), z = -(dir[0] * s + dir[2] * c), n = Math.hypot(x, z) || 1;
    const side = part === PART.armL ? -1 : 1, out = rand(0.2, 0.6);
    const at = part === PART.head ? [(x / n) * 0.1, 0.4, (z / n) * 0.11] : part === PART.torso ? [(x / n) * 0.11, rand(0.02, 0.17), (z / n) * 0.11] : [side * out, 0.22, 0.045 + Math.sign(z || 1) * 0.05];
    if (target.body.cuts[part - PART.armL] && part >= PART.armL) return;
    this.room.combat.damage(target, { by: cop.player, weapon: cop.gun, part, amount: DAMAGE * PART_DAMAGE[part] * (weapon.damage > 20 ? 1.2 : 1), at: at.map((v) => Math.round(v * 1000) / 1000), dir }, now);
  }
}
