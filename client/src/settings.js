import { COLORS, cleanColor, cleanName, cleanRoom } from '../../shared/protocol.js';

const KEY = 'gorilla-vr';
const FIRST = ['Swift', 'Mossy', 'Jolly', 'Sleepy', 'Brave', 'Dizzy', 'Mango', 'Turbo'];
const SECOND = ['Ape', 'Kong', 'Vine', 'Branch', 'Banana', 'Knuckle', 'Leaper', 'Coconut'];
const pick = (list) => list[Math.floor(Math.random() * list.length)];

export const randomName = () => `${pick(FIRST)} ${pick(SECOND)}`;

let saved = {};
try {
  saved = JSON.parse(localStorage.getItem(KEY)) ?? {};
} catch {
  // private mode or damaged data: use defaults
}

const TURNS = ['snap', 'smooth', 'off'];
const values = {
  name: cleanName(saved.name ?? randomName()),
  color: cleanColor(saved.color ?? pick(COLORS)),
  room: cleanRoom(new URLSearchParams(location.search).get('room') ?? saved.room),
  turn: TURNS.includes(saved.turn) ? saved.turn : 'snap',
  volume: saved.volume >= 0 && saved.volume <= 1 ? saved.volume : 0.7,
  haptics: saved.haptics !== false,
};
const listeners = new Set();

export const settings = {
  get: () => values,
  set(changes) {
    Object.assign(values, changes);
    try {
      localStorage.setItem(KEY, JSON.stringify(values));
    } catch {
      // not persisted, still applies to this visit
    }
    for (const fn of listeners) fn(values, changes);
  },
  onChange: (fn) => listeners.add(fn),
  cycleTurn: () => settings.set({ turn: TURNS[(TURNS.indexOf(values.turn) + 1) % TURNS.length] }),
};
