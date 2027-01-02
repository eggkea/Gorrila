import { Color, DirectionalLight, Fog, Group, HemisphereLight, PerspectiveCamera, Quaternion, Scene, Vector3, WebGLRenderer } from 'three';
import { MONSTERS } from '../../../shared/modes.js';
import { bodyOf, cleanRoom, inBounds } from '../../../shared/protocol.js';
import { MAX_HP, PART, RESPAWN_MS, WEAPONS } from '../../../shared/weapons.js';
import { Sound } from '../audio.js';
import { Network } from '../multiplayer/Network.js';
import { DesktopInput } from '../player/DesktopInput.js';
import { Player, headingOf } from '../player/Player.js';
import { PlayerModel, loadPlayerModels, nameTag } from '../player/PlayerModel.js';
import { VRInput } from '../player/VRInput.js';
import { settings } from '../settings.js';
import { Voice } from '../voice.js';
import { Hud } from '../ui/Hud.js';
import { ListPanel } from '../ui/ListPanel.js';
import { Menu } from '../ui/Menu.js';
import { VRMenu } from '../ui/VRMenu.js';
import { Blast } from './Blast.js';
import { Claws } from './Claws.js';
import { Computer } from './Computer.js';
import { Flames } from './Flames.js';
import { Gore } from './Gore.js';
import { Round } from './Round.js';
import { Scope } from './Scope.js';
import { Wardrobe } from './Wardrobe.js';
import { Weapons, loadWeapons } from './Weapons.js';
import { SKY, SUN, buildWorld, createWorldView } from './World.js';

const MAX_STEPS = 6; // after a hitch, drop time instead of spiraling
const SNAP_TURN = Math.PI / 6;
const SMOOTH_TURN = 2.2; // rad/s
const SLAM = 6; // meters per second lost at once by a thrown player that hurt
const FLY_SPEED = 9; // m/s
const FINGERTIP = 0.1; // from the palm along the fingers, which are -Y in grip space

const eye = { p: new Vector3(), q: new Quaternion() };
const tips = [new Vector3(), new Vector3()];
const ahead = new Vector3();
const grip = new Vector3();
const before = new Vector3();
const flight = new Vector3();
const walk = { way: new Vector3(), tall: 0, jump: false };
const facing = new Quaternion();
const pointers = [0, 1].map(() => ({ p: new Vector3(), q: new Quaternion(), trigger: false }));

export class Game {
  constructor(canvas) {
    const renderer = (this.renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' }));
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.xr.enabled = true;
    renderer.xr.setReferenceSpaceType('local-floor');
    renderer.xr.setFoveation(1);

    this.scene = new Scene();
    this.scene.background = new Color(SKY);
    this.scene.fog = new Fog(SKY, 14, 88);
    this.hemisphere = new HemisphereLight(0xb9c4c6, 0x4a4a3c, 0.95);
    this.scene.add(this.hemisphere);
    const sun = (this.sun = new DirectionalLight(0xe6dccb, 1.15));
    sun.position.copy(SUN);
    this.scene.add(sun);

    this.camera = new PerspectiveCamera(80, 1, 0.05, 400);
    this.rig = new Group();
    this.rig.add(this.camera);
    this.scene.add(this.rig);

    this.sound = new Sound();
    this.sound.setVolume(settings.get().volume);
    this.vrInput = new VRInput();
    this.desktop = new DesktopInput(canvas, { onLock: (locked) => this.menu.show(!locked, locked), onClick: () => this.#click() });
    this.menu = new Menu({ play: () => this.#play(), enterVR: () => this.#enterVR(), stop: () => this.#stopMode(), go: (room) => this.#go(room), mic: () => this.#mic(), mute: () => this.#mute() });
    this.network = new Network({
      onStatus: () => this.#status(),
      onJoin: (p) => this.#addRemote(p),
      onProfile: (p) => this.#updateRemote(p),
      onLeave: (id) => this.#removeRemote(id),
      onWelcome: (msg) => this.#welcome(msg),
      onCombat: (msg) => this.#combat(msg),
      onVoice: (id, bytes) => {
        if (!this.remotes.has(id)) return;
        this.voice.receive(id, bytes);
        this.#showMute();
      },
      onRespawn: () => performance.now() - this.lastRespawn > 1500 && this.respawn(),
    });
    this.voice = new Voice(this.sound, this.network, () => {
      settings.set({ mic: false });
      this.#voiceNote('Your microphone stopped');
    });
    if (!Voice.canTalk) this.menu.voiceNote('This browser cannot use a microphone for voice chat. Try Chrome, Edge or the Meta Quest Browser.');
    this.hud = new Hud(this.camera);
    this.scope = new Scope(this.scene, this.camera);
    this.round = new Round(this.scene, this);
    this.list = new ListPanel(this.scene, this);
    this.claws = new Claws(this.scene, this);
    this.dead = false;
    this.role = null; // null, 'monster', 'prisoner', 'escaped' or 'cop'
    this.kind = null; // which monster
    this.bleeding = []; // ids of this player's open wounds
    this.blind = 0; // 0 to 1, after a shriek
    this.powers = {}; // what the server lets this player do beyond the rules
    this.thrown = 0; // seconds left in which hitting something hurts
    this.remotes = new Map(); // id -> { model, tag, player, flags, pose, dead, velocity }
    this.vrMenu = new VRMenu(this.rig, this.network, this.round, { stop: () => this.#stopMode(), respawn: () => this.#giveUp(), mic: () => this.#mic(), mute: () => this.#mute(), muteLabel: () => this.muteLabel ?? 'Mute a player', exit: () => renderer.xr.getSession()?.end() });

    settings.onChange((s, changed) => {
      if ('volume' in changed) this.sound.setVolume(s.volume);
      if ('hear' in changed && this.network.profile) {
        this.network.profile.hear = s.hear; // for the next time it connects
        this.network.send({ t: 'hear', on: s.hear });
      }
      if ('color' in changed && !this.role) this.model?.setColor(s.color);
      if ('color' in changed) this.#dress(this.network.id);
      if ('room' in changed && this.network.profile && s.room !== this.network.profile.room) this.network.connect(s);
      else if ('name' in changed || 'color' in changed || 'wear' in changed) this.network.setProfile(s);
      if ('wear' in changed || 'wins' in changed) Object.assign(this.model, { wear: s.wear, wins: s.wins });
      if ('color' in changed || 'wear' in changed || 'wins' in changed) this.wardrobe?.show();
    });
    addEventListener('keydown', (e) => {
      if (!this.desktop.locked || e.repeat) return;
      if (e.code === 'KeyR') this.#giveUp();
      if (e.code === 'KeyQ') this.claws.ability();
      if (e.code === 'KeyM') this.#panel();
      if (e.code === 'KeyV') this.#mic();
      if (/^Digit[1-9]$/.test(e.code)) this.round.pick(Number(e.code.at(-1)) - 1);
    });
    addEventListener('mousedown', (e) => (this.clicking ||= e.button === 0));
    addEventListener('mouseup', () => (this.clicking = false));
    addEventListener('resize', () => this.#resize());
    document.addEventListener('visibilitychange', () => {
      this.voice.paused = document.hidden && !renderer.xr.isPresenting; // nobody listens in on a tab in the background
      this.sound.suspend(this.voice.paused);
    });
    renderer.xr.addEventListener('sessionstart', () => this.#sessionStart());
    renderer.xr.addEventListener('sessionend', () => this.#sessionEnd());
    this.#resize();
  }

  /** Build the map and start the loop. */
  async start() {
    const assets = Promise.all([loadPlayerModels(), loadWeapons()]);
    const data = buildWorld();
    this.view = createWorldView(data);
    this.scene.add(this.view.forest, this.view.prison, this.view.arena, this.view.sky);
    const [, weapons] = await assets;
    this.model = new PlayerModel(this.scene, settings.get().color, { local: true });
    this.model.wear = settings.get().wear; // for what others see of it, and its corpse
    this.flames = new Flames(this.scene);
    this.gore = new Gore(this.scene, data.collision, this.flames);
    this.blast = new Blast(this.scene, data.collision, this);
    this.lastRespawn = performance.now();
    this.player = new Player(data.collision, (...touch) => this.#touch(...touch));
    this.weapons = new Weapons(this.scene, data.collision, weapons, this);
    const pressed = (hand, at) => {
      this.sound.click(at);
      if (hand >= 0) this.pulse(hand, 0.4, 20);
    };
    this.computer = new Computer(this.scene, this.network, this.round, pressed, (room) => this.#go(room));
    this.wardrobe = new Wardrobe(this.view.forest, pressed);
    this.#dress(this.network.id);
    // Compile everything that shows up later, or the first monster would stall the headset.
    const later = ['gorilla', 'golden', 'glass', ...Object.keys(MONSTERS)].filter((kind) => kind !== this.model.kind).map((kind) => new PlayerModel(this.scene, 0xffffff, { kind }));
    const hurt = [this.model, ...later].map((model) => {
      model.visible = true;
      const twin = model.copy();
      twin.show(true);
      return twin;
    });
    later.push(...hurt);
    this.renderer.compileAsync(this.scene, this.camera); // finishes in the background
    this.model.visible = false;
    for (const model of later) model.visible = false; // disposing them would throw the shaders away
    this.deltas = [];
    this.network.connect(settings.get());
    this.renderer.setAnimationLoop((time, frame) => this.#frame(time, frame));
    return this.menu.ready();
  }

  pulse(side, strength, ms) {
    if (settings.get().haptics && this.renderer.xr.isPresenting) this.vrInput.pulse(side, strength, ms);
  }

  respawn() {
    if (this.dead || this.claws.held.has(this.network.id)) return;
    this.lastRespawn = performance.now();
    this.player.respawn();
  }

  /** The player asks to start over, which costs their arms. Monsters, and whoever plays offline, just go back. */
  #giveUp() {
    if (this.dead || this.claws.held.has(this.network.id)) return;
    if (this.role === 'monster' || !this.network.send({ t: 'respawn' })) this.respawn();
  }

  /** Ask the server for another room. Without a connection there is nobody to ask. */
  #go(room) {
    if (!this.network.send({ t: 'go', room })) settings.set({ room: cleanRoom(room) });
  }

  /** Open or close the server's panel right here. The server decides who gets one. */
  #panel() {
    if (this.list.visible) this.list.close();
    else this.network.send({ t: 'panel' });
  }

  /** Put a player into the body that goes with their role, color and what they wear. */
  #dress(id) {
    const mine = id === this.network.id, remote = this.remotes.get(id), model = mine ? this.model : remote?.model;
    if (!model) return;
    const { color, wear, wins } = model, kind = bodyOf({ kind: (mine ? this : remote.player).kind, color });
    if (kind === model.kind) return;
    const fresh = new PlayerModel(this.scene, color, { local: mine, kind });
    this.gore?.replace(model, fresh);
    Object.assign(fresh, { wear, wins });
    model.dispose();
    if (mine) this.model = fresh;
    else remote.model = fresh;
  }

  /** Where someone who flies wants to go: along the view, with the left thumbstick or the keys. */
  #flight(space) {
    const { player, desktop } = this, { head, hands: [left] } = player.tracked;
    if (space) flight.set(Math.abs(left.stick) > 0.15 ? left.stick : 0, 0, Math.abs(left.push) > 0.15 ? left.push : 0);
    else flight.copy(desktop.wish).setY(0);
    flight.applyQuaternion(facing.multiplyQuaternions(player.rotation, head.q));
    if (!space) flight.y += desktop.wish.y;
    flight.clampLength(0, 1).multiplyScalar(FLY_SPEED);
    const { x, y, z } = player.loco.head, ahead = 0.25;
    if (!inBounds(player.zone, x + flight.x * ahead, y + flight.y * ahead, z + flight.z * ahead)) flight.set(0, 0, 0);
    return flight;
  }

  /** Monsters that walk by themselves: relative to where they look, with the left thumbstick or the keys. */
  #stride(space, { walks, tall }) {
    const { player, desktop } = this, { head, hands: [left, right] } = player.tracked;
    if (space) walk.way.set(Math.abs(left.stick) > 0.15 ? left.stick : 0, 0, Math.abs(left.push) > 0.15 ? left.push : 0);
    else walk.way.copy(desktop.wish).setY(0);
    walk.way.clampLength(0, 1).multiplyScalar(walks).applyAxisAngle(this.camera.up, player.yaw + headingOf(head.q));
    walk.tall = tall;
    walk.jump = space ? right.push < -0.7 : desktop.wish.y > 0;
    return walk;
  }

  /** The desktop's button: is there something to press under the crosshair? */
  #click() {
    if (this.round.choice.visible || this.list.visible) return true;
    if (this.round.state.zone !== 'forest' || this.role === 'monster') return false;
    ahead.set(0, 0, -1).applyQuaternion(eye.q);
    return this.computer.click(eye.p, ahead) || this.wardrobe.click(eye.p, ahead);
  }

  /** Only between rounds, or when alone: the server decides. */
  #stopMode() {
    this.network.send({ t: 'mode', mode: 'free' });
  }

  get local() {
    return this.model;
  }

  poseOf(id) {
    return id === this.network.id ? this.player.pose : this.remotes.get(id)?.pose;
  }

  modelOf(id) {
    return id === this.network.id ? this.model : this.remotes.get(id)?.model;
  }

  /** Turn the microphone on or off. */
  async #mic(on = !settings.get().mic) {
    if (!on) {
      this.voice.close();
      settings.set({ mic: false });
      return this.#voiceNote('Microphone off');
    }
    // The browser's question may not show up inside VR.
    if (this.renderer.xr.isPresenting && !(await Voice.allowed())) return this.#voiceNote('Exit VR and turn your microphone on there first');
    try {
      await this.voice.open();
      settings.set({ mic: true });
      this.#voiceNote('Microphone on: whoever is near hears you');
    } catch (error) {
      settings.set({ mic: false });
      this.#voiceNote(error.name === 'NotAllowedError' ? 'The microphone is blocked: allow it in the browser for this page' : `No microphone: ${error.message}`);
    }
  }

  #voiceNote(text) {
    this.menu.voiceNote(text);
    this.hud.say(text);
  }

  /** The microphone of last time comes back on when playing starts, unless the browser would have to ask. */
  async #micAgain() {
    if (!settings.get().mic || this.micOpened) return;
    this.micOpened = true;
    if (await Voice.allowed()) this.#mic(true);
    else settings.set({ mic: false });
  }

  #mute() {
    this.voice.toggleLast();
    this.#showMute();
  }

  /** What the button that mutes whoever talked last says, in both menus. */
  #showMute() {
    const { last } = this.voice, label = last === null ? null : this.voice.isMuted(last) ? 'Unmute everyone' : `Mute ${this.#nameOf(last)}`;
    if (label === this.muteLabel) return;
    this.muteLabel = label;
    this.menu.setMute(label);
    this.vrMenu.draw();
  }

  #play() {
    this.sound.start();
    this.#micAgain();
    this.desktop.lock();
  }

  async #enterVR() {
    if (this.requesting) return;
    this.requesting = true;
    this.sound.start();
    this.#micAgain();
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
    const legs = MONSTERS[this.kind]?.walks ? MONSTERS[this.kind] : null;
    tracked.hands.forEach((hand, i) => (hand.full = this.weapons.mine[i] >= 0));
    if (space) headTracked = this.vrInput.read(frame, space, tracked);
    else {
      const held = this.weapons.mine[1];
      desktop.weapon = this.claws.mine[1] ? 'prey' : held < 0 ? null : WEAPONS[held].kind;
      desktop.scoped = held >= 0 && Boolean(WEAPONS[held].scope);
      desktop.zoom = this.scope.zoomed ? WEAPONS[held].scope.zoom : 1;
      desktop.long = player.scale;
      desktop.steering = Boolean(this.powers.fly || legs);
      desktop.read(dt, tracked);
    }
    if (this.rebase && headTracked) {
      this.rebase = false;
      player.rebase();
    }
    if (space) this.#vrControls(dt, headTracked);
    else player.turn(desktop.takeYaw());

    const speedBefore = player.body.velocity.length(), touching = player.pose.flags;
    before.copy(player.body.velocity);
    player.fly = this.powers.fly && !this.dead ? this.#flight(space) : null;
    player.walk = legs && !this.dead ? this.#stride(space, legs) : null;
    const caught = !this.dead && this.claws.grip(this.network.id, grip);
    if (caught) player.carry(caught);
    else player.advance(this.dead ? 0 : steps); // the dead only look around
    this.#crash(dt);
    const { pose, body } = player, head = pose.parts[0];
    const speed = body.velocity.length();
    if (touching && !pose.flags && speed > 2.5 && speedBefore > 0) this.sound.whoosh(head.p, speed);
    if (!inBounds(player.zone, head.p.x, head.p.y, head.p.z)) this.respawn();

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
    const hands = this.vrMenu.open || this.list.visible ? tracked.hands.map((h) => ({ ...h, trigger: false })) : tracked.hands;
    this.weapons.update(dt, hands, space ? null : eye);
    this.claws.update(dt, hands);
    this.gore.update(dt);
    this.blast.update(dt);
    this.flames.update(dt);
    this.blind = Math.max(0, this.blind - dt * 0.3);
    const at = this.#pointers(space);
    this.round.update(dt, at);
    this.list.update(at);
    if (player.zone === 'forest') this.wardrobe.update(pose, this.model, space && !this.dead && this.role !== 'monster');
    this.hud.status = this.round.line;
    this.scope.update(this, this.dead ? null : this.weapons.scoped, Boolean(space), desktop.aiming);
    if (space && !this.dead && this.role !== 'monster' && player.zone === 'forest') this.computer.update(tips.map((tip, i) => tip.set(0, -FINGERTIP, 0).applyQuaternion(pose.parts[i + 1].q).add(pose.parts[i + 1].p)));
    this.hud.update(dt, this.dead ? this.respawnAt : 0);
    this.sound.update(head, speed);
    renderer.render(this.scene, this.camera);
  }

  /** World-space rays that can press the monster panel. */
  #pointers(space) {
    if (!this.round.choice.visible && !this.list.visible) return pointers;
    if (!space) {
      pointers[0].p.copy(eye.p);
      pointers[0].q.copy(eye.q);
      pointers[0].trigger = Boolean(this.clicking && this.desktop.locked);
      return [pointers[0], null];
    }
    return this.player.tracked.hands.map(({ ray, trigger }, i) => {
      if (!ray) return null;
      const { p, q } = pointers[i];
      p.copy(ray.p).multiplyScalar(this.player.scale).applyQuaternion(this.player.rotation).add(this.player.loco.rig);
      q.multiplyQuaternions(this.player.rotation, ray.q);
      pointers[i].trigger = trigger;
      return pointers[i];
    });
  }

  /** Thrown into something: report how hard. */
  #crash(dt) {
    if (this.thrown <= 0) return;
    this.thrown -= dt;
    const lost = before.length() - this.player.body.velocity.length();
    if (lost < SLAM) return;
    this.thrown = 0;
    this.network.send({ t: 'slam', speed: Math.round(lost * 10) / 10 });
  }

  #vrControls(dt, headTracked) {
    const { tracked } = this.player, [left, right] = tracked.hands;
    const menuDown = left.menu || right.menu;
    if (headTracked && ((menuDown && !this.menuDown) || this.openMenu)) {
      this.vrMenu.toggle(this.vrMenu.open ? null : tracked.head);
      this.openMenu = false;
    }
    this.menuDown = menuDown;
    if (left.press && !this.pressDown) this.#panel();
    this.pressDown = left.press;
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

  #welcome({ weapons, round }) {
    this.claws.clear();
    this.list.close();
    this.powers = {};
    this.#spawn({ id: this.network.id, role: null, kind: null, hp: MAX_HP, zone: 'forest' });
    this.#setRound(round);
    this.weapons.sync(weapons, round);
  }

  #setRound(state) {
    const { zone, phase } = this.round.state;
    this.round.onState(state);
    this.computer.onMode();
    this.menu.setMode(state.mode);
    this.vrMenu.draw();
    if (state.text) this.hud.say(state.text, 5);
    if (zone !== state.zone || state.phase === 'lobby') this.claws.clear();
    if (zone !== state.zone || (phase !== 'lobby' && state.phase === 'lobby')) this.weapons.sync([], state);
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
    else if (msg.t === 'spawn') this.#spawn(msg);
    else if (msg.t === 'hp') {
      this.hud.hurt(msg.hp);
      this.bleeding = msg.bleeding;
      this.hud.bleeding = msg.bleeding.length;
    } else if (msg.t === 'patch') this.#patched(msg);
    else if (msg.t === 'round') this.#setRound(msg);
    else if (msg.t === 'go') settings.set({ room: msg.room });
    else if (msg.t === 'panel') this.list.onMessage(msg);
    else if (msg.t === 'say') this.hud.say(msg.text);
    else if (msg.t === 'save') this.#saved(msg);
    else if (msg.t === 'issue') this.weapons.issued = msg.w;
    else if (msg.t === 'powers') {
      this.powers = msg;
      this.hud.say(`${msg.fly ? 'Flying' : 'Walking'}  ·  ${msg.god ? 'invincible' : 'vulnerable'}  ·  ${msg.might ? 'one-hit kills' : 'normal hits'}`);
    }
    else if (msg.t === 'seize') {
      if (msg.to === this.network.id && !this.claws.held.has(msg.to)) this.hud.say('Caught! Shoot it');
      this.claws.onSeize(msg);
    } else if (msg.t === 'throw') this.#thrown(msg);
    else if (msg.t === 'shove') this.#shoved(msg);
    else if (msg.t === 'lift' && !this.dead) this.player.lift(msg.up);
    else if (msg.t === 'boom') this.#boom(msg.at);
    else if (msg.t === 'ability') this.#ability(msg);
    else if (msg.t === 'escaped') this.#escaped(msg.id);
  }

  /** The server's word on this player's wins, to bring along next time. */
  #saved({ save, wins, text }) {
    this.network.profile.save = save;
    settings.set({ save, wins });
    if (text) this.hud.say(text, 9);
  }

  #thrown(msg) {
    this.claws.onThrow(msg);
    if (msg.id !== this.network.id) return;
    this.player.shove(ahead.fromArray(msg.v));
    this.thrown = 4;
  }

  /** Knocked back by a fist or an explosion. */
  #shoved({ id, v }) {
    const pose = this.poseOf(id);
    if (pose) this.sound.flesh(pose.parts[0].p, true);
    if (id !== this.network.id || this.dead) return;
    this.player.shove(ahead.fromArray(v));
    this.pulse(0, 1, 120);
    this.pulse(1, 1, 120);
  }

  #boom(at) {
    this.blast.boom(at);
    const near = 1 - this.player.pose.parts[0].p.distanceTo(ahead.fromArray(at)) / 25;
    if (near <= 0) return;
    this.pulse(0, near, 200);
    this.pulse(1, near, 200);
  }

  #patched({ to, wound, hp }) {
    const model = this.modelOf(to);
    if (model) this.gore.patch(model, wound);
    if (to !== this.network.id) return;
    this.bleeding = this.bleeding.filter((id) => id !== wound);
    this.hud.bleeding = this.bleeding.length;
    this.hud.hp = hp;
    this.hud.say('Wound covered', 2);
  }

  #ability(msg) {
    this.claws.onAbility(msg);
    if (!msg.hit.includes(this.network.id)) return;
    if (msg.kind === 'grinner') {
      this.blind = 1.8;
      this.weapons.drop(0);
      this.weapons.drop(1);
    } else if (msg.kind === 'boss') {
      // Dragged in, in an arc that ends at the boss.
      const { p } = this.player.pose.parts[0];
      this.player.shove(ahead.set(msg.at[0] - p.x, 0, msg.at[2] - p.z).multiplyScalar(1.15).clampLength(0, 16).setY(5 + Math.max(-2, Math.min(4, msg.at[1] - p.y))));
      this.thrown = 2;
    } else {
      const { p } = this.player.pose.parts[0];
      this.player.shove(ahead.set(p.x - msg.at[0], 0, p.z - msg.at[2]).setLength(4).setY(6));
    }
  }

  #escaped(id) {
    this.hud.say(id === this.network.id ? 'You escaped!' : `${this.#nameOf(id)} escaped`);
    if (id === this.network.id) this.role = 'escaped';
    const remote = this.remotes.get(id);
    if (remote) remote.player.role = 'escaped';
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
      if (msg.wound !== null && !msg.blunt) this.bleeding = [...this.bleeding, msg.wound];
    } else if (msg.by === this.network.id) this.pulse(0, 0.15, 15);
    if (msg.to === this.round.state.monster?.id) this.round.onHealth(msg.hp);
    if (msg.cut) this.claws.onTorn(msg.to);
    if (!body) return;
    this.sound.flesh(body.pose.parts[0].p, msg.blunt);
    this.gore.hit(body.model, msg);
    if (msg.cut) this.gore.sever(body.model, msg.cut, new Vector3(...msg.d), body.velocity, msg.wound);
  }

  #die(msg) {
    this.claws.onThrow(msg);
    const body = this.#body(msg.id);
    if (body) {
      if (msg.arms) for (const x of [-0.3, 0.3]) this.blast.boom(body.model.toWorld(x < 0 ? PART.armL : PART.armR, new Vector3(x, 0.22, 0.04)).toArray(), 0.25);
      this.gore[msg.burst || msg.arms ? 'burst' : 'die'](body.model, { dir: new Vector3(...msg.d), part: msg.part, velocity: body.velocity, fire: msg.fire, arms: msg.arms });
      body.model.visible = false;
      if (msg.fire) this.blast.boom(body.pose.parts[0].p.toArray());
      if (msg.fire) this.flames.burst(body.pose.parts[0].p);
    }
    const did = msg.fire ? 'burned' : msg.burst ? 'obliterated' : 'killed', self = msg.by === msg.id;
    if (msg.id === this.network.id) {
      this.weapons.drop(0);
      this.weapons.drop(1);
      this.dead = true;
      this.respawnAt = performance.now() + RESPAWN_MS;
      if (msg.arms) for (const hand of [0, 1]) this.pulse(hand, 1, 250);
      this.hud.say(msg.by === null ? 'You bled out' : msg.arms ? 'Your arms exploded' : self ? 'You blew yourself up' : `${this.#nameOf(msg.by)} ${did} you`, 5);
      this.bleeding = [];
      this.hud.bleeding = this.thrown = 0;
    } else {
      const remote = this.remotes.get(msg.id);
      if (!remote) return;
      remote.dead = true;
      remote.tag.visible = false;
      const count = msg.by === this.network.id ? ` (${msg.kills})` : '';
      this.hud.say(msg.by === null ? `${remote.player.name} bled out` : msg.arms ? `${remote.player.name}'s arms exploded` : `${this.#nameOf(msg.by)} ${self ? 'did not let go in time' : `${did} ${remote.player.name}${count}`}`);
    }
  }

  /** Someone starts over: whole, in a role, at a place. */
  #spawn(msg) {
    const { id, role, kind, color, hp, zone, spawn } = msg, mine = id === this.network.id, remote = this.remotes.get(id), model = mine ? this.model : remote?.model;
    if (!model) return;
    this.gore.forget(model);
    model.heal();
    this.claws.onThrow(msg);
    const monster = MONSTERS[kind];
    if (color !== undefined) model.setColor(color);
    if (mine) Object.assign(this, { role, kind });
    if (remote) {
      Object.assign(remote, { dead: false, pose: null, moving: false });
      Object.assign(remote.player, { role, kind, ...(color !== undefined && { color }) });
    }
    this.#dress(id);
    if (!mine) return;
    this.dead = false;
    this.bleeding = [];
    this.thrown = this.hud.bleeding = 0;
    this.player.lost.fill(false);
    this.hud.hp = this.hud.max = hp;
    this.rig.scale.setScalar(monster?.scale ?? 1);
    if (!spawn) return;
    this.lastRespawn = performance.now();
    this.player.place({ spawn, zone, scale: monster?.scale, push: monster?.push });
    if (monster?.walks) this.hud.say(this.renderer.xr.isPresenting ? 'Left stick walks, right stick up jumps' : 'WASD walks, Space jumps', 7);
  }

  /** A caught player hangs from the monster's hand as everybody sees it, whatever the network lag. */
  #hang(remote, id) {
    if (!this.claws.grip(id, grip)) return;
    grip.sub(remote.pose.parts[0].p);
    for (const part of remote.pose.parts) part.p.add(grip);
  }

  #roar(model, dt) {
    if (!model.asset.monster) return;
    model.roaring = Math.max(0, (model.roaring ?? 0) - dt);
    model.jaw += ((model.roaring > 0 ? 1 : 0.15) - model.jaw) * Math.min(1, dt * 12);
  }

  #addRemote(player) {
    const model = new PlayerModel(this.scene, player.color, { kind: bodyOf(player) });
    Object.assign(model, { wear: player.wear, wins: player.wins });
    player.cuts?.forEach((cut) => cut && model.cut(cut)); // joined after the fight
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
    remote.player.color = player.color;
    remote.model.setColor(player.color);
    this.#dress(player.id);
    remote.model.setWear(player.wear, player.wins);
    this.#dropTag(remote.tag);
    remote.tag = this.#tag(player.name);
  }

  #removeRemote(id) {
    const remote = this.remotes.get(id);
    if (!remote) return;
    this.remotes.delete(id);
    this.claws.onThrow({ id });
    this.gore.forget(remote.model);
    remote.model.dispose();
    this.#dropTag(remote.tag);
    this.voice.forget(id);
    this.#showMute();
    this.#status();
  }

  #updateRemotes(time, dt) {
    for (const [id, remote] of this.remotes) {
      const talking = this.voice.follow(id, remote.last); // the dead talk from where they fell
      remote.tag.material.color.set(talking ? 0x7dff9a : 0xffffff);
      remote.tag.scale.set(0.6, 0.15, 1).multiplyScalar(talking ? 1.3 : 1);
      if (remote.dead) continue;
      const pose = remote.player.buffer.sample(time);
      if (!pose) continue;
      const [head, ...hands] = pose.parts;
      remote.pose = pose;
      this.#hang(remote, id);
      this.#roar(remote.model, dt);
      remote.model.setPose(pose);
      if (dt && remote.moving) remote.velocity.lerp(ahead.subVectors(head.p, remote.last).divideScalar(dt).clampLength(0, 12), 0.3);
      remote.last.copy(head.p);
      remote.moving = true;
      remote.tag.visible = !(this.round.state.night && this.role === 'cop');
      remote.tag.position.copy(head.p).y += remote.model.asset.monster ? 0.6 : 0.32;
      const landed = pose.flags & ~remote.flags;
      remote.flags = pose.flags;
      hands.forEach((h, i) => landed & (1 << i) && this.sound.slap(h.p, 'wood', 3));
    }
  }
}
