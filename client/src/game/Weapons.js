import { BatchedMesh, BufferGeometry, Line, LineBasicMaterial, Matrix4, Mesh, MeshBasicMaterial, MeshLambertMaterial, IcosahedronGeometry, FrontSide, Quaternion, Ray, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { AID_REACH, GRAB_REACH, PUNCH_MS, WEAPONS, homeOf } from '../../../shared/weapons.js';
import weaponsUrl from '../assets/weapons.glb?url';
import { FLY_STEP, flyStep } from './flight.js';
import { rayBody } from './hitTest.js';

// Weapon models have the grip at the origin, the muzzle or blade along -Z and up along +Y.
const X = new Vector3(1, 0, 0), Y = new Vector3(0, 1, 0), Z = new Vector3(0, 0, 1);
const ONE = new Vector3(1, 1, 1);
const GUN_AIM = new Quaternion().setFromAxisAngle(X, -Math.PI / 2); // barrel along the fingers
const BLADE_AIM = new Quaternion(); // blade out of the thumb side of the fist
const UPRIGHT = new Quaternion().setFromAxisAngle(X, Math.PI / 2);
const ON_SIDE = new Quaternion().setFromAxisAngle(Z, Math.PI / 2);
const FLAT = new Quaternion();

const TRACERS = 10, TRACER_LIFE = 0.06;
const SWING_SPEED = 2.2; // meters per second at the tip before a blade does anything
const THROW_FRAMES = 6;
const LIVE_THROW = 5; // meters per second at which a grenade leaving the hand was meant to go off
const PUNCH_SPEED = 1.6, FIST_SIZE = 0.13; // of a fist, relative to the head, for a player of normal size

const m = new Matrix4();
const q = new Quaternion();
const p = new Vector3();
const dir = new Vector3();
const side = new Vector3();
const lift = new Vector3();
const from = new Vector3();
const tip = new Vector3();
const ray = new Ray();
const round = (v) => v.toArray().map((n) => Math.round(n * 1000) / 1000);

export async function loadWeapons() {
  const { scene } = await new GLTFLoader().loadAsync(weaponsUrl);
  const meshes = WEAPONS.map((w) => scene.getObjectByName(w.mesh));
  return { geometries: meshes.map((mesh) => mesh.geometry), map: meshes[0].material.map };
}

export class Weapons {
  items = WEAPONS.map(() => ({ holder: null, hand: 0, aim: new Quaternion(), rest: null, fly: null, kick: 0, p: new Vector3(), q: new Quaternion() }));
  zone = 'forest';
  issued = -1; // a weapon this player starts with
  #keep = [false, false]; // held without gripping until the player grips once
  mine = [-1, -1]; // weapon in each of the local player's hands
  #next = [0, 0];
  #armed = [false, false]; // a grenade without its pin in that hand
  #was = [0, 1].map(() => ({ grab: false, trigger: false, tip: null, body: new Vector3(), trail: [], swung: new Map(), fist: new Vector3(), skull: new Vector3() }));
  #asked = [0, 0];

  /**
   * game: { network, sound, gore, remotes, player, pulse(side, strength, ms), local: PlayerModel, dead }
   */
  constructor(scene, world, { geometries, map }, game) {
    this.world = world.fork();
    this.game = game;
    const count = (key) => geometries.reduce((n, g) => n + (key === 'index' ? g.index : g.attributes.position).count, 0);
    this.mesh = new BatchedMesh(WEAPONS.length, count('position'), count('index'), new MeshLambertMaterial({ map }));
    this.mesh.frustumCulled = false; // instances are culled one by one
    this.muzzles = geometries.map((g) => {
      g.computeBoundingBox();
      const at = g.attributes.position, out = new Vector3(0, 0, g.boundingBox.min.z);
      let n = 0;
      for (let i = 0; i < at.count; i++) if (at.getZ(i) < out.z + 0.02 && ++n) out.y += at.getY(i);
      out.y /= n;
      this.mesh.addInstance(this.mesh.addGeometry(g));
      return out;
    });
    scene.add(this.mesh);

    this.tracers = Array.from({ length: TRACERS }, () => {
      const line = new Line(new BufferGeometry().setFromPoints([new Vector3(), new Vector3(0, 0, -1)]), new LineBasicMaterial({ color: 0xffe2a0, transparent: true, fog: false }));
      const flash = new Mesh(new IcosahedronGeometry(0.05, 0), new MeshBasicMaterial({ color: 0xffd27a, transparent: true, fog: false }));
      line.frustumCulled = false;
      line.visible = flash.visible = false;
      scene.add(line, flash);
      return { line, flash, life: 0 };
    });
    this.nextTracer = 0;
    this.items.forEach((_, i) => this.#home(i));
  }

  /** The scoped weapon in a hand, or null: { w, scope, item }. */
  get scoped() {
    const w = this.mine.find((i) => i >= 0 && WEAPONS[i].scope);
    return w === undefined ? null : { w, scope: WEAPONS[w].scope, item: this.items[w] };
  }

  get me() {
    return this.game.network.id;
  }

  // --- what the server says -------------------------------------------------------------------------------------

  /** Everything back in place, then the room's current state. */
  sync(list, { zone, deal }) {
    Object.assign(this, { zone, deal });
    this.issued = -1;
    this.mine.fill(-1);
    this.items.forEach((_, i) => this.#home(i));
    for (const { w, id, hand, aim, rest } of list) {
      if (id >= 0) this.onGrab({ w, id, hand, aim });
      else this.#rest(w, rest);
    }
  }

  onGrab({ w, id, hand, aim }) {
    const item = this.items[w];
    Object.assign(item, { holder: id, hand, rest: null, fly: null, gone: false });
    this.mesh.setVisibleAt(w, true);
    item.aim.fromArray(aim);
    if (id === this.me) {
      this.mine[hand] = w;
      this.#was[hand].tip = null;
      this.#keep[hand] = !this.#was[hand].grab;
      this.#armed[hand] = false;
      this.game.pulse(hand, 0.5, 40);
    }
    this.game.sound.click(item.p);
  }

  onDrop({ w, from: start, v, p: end, yaw }) {
    this.#release(w);
    const item = this.items[w];
    item.fly = { v: new Vector3(...v), owed: 0, rest: { p: end, yaw } };
    item.p.fromArray(start);
  }

  onHome({ w }) {
    this.#release(w);
    this.#home(w);
  }

  onFire({ id, w, o, d }) {
    this.#place(w); // the muzzle where that player holds it now
    this.#shotEffects(w, p.fromArray(o).clone(), [new Vector3(...d)]);
  }

  #release(w) {
    const item = this.items[w];
    if (item.holder === this.me && this.mine[item.hand] === w) this.mine[item.hand] = -1;
    item.holder = null;
  }

  #home(w) {
    const home = homeOf(this.zone, w, this.deal), item = this.items[w];
    Object.assign(item, { holder: null, rest: null, fly: null, gone: !home });
    this.mesh.setVisibleAt(w, Boolean(home));
    if (!home) return;
    item.p.set(home.x, home.y, home.z);
    // On a plinth: standing on its stock, flat side outward.
    item.q.setFromAxisAngle(Y, -home.angle).multiply(home.flat ? (WEAPONS[w].kind === 'aid' ? FLAT : ON_SIDE) : UPRIGHT);
    this.#draw(w);
  }

  #rest(w, rest) {
    const item = this.items[w];
    Object.assign(item, { rest, fly: null, gone: false });
    this.mesh.setVisibleAt(w, true);
    item.p.fromArray(rest.p);
    item.q.setFromAxisAngle(Y, rest.yaw).multiply(ON_SIDE);
    this.#draw(w);
  }

  #draw(w) {
    const item = this.items[w];
    this.mesh.setMatrixAt(w, m.compose(item.p, item.q, ONE));
  }

  // --- every frame ----------------------------------------------------------------------------------------------

  /** @param view desktop only: { p, q } of the camera, which is what shots follow there */
  update(dt, hands, view) {
    this.items.forEach((item, w) => {
      if (item.gone) return;
      item.kick = Math.max(0, item.kick - dt * 7);
      if (item.holder !== null) this.#place(w);
      else if (item.fly) this.#fly(w, dt);
      if (WEAPONS[w].fire) this.#burn(w, dt);
    });
    for (const t of this.tracers) {
      if (t.life <= 0) continue;
      t.life -= dt;
      t.line.visible = t.flash.visible = t.life > 0;
      t.line.material.opacity = t.life / TRACER_LIFE;
    }
    if (!dt) return;
    hands.forEach((hand, i) => this.#control(i, hand, view, dt));
  }

  /** Fire runs along the blade, more of it in a hand. */
  #burn(w, dt) {
    const item = this.items[w], blade = -this.muzzles[w].z;
    item.fuel = Math.min(6, (item.fuel ?? 0) + dt * (item.holder === null ? 14 : 55));
    for (; item.fuel >= 1; item.fuel--) this.game.flames.lick(p.set(0, 0, -blade * (0.1 + 0.9 * Math.random())).applyQuaternion(item.q).add(item.p), 0.055, { life: 0.4 });
  }

  /** Put a held weapon into its holder's hand. */
  #place(w) {
    const item = this.items[w], { remotes, player } = this.game;
    const pose = item.holder === this.me ? player.pose : remotes.get(item.holder)?.pose;
    if (!pose) return;
    const part = pose.parts[1 + item.hand];
    item.q.multiplyQuaternions(part.q, item.aim);
    item.p.copy(part.p);
    if (item.kick) {
      item.p.addScaledVector(lift.copy(Z).applyQuaternion(item.q), item.kick * 0.05);
      item.q.multiply(q.setFromAxisAngle(X, item.kick * 0.16));
    }
    this.#draw(w);
  }

  #fly(w, dt) {
    const item = this.items[w], { fly } = item;
    item.q.premultiply(q.setFromAxisAngle(X, dt * Math.min(9, fly.v.length() * 2)));
    let landed = false; // where the thrower said it would
    for (fly.owed += dt; fly.owed >= FLY_STEP && !landed; fly.owed -= FLY_STEP) landed = flyStep(this.world, item.p, fly.v);
    if (landed || (fly.age = (fly.age ?? 0) + dt) > 6) this.#rest(w, fly.rest);
    else this.#draw(w);
  }


  // --- the local player's hands ---------------------------------------------------------------------------------

  #control(i, hand, view, dt) {
    const { player, network, dead } = this.game, was = this.#was[i], w = this.mine[i];
    const at = player.pose.parts[1 + i];
    was.trail.push({ p: at.p.clone(), dt });
    if (was.trail.length > THROW_FRAMES) was.trail.shift();
    const grab = Boolean(hand.grab) && !dead && !player.lost[i], trigger = Boolean(hand.trigger) && !dead;
    if (grab) this.#keep[i] = false;
    if (w < 0 && !grab && !dead && !player.lost[i]) this.#punch(i, at.p, dt, hand.reach ? 0.35 : 0);
    was.fist.copy(at.p);
    was.skull.copy(player.pose.parts[0].p);
    if (this.game.role === 'monster') {
      was.grab = grab;
      return;
    }
    if (i === 1 && this.issued >= 0 && !dead && w < 0) this.#take(i, this.issued, hand, network);
    if (w >= 0) {
      if (!grab && !this.#keep[i]) this.drop(i);
      else if (WEAPONS[w].kind === 'aid') this.#bandage(i, w, trigger && !was.trigger, view);
      else if (WEAPONS[w].kind === 'melee') this.#swing(i, w, dt);
      else if (WEAPONS[w].kind === 'bomb') {
        if (trigger && !was.trigger) this.#pull(i, w, view);
      } else if (trigger && (WEAPONS[w].kind === 'auto' || !was.trigger)) this.#shoot(i, w, view);
    } else if (grab && !was.grab) this.#grab(i, at, hand, network);
    was.grab = grab;
    was.trigger = trigger;
  }

  /** An empty hand that shoots out from the body and meets somebody. `extra`: how much further it reaches than it looks, on desktop. */
  #punch(i, at, dt, extra) {
    const was = this.#was[i], { player, remotes, network, sound } = this.game, now = performance.now(), head = player.pose.parts[0].p, big = player.scale;
    if (now < this.#next[i]) return;
    const move = side.subVectors(at, was.fist).sub(p.subVectors(head, was.skull)), speed = move.length() / dt / big;
    if (speed < PUNCH_SPEED || speed > 40 || move.dot(p.subVectors(at, head).normalize()) < 0.4 * move.length()) return;
    dir.subVectors(at, was.fist);
    const length = dir.length();
    dir.divideScalar(length || 1);
    for (const [id, remote] of remotes) {
      const body = remote.pose && !remote.dead && rayBody(remote.model, was.fist, dir, length + extra * big, FIST_SIZE * big);
      if (!body) continue;
      this.#next[i] = now + PUNCH_MS;
      network.send({ t: 'punch', to: id, hand: i, part: body.part, at: round(body.at), d: round(dir), speed: Math.round(speed * 10) / 10 });
      sound.whoosh(at, 6);
      return this.game.pulse(i, 1, 90);
    }
  }

  /** Out with the pin: it goes off soon after it leaves the hand. On desktop the click throws it as well. */
  #pull(i, w, view) {
    this.#armed[i] = true;
    this.game.sound.click(this.items[w].p);
    this.game.pulse(i, 0.7, 60);
    if (view) this.drop(i, new Vector3(0, 0, -15).applyQuaternion(view.q).add(lift.set(0, 3, 0)));
  }

  /** The free weapon closest to a point, measured to the whole length of it. */
  nearest(at, reach) {
    let best = -1;
    this.items.forEach((item, w) => {
      if (item.holder !== null || item.fly || item.gone) return;
      tip.copy(this.muzzles[w]).applyQuaternion(item.q);
      const length = tip.lengthSq(), k = Math.min(1, Math.max(0, p.subVectors(at, item.p).dot(tip) / length));
      const d = p.copy(item.p).addScaledVector(tip, k).distanceTo(at);
      if (d < reach) [best, reach] = [w, d];
    });
    return best;
  }

  #grab(i, at, hand, network) {
    const w = this.nearest(at.p, hand.reach ?? GRAB_REACH);
    if (w >= 0) this.#take(i, w, hand, network);
  }

  #take(i, w, hand, network) {
    const now = performance.now();
    if (now < this.#asked[i]) return;
    this.#asked[i] = now + 300;
    // How it sits in the closed hand: barrels follow the pointing ray, blades the controller's own handle.
    const held = (q) => hand.fist.clone().invert().multiply(q), blade = WEAPONS[w].kind === 'melee' && !WEAPONS[w].fist;
    let aim = blade ? BLADE_AIM : GUN_AIM;
    if (hand.ray && !WEAPONS[w].fist) aim = held(blade ? hand.grip : hand.ray.q);
    const msg = { t: 'grab', w, hand: i, aim: aim.toArray().map((n) => Math.round(n * 1000) / 1000) };
    if (!network.send(msg)) this.onGrab({ ...msg, id: this.me });
  }

  /** Bleeding wounds near a point: { id, wound, at } of the closest, over every body in reach. */
  #hurt(at, reach) {
    const { me, game: { remotes, local } } = this;
    let best = null;
    const look = (id, model, bleeding) => {
      for (const hurt of [...model.wounds, ...model.cuts]) {
        if (hurt.id === null || hurt.patched || hurt.blunt || !bleeding(hurt.id)) continue;
        const where = model.woundAt(hurt, p), d = where.distanceTo(at);
        if (d < reach) [best, reach] = [{ to: id, wound: hurt.id }, d];
      }
    };
    look(me, local, (id) => this.game.bleeding.includes(id));
    for (const [id, remote] of remotes) if (remote.pose && !remote.dead) look(id, remote.model, () => true);
    return best;
  }

  /** Hold a band-aid to a wound. On desktop: click to treat whoever is in front of you, or else yourself. */
  #bandage(i, w, click, view) {
    const now = performance.now();
    if (now < this.#next[i]) return;
    let found = null;
    if (!view) found = this.#hurt(this.items[w].p, AID_REACH);
    else if (click) found = this.#hurt(from.set(0, 0, -1.2).applyQuaternion(view.q).add(view.p), 0.8) ?? this.#hurt(view.p, 2);
    if (!found) return;
    this.#next[i] = now + 400;
    this.game.network.send({ t: 'patch', w, ...found });
    this.game.pulse(i, 0.6, 120);
  }

  /** Let go: the weapon keeps the hand's speed, or gets the one given. */
  drop(i, thrown = null) {
    const w = this.mine[i];
    if (w < 0) return;
    const item = this.items[w], { trail } = this.#was[i], first = trail[0], last = trail.at(-1);
    const time = trail.slice(1).reduce((t, s) => t + s.dt, 0);
    const v = new Vector3();
    if (thrown) v.copy(thrown);
    else if (time > 0) v.subVectors(last.p, first.p).divideScalar(time).multiplyScalar(WEAPONS[w].kind === 'bomb' ? 2 : 1.2).clampLength(0, 18); // a grenade has to get away from its thrower
    this.#place(w);
    const start = round(item.p), speed = round(v), end = item.p.clone(), going = new Vector3(...speed);
    for (let n = 0; n < 360 && !flyStep(this.world, end, going); n++);
    dir.copy(Z).applyQuaternion(item.q);
    const msg = { t: 'drop', w, from: start, v: speed, p: round(end), yaw: Math.round(Math.atan2(dir.x, dir.z) * 1000) / 1000 };
    if (WEAPONS[w].kind === 'bomb') msg.lit = this.#armed[i] || (this.game.renderer.xr.isPresenting && v.length() > LIVE_THROW);
    this.mine[i] = -1;
    if (!this.game.network.send(msg)) this.onDrop(msg);
  }

  #shoot(i, w, view) {
    const now = performance.now(), weapon = WEAPONS[w], item = this.items[w];
    if (now < this.#next[i]) return;
    this.#next[i] = now + weapon.interval;
    const { network, remotes } = this.game;
    this.#place(w);
    from.copy(view ? view.p : item.p);
    dir.set(0, 0, -1).applyQuaternion(view ? view.q : item.q);
    if (!view) from.addScaledVector(lift.set(0, 1, 0).applyQuaternion(item.q), this.muzzles[w].y);
    network.send({ t: 'fire', w, o: round(from), d: round(dir) });
    if (weapon.kind === 'launch' || weapon.kind === 'spawn') {
      this.#shotEffects(w, from, [dir]);
      item.kick = 1.6;
      return this.game.pulse(i, 1, 90);
    }

    side.set(1, 0, 0).applyQuaternion(view ? view.q : item.q);
    lift.crossVectors(side, dir);
    const origin = from.clone(), shots = [], hits = new Map();
    for (let n = 0; n < weapon.pellets; n++) {
      const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * weapon.spread;
      const shot = dir.clone().addScaledVector(side, Math.cos(a) * r).addScaledVector(lift, Math.sin(a) * r).normalize();
      ray.set(origin, shot);
      let reach = Math.min(weapon.range, this.world.bvh.raycastFirst(ray, FrontSide)?.distance ?? Infinity), found = null;
      for (const [id, remote] of remotes) {
        const body = remote.pose && !remote.dead && rayBody(remote.model, origin, shot, reach);
        if (body) [found, reach] = [{ id, ...body }, body.distance];
      }
      shots.push(shot);
      if (!found) continue;
      const key = `${found.id}:${found.part}`, same = hits.get(key);
      if (same) same.n++;
      else hits.set(key, { t: 'hit', w, to: found.id, part: found.part, at: round(found.at), d: round(shot), n: 1 });
    }
    for (const msg of hits.values()) network.send(msg);
    this.#shotEffects(w, origin, shots, hits.size > 0);
    item.kick = 1;
    this.game.pulse(i, Math.min(1, 0.35 + weapon.damage * weapon.pellets * 0.008), 50);
  }

  #shotEffects(w, origin, shots, flesh = false) {
    const item = this.items[w], muzzle = this.muzzles[w].clone().applyQuaternion(item.q).add(item.p);
    this.game.sound.shot(muzzle, WEAPONS[w]);
    if (WEAPONS[w].kind === 'launch') return this.game.blast.launch(round(origin), round(shots[0]), WEAPONS[w].speed);
    shots.forEach((shot, n) => {
      ray.set(origin, shot);
      const wall = this.world.bvh.raycastFirst(ray, FrontSide), end = p.copy(origin).addScaledVector(shot, wall?.distance ?? 60);
      if (wall && !flesh && WEAPONS[w].kind !== 'spawn') this.game.gore.bulletHole(wall.point, wall.face.normal);
      if (n > 3) return;
      const t = this.tracers[this.nextTracer];
      this.nextTracer = (this.nextTracer + 1) % TRACERS;
      t.life = TRACER_LIFE;
      t.line.visible = t.flash.visible = true;
      t.line.position.copy(muzzle);
      t.flash.position.copy(muzzle);
      t.flash.scale.setScalar(0.6 + Math.random() * 0.8);
      t.line.scale.setScalar(muzzle.distanceTo(end));
      t.line.quaternion.setFromUnitVectors(side.set(0, 0, -1), end.sub(muzzle).normalize());
    });
  }

  /** A blade hurts along its whole length while its tip moves fast enough relative to the body. */
  #swing(i, w, dt) {
    const item = this.items[w], was = this.#was[i], weapon = WEAPONS[w], { network, remotes, player, sound } = this.game;
    this.#place(w);
    tip.set(0, 0, this.muzzles[w].z).applyQuaternion(item.q).add(item.p);
    const head = player.pose.parts[0].p;
    if (!was.tip) was.tip = tip.clone();
    const move = side.subVectors(tip, was.tip).sub(p.subVectors(head, was.body)), speed = move.length() / dt;
    was.tip.copy(tip);
    was.body.copy(head);
    if (speed < SWING_SPEED || speed > 80) return;
    const now = performance.now();
    if (speed > 4 && now > this.#next[i]) {
      this.#next[i] = now + weapon.interval;
      sound.whoosh(tip, speed);
    }
    dir.subVectors(tip, item.p);
    const length = dir.length();
    dir.divideScalar(length);
    for (const [id, remote] of remotes) {
      if (!remote.pose || remote.dead || now < (was.swung.get(id) ?? 0)) continue;
      const body = rayBody(remote.model, item.p, dir, length, Math.min(0.05, (speed * dt) / 2));
      if (!body) continue;
      // The blade sweeps a plane: along its length and the way it moves. That plane is the cut.
      const plane = weapon.blunt ? undefined : lift.crossVectors(dir, move).lengthSq() > 1e-7 ? round(remote.model.toRest(body.part, body.entry, lift.normalize())) : undefined;
      was.swung.set(id, now + weapon.interval);
      network.send({ t: 'hit', w, to: id, part: body.part, at: round(plane && weapon.severs ? body.entry : body.at), plane, d: round(from.copy(move).normalize()), n: 1, speed: Math.round(speed * 10) / 10 });
      this.game.pulse(i, 0.9, 70);
    }
  }
}
