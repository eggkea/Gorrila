import { BufferGeometry, CanvasTexture, CircleGeometry, Group, Line, LineBasicMaterial, Mesh, MeshBasicMaterial, PlaneGeometry, Raycaster, SRGBColorSpace, Vector3 } from 'three';
import { COLORS, SKINS, plainColor } from '../../../shared/protocol.js';
import { randomName, settings } from '../settings.js';
import { headingOf } from '../player/Player.js';
import { statusText } from './Menu.js';

const W = 1024, H = 904;
const WIDTH = 0.72; // meters

/** Panel inside VR. Lives in the rig, points with controller rays, clicks with triggers. */
export class VRMenu {
  open = false;
  #hover = null;
  #pressed = [false, false];
  #raycaster = new Raycaster();

  /** actions: { respawn, exit, stop, mic, mute, muteLabel }; round: the current game mode */
  constructor(rig, network, round, actions) {
    this.network = network;
    const canvas = Object.assign(document.createElement('canvas'), { width: W, height: H });
    this.g = canvas.getContext('2d');
    this.texture = new CanvasTexture(canvas);
    this.texture.colorSpace = SRGBColorSpace;
    this.texture.anisotropy = 4;
    const ui = { transparent: true, depthTest: false, toneMapped: false, fog: false };
    this.panel = new Mesh(new PlaneGeometry(WIDTH, (WIDTH * H) / W), new MeshBasicMaterial({ map: this.texture, ...ui }));
    this.panel.renderOrder = 10;
    this.pointers = [0, 1].map(() => {
      const line = new Line(new BufferGeometry().setFromPoints([new Vector3(), new Vector3(0, 0, -1)]), new LineBasicMaterial({ color: 0xffffff, ...ui, opacity: 0.6 }));
      const dot = new Mesh(new CircleGeometry(0.006, 12), new MeshBasicMaterial({ color: 0xffc53d, ...ui }));
      line.renderOrder = 11;
      dot.renderOrder = 12;
      return { line, dot };
    });
    this.group = new Group();
    this.group.visible = false;
    this.group.add(this.panel, ...this.pointers.flatMap(({ line, dot }) => [line, dot]));
    rig.add(this.group);

    const button = (x, y, w, label, act, h = 84) => ({ x, y, w, h, label, act });
    this.items = [
      ...[...COLORS, ...SKINS].map((c, i) => ({ x: 60 + i * 76, y: 264, w: 70, h: 70, color: c, act: () => settings.set({ color: c }) })),
      button(644, 128, 320, () => 'New name', () => settings.set({ name: randomName() })),
      button(60, 384, 440, () => `Turning: ${settings.get().turn}`, () => settings.cycleTurn()),
      button(524, 384, 440, () => `Vibration: ${settings.get().haptics ? 'on' : 'off'}`, () => settings.set({ haptics: !settings.get().haptics })),
      button(60, 484, 100, () => '−', () => this.#volume(-0.1)),
      button(400, 484, 100, () => '+', () => this.#volume(0.1)),
      button(524, 484, 440, () => 'Respawn', () => (actions.respawn(), this.toggle(null))),
      button(60, 584, 440, () => 'Exit VR', actions.exit),
      button(60, 684, 440, () => `Microphone: ${settings.get().mic ? 'on' : 'off'}`, actions.mic),
      button(524, 684, 440, actions.muteLabel, actions.mute),
      button(60, 784, 904, () => (round.state.mode === 'free' ? 'Change modes at the computer in the stump' : `Stop ${round.rules.name} and go back to free play`), () => (actions.stop(), this.toggle(null))),
      { ...button(524, 584, 440, () => 'Play', () => this.toggle(null)), primary: true },
    ];
    settings.onChange(() => this.draw());
  }

  #volume(by) {
    settings.set({ volume: Math.round(Math.min(1, Math.max(0, settings.get().volume + by)) * 10) / 10 });
  }

  /** Open in front of the given rig-space head pose, or close with null. */
  toggle(head) {
    this.open = this.group.visible = Boolean(head);
    if (!head) return;
    const yaw = headingOf(head.q);
    this.panel.position.set(head.p.x - Math.sin(yaw) * 0.8, head.p.y - 0.08, head.p.z - Math.cos(yaw) * 0.8);
    this.panel.rotation.set(0, yaw, 0);
    this.draw();
  }

  draw() {
    if (!this.open) return;
    const { g } = this, s = settings.get();
    const text = (t, x, y, font, color = '#f3f7ee', align = 'left', max) => {
      g.font = `${font} system-ui, sans-serif`;
      g.fillStyle = color;
      g.textAlign = align;
      g.textBaseline = 'middle';
      g.fillText(t, x, y, max);
    };
    g.clearRect(0, 0, W, H);
    g.fillStyle = 'rgba(24, 40, 31, 0.96)';
    g.beginPath();
    g.roundRect(0, 0, W, H, 40);
    g.fill();
    text(statusText(this.network), 60, 72, '500 34px', '#b3c4b1');
    text(s.name, 60, 172, '800 60px', undefined, 'left', 560);
    text(`Volume ${Math.round(s.volume * 100)}%`, 280, 526, '600 34px', undefined, 'center');
    for (const item of this.items) {
      const hot = item === this.#hover;
      g.beginPath();
      if (item.color !== undefined) {
        g.arc(item.x + item.w / 2, item.y + item.h / 2, item.w / 2 - 6, 0, 7);
        g.fillStyle = `#${plainColor(item.color).toString(16).padStart(6, '0')}`;
        if (SKINS.includes(item.color)) {
          // Shiny: a highlight across it.
          const shine = g.createLinearGradient(item.x, item.y, item.x + item.w, item.y + item.h);
          [g.fillStyle, '#fff', g.fillStyle].forEach((c, i) => shine.addColorStop([0.25, 0.42, 0.6][i], c));
          g.fillStyle = shine;
        }
        g.fill();
        if (hot || item.color === s.color) {
          g.lineWidth = 6;
          g.strokeStyle = item.color === s.color ? '#fff' : '#ffc53d';
          g.stroke();
        }
        continue;
      }
      g.roundRect(item.x, item.y, item.w, item.h, 18);
      g.fillStyle = item.primary ? (hot ? '#ffd56e' : '#ffc53d') : hot ? '#4d6656' : '#304638';
      g.fill();
      text(item.label(), item.x + item.w / 2, item.y + item.h / 2 + 2, '600 36px', item.primary ? '#221a00' : undefined, 'center', item.w - 30);
    }
    this.texture.needsUpdate = true;
  }

  /** @param hands tracked hands with rig-space rays */
  update(hands) {
    if (!this.open) return;
    this.panel.updateMatrixWorld();
    const toWorld = this.group.matrixWorld;
    let hover = null, click = null;
    hands.forEach(({ ray, trigger }, i) => {
      const { line, dot } = this.pointers[i];
      const pressed = trigger && !this.#pressed[i];
      this.#pressed[i] = trigger;
      line.visible = Boolean(ray);
      dot.visible = false;
      if (!ray) return;
      line.position.copy(ray.p);
      line.quaternion.copy(ray.q);
      line.scale.z = 0.4;
      const { origin, direction } = this.#raycaster.ray;
      origin.copy(ray.p).applyMatrix4(toWorld);
      direction.set(0, 0, -1).applyQuaternion(ray.q).transformDirection(toWorld);
      const [hit] = this.#raycaster.intersectObject(this.panel);
      if (!hit) return;
      line.scale.z = hit.distance;
      dot.visible = true;
      dot.position.copy(this.group.worldToLocal(hit.point));
      dot.quaternion.copy(this.panel.quaternion);
      const x = hit.uv.x * W, y = (1 - hit.uv.y) * H;
      const item = this.items.find((b) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
      if (!item) return;
      hover = item;
      if (pressed) click = item;
    });
    if (hover !== this.#hover) {
      this.#hover = hover;
      this.draw();
    }
    click?.act();
  }
}
