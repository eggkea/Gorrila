import { ARENA_Y } from './arena.js';
import { PRISON_Y } from './prison.js';

// Wire format and limits shared by the client and the server.
export const POSE_RATE = 20; // client -> server poses and server -> client snapshots per second
export const MAX_PLAYERS = 10;
export const POSE_BYTES = 43; // flags u8 + 3 parts * (position 3 * i16 + quaternion 4 * i16)
export const SNAPSHOT_HEADER = 5; // server time u32 + count u8
export const SNAPSHOT_ENTRY = 2 + POSE_BYTES; // id u8 + pose age in ms u8 + pose
export const VOICE = 255; // first byte of a voice message, whose rest is one piece of Opus; no pose or snapshot has it there
export const MAX_VOICE = 500; // bytes
export const VOICE_RANGE = 25; // meters
const POSITION_SCALE = 500; // 2 mm steps, +-65 m
const ROTATION_SCALE = 32767;

export const SPAWN = { x: 0, z: 0.4, radius: 1.2 }; // inside the stump
export const BOUNDS = { forest: { radius: 47, minY: -7, maxY: 45 }, prison: { radius: 47, minY: PRISON_Y - 4, maxY: PRISON_Y + 32 }, arena: { radius: 53, minY: ARENA_Y - 2, maxY: ARENA_Y + 17 } };
export const inBounds = (zone, x, y, z, slack = 0) => Math.hypot(x, z) <= BOUNDS[zone].radius + slack && y >= BOUNDS[zone].minY - slack && y <= BOUNDS[zone].maxY;

export const COLORS = [0xff5a3c, 0xffa62b, 0xffe14d, 0x6fdc5b, 0x2ec4b6, 0x3fa7ff, 0x7a6bff, 0xff6fb5, 0xf2f2f2, 0x6b4a34];

// Two skins that are chosen like a color: a polished and a see-through capuchin.
export const GOLDEN = 0x1000000, CRYSTAL = 0x1000001, SKINS = [GOLDEN, CRYSTAL];
export const plainColor = (c) => ({ [GOLDEN]: 0xffb52e, [CRYSTAL]: 0x8fd8ff })[c] ?? c;

/** pose: { flags, parts: [head, left, right] }, each part { p: {x,y,z}, q: {x,y,z,w} } */
export function writePose(view, at, pose) {
  view.setUint8(at++, pose.flags);
  for (const { p, q } of pose.parts) {
    for (const v of [p.x, p.y, p.z]) at = i16(view, at, v * POSITION_SCALE);
    for (const v of [q.x, q.y, q.z, q.w]) at = i16(view, at, v * ROTATION_SCALE);
  }
}

function i16(view, at, v) {
  view.setInt16(at, Math.max(-32768, Math.min(32767, Math.round(v))), true);
  return at + 2;
}

export function readPose(view, at, pose) {
  pose.flags = view.getUint8(at++);
  for (const { p, q } of pose.parts) {
    p.x = view.getInt16(at, true) / POSITION_SCALE;
    p.y = view.getInt16(at + 2, true) / POSITION_SCALE;
    p.z = view.getInt16(at + 4, true) / POSITION_SCALE;
    q.x = view.getInt16(at + 6, true) / ROTATION_SCALE;
    q.y = view.getInt16(at + 8, true) / ROTATION_SCALE;
    q.z = view.getInt16(at + 10, true) / ROTATION_SCALE;
    q.w = view.getInt16(at + 12, true) / ROTATION_SCALE;
    at += 14;
  }
  return pose;
}

export const cleanName = (s) =>
  String(s ?? '').replace(/[^\p{L}\p{N} _.!-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 16).trim() || 'Gorilla';

export const cleanRoom = (s) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10) || 'PUBLIC';

export const ACCESSORIES = ['glasses', 'tophat', 'crown', 'halo', 'helmet', 'headphones', 'mustache']; // a player wears a set of them, one bit each
export const CROWN = 4; // the one that has to be won
export const HATS = 2 | CROWN | 8 | 16; // only one of these fits on a head
export const cleanWear = (n) => (Number.isInteger(n) ? n & (2 ** ACCESSORIES.length - 1) : 0);

export const cleanColor = (c) => (SKINS.includes(c) || (Number.isInteger(c) && c >= 0 && c <= 0xffffff) ? c : COLORS[0]);

/** Which body a player has. */
export const bodyOf = ({ kind, color }) => kind ?? { [GOLDEN]: 'golden', [CRYSTAL]: 'glass' }[color] ?? 'gorilla';
