import { BOUNDS } from '../shared/protocol.js';
import {
  BLEED_PER_SECOND, GRAB_REACH, HEAD_SEVER_DAMAGE, HOMES, MAX_HP, PART, PART_DAMAGE, RESPAWN_MS, SAFE_MS, SEVER_DAMAGE, WEAPONS, WEAPON_RETURN_MS,
} from '../shared/weapons.js';
import { send } from './rooms.js';

const TIMING_SLACK = 0.6; // network jitter can squeeze shots together
const REACH_SLACK = 1.2; // meters; poses are up to a few ticks old
const BLEED_TICK = 500;

const vector = (v, limit) => (Array.isArray(v) && v.length === 3 && v.every((n) => Number.isFinite(n) && Math.abs(n) <= limit) ? v.map((n) => Math.round(n * 1000) / 1000) : null);
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

export const freshBody = (now) => ({ hp: MAX_HP, dead: false, respawnAt: 0, safeUntil: now + SAFE_MS, armDamage: [0, 0], cuts: [0, 0], attacker: null, shots: 0, nextShot: 0, nextSwing: new Map() });

/** Weapons, health and death for one room. Clients report what they did; this decides what it was worth. */
export class Combat {
  weapons = WEAPONS.map(() => ({ holder: -1, hand: 0, aim: null, rest: null, movedAt: 0 }));
  #bledAt = 0;

  constructor(room) {
    this.room = room;
  }

  /** What a newcomer needs to know. */
  get state() {
    return this.weapons.flatMap((w, i) => (w.holder >= 0 || w.rest ? [{ w: i, id: w.holder, hand: w.hand, aim: w.aim, rest: w.rest }] : []));
  }

  handle(player, msg, now) {
    if (msg.t === 'grab') this.#grab(player, msg);
    else if (msg.t === 'drop') this.#drop(player, msg, now);
    else if (msg.t === 'fire') this.#fire(player, msg, now);
    else if (msg.t === 'hit') this.#hit(player, msg, now);
  }

  #held(player, index) {
    const w = Number.isInteger(index) ? this.weapons[index] : null;
    return w && w.holder === player.id ? w : null;
  }

  /** `aim` is how the weapon sits in that hand, which depends on the controller. */
  #grab(player, { w: index, hand, aim }) {
    const w = Number.isInteger(index) ? this.weapons[index] : null;
    if (!w || w.holder >= 0 || player.body.dead || !player.lastHead || (hand !== 0 && hand !== 1) || player.body.cuts[hand]) return;
    if (this.weapons.some((o) => o.holder === player.id && o.hand === hand)) return;
    const [x, y, z] = w.rest?.p ?? [HOMES[index].x, HOMES[index].y, HOMES[index].z];
    if (distance(player.lastHands[hand], { x, y, z }) > GRAB_REACH + REACH_SLACK) return;
    if (!Array.isArray(aim) || aim.length !== 4 || !aim.every(Number.isFinite) || Math.abs(Math.hypot(...aim) - 1) > 0.02) return;
    Object.assign(w, { holder: player.id, hand, aim, rest: null });
    this.room.broadcast({ t: 'grab', w: index, id: player.id, hand, aim });
  }

  /** The thrower works out where the weapon lands, so everyone sees it come to rest in the same place. */
  #drop(player, msg, now) {
    const w = this.#held(player, msg.w);
    const from = vector(msg.from, 100), v = vector(msg.v, 40), p = vector(msg.p, 100);
    if (!w || !from || !v || !p || !player.lastHead) return;
    const hand = player.lastHands[w.hand];
    const inBounds = Math.hypot(p[0], p[2]) < BOUNDS.radius && p[1] > BOUNDS.minY && p[1] < BOUNDS.maxY;
    if (!inBounds || distance(hand, { x: from[0], y: from[1], z: from[2] }) > 3) return this.#sendHome(msg.w);
    const yaw = Number.isFinite(msg.yaw) ? msg.yaw : 0;
    Object.assign(w, { holder: -1, rest: { p, yaw }, movedAt: now });
    this.room.broadcast({ t: 'drop', w: msg.w, from, v, p, yaw });
  }

  #sendHome(index) {
    Object.assign(this.weapons[index], { holder: -1, rest: null });
    this.room.broadcast({ t: 'home', w: index });
  }

  #fire(player, msg, now) {
    const weapon = WEAPONS[msg.w], from = vector(msg.o, 100), d = vector(msg.d, 1.01), { body } = player;
    if (!this.#held(player, msg.w) || weapon.kind === 'melee' || !from || !d || body.dead || now < body.nextShot) return;
    body.nextShot = Math.max(now, body.nextShot + weapon.interval * TIMING_SLACK) + weapon.interval * TIMING_SLACK;
    body.shots = weapon.pellets; // each shot can land this many hits
    this.room.broadcast({ t: 'fire', id: player.id, w: msg.w, o: from, d }, player);
  }

  #hit(player, msg, now) {
    const weapon = WEAPONS[msg.w], target = this.room.players.get(msg.to), { body } = player;
    const at = vector(msg.at, 1.5), dir = vector(msg.d, 1.01), part = msg.part;
    if (!this.#held(player, msg.w) || !target || target === player || !at || !dir || !Object.values(PART).includes(part) || !player.lastHead || !target.lastHead) return;
    const victim = target.body;
    if (body.dead || victim.dead || now < victim.safeUntil) return;
    const arm = part === PART.armL ? 0 : part === PART.armR ? 1 : -1;
    if (arm >= 0 && victim.cuts[arm] && Math.abs(at[0]) > victim.cuts[arm]) return; // that piece is gone
    if (distance(player.lastHead, target.lastHead) > weapon.range + REACH_SLACK) return;

    let count = 1;
    if (weapon.kind === 'melee') {
      if (now < (body.nextSwing.get(target.id) ?? 0)) return;
      body.nextSwing.set(target.id, now + weapon.interval * TIMING_SLACK);
    } else {
      count = Math.min(body.shots, Math.max(1, Math.floor(Number(msg.n)) || 1));
      if (count < 1) return;
      body.shots -= count;
    }
    this.damage(target, { by: player, weapon: msg.w, part, amount: weapon.damage * PART_DAMAGE[part] * count, at, dir, blunt: Boolean(weapon.blunt), count }, now);
  }

  damage(target, { by, weapon, part, amount, at, dir, blunt, count }, now) {
    const victim = target.body, arm = part === PART.armL ? 0 : part === PART.armR ? 1 : -1;
    victim.hp = Math.max(0, victim.hp - amount);
    victim.attacker = by?.id ?? null;
    let cut = null;
    if (arm >= 0 && !victim.cuts[arm]) {
      victim.armDamage[arm] += amount;
      if (victim.armDamage[arm] >= SEVER_DAMAGE) {
        victim.cuts[arm] = Math.min(0.6, Math.max(0.18, Math.abs(at[0])));
        cut = { part, at: victim.cuts[arm] };
        for (const [i, w] of this.weapons.entries()) if (w.holder === target.id && w.hand === arm) this.#sendHome(i);
      }
    }
    if (victim.hp <= 0 && part === PART.head && amount >= HEAD_SEVER_DAMAGE) cut = { part, at: 1 };
    this.room.broadcast({ t: 'hit', to: target.id, by: by?.id ?? null, w: weapon, part, at, d: dir, hp: Math.ceil(victim.hp), cut, blunt, n: count });
    if (victim.hp <= 0) this.#kill(target, dir, part, now);
  }

  #kill(target, dir, part, now) {
    const { body } = target;
    body.dead = true;
    body.respawnAt = now + RESPAWN_MS;
    const killer = this.room.players.get(body.attacker);
    if (killer && killer !== target) killer.kills++;
    this.room.broadcast({ t: 'die', id: target.id, by: killer?.id ?? null, kills: killer?.kills ?? 0, d: dir, part });
  }

  /** Put back whatever a leaving or respawning player still holds. */
  release(player) {
    for (const [i, w] of this.weapons.entries()) if (w.holder === player.id) this.#sendHome(i);
  }

  tick(now) {
    const bleed = now - this.#bledAt >= BLEED_TICK;
    if (bleed) this.#bledAt = now;
    for (const p of this.room.players.values()) {
      const { body } = p;
      if (body.dead) {
        if (now < body.respawnAt) continue;
        this.release(p);
        p.body = freshBody(now);
        p.lastHead = null;
        this.room.broadcast({ t: 'spawn', id: p.id });
      } else if (bleed) {
        const lost = body.cuts.filter(Boolean).length;
        if (!lost) continue;
        body.hp = Math.max(0, body.hp - (lost * BLEED_PER_SECOND * BLEED_TICK) / 1000);
        send(p.socket, { t: 'hp', hp: Math.ceil(body.hp) });
        if (body.hp <= 0) this.#kill(p, [0, -1, 0], PART.torso, now);
      }
    }
    for (const [i, w] of this.weapons.entries()) if (w.rest && w.holder < 0 && now - w.movedAt > WEAPON_RETURN_MS) this.#sendHome(i);
  }
}
