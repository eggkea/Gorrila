import { BoxGeometry, CanvasTexture, Color, Group, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, PlaneGeometry, Ray, SRGBColorSpace, Vector3 } from 'three';
import { MODES } from '../../../shared/modes.js';
import { settings } from '../settings.js';
import { statusText } from '../ui/Menu.js';
import { COMPUTER } from './World.js';

const PITCH = 0.074, KEY = 0.066;
const ROWS = ['1234567890', 'QWERTYUIOP', 'ASDFGHJKL<', 'ZXCVBNM'];
const LABELS = { '<': 'DEL', JOIN: 'JOIN', PUBLIC: 'PUBLIC' };
const PRESS = 0.012, REARM = 0.035; // fingertip distance above the keys
const W = 1024, H = 640;

const tip = new Vector3();
const ray = new Ray();

/** The room computer in the stump. Keys are poked with a fingertip in VR, or clicked with the crosshair on desktop. */
export class Computer {
  typed = '';
  #down = [null, null];
  #lit = -1;

  constructor(scene, network, round, onKey, go) {
    this.network = network;
    this.round = round;
    this.onKey = onKey;
    this.go = go;
    this.keys = ROWS.flatMap((row, r) => [...row].map((id, c) => ({ id, x: (c - 4.5) * PITCH, y: (1.5 - r) * PITCH, w: KEY })));
    this.keys.push({ id: 'JOIN', x: 2.95 * PITCH, y: -1.5 * PITCH, w: PITCH * 1.4 - 0.008 }, { id: 'PUBLIC', x: 4.35 * PITCH, y: -1.5 * PITCH, w: PITCH * 1.3 - 0.008 });

    MODES.forEach((mode, i) => this.keys.push({ id: mode.id, label: mode.name, x: (i - (MODES.length - 1) / 2) * PITCH * 2, y: 2.5 * PITCH, w: PITCH * 2 - 0.008, mode: true }));

    // Keyboard space: x right, y up the board, z out of the keys toward the player.
    const board = (this.board = new Group());
    board.position.fromArray(COMPUTER.keyboard);
    board.rotation.x = COMPUTER.tilt;
    this.caps = new InstancedMesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial(), this.keys.length);
    this.keys.forEach((k, i) => this.#cap(i, false, k));
    const legend = new Mesh(new PlaneGeometry(PITCH * 10, PITCH * 6), new MeshBasicMaterial({ map: this.#legend(), transparent: true }));
    legend.position.z = 0.001;
    board.add(this.caps, legend);

    const canvas = Object.assign(document.createElement('canvas'), { width: W, height: H });
    this.g = canvas.getContext('2d');
    this.texture = new CanvasTexture(canvas);
    this.texture.colorSpace = SRGBColorSpace;
    this.screen = new Mesh(new PlaneGeometry(...COMPUTER.screenSize), new MeshBasicMaterial({ map: this.texture, fog: false }));
    this.screen.position.fromArray(COMPUTER.screen);
    scene.add(board, this.screen);
    board.updateMatrixWorld();
    this.inverse = board.matrixWorld.clone().invert();
    this.draw();
  }

  #cap(i, lit, k = this.keys[i]) {
    const m = new Matrix4().makeScale(k.w, KEY, 0.02).setPosition(k.x, k.y, lit ? -0.016 : -0.01);
    this.caps.setMatrixAt(i, m);
    this.caps.setColorAt(i, new Color(lit ? 0xffc53d : k.mode ? (this.round.state.mode === k.id ? 0xd8542f : 0x3d4a63) : k.w > KEY ? 0x4c8a5e : 0xb9b3a2));
    this.caps.instanceMatrix.needsUpdate = true;
    if (this.caps.instanceColor) this.caps.instanceColor.needsUpdate = true;
  }

  #legend() {
    const scale = 1200, canvas = Object.assign(document.createElement('canvas'), { width: Math.round(PITCH * 10 * scale), height: Math.round(PITCH * 6 * scale) });
    const g = canvas.getContext('2d');
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (const { id, label = LABELS[id], x, y, w } of this.keys) {
      g.font = `700 ${label ? 28 : 46}px system-ui, sans-serif`;
      g.fillStyle = w > KEY ? '#fff' : '#26301f';
      g.fillText(label ?? id, canvas.width / 2 + x * scale, canvas.height / 2 - y * scale);
    }
    const map = new CanvasTexture(canvas);
    map.colorSpace = SRGBColorSpace;
    map.anisotropy = 4;
    return map;
  }

  #keyAt(x, y) {
    return this.keys.findIndex((k) => Math.abs(x - k.x) < k.w / 2 + 0.003 && Math.abs(y - k.y) < KEY / 2 + 0.003);
  }

  /** @param tips world-space fingertips, one per hand */
  update(tips) {
    let lit = -1;
    tips.forEach((at, i) => {
      tip.copy(at).applyMatrix4(this.inverse);
      const key = Math.abs(tip.x) < 0.45 && Math.abs(tip.y) < 0.27 ? this.#keyAt(tip.x, tip.y) : -1;
      if (tip.z > REARM || key < 0) this.#down[i] = null;
      // Only a press from above counts, not a hand coming up through the desk.
      else if (tip.z < PRESS && tip.z > -0.08 && this.#down[i] === null) {
        this.#down[i] = key;
        this.press(this.keys[key].id, i);
      }
      if (this.#down[i] !== null) lit = this.#down[i];
    });
    if (lit === this.#lit) return;
    if (this.#lit >= 0) this.#cap(this.#lit, false);
    if (lit >= 0) this.#cap(lit, true);
    this.#lit = lit;
  }

  /** Desktop: press the key under a ray. Returns whether there was one. */
  click(origin, direction) {
    ray.set(origin, direction).applyMatrix4(this.inverse);
    const t = -ray.origin.z / ray.direction.z;
    if (!(t > 0 && t < 2)) return false;
    const key = this.#keyAt(ray.origin.x + ray.direction.x * t, ray.origin.y + ray.direction.y * t);
    if (key >= 0) this.press(this.keys[key].id, -1);
    return key >= 0;
  }

  press(id, hand) {
    if (id === '<') this.typed = this.typed.slice(0, -1);
    else if (MODES.some((m) => m.id === id)) this.network.send({ t: 'mode', mode: id });
    else if (id === 'PUBLIC') this.#join('PUBLIC');
    else if (id === 'JOIN') this.typed && this.#join(this.typed);
    else if (this.typed.length < 10) this.typed += id;
    this.draw();
    this.onKey(hand, this.board.position);
  }

  #join(room) {
    this.typed = '';
    this.go(room);
  }

  /** Show which mode is on. */
  onMode() {
    this.keys.forEach((k, i) => k.mode && this.#cap(i, false));
    this.draw();
  }

  draw() {
    const { g } = this, { rules } = this.round;
    const text = (t, x, y, font, color, align = 'left') => {
      g.font = `${font} ui-monospace, Consolas, monospace`;
      g.fillStyle = color;
      g.textAlign = align;
      g.fillText(t, x, y, W - x);
    };
    g.fillStyle = '#0c1f14';
    g.fillRect(0, 0, W, H);
    g.fillStyle = 'rgba(120, 255, 170, 0.05)';
    for (let y = 0; y < H; y += 8) g.fillRect(0, y, W, 3);
    text('ROOM CODE', 56, 88, '700 44px', '#7dffa8');
    text(statusText(this.network), 56, 148, '34px', '#4fb878');
    g.strokeStyle = '#7dffa8';
    g.lineWidth = 5;
    g.strokeRect(56, 190, W - 112, 150);
    text(this.typed || (this.network.room || settings.get().room), W / 2, 294, '700 92px', this.typed ? '#ffffff' : '#3f8a5c', 'center');
    text('Type a code, then JOIN. Friends use the same code.', 56, 404, '32px', '#7dffa8');
    text(`MODE: ${rules.name}`, 56, 474, '700 40px', '#ffc53d');
    text(rules.about, 56, 520, '30px', '#c9e8c8');
    text('Press a blue key to change it for the whole room.', 56, 562, '28px', '#7dffa8');
    text('Bleeding? Hold a band-aid to the wound.', 56, 604, '28px', '#c9e8c8');
    this.texture.needsUpdate = true;
  }
}
