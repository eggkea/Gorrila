import { Color, ImageLoader } from 'three';
import crystalImage from '../assets/crystal.jpg?url';
import grinnerImage from '../assets/grinner.jpg?url';
import bossImage from '../assets/boss.jpg?url';
import { ARENA_Y } from '../../../shared/arena.js';
import { MODES, MONSTERS } from '../../../shared/modes.js';
import { PRISON_Y } from '../../../shared/prison.js';
import { Board } from '../ui/Board.js';
import { SKY } from './World.js';

const W = 1380, H = 600, WIDE = 1.5; // panel, pixels and meters
const IMAGES = { crystal: crystalImage, grinner: grinnerImage, boss: bossImage };
const KINDS = Object.keys(MONSTERS);
const CARD = { w: 415, h: 440, y: 120 }, AREAS = KINDS.map((_, i) => ({ ...CARD, x: 40 + i * 442 }));

// Light: how bright the world is, how far one can see, and the color of the distance.
const DAY = { level: 1, near: 14, far: 88, sky: SKY, hemisphere: 0.95, sun: 1.15 };
const NIGHT = { prisoner: { level: 0.42, near: 6, far: 60, sky: new Color(0x0b1812), hemisphere: 0.5, sun: 0.35 }, cop: { level: 0.05, near: 0.5, far: 6.5, sky: new Color(0x010203), hemisphere: 0.08, sun: 0.04 } };

const clock = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

/** The current mode as this player sees it: timer, monster choice, and light. */
export class Round {
  state = { mode: 'free', phase: 'lobby', zone: 'forest', night: false, left: 0, monster: null };
  #until = 0;
  #armedAt = 0; // when the arena's fight starts
  #light = { ...DAY, sky: DAY.sky.clone() };
  #shown = -1;

  constructor(scene, game) {
    this.game = game;
    this.choice = new Board(scene, W, H, WIDE);
    this.images = {};
    for (const kind of KINDS) new ImageLoader().load(IMAGES[kind], (image) => ((this.images[kind] = image), this.#draw()));
  }

  get rules() {
    return MODES.find((r) => r.id === this.state.mode);
  }

  get left() {
    return Math.max(0, this.#until - performance.now());
  }

  onState(state) {
    this.state = state;
    this.#until = state.left ? performance.now() + state.left : 0;
    this.#armedAt = performance.now() + (state.arming ?? 0);
    const chosen = state.phase === 'choose' && state.monster.id === this.game.network.id;
    if (chosen && !this.choice.visible) this.#open();
    this.choice.visible = chosen;
  }

  onHealth(hp) {
    if (this.state.monster) this.state.monster.hp = hp;
  }

  /** One line for the view: what is going on and how long it lasts. */
  get line() {
    const { state, game } = this, { mode, phase, monster, night } = state;
    if (mode === 'free') return '';
    if (phase === 'lobby') return this.#until ? `${this.rules.name}  starts in ${Math.ceil(this.left / 1000)}` : `${this.rules.name}  needs ${this.rules.players} players`;
    if (phase === 'choose') return monster.id === game.network.id ? `Pick your monster  ${Math.ceil(this.left / 1000)}` : `A monster is being chosen  ${Math.ceil(this.left / 1000)}`;
    if (state.zone === 'arena') {
      const arming = Math.ceil((this.#armedAt - performance.now()) / 1000), left = `${clock(this.left)}  ${state.alive} left`;
      if (state.over) return '';
      if (arming > 0) return game.role === 'fighter' ? `Take your weapons! Fight starts in ${arming}` : `Fight starts in ${arming}`;
      return game.role === 'fighter' ? left : `${left}  You are watching`;
    }
    if (monster) {
      const { name, ability } = MONSTERS[monster.kind];
      const mine = monster.id === game.network.id ? `  ${game.claws.readyAt > performance.now() ? `${ability} in ${Math.ceil((game.claws.readyAt - performance.now()) / 1000)}` : `${ability} ready`}` : '';
      return `${clock(this.left)}  ${name} ${Math.max(0, monster.hp)}/${monster.max}${mine}`;
    }
    const who = { prisoner: 'Escape over, under or through the wall', cop: 'Stop the prisoners', escaped: 'You are free!' }[game.role] ?? '';
    return `${clock(this.left)}${night ? '  NIGHT' : ''}  ${who}`;
  }

  #open() {
    this.choice.open(this.game.player.pose.parts[0]);
    this.#draw();
  }

  pick(i) {
    if (this.choice.visible && KINDS[i]) this.game.network.send({ t: 'pick', kind: KINDS[i] });
    return this.choice.visible;
  }

  /** @param pointers [{ p, q, trigger }] in world space: controller rays, or the desktop view */
  update(dt, pointers) {
    this.#shine(dt);
    if (!this.choice.visible) return;
    this.pick(this.choice.point(pointers, AREAS));
    if (this.choice.hover !== this.#shown) this.#draw();
  }

  #draw() {
    const { g, hover } = this.choice;
    this.#shown = hover;
    const text = (t, x, y, font, color) => {
      g.font = `${font} system-ui, sans-serif`;
      g.fillStyle = color;
      g.textAlign = 'center';
      g.fillText(t, x, y, CARD.w - 30);
    };
    g.clearRect(0, 0, W, H);
    g.fillStyle = 'rgba(16, 14, 16, 0.94)';
    g.beginPath();
    g.roundRect(0, 0, W, H, 36);
    g.fill();
    g.font = '800 52px system-ui, sans-serif';
    g.textAlign = 'center';
    g.fillStyle = '#ff6d5a';
    g.fillText('YOU ARE THE MONSTER', W / 2, 80);
    KINDS.forEach((kind, i) => {
      const { x } = AREAS[i], { name, ability, about } = MONSTERS[kind], hot = hover === i;
      g.fillStyle = hot ? '#5a2b2b' : '#2a2226';
      g.beginPath();
      g.roundRect(x, CARD.y, CARD.w, CARD.h, 24);
      g.fill();
      g.lineWidth = 6;
      g.strokeStyle = hot ? '#ffc53d' : '#4a3a40';
      g.stroke();
      if (this.images[kind]) g.drawImage(this.images[kind], x + (CARD.w - 240) / 2, CARD.y + 14, 240, 240);
      text(`${i + 1}  ${name}`, x + CARD.w / 2, CARD.y + 306, '800 46px', '#fff');
      text(ability, x + CARD.w / 2, CARD.y + 358, '700 32px', '#ffc53d');
      text(about, x + CARD.w / 2, CARD.y + 402, '26px', '#cbbfc2');
    });
    this.choice.texture.needsUpdate = true;
  }

  /** Ease the light toward what this player should see. */
  #shine(dt) {
    const { state, game } = this, l = this.#light, goal = state.night ? NIGHT[game.role === 'cop' ? 'cop' : 'prisoner'] : DAY, k = Math.min(1, dt * 1.5);
    for (const key of ['level', 'near', 'far', 'hemisphere', 'sun']) l[key] += (goal[key] - l[key]) * k;
    l.sky.lerp(goal.sky, k);
    const { fog, background } = game.scene, blind = Math.min(1, game.blind);
    background.copy(l.sky).multiplyScalar(1 - 0.9 * blind);
    fog.color.copy(background);
    // A shriek or a dead lamp: less to see, not nothing.
    fog.near = l.near * (1 - blind);
    fog.far = l.far + (2.4 - l.far) * blind;
    for (const material of game.view.materials) material.color.setScalar(l.level);
    game.view.sky.material.color.setScalar(l.level * (1 - 0.8 * blind));
    game.hemisphere.intensity = l.hemisphere;
    game.sun.intensity = l.sun;
    game.view.forest.visible = state.zone === 'forest';
    game.view.prison.visible = state.zone === 'prison';
    game.view.arena.visible = state.zone === 'arena';
    game.view.sky.position.y = { forest: 0, prison: PRISON_Y, arena: ARENA_Y }[state.zone];
  }
}
