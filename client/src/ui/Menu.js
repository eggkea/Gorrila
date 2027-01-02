import { COLORS, SKINS, cleanName, plainColor } from '../../../shared/protocol.js';
import { settings } from '../settings.js';

const $ = (id) => document.getElementById(id);

export function statusText({ status, room, players }) {
  const n = [...players.values()].filter((p) => !p.npc).length + 1;
  return {
    offline: 'Offline: you can still play solo',
    connecting: 'Connecting…',
    reconnecting: 'Connection lost, retrying…',
    removed: 'Removed: the server saw impossible moves. Back in a minute',
    full: `Room ${settings.get().room} is full. Try another`,
    online: `Room ${room} · ${n} ${n === 1 ? 'player' : 'players'}`,
  }[status];
}

/** The page menu shown outside VR. actions: { play, enterVR, stop, go, mic, mute } */
export class Menu {
  constructor(actions) {
    const s = settings.get();
    const names = ['Red orange', 'Orange', 'Yellow', 'Green', 'Teal', 'Blue', 'Violet', 'Pink', 'White', 'Brown', 'Golden', 'Crystal'];
    $('colors').append(...[...COLORS, ...SKINS].map((c, i) => {
      const input = Object.assign(document.createElement('input'), { type: 'radio', name: 'color', value: c, title: names[i], checked: c === s.color });
      input.setAttribute('aria-label', names[i]);
      const css = `#${plainColor(c).toString(16).padStart(6, '0')}`;
      input.style.setProperty('--c', SKINS.includes(c) ? `linear-gradient(135deg, ${css} 25%, #fff 42%, ${css} 60%)` : css);
      return input;
    }));
    $('colors').addEventListener('change', (e) => settings.set({ color: Number(e.target.value) }));
    $('name').addEventListener('change', (e) => settings.set({ name: cleanName(e.target.value) }));
    $('room').addEventListener('change', (e) => (actions.go(e.target.value), this.#fill()));
    $('volume').addEventListener('input', (e) => settings.set({ volume: Number(e.target.value) }));
    $('turn').addEventListener('change', (e) => settings.set({ turn: e.target.value }));
    $('haptics').addEventListener('change', (e) => settings.set({ haptics: e.target.checked }));
    $('hear').addEventListener('change', (e) => settings.set({ hear: e.target.checked }));
    $('mic').addEventListener('click', actions.mic);
    $('mute').addEventListener('click', actions.mute);
    $('profile').addEventListener('submit', (e) => {
      e.preventDefault();
      document.activeElement.blur(); // commits the field
    });
    $('play').addEventListener('click', actions.play);
    $('vr').addEventListener('click', actions.enterVR);
    $('stop').addEventListener('click', actions.stop);
    settings.onChange(() => this.#fill());
    this.#fill();
  }

  #fill() {
    const s = settings.get();
    for (const key of ['name', 'room', 'volume', 'turn']) $(key).value = s[key];
    $('haptics').checked = s.haptics;
    $('hear').checked = s.hear;
    $('mic').textContent = s.mic ? 'Microphone is on: turn it off' : 'Turn on my microphone';
    $('mic').setAttribute('aria-pressed', s.mic);
    for (const c of $('colors').children) c.checked = Number(c.value) === s.color;
  }

  async ready() {
    $('play').disabled = false;
    const { xr } = navigator;
    const supported = await xr?.isSessionSupported('immersive-vr').catch(() => false);
    $('vr').disabled = !supported;
    if (supported) return;
    $('vr').classList.remove('primary');
    $('play').classList.add('primary');
    this.note(!window.isSecureContext ? 'VR needs an https:// address.' : 'No VR headset found. Open this page in the Meta Quest Browser to play in VR.');
  }

  note(text) {
    $('vr-note').textContent = text;
  }

  voiceNote(text) {
    $('voice-note').textContent = text;
  }

  setMute(label) {
    $('mute').textContent = label ?? 'Mute a player';
    $('mute').disabled = !label;
  }

  setStatus(network) {
    $('status').dataset.state = network.status;
    $('status').lastElementChild.textContent = statusText(network);
  }

  setMode(mode) {
    $('stop').hidden = mode === 'free';
  }

  /** @param playing desktop play has the mouse */
  show(visible, playing) {
    $('menu').hidden = !visible;
    $('crosshair').hidden = $('hint').hidden = !playing;
  }
}
