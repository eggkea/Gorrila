import { Color, DirectionalLight, Fog, Group, HemisphereLight, PerspectiveCamera, Quaternion, Scene, Vector3, WebGLRenderer } from 'three';
import { BOUNDS } from '../../../shared/protocol.js';
import { PART, RESPAWN_MS, WEAPONS } from '../../../shared/weapons.js';
import { Sound } from '../audio.js';
import { Network } from '../multiplayer/Network.js';
import { DesktopInput } from '../player/DesktopInput.js';
import { Player } from '../player/Player.js';
import { PlayerModel, loadPlayerModel, nameTag } from '../player/PlayerModel.js';
import { VRInput } from '../player/VRInput.js';
import { settings } from '../settings.js';
import { Hud } from '../ui/Hud.js';
import { Menu } from '../ui/Menu.js';
import { VRMenu } from '../ui/VRMenu.js';
import { Computer } from './Computer.js';
import { Gore } from './Gore.js';
import { Weapons, loadWeapons } from './Weapons.js';
import { SKY, SUN, buildWorld, createWorldView } from './World.js';

const MAX_STEPS = 6; // after a hitch, drop time instead of spiraling
const SNAP_TURN = Math.PI / 6;
const SMOOTH_TURN = 2.2; // rad/s
const FINGERTIP = 0.1; // from the palm along the fingers, which are -Y in grip space

const eye = { p: new Vector3(), q: new Quaternion() };
const tips = [new Vector3(), new Vector3()];
const ahead = new Vector3();

export class Game {
  constructor(canvas) {
    const renderer = (this.renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' }));
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.xr.enabled = true;
    renderer.xr.setReferenceSpaceType('local-floor');
    renderer.xr.setFoveation(1);

    this.scene = new Scene();
    this.scene.background = new Color(SKY);
    this.scene.fog = new Fog(SKY, 30, 110);
    this.scene.add(new HemisphereLight(0xdff2ff, 0x6f7f56, 1.9));
    const sun = new DirectionalLight(0xfff1d6, 2);
    sun.position.copy(SUN);
    this.scene.add(sun);

    this.camera = new PerspectiveCamera(80, 1, 0.05, 400);
    this.rig = new Group();
    this.rig.add(this.camera);
    this.scene.add(this.rig);

    this.sound = new Sound();
    this.sound.setVolume(settings.get().volume);
    this.vrInput = new VRInput();
    this.desktop = new DesktopInput(canvas, { onLock: (locked) => this.menu.show(!locked, locked), onClick: () => this.computer.click(eye.p, ahead.set(0, 0, -1).applyQuaternion(eye.q)) });
    this.menu = new Menu({ play: () => this.#play(), enterVR: () => this.#enterVR() });
    this.network = new Network({
      onStatus: () => this.#status(),
      onJoin: (p) => this.#addRemote(p),
      onProfile: (p) => this.#updateRemote(p),
      onLeave: (id) => this.#removeRemote(id),
      onWelcome: (msg) => this.#welcome(msg),
      onCombat: (msg) => this.#combat(msg),
      onRespawn: () => performance.now() - this.lastRespawn > 1500 && this.respawn(),
    });
    this.hud = new Hud(this.camera);
    this.dead = false;
    this.remotes = new Map(); // id -> { model, tag, player, flags, pose, dead, velocity }
    this.vrMenu = new VRMenu(this.rig, this.network, { respawn: () => this.respawn(), exit: () => renderer.xr.getSession()?.end() });

    settings.onChange((s, changed) => {
      if ('volume' in changed) this.sound.setVolume(s.volume);
      if ('color' in changed) this.model?.setColor(s.color);
      if ('room' in changed && this.network.profile && s.room !== this.network.profile.room) this.network.connect(s);
      else if ('name' in changed || 'color' in changed) this.network.setProfile(s);
    });
    addEventListener('keydown', (e) => e.code === 'KeyR' && this.desktop.locked && !this.dead && this.respawn());
    addEventListener('resize', () => this.#resize());
    document.addEventListener('visibilitychange', () => this.sound.suspend(document.hidden && !renderer.xr.isPresenting));
    renderer.xr.addEventListener('sessionstart', () => this.#sessionStart());
    renderer.xr.addEventListener('sessionend', () => this.#sessionEnd());
    this.#resize();
  }

  /** Build the map and start the loop. */
  async start() {
    const assets = Promise.all([loadPlayerModel(), loadWeapons()]);
    const data = buildWorld();
    this.scene.add(createWorldView(data));
    const [, weapons] = await assets;
    this.model = new PlayerModel(this.scene, settings.get().color, true);
    this.gore = new Gore(this.scene, data.collision);
    this.lastRespawn = performance.now();
    this.player = new Player(data.collision, (...touch) => this.#touch(...touch));
    this.weapons = new Weapons(this.scene, data.collision, weapons, this);
    this.computer = new Computer(this.scene, this.network, (hand, at) => {
      this.sound.click(at);
      if (hand >= 0) this.pulse(hand, 0.4, 20);
    });
    this.renderer.compile(this.scene, this.camera); // or the first wound would stall the headset
    this.deltas = [];
    this.network.connect(settings.get());
    this.renderer.setAnimationLoop((time, frame) => this.#frame(time, frame));
    return this.menu.ready();
  }

  pulse(side, strength, ms) {
    if (settings.get().haptics && this.renderer.xr.isPresenting) this.vrInput.pulse(side, strength, ms);
  }

  respawn() {
    if (this.dead) return;
    this.lastRespawn = performance.now();
    this.player.respawn();
  }

  #play() {
    this.sound.start();
    this.desktop.lock();
  }

  async #enterVR() {
    if (this.requesting) return;
    this.requesting = true;
    this.sound.start();
    this.menu.note('Starting VR…');
    let session = null;
    try {
      await this.session?.end().catch(() => {}); // a start that never got as far as drawing still holds the headset
      session = this.session = await navigator.xr.requestSession('immersive-vr', { requiredFeatures: ['local-floor'], optionalFeatures: ['hand-tracking'] });
      session.addEventListener('end', () => this.session === session && (this.session = null));
      this.requesting = false; // from here on, pressing the button again restarts
      await this.renderer.xr.setSession(session);
      this.menu.note('');
      // 72 Hz is what Quest 2 can hold; Quest 3 has headroom for 90. Headsets may only settle this once frames are
      // flowing, so waiting for it before setSession would deadlock.
      const wanted = /Quest 3/.test(navigator.userAgent) ? 90 : 72;
      if (session.supportedFrameRates?.includes(wanted)) session.updateTargetFrameRate(wanted).catch(() => {});
    } catch (error) {
      if (session && session !== this.session) return; // replaced by a newer attempt
      this.menu.note(`Could not start VR: ${error.message}`);
      await session?.end().catch(() => {});
    } finally {
      this.requesting = false;
    }
  }

  #sessionStart() {
    this.menu.show(false, false);
    this.rebase = true; // the first XR frame brings a new head position
    this.stickReady = true;
    this.menuDown = true;
    this.openMenu = true;
    const space = this.renderer.xr.getReferenceSpace();
    space.addEventListener?.('reset', () => (this.rebase = true));
  }

  #sessionEnd() {
    this.vrMenu.toggle(null);
    this.menu.show(true, false);
    this.rebase = true;
    this.#resize();
  }

  #resize() {
    if (this.renderer.xr.isPresenting) return;
    this.renderer.setSize(innerWidth, innerHeight, false);
    this.camera.aspect = innerWidth / innerHeight;
    this.camera.updateProjectionMatrix();
  }

  /**
   * How many fixed steps this frame needs. The step length matches the display, so every frame normally gets exactly
   * one step computed from that frame's own tracking: no interpolation and no added latency.
   */
  #steps(time) {
    // Headset frames may run on another clock than page frames, so switching between them can jump either way.
    const elapsed = Math.min(250, Math.max(0, time - (this.lastTime ?? time)));
    this.lastTime = time;
    this.deltas.push(elapsed);
    if (this.deltas.length === 45) {
      const median = this.deltas.sort((a, b) => a - b)[22];
      this.deltas = [];
      const hz = this.renderer.xr.getSession()?.frameRate || Math.min(144, Math.max(60, 1000 / median));
      if (Math.abs(hz / this.player.loco.hz - 1) > 0.04) this.player.loco.setRate(hz);
    }
    const step = 1000 / this.player.loco.hz;
    this.owed = (this.owed ?? 0) + elapsed;
    const n = Math.max(0, Math.round(this.owed / step));
    this.owed = n > MAX_STEPS ? 0 : this.owed - n * step;
    return Math.min(n, MAX_STEPS);
  }

  #frame(time, frame) {
    const { player, renderer, desktop } = this;
    const { tracked, loco } = player;
    const steps = this.#steps(time);
    const dt = steps * loco.dt;
    const space = frame && renderer.xr.isPresenting && renderer.xr.getReferenceSpace();

    let headTracked = true;
    if (space) headTracked = this.vrInput.read(frame, space, tracked);
    else {
      const held = this.weapons.mine[1];
      desktop.weapon = held < 0 ? null : WEAPONS[held].kind;
      desktop.read(dt, tracked);
    }
    if (this.rebase && headTracked) {
      this.rebase = false;
      player.rebase();
    }
    if (space) this.#vrControls(dt, headTracked);
    else player.turn(desktop.takeYaw());

    const speedBefore = player.body.velocity.length(), touching = player.pose.flags;
    player.advance(this.dead ? 0 : steps); // the dead only look around
    const { pose, body } = player, head = pose.parts[0];
    const speed = body.velocity.length();
    if (touching && !pose.flags && speed > 2.5 && speedBefore > 0) this.sound.whoosh(head.p, speed);
    if (Math.hypot(head.p.x, head.p.z) > BOUNDS.radius || head.p.y < BOUNDS.minY) this.respawn();

    this.rig.position.copy(loco.rig);
    this.rig.quaternion.copy(player.rotation);
    if (!space) {
      this.camera.position.copy(tracked.head.p);
      this.camera.quaternion.copy(tracked.head.q);
    }
    if (!this.dead) this.model.setPose(pose);

    const now = performance.now();
    this.network.sendPose(pose, now);
    this.#updateRemotes(this.network.renderTime(now), dt);
    if (!space) {
      eye.p.copy(head.p);
      eye.q.copy(head.q);
    }
    this.weapons.update(dt, this.vrMenu.open ? tracked.hands.map((h) => ({ ...h, trigger: false })) : tracked.hands, space ? null : eye);
    this.gore.update(dt);
    if (space && !this.dead) this.computer.update(tips.map((tip, i) => tip.set(0, -FINGERTIP, 0).applyQuaternion(pose.parts[i + 1].q).add(pose.parts[i + 1].p)));
    this.hud.update(dt, this.dead ? this.respawnAt : 0);
    this.sound.update(head, speed);
    renderer.render(this.scene, this.camera);
  }

  #vrControls(dt, headTracked) {
    const { tracked } = this.player, [left, right] = tracked.hands;
    const menuDown = left.menu || right.menu;
    if (headTracked && ((menuDown && !this.menuDown) || this.openMenu)) {
      this.vrMenu.toggle(this.vrMenu.open ? null : tracked.head);
      this.openMenu = false;
    }
    this.menuDown = menuDown;
    this.rig.updateMatrixWorld();
    this.vrMenu.update(tracked.hands);

    const { turn } = settings.get(), { stick } = right;
    if (turn === 'smooth' && Math.abs(stick) > 0.2) this.player.turn(-stick * SMOOTH_TURN * dt);
    if (turn === 'snap' && this.stickReady && Math.abs(stick) > 0.7) {
      this.player.turn(-Math.sign(stick) * SNAP_TURN);
      this.stickReady = false;
    } else if (Math.abs(stick) < 0.4) this.stickReady = true;
  }

  #touch(side, speed, surface, at) {
    this.sound.slap(at, surface?.material, speed);
    this.pulse(side, 0.2 + speed / 8, 30);
  }

  #status() {
    this.menu.setStatus(this.network);
    this.vrMenu.draw();
    this.computer?.draw();
  }

  #welcome({ weapons }) {
    this.#spawn(this.network.id);
    this.weapons.sync(weapons);
  }

  #nameOf(id) {
    return id === this.network.id ? 'You' : (this.remotes.get(id)?.player.name ?? 'Someone');
  }

  /** Whatever the server decided about weapons and bodies. */
  #combat(msg) {
    if (msg.t === 'grab') this.weapons.onGrab(msg);
    else if (msg.t === 'drop') this.weapons.onDrop(msg);
    else if (msg.t === 'home') this.weapons.onHome(msg);
    else if (msg.t === 'fire') this.weapons.onFire(msg);
    else if (msg.t === 'hit') this.#hit(msg);
    else if (msg.t === 'die') this.#die(msg);
    else if (msg.t === 'spawn') this.#spawn(msg.id);
    else if (msg.t === 'hp') this.hud.hurt(msg.hp);
  }

  /** The posed model of a player with its speed, or null while there is nothing to show. */
  #body(id) {
    if (id === this.network.id) return this.dead ? null : { model: this.model, pose: this.player.pose, velocity: this.player.body.velocity };
    const remote = this.remotes.get(id);
    return remote?.pose && !remote.dead ? remote : null;
  }

  #hit(msg) {
    const body = this.#body(msg.to), mine = msg.to === this.network.id;
    if (mine) {
      this.hud.hurt(msg.hp);
      this.pulse(0, 0.8, 90);
      this.pulse(1, 0.8, 90);
      if (msg.cut?.part >= PART.armL) this.player.lost[msg.cut.part - PART.armL] = true;
    } else if (msg.by === this.network.id) this.pulse(0, 0.15, 15);
    if (!body) return;
    this.sound.flesh(body.pose.parts[0].p, msg.blunt);
    this.gore.hit(body.model, msg);
    if (msg.cut) this.gore.sever(body.model, msg.cut, new Vector3(...msg.d), body.velocity);
  }

  #die(msg) {
    const body = this.#body(msg.id);
    if (body) {
      this.gore.die(body.model, { dir: new Vector3(...msg.d), part: msg.part, velocity: body.velocity });
      body.model.visible = false;
    }
    if (msg.id === this.network.id) {
      this.weapons.drop(0);
      this.weapons.drop(1);
      this.dead = true;
      this.respawnAt = performance.now() + RESPAWN_MS;
      this.hud.say(msg.by === null ? 'You bled out' : `${this.#nameOf(msg.by)} killed you`, 5);
    } else {
      const remote = this.remotes.get(msg.id);
      if (!remote) return;
      remote.dead = true;
      remote.tag.visible = false;
      const count = msg.by === this.network.id ? ` (${msg.kills})` : '';
      this.hud.say(msg.by === null ? `${remote.player.name} bled out` : `${this.#nameOf(msg.by)} killed ${remote.player.name}${count}`);
    }
  }

  #spawn(id) {
    const mine = id === this.network.id, remote = this.remotes.get(id), model = mine ? this.model : remote?.model;
    if (!model) return;
    this.gore.forget(model);
    model.heal();
    if (remote) Object.assign(remote, { dead: false, pose: null });
    if (!mine) return;
    const died = this.dead;
    this.dead = false;
    this.player.lost.fill(false);
    this.hud.hp = 100;
    if (died) this.respawn();
  }

  #addRemote(player) {
    const model = new PlayerModel(this.scene, player.color);
    player.cuts?.forEach((at, i) => at && model.cut(PART.armL + i, at)); // joined after the fight
    this.remotes.set(player.id, { model, player, flags: 0, tag: this.#tag(player.name), pose: null, dead: Boolean(player.dead), velocity: new Vector3(), last: new Vector3() });
    this.#status();
  }

  #tag(name) {
    const tag = nameTag(name);
    tag.visible = false;
    this.scene.add(tag);
    return tag;
  }

  #dropTag(tag) {
    this.scene.remove(tag);
    tag.material.map.dispose();
    tag.material.dispose();
  }

  #updateRemote(player) {
    const remote = this.remotes.get(player.id);
    if (!remote) return;
    remote.model.setColor(player.color);
    this.#dropTag(remote.tag);
    remote.tag = this.#tag(player.name);
  }

  #removeRemote(id) {
    const remote = this.remotes.get(id);
    if (!remote) return;
    this.remotes.delete(id);
    this.gore.forget(remote.model);
    remote.model.dispose();
    this.#dropTag(remote.tag);
    this.#status();
  }

  #updateRemotes(time, dt) {
    for (const remote of this.remotes.values()) {
      if (remote.dead) continue;
      const pose = remote.player.buffer.sample(time);
      if (!pose) continue;
      remote.model.setPose(pose);
      const [head, ...hands] = pose.parts;
      if (dt && remote.pose) remote.velocity.lerp(ahead.subVectors(head.p, remote.last).divideScalar(dt).clampLength(0, 12), 0.3);
      remote.last.copy(head.p);
      remote.pose = pose;
      remote.tag.visible = true;
      remote.tag.position.copy(head.p).y += 0.32;
      const landed = pose.flags & ~remote.flags;
      remote.flags = pose.flags;
      hands.forEach((h, i) => landed & (1 << i) && this.sound.slap(h.p, 'wood', 3));
    }
  }
}
