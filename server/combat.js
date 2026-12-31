import { PART, AID_REACH, BURN, BURN_MS, CLOT_MS, GRAB_REACH, HEAD_SEVER_DAMAGE, MAX_HP, MAX_WOUNDS, PART_DAMAGE, RESPAWN_MS, SAFE_MS, SEVER_DAMAGE, STUMP_BLEED, WEAPONS, WEAPON_RETURN_MS, WOUND_BLEED, homeOf } from '../shared/weapons.js';
import { comesOff, makeCut, straightCut } from '../shared/cuts.js';
import { inBounds } from '../shared/protocol.js';
import { send } from './rooms.js';

const TIMING_SLACK = 0.6; // network jitter can squeeze shots together
const REACH_SLACK = 1.2; // meters; poses are up to a few ticks old
const BLEED_TICK = 500;

export const vector = (v, limit) => (Array.isArray(v) && v.length === 3 && v.every((n) => Number.isFinite(n) && Math.abs(n) <= limit) ? v.map((n) => Math.round(n * 1000) / 1000) : null);
export const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const armOf = (part) => (part === PART.armL ? 0 : part === PART.armR ? 1 : -1);

export const freshBody = (now, hp = MAX_HP) => ({
  hp, max: hp, dead: false, shot: null, respawnAt: 0, safeUntil: now + SAFE_MS, armDamage: [0, 0], cuts: [0, 0], wounds: [], nextWound: 0,
  attacker: null, burnsUntil: 0, shots: 0, nextShot: 0, nextSwing: new Map(), held: null, thrown: null,
});

/** Weapons, health and death for one room. Clients report what they did; this decides what it was worth. */
export class Combat {
  weapons = WEAPONS.map(() => ({ holder: -1, hand: 0, aim: null, rest: null, movedAt: 0, issued: -1 }));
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
    else if (msg.t === 'patch') this.#patch(player, msg);
  }

  #held(player, index) {
    const w = Number.isInteger(index) ? this.weapons[index] : null;
    return w && w.holder === player.id ? w : null;
  }

  /** Everything back in its place, e.g. because the map changes. Clients do the same when the round message says so. */
  reset() {
    for (const w of this.weapons) Object.assign(w, { holder: -1, rest: null, issued: -1 });
  }

  /** `aim` is how the weapon sits in that hand, which depends on the controller. */
  #grab(player, { w: index, hand, aim }) {
    const w = Number.isInteger(index) ? this.weapons[index] : null;
    if (!w || w.holder >= 0 || player.body.dead || player.role === 'monster' || !player.lastHead || (hand !== 0 && hand !== 1) || player.body.cuts[hand]) return;
    if (this.weapons.some((o) => o.holder === player.id && o.hand === hand)) return;
    if (w.issued >= 0 ? w.issued !== player.id : false) return;
    if (w.issued < 0) {
      const home = homeOf(this.room.round.zone, index);
      const at = w.rest ? { x: w.rest.p[0], y: w.rest.p[1], z: w.rest.p[2] } : home;
      if (!at || distance(player.lastHands[hand], at) > GRAB_REACH + REACH_SLACK) return;
    }
    if (!Array.isArray(aim) || aim.length !== 4 || !aim.every(Number.isFinite) || Math.abs(Math.hypot(...aim) - 1) > 0.02) return;
    this.give(player, index, hand, aim);
  }

  give(player, index, hand, aim) {
    const issued = WEAPONS[index].acid ? player.id : -1;
    Object.assign(this.weapons[index], { holder: player.id, hand, aim, rest: null, issued });
    this.room.broadcast({ t: 'grab', w: index, id: player.id, hand, aim });
  }

  /** The thrower works out where the weapon lands, so everyone sees it come to rest in the same place. */
  #drop(player, msg, now) {
    const w = this.#held(player, msg.w);
    if (w && WEAPONS[msg.w].acid) return this.#stow(msg.w);
    const from = vector(msg.from, 100), v = vector(msg.v, 40), p = vector(msg.p, 100);
    if (!w || !from || !v || !p || !player.lastHead) return;
    const hand = player.lastHands[w.hand];
    if (!inBounds(this.room.round.zone, ...p) || distance(hand, { x: from[0], y: from[1], z: from[2] }) > 3) return this.#sendHome(msg.w);
    const yaw = Number.isFinite(msg.yaw) ? msg.yaw : 0;
    this.lay(msg.w, { from, v, p, yaw }, now);
  }

  /** Put a weapon down for anyone to take. */
  lay(index, { from, v, p, yaw }, now) {
    Object.assign(this.weapons[index], { holder: -1, rest: { p, yaw }, movedAt: now });
    this.room.broadcast({ t: 'drop', w: index, from, v, p, yaw });
  }

  #sendHome(index) {
    Object.assign(this.weapons[index], { holder: -1, rest: null, issued: -1 });
    this.room.broadcast({ t: 'home', w: index });
  }

  /** Out of the hand. An acid blaster stays its owner's, who can draw it again. */
  #stow(index) {
    const { issued } = this.weapons[index];
    this.#sendHome(index);
    if (WEAPONS[index].acid) this.weapons[index].issued = issued;
  }

  #fire(player, msg, now) {
    const weapon = WEAPONS[msg.w], from = vector(msg.o, 100), d = vector(msg.d, 1.01), { body } = player;
    if (!this.#held(player, msg.w) || !['auto', 'semi'].includes(weapon.kind) || !from || !d || body.dead || now < body.nextShot) return;
    const start = { x: from[0], y: from[1], z: from[2] };
    if (this.room.referee?.shot(player, start, now) === false) return void (body.shot = null);
    body.shot = { from: start, d };
    body.nextShot = Math.max(now, body.nextShot + weapon.interval * TIMING_SLACK) + weapon.interval * TIMING_SLACK;
    body.shots = weapon.pellets; // each shot can land this many hits
    this.room.broadcast({ t: 'fire', id: player.id, w: msg.w, o: from, d }, player);
  }

  #hit(player, msg, now) {
    const weapon = WEAPONS[msg.w], target = this.room.players.get(msg.to), { body } = player;
    const at = vector(msg.at, 3), dir = vector(msg.d, 1.01), part = msg.part;
    if (!this.#held(player, msg.w) || weapon.kind === 'aid' || !target || target === player || !at || !dir || !Object.values(PART).includes(part) || !player.lastHead || !target.lastHead) return;
    const victim = target.body;
    if (body.dead || victim.dead || now < victim.safeUntil || !this.room.round.canHurt(player, target)) return;
    const gone = victim.cuts[armOf(part)];
    if (gone && comesOff(gone, at)) return; // that piece is on the floor
    if (distance(player.lastHead, target.lastHead) > weapon.range + REACH_SLACK) return;
    if (this.room.referee?.hits(player, target, msg.w, now) === false) return;

    let count = 1;
    if (weapon.kind === 'melee') {
      if (now < (body.nextSwing.get(target.id) ?? 0)) return;
      body.nextSwing.set(target.id, now + weapon.interval * TIMING_SLACK);
    } else {
      count = Math.min(body.shots, Math.max(1, Math.floor(Number(msg.n)) || 1));
      if (count < 1) return;
      body.shots -= count;
    }
    // The plane a blade moved in, across the resting body.
    const normal = weapon.kind === 'melee' && !weapon.blunt ? vector(msg.plane, 1.01) : null;
    const plane = normal && Math.hypot(...normal) > 0.5 ? normal : null;
    this.damage(target, { by: player, weapon: msg.w, part, amount: weapon.damage * PART_DAMAGE[part] * count, at, dir, blunt: Boolean(weapon.blunt), count, plane, severs: Boolean(plane && weapon.severs) }, now);
  }

  /**
   * plane: the normal of the blade's path, if there was one. severs: it goes right through. rough: torn, not cut.
   * w is null for hits without a weapon (falls, claws).
   */
  damage(target, { by = null, weapon = null, part, amount, at, dir, blunt = false, count = 1, plane = null, severs = false, rough = 0 }, now) {
    const victim = target.body, arm = armOf(part), monster = target.role === 'monster', acid = Boolean(WEAPONS[weapon]?.acid);
    if (target.powers.god) return;
    if (by?.powers.might) amount = 1e6;
    if (acid) victim.burnsUntil = now + BURN_MS;
    if (monster && part === PART.head) amount *= 0.6;
    victim.hp = Math.max(0, victim.hp - amount);
    if (by) victim.attacker = by.id;
    let cut = null;
    const slice = () => (plane ? makeCut(part, plane, at, rough) : straightCut(part, at));
    if (!monster) {
      if (arm >= 0 && !victim.cuts[arm]) {
        victim.armDamage[arm] += amount;
        if (severs || victim.armDamage[arm] >= SEVER_DAMAGE) {
          victim.cuts[arm] = cut = slice();
          victim.wounds = victim.wounds.filter((w) => !comesOff(cut, w.at));
          for (const [i, w] of this.weapons.entries()) if (w.holder === target.id && w.hand === arm) this.#stow(i);
        }
      }
      if (victim.hp <= 0 && ((part === PART.head && amount >= HEAD_SEVER_DAMAGE && !blunt) || (part === PART.torso && severs))) cut = slice();
    }
    let wound = null;
    if (!cut && !monster && !acid && victim.hp > 0) {
      wound = victim.nextWound++;
      if (!blunt) victim.wounds.push({ id: wound, at, rate: WOUND_BLEED, until: now + CLOT_MS });
      if (victim.wounds.length > MAX_WOUNDS) victim.wounds.shift();
    } else if (cut && arm >= 0) {
      wound = victim.nextWound++;
      victim.wounds.push({ id: wound, at: cut.plane, arm, rate: STUMP_BLEED, until: Infinity });
    }
    this.room.broadcast({ t: 'hit', to: target.id, by: by?.id ?? null, w: weapon, part, at, d: dir, hp: Math.ceil(victim.hp), cut, blunt, n: count, plane, wound });
    if (victim.hp <= 0) this.#kill(target, dir, part, now);
  }

  /** A band-aid on one wound, your own or someone else's. */
  #patch(player, { w: index, to, wound }) {
    const target = this.room.players.get(to);
    if (!this.#held(player, index) || WEAPONS[index].kind !== 'aid' || player.body.dead || !target?.lastHead || target.body.dead) return;
    if (distance(player.lastHands[this.weapons[index].hand], target.lastHead) > AID_REACH + REACH_SLACK + 1) return;
    const { body } = target, i = body.wounds.findIndex((x) => x.id === wound);
    if (i < 0) return;
    body.wounds.splice(i, 1);
    body.hp = Math.min(body.max, body.hp + 10);
    this.room.broadcast({ t: 'patch', to, wound, hp: Math.ceil(body.hp) });
    this.#sendHome(index);
  }

  #kill(target, dir, part, now) {
    const { body } = target;
    body.dead = true;
    body.respawnAt = now + RESPAWN_MS;
    const killer = this.room.players.get(body.attacker);
    if (killer && killer !== target) killer.kills++;
    this.room.broadcast({ t: 'die', id: target.id, by: killer?.id ?? null, kills: killer?.kills ?? 0, d: dir, part, melt: now < body.burnsUntil });
    this.room.round.onDeath(target, now);
  }

  /** Put back whatever a leaving or respawning player still holds. */
  release(player) {
    for (const [i, w] of this.weapons.entries()) if (w.holder === player.id || w.issued === player.id) this.#sendHome(i);
  }

  /** Nothing hurts this player any more, and nothing still does. */
  protect({ id, body, powers }) {
    if (!powers.god || body.dead) return;
    body.hp = body.max;
    body.burnsUntil = 0;
    for (const { id: wound } of body.wounds.splice(0)) this.room.broadcast({ t: 'patch', to: id, wound, hp: body.hp });
    send(this.room.players.get(id).socket, { t: 'hp', hp: body.hp, bleeding: [] });
  }

  tick(now) {
    const bleed = now - this.#bledAt >= BLEED_TICK;
    if (bleed) this.#bledAt = now;
    for (const p of [...this.room.players.values()]) {
      const { body } = p;
      if (body.dead) {
        if (now >= body.respawnAt) this.room.round.spawn(p, now);
      } else if (bleed && (body.wounds.length || now < body.burnsUntil)) {
        body.wounds = body.wounds.filter((w) => w.until > now);
        const rate = body.wounds.reduce((sum, w) => sum + w.rate, now < body.burnsUntil ? BURN : 0);
        body.hp = Math.max(0, body.hp - (rate * BLEED_TICK) / 1000);
        send(p.socket, { t: 'hp', hp: Math.ceil(body.hp), bleeding: body.wounds.map((w) => w.id) });
        if (body.hp <= 0) this.#kill(p, [0, -1, 0], PART.torso, now);
      }
    }
    for (const [i, w] of this.weapons.entries()) if (w.rest && w.holder < 0 && now - w.movedAt > WEAPON_RETURN_MS) this.#sendHome(i);
  }
}
