// The arena: a round floor with ten boxes to start in, and stands around it for those who are out. It hangs far above
// the forest, so all maps share one collision world.
export const ARENA_Y = 48; // floor level
export const ARENA = { radius: 40, stand: 8, glass: 16, outer: 52 }; // stand and glass: heights of the first row, and of the pane in front of it
export const START = { boxes: 10, ring: 33, half: 1.7, deep: 1.6, height: 2.5, wall: 0.25, door: 0.75, lintel: 1.95, table: 0.4 };
export const PILLARS = Array.from({ length: 8 }, (_, i) => ((i + 0.5) * Math.PI) / 4).map((a) => ({ x: Math.cos(a) * 14, z: Math.sin(a) * 14, angle: a }));

/** Box `i`: its middle, and the heading of its door, which faces the middle of the arena. */
export function boxAt(i) {
  const a = (i / START.boxes) * Math.PI * 2;
  return { x: Math.cos(a) * START.ring, z: Math.sin(a) * START.ring, yaw: Math.atan2(Math.cos(a), Math.sin(a)) };
}
/** A place in a box: across, and toward its back wall. */
export function inBox(i, across, back) {
  const { x, z, yaw } = boxAt(i), s = Math.sin(yaw), c = Math.cos(yaw);
  return { x: x + across * c + back * s, z: z - across * s + back * c, yaw };
}

export const boxSpawn = (i) => ({ ...inBox(i, 0, -0.3), y: ARENA_Y, radius: 0.15 });
export function standSpawn(i) {
  const a = ((i % START.boxes) + 0.5) * ((Math.PI * 2) / START.boxes);
  return { x: Math.cos(a) * 41.4, z: Math.sin(a) * 41.4, y: ARENA_Y + ARENA.stand, yaw: Math.atan2(Math.cos(a), Math.sin(a)), radius: 0.5 };
}

const SLOTS = [-1.05, -0.35, 0.35, 1.05]; // along the table; the last one is for a fire sword that was won
/** Where a weapon that was dealt to a box waits: upright on the table, its flat side to the door. */
export function dealtAt([, box, slot]) {
  const { x, z, yaw } = inBox(box, SLOTS[slot], 1.25);
  return { x, y: ARENA_Y + START.table + 0.34, z, angle: Math.atan2(-Math.cos(yaw), -Math.sin(yaw)) };
}
/** Band-aids lie at the feet of the pillars. */
export const aidAt = (i) => ({ x: PILLARS[i].x * 0.9, y: ARENA_Y + 0.02, z: PILLARS[i].z * 0.9, flat: true, angle: -PILLARS[i].angle });
