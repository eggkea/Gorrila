import { BURST_DAMAGE, CHOOSE_MS, DAY_MS, HOLD_MS, HUNT_MS, LOBBY_MS, MODES, MONSTERS, NIGHT_MS, PRISON_MS, monsterHealth } from '../shared/modes.js';
import { COP_SPAWNS, ESCAPED, PRISONER_SPAWNS } from '../shared/prison.js';
import { SPAWN } from '../shared/protocol.js';
import { PART, WEAPONS, weaponIndex } from '../shared/weapons.js';
import { Cops } from './cops.js';
import { distance, freshBody, vector } from './combat.js';
import { send } from './rooms.js';

const MONSTER_SPAWN = { x: 1, z: 16.5, radius: 1 };
const COP_GUNS = ['M4A1', 'SCARL'].map(weaponIndex), BLASTERS = WEAPONS.flatMap((w, i) => (w.acid ? [i] : []));
const SEIZE_SLACK = 2.8; // meters from a monster's hand to its victim's head, poses being a little old
const MAX_THROW = 22;
const NPC_RESPAWN_MS = 25_000;
const pick = (list) => list[Math.floor(Math.random() * list.length)];

/** The rules of one room: which mode, who is what, when it ends. Phases: lobby -> (choose ->) play -> lobby. */
export class Round {
  mode = 'free';
  phase = 'lobby';
  zone = 'forest';
  endsAt = 0;
  night = false;
  monster = null; // { id, kind, grips: [victim id or -1, ...], readyAt }
  cops = null;
  #before = -1; // last monster, so it is someone else's turn next
  #nightAt = 0;
  #ready = false;
  #tickAt = 0;

  constructor(room) {
    this.room = room;
  }

  state(now = performance.now()) {
    const { mode, phase, zone, night, monster } = this, beast = monster && this.room.players.get(monster.id);
    const left = mode === 'free' || (phase === 'lobby' && !this.#ready) ? 0 : Math.max(0, Math.round(this.endsAt - now));
    return { mode, phase, zone, night, left, monster: monster ? { id: monster.id, kind: monster.kind, hp: Math.ceil(beast?.body.hp ?? 0), max: beast?.body.max ?? 0 } : null };
  }

  #tell(text) {
    this.room.broadcast({ t: 'round', ...this.state(), text });
  }

  get #humans() {
    return [...this.room.players.values()].filter((p) => !p.npc);
  }

  get #rules() {
    return MODES.find((m) => m.id === this.mode);
  }

  canHurt(a, b) {
    if (this.phase !== 'play') return this.phase !== 'choose';
    if (b.role === 'escaped' || a.role === 'escaped') return false;
    return a.role !== b.role;
  }

  handle(player, msg, now) {
    if (msg.t === 'mode') this.#setMode(player, msg.mode, now);
    else if (msg.t === 'pick') this.phase === 'choose' && player.id === this.monster?.id && Object.hasOwn(MONSTERS, msg.kind) && this.#hunt(msg.kind, now);
    else if (msg.t === 'slam') this.#slam(player, Number(msg.speed), now);
    else if (this.phase === 'play' && player.role === 'monster' && !player.body.dead && player.lastHead) {
      if (msg.t === 'seize') this.#seize(player, msg, now);
      else if (msg.t === 'letgo') this.#letGo(player, msg, now);
      else if (msg.t === 'rip') this.#rip(player, msg, now);
      else if (msg.t === 'ability') this.#ability(player, now);
    }
  }

  // --- rounds ---------------------------------------------------------------------------------------------------

  /** Anyone may change the mode between rounds. During one, only somebody playing alone. */
  #setMode(player, mode, now) {
    if (!MODES.some((m) => m.id === mode) || mode === this.mode) return;
    if (this.phase !== 'lobby' && this.#humans.length > 1) return send(player.socket, { t: 'say', text: 'Wait until this round is over' });
    this.mode = mode;
    this.#toLobby(now, `${player.name} chose ${this.#rules.name}`);
  }

  #toLobby(now, text) {
    const wasPlaying = this.phase !== 'lobby';
    this.phase = 'lobby';
    this.zone = 'forest';
    this.night = false;
    this.monster = this.cops = null;
    this.#ready = this.#humans.length >= this.#rules.players;
    this.endsAt = now + LOBBY_MS;
    if (wasPlaying) {
      for (const p of [...this.room.players.values()]) if (p.npc) this.room.remove(p);
      this.room.combat.reset();
    }
    this.#tell(text);
    if (wasPlaying) for (const p of this.#humans) this.#become(p, null, now);
  }

  #start(now) {
    const players = this.#humans;
    if (this.mode === 'monster') {
      const choice = pick(players.filter((p) => p.id !== this.#before)) ?? players[0];
      this.#before = choice.id;
      this.monster = { id: choice.id, kind: null, grips: [-1, -1], readyAt: 0 };
      this.phase = 'choose';
      this.endsAt = now + CHOOSE_MS;
      return this.#tell(`${choice.name} becomes the monster`);
    }
    this.phase = 'play';
    this.zone = 'prison';
    this.endsAt = now + PRISON_MS;
    this.#nightAt = now + DAY_MS;
    this.room.combat.reset();
    this.#tell(this.mode === 'cops' ? 'Escape! Three cops are on patrol' : 'Prisoners: escape! Cops: stop them');
    const shuffled = players.map((p) => [Math.random(), p]).sort((a, b) => a[0] - b[0]).map(([, p]) => p);
    const cops = this.mode === 'prison' ? Math.max(1, Math.min(2, Math.floor(players.length / 2))) : 0;
    shuffled.forEach((p, i) => this.#become(p, i < cops ? 'cop' : 'prisoner', now));
    if (this.mode === 'cops') {
      this.cops = new Cops(this.room);
      for (const { player } of this.cops.all) this.#become(player, 'cop', now);
    }
  }

  #hunt(kind, now) {
    this.monster.kind = kind;
    this.phase = 'play';
    this.endsAt = now + HUNT_MS;
    const beast = this.room.players.get(this.monster.id);
    this.room.combat.release(beast);
    this.#become(beast, 'monster', now, kind);
    this.#tell(`The ${MONSTERS[kind].name} is loose!`);
  }

  /** Give a player a role, a whole body and a place to stand. */
  #become(player, role, now, kind = null) {
    player.role = role;
    player.kind = kind;
    this.spawn(player, now);
  }

  spawn(player, now) {
    this.room.combat.release(player);
    const { role, kind } = player;
    player.body = freshBody(now, role === 'monster' ? monsterHealth(this.#humans.length - 1) : undefined);
    let spawn = SPAWN;
    if (role === 'monster') spawn = MONSTER_SPAWN;
    else if (this.zone === 'prison') {
      const [x, , z] = role === 'cop' ? COP_SPAWNS[player.id % COP_SPAWNS.length] : PRISONER_SPAWNS[player.id % PRISONER_SPAWNS.length];
      spawn = { x, z, radius: 0.15 };
    }
    player.moveTo({ zone: this.zone, spawn, scale: MONSTERS[kind]?.scale ?? 1 }, now);
    this.room.broadcast({ t: 'spawn', id: player.id, role, kind, color: player.color, hp: player.body.hp, zone: this.zone, spawn });
    if (player.npc) this.cops.spawn(player);
    else if (role === 'cop') this.#issue(player, COP_GUNS);
    else if (player.acid) this.#issue(player, BLASTERS);
  }

  /** Somebody turned into an acid capuchin, or back. */
  outfit(player) {
    this.room.combat.release(player);
    if (player.acid) this.#issue(player, BLASTERS);
  }

  /** Cut a round short. */
  stop(now) {
    if (this.phase !== 'lobby') this.#toLobby(now, 'Round stopped');
  }

  /** The gun waits for its cop, whose controllers decide how it sits in the hand. */
  #issue(player, guns) {
    const w = guns.find((i) => this.room.combat.weapons[i].holder < 0 && this.room.combat.weapons[i].issued < 0) ?? guns[0];
    this.room.combat.weapons[w].issued = player.id;
    send(player.socket, { t: 'issue', w });
  }

  /** Somebody new: they join as a gorilla, or in prison as one more prisoner. */
  onJoin(player, now) {
    if (this.zone === 'prison') this.#become(player, 'prisoner', now);
    else if (player.acid) this.#issue(player, BLASTERS);
  }

  onLeave(player, now) {
    this.#free(player);
    if (player.id === this.monster?.id) this.#toLobby(now, 'The monster left');
    else if (this.mode === 'prison' && this.phase === 'play' && this.#humans.length && !this.#humans.some((p) => p.role === 'cop')) this.#toLobby(now, 'The cops left');
  }

  onDeath(player, now) {
    this.#free(player);
    if (player.npc) player.body.respawnAt = now + NPC_RESPAWN_MS;
    if (player.role === 'monster') {
      this.endsAt = now + 4000; // time to enjoy it
      this.monster.beaten = true;
    }
    if (player.role === 'cop' && player.lastHead) {
      // A cop's gun stays on the floor for the prisoners.
      for (const [i, w] of this.room.combat.weapons.entries()) {
        if (w.holder !== player.id || !player.npc) continue;
        const { x, y, z } = player.lastHands[w.hand], from = [x, y, z].map((v) => Math.round(v * 1000) / 1000);
        this.room.combat.lay(i, { from, v: [0, 0, 0], p: [from[0], this.#floor + 0.03, from[2]], yaw: 0 }, now);
      }
    }
  }

  get #floor() {
    return COP_SPAWNS[0][1];
  }

  tick(now) {
    const dt = Math.min(0.2, (now - (this.#tickAt || now)) / 1000);
    this.#tickAt = now;
    if (this.mode === 'free' || !this.#humans.length) return;
    if (this.phase === 'lobby') {
      const ready = this.#humans.length >= this.#rules.players;
      if (ready !== this.#ready) {
        this.#ready = ready;
        this.endsAt = now + LOBBY_MS;
        this.#tell(ready ? 'Enough players: starting soon' : `Needs ${this.#rules.players} players`);
      }
      if (ready && now >= this.endsAt) this.#start(now);
      return;
    }
    if (this.phase === 'choose') return void (now >= this.endsAt && this.#hunt(pick(Object.keys(MONSTERS)), now));

    if (this.monster) {
      for (const p of this.#humans) if (p.body.held && now > p.body.held.until) this.#throw(p, [0, 1, 0], now);
      if (now < this.endsAt) return;
      const beast = this.room.players.get(this.monster.id), { name } = MONSTERS[this.monster.kind];
      return this.#toLobby(now, this.monster.beaten ? `The ${name} is dead. Gorillas win!` : `Time is up: ${beast.name} got away`);
    }
    if (now >= this.#nightAt) {
      this.night = !this.night;
      this.#nightAt = now + (this.night ? NIGHT_MS : DAY_MS);
      this.#tell(this.night ? 'Lights out! Cops can barely see' : 'Morning');
    }
    this.cops?.update(dt, now, this.night);
    const inmates = this.#humans.filter((p) => p.role === 'prisoner');
    for (const p of inmates) {
      if (p.body.dead || !p.lastHead || Math.max(Math.abs(p.lastHead.x), Math.abs(p.lastHead.z)) < ESCAPED) continue;
      p.role = 'escaped';
      p.body.wounds = [];
      this.room.broadcast({ t: 'escaped', id: p.id });
    }
    const out = this.#humans.filter((p) => p.role === 'escaped').length, total = out + this.#humans.filter((p) => p.role === 'prisoner').length;
    if (now >= this.endsAt || out === total) this.#toLobby(now, out === total ? 'Everyone escaped!' : `${out} of ${total} escaped`);
  }

  // --- the monster's hands and ability ----------------------------------------------------------------------------

  #seize(monster, { to, hand, part }, now) {
    const victim = this.room.players.get(to), { grips } = this.monster;
    if ((hand !== 0 && hand !== 1) || grips[hand] >= 0 || !Object.values(PART).includes(part)) return;
    if (!victim?.lastHead || victim === monster || victim.body.dead || now < victim.body.safeUntil) return;
    if (distance(monster.lastHands[hand], victim.lastHead) > SEIZE_SLACK || this.room.referee?.reaches(monster, victim) === false) return;
    if (victim.body.cuts[part - PART.armL]) return;
    grips[hand] = to;
    victim.body.held ??= { hand, until: now + HOLD_MS };
    this.room.broadcast({ t: 'seize', id: monster.id, to, hand, part });
  }

  #letGo(monster, { hand, v }, now) {
    const { grips } = this.monster, to = grips[hand], victim = this.room.players.get(to), speed = vector(v, 100);
    if ((hand !== 0 && hand !== 1) || !(to >= 0) || !speed) return;
    grips[hand] = -1;
    if (!victim?.body.held) return;
    if (grips[1 - hand] === to) {
      victim.body.held.hand = 1 - hand; // the other hand still has them
      this.room.broadcast({ t: 'seize', id: monster.id, to, hand: 1 - hand, part: null });
      return;
    }
    this.#throw(victim, speed, now);
  }

  #throw(victim, v, now) {
    const speed = Math.hypot(...v), k = speed > MAX_THROW ? MAX_THROW / speed : 1;
    this.#free(victim, v.map((n) => Math.round(n * k * 100) / 100));
    victim.body.thrown = { by: this.monster.id, until: now + 5000 };
  }

  /** Out of the monster's hands. */
  #free(victim, v = null) {
    if (this.monster) for (const i of [0, 1]) if (this.monster.grips[i] === victim.id || this.monster.id === victim.id) this.monster.grips[i] = -1;
    if (this.monster?.id === victim.id) for (const p of this.room.players.values()) if (p.body.held) this.#free(p, [0, 0, 0]);
    if (!victim.body.held) return;
    victim.body.held = null;
    this.room.broadcast({ t: 'throw', id: victim.id, v: v ?? [0, 0, 0] });
  }

  /** A thrown player reports how hard they hit something. */
  #slam(player, speed, now) {
    const { thrown } = player.body;
    if (!thrown || now > thrown.until || !(speed > 6)) return;
    player.body.thrown = null;
    this.room.combat.damage(player, { by: this.room.players.get(thrown.by), part: PART.torso, amount: Math.min(95, (speed - 5) * 7), at: [0, 0.08, -0.11], dir: [0, -1, 0], blunt: true }, now);
  }

  #rip(monster, { to, part }, now) {
    const victim = this.room.players.get(to);
    if (!victim || victim.body.dead || victim.powers.god || !this.monster.grips.every((g) => g === to) || !Object.values(PART).includes(part) || victim.body.cuts[part - PART.armL]) return;
    const side = part === PART.armL ? -1 : 1, arm = part >= PART.armL;
    const at = arm ? [side * 0.19, 0.22, 0.02] : part === PART.head ? [0, 0.262, 0] : [0, 0.07, 0];
    this.monster.grips = this.monster.grips.map((g, i) => (i === victim.body.held?.hand ? g : -1)); // that hand now holds a piece
    this.room.combat.damage(victim, { by: monster, part, amount: arm ? 45 : 1000, at, dir: [arm ? side : 0, arm ? 0 : 1, 0], plane: arm ? [1, 0, 0] : [0, 1, 0], severs: true, rough: 1 }, now);
  }

  #ability(monster, now) {
    const { kind } = this.monster, { radius, cooldown } = MONSTERS[kind];
    if (now < this.monster.readyAt) return;
    this.monster.readyAt = now + cooldown;
    const near = [...this.room.players.values()].filter((p) => p !== monster && !p.body.dead && p.lastHead && now > p.body.safeUntil && distance(p.lastHead, monster.lastHead) < radius);
    const { x, y, z } = monster.lastHead;
    this.room.broadcast({ t: 'ability', id: monster.id, kind, at: [x, y, z].map((v) => Math.round(v * 100) / 100), hit: near.map((p) => p.id) });
    if (kind === 'boss') for (const p of near) p.body.thrown = { by: monster.id, until: now + 2500 }; // they fly, and may crash
    if (kind !== 'crystal') return;
    for (const p of near) this.room.combat.damage(p, { by: monster, part: PART.torso, amount: BURST_DAMAGE, at: [0, 0, -0.1], dir: [0, 1, 0] }, now);
  }
}
