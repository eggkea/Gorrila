import { Euler, Matrix4, Quaternion, Vector3 } from 'three';

// Desktop testing drives the same two physical hands as VR: keys only animate where the hands are, and the
// locomotion physics decides what that does to the body.
const REST = [new Vector3(-0.3, -0.3, -0.3), new Vector3(0.3, -0.3, -0.3)];
const STRIDE_TIME = 0.52;
const REACH = 0.8;
const SLAM_TIME = 0.13;

// WebXR grip orientation of a flat hand: palm down, fingers forward, thumb inward.
const FLAT = [-1, 1].map((up) => new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(new Vector3(0, up, 0), new Vector3(0, 0, 1), new Vector3(up, 0, 0))));

// The fist around a weapon: thumb up, fingers forward. A blade leans forward from there.
const FIST = Math.PI / 2, BLADE = 1.05;
const SWING_TIME = 0.3;
const GRAB_TIME = 1; // seconds to wait for the server to hand over a weapon
const DESKTOP_REACH = 1.5;

const e = new Euler(0, 0, 0, 'YXZ');
const goal = new Vector3();
const wish = new Vector3();

export class DesktopInput {
  pitch = 0;
  yawDelta = 0;
  weapon = null; // kind of the weapon in the right hand (or 'prey' for a monster), set by the game
  scoped = false; // that weapon has a scope: the right button looks through it
  zoom = 1; // turns the mouse slower
  long = 1; // reach of a monster's hand
  flying = false; // the keys steer in the air instead of moving the arms
  wish = new Vector3(); // where the keys want to go, relative to the view
  #grabbing = 0;
  #swing = -1;
  #keys = new Set();
  #buttons = [false, false];
  #offsets = REST.map((r) => r.clone()); // hand positions relative to the head
  #phase = 0;
  #slam = -1;

  /** onClick returns true when it used the click up. */
  constructor(element, { onLock, onClick }) {
    this.element = element;
    document.addEventListener('pointerlockchange', () => {
      if (!this.locked) this.#release();
      onLock(this.locked);
    });
    addEventListener('blur', () => this.#release());
    addEventListener('keydown', (ev) => {
      if (!this.locked) return;
      this.#keys.add(ev.code);
      if (ev.code === 'Space') ev.preventDefault();
      if (ev.code === 'KeyE' && !ev.repeat) this.#grabbing = this.weapon ? -1 : GRAB_TIME;
      if (ev.code === 'Space' && !ev.repeat && this.#slam < 0) this.#slam = 0;
    });
    addEventListener('keyup', (ev) => this.#keys.delete(ev.code));
    addEventListener('mousemove', (ev) => {
      if (!this.locked) return;
      this.yawDelta -= (ev.movementX * 0.0024) / this.zoom;
      this.pitch = Math.max(-1.5, Math.min(1.5, this.pitch - (ev.movementY * 0.0024) / this.zoom));
    });
    const button = (down) => (ev) => {
      if (down && this.locked && ev.button === 0 && !this.weapon && onClick()) return;
      if (this.locked && (ev.button === 0 || ev.button === 2)) this.#buttons[ev.button ? 1 : 0] = down;
    };
    addEventListener('mousedown', button(true));
    addEventListener('mouseup', button(false));
    element.addEventListener('contextmenu', (ev) => ev.preventDefault());
  }

  get aiming() {
    return this.scoped && this.#buttons[1];
  }

  get locked() {
    return document.pointerLockElement === this.element;
  }

  lock() {
    // Browsers refuse a relock within about a second of Esc; the menu simply stays open then.
    return Promise.resolve(this.element.requestPointerLock()).catch(() => {});
  }

  #release() {
    this.#keys.clear();
    this.#buttons.fill(false);
  }

  /** Advance the scripted arms by dt and fill `tracked`. */
  read(dt, tracked) {
    const key = (code) => (this.#keys.has(code) ? 1 : 0);
    tracked.head.p.set(0, 1.6, 0);
    tracked.head.q.setFromEuler(e.set(this.pitch, 0, 0));

    wish.set(key('KeyD') - key('KeyA'), 0, key('KeyS') - key('KeyW'));
    if (wish.lengthSq() > 0) wish.normalize();
    this.wish.copy(wish).setY(key('Space') - key('KeyC'));
    const moving = !this.flying && wish.lengthSq() > 0;
    if (this.flying) this.#slam = -1;
    this.#phase = moving ? (this.#phase + dt / STRIDE_TIME) % 1 : 0;
    if (this.#slam >= 0) {
      this.#slam += dt;
      if (this.#slam > SLAM_TIME + 0.15) this.#slam = -1;
    }

    // With a weapon the left button uses it and the right button stretches the free arm.
    const { weapon } = this, using = Boolean(weapon) && this.#buttons[0];
    const stretched = weapon ? [this.#buttons[1] && !this.scoped, false] : this.#buttons;
    if (this.#grabbing > 0) this.#grabbing = weapon ? 0 : Math.max(0, this.#grabbing - dt);
    else if (this.#grabbing < 0 && !weapon) this.#grabbing = 0;
    if (using && weapon === 'melee' && this.#swing < 0) this.#swing = 0;
    if (this.#swing >= 0) this.#swing += dt / SWING_TIME;
    if (this.#swing > 1.25) this.#swing = -1;

    tracked.hands.forEach((hand, side) => {
      let speed = 14, lean = weapon === 'melee' ? BLADE : FIST;
      if (side && this.#swing >= 0) {
        const k = Math.min(1, this.#swing);
        goal.set(0.38 - 0.55 * k, 0.12 - 0.4 * k, -0.42 - 0.28 * Math.sin(Math.PI * k)).applyEuler(e.set(this.pitch, 0, 0));
        lean = 1.9 - 2.1 * k;
        speed = 45;
      } else if (side && using) {
        goal.set(0.2, -0.2, -0.5).applyEuler(e.set(this.pitch, 0, 0));
        speed = 30;
      } else if (!side && using && weapon === 'prey') {
        goal.set(0.05, -0.2, -0.5).applyEuler(e.set(this.pitch, 0, 0)); // over to what the right hand holds
        speed = 30;
      } else if (stretched[side]) {
        // Hold a mouse button to stretch that arm toward the crosshair; look around to pull or push with it.
        goal.set(side ? 0.12 : -0.12, -0.06, -REACH).applyEuler(e.set(this.pitch, 0, 0));
      } else if (this.#slam >= 0) {
        const down = Math.min(1, this.#slam / SLAM_TIME);
        goal.copy(REST[side]).setY(this.#slam < SLAM_TIME ? -0.3 - 0.6 * down : -0.2);
        goal.addScaledVector(wish, 0.35 - 0.8 * down);
        speed = 60;
      } else if (moving) {
        // Knuckle run: plant ahead, sweep back below floor level, lift and swing forward. Hands alternate.
        const u = (this.#phase + side * 0.5) % 1;
        const planted = u < 0.45;
        const k = planted ? u / 0.45 : (u - 0.45) / 0.55;
        goal.copy(REST[side]).setZ(0).addScaledVector(wish, planted ? 0.45 - 0.9 * k : -0.45 + 0.9 * k);
        goal.y = planted ? -0.57 : -0.5 + 0.28 * Math.sin(Math.PI * k);
        speed = 40;
      } else {
        goal.copy(REST[side]);
      }
      const at = this.#offsets[side].lerp(goal, 1 - Math.exp(-speed * dt));
      hand.p.copy(tracked.head.p).add(at);
      if (side && weapon) hand.q.setFromEuler(e.set(this.pitch + lean, 0, 0));
      else hand.q.setFromEuler(e.set(stretched[side] ? this.pitch : 0, 0, 0)).multiply(FLAT[side]);
      hand.active = true;
      hand.reach = DESKTOP_REACH * this.long;
      hand.trigger = Boolean(side && using);
      hand.grab = Boolean(side ? this.#grabbing > 0 || (weapon && this.#grabbing === 0) : using && weapon === 'prey');
    });
  }

  takeYaw() {
    const y = this.yawDelta;
    this.yawDelta = 0;
    return y;
  }
}
