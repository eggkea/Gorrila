import { Color, DirectionalLight, Fog, Group, HemisphereLight, PerspectiveCamera, Scene, WebGLRenderer } from 'three';
import { BOUNDS } from '../../../shared/protocol.js';
import { Sound } from '../audio.js';
import { Network } from '../multiplayer/Network.js';
import { DesktopInput } from '../player/DesktopInput.js';
import { Player } from '../player/Player.js';
import { PlayerModel, loadPlayerModel, nameTag } from '../player/PlayerModel.js';
import { VRInput } from '../player/VRInput.js';
import { settings } from '../settings.js';
import { Menu } from '../ui/Menu.js';
import { VRMenu } from '../ui/VRMenu.js';
import { SKY, SUN, buildWorld, createWorldView } from './World.js';

const MAX_STEPS = 6; // after a hitch, drop time instead of spiraling
const SNAP_TURN = Math.PI / 6;
const SMOOTH_TURN = 2.2; // rad/s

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
    this.desktop = new DesktopInput(canvas, { onLock: (locked) => this.menu.show(!locked, locked) });
    this.menu = new Menu({ play: () => this.#play(), enterVR: () => this.#enterVR() });
    this.network = new Network({
      onStatus: () => this.#status(),
      onJoin: (p) => this.#addRemote(p),
      onProfile: (p) => this.#updateRemote(p),
      onLeave: (id) => this.#removeRemote(id),
      onRespawn: () => performance.now() - this.lastRespawn > 1500 && this.respawn(),
    });
    this.remotes = new Map(); // id -> { model, tag, player, flags }
    this.vrMenu = new VRMenu(this.rig, this.network, { respawn: () => this.respawn(), exit: () => renderer.xr.getSession()?.end() });

    settings.onChange((s, changed) => {
      if ('volume' in changed) this.sound.setVolume(s.volume);
      if ('color' in changed) this.model?.setColor(s.color);
      if ('room' in changed && this.network.profile && s.room !== this.network.profile.room) this.network.connect(s);
      else if ('name' in changed || 'color' in changed) this.network.setProfile(s);
    });
    addEventListener('keydown', (e) => e.code === 'KeyR' && this.desktop.locked && this.respawn());
    addEventListener('resize', () => this.#resize());
    document.addEventListener('visibilitychange', () => this.sound.suspend(document.hidden && !renderer.xr.isPresenting));
    renderer.xr.addEventListener('sessionstart', () => this.#sessionStart());
    renderer.xr.addEventListener('sessionend', () => this.#sessionEnd());
    this.#resize();
  }

  /** Build the map and start the loop. */
  async start() {
    const modelReady = loadPlayerModel();
    const data = buildWorld();
    this.scene.add(createWorldView(data));
    await modelReady;
    this.model = new PlayerModel(this.scene, settings.get().color, false);
    this.lastRespawn = performance.now();
    this.player = new Player(data.collision, (...touch) => this.#touch(...touch));
    this.deltas = [];
    this.network.connect(settings.get());
    this.renderer.setAnimationLoop((time, frame) => this.#frame(time, frame));
    return this.menu.ready();
  }

  respawn() {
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
    else desktop.read(dt, tracked);
    if (this.rebase && headTracked) {
      this.rebase = false;
      player.rebase();
    }
    if (space) this.#vrControls(dt, headTracked);
    else player.turn(desktop.takeYaw());

    const speedBefore = player.body.velocity.length(), touching = player.pose.flags;
    player.advance(steps);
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
    this.model.setPose(pose);

    const now = performance.now();
    this.network.sendPose(pose, now);
    this.#updateRemotes(this.network.renderTime(now));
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
    if (settings.get().haptics && this.renderer.xr.isPresenting) this.vrInput.pulse(side, 0.2 + speed / 8, 30);
  }

  #status() {
    this.menu.setStatus(this.network);
    this.vrMenu.draw();
  }

  #addRemote(player) {
    this.remotes.set(player.id, { model: new PlayerModel(this.scene, player.color), player, flags: 0, tag: this.#tag(player.name) });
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
    remote.model.dispose();
    this.#dropTag(remote.tag);
    this.#status();
  }

  #updateRemotes(time) {
    for (const remote of this.remotes.values()) {
      const pose = remote.player.buffer.sample(time);
      if (!pose) continue;
      remote.model.setPose(pose);
      const [head, ...hands] = pose.parts;
      remote.tag.visible = true;
      remote.tag.position.copy(head.p).y += 0.32;
      const landed = pose.flags & ~remote.flags;
      remote.flags = pose.flags;
      hands.forEach((h, i) => landed & (1 << i) && this.sound.slap(h.p, 'wood', 3));
    }
  }
}
