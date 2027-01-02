import { aidAt, dealtAt } from './arena.js';
import { PRISON_HOMES } from './prison.js';

// Weapon stats and combat rules shared by the client (feel) and the server (truth).
// `mesh` is the object name in client/src/assets/weapons.glb. Damage is per bullet, pellet or swing.
const gun = (mesh, name, kind, damage, interval, spread = 0.01, pellets = 1) => ({ mesh, name, kind, damage, interval, spread, pellets, range: 120 });
// scope: where the eyepiece is on the model and how much it magnifies.
const scoped = (weapon, zoom, y, z) => ({ ...weapon, scope: { zoom, y, z } });
const melee = (mesh, name, damage, interval, blunt = false) => ({ mesh, name, kind: 'melee', damage, interval, blunt, pellets: 1, range: 2.6 });
const heavy = (weapon) => ({ ...weapon, severs: true }); // takes off whatever it passes through
const bandage = { mesh: 'Bandage', name: 'Band-aid', kind: 'aid', damage: 0, interval: 0, pellets: 1, range: 2.6 };
const grenade = { mesh: 'Grenade', name: 'Grenade', kind: 'bomb', damage: 0, interval: 0, pellets: 1, range: 2.6 };
const fireSword = { ...melee('FireSword', 'Fire Sword', 1e6, 400), fire: true }; // whoever it touches goes up in flames; only in the arena

export const WEAPONS = [
  gun('AK47', 'AK-47', 'auto', 27, 105, 0.018),
  gun('AN94', 'AN-94', 'auto', 25, 95, 0.015),
  scoped(gun('AWP', 'AWP', 'semi', 115, 1300, 0.001), 7, 0.113, 0),
  gun('DesertEagle', 'Desert Eagle', 'semi', 48, 330, 0.012),
  gun('G18', 'G18', 'auto', 15, 60, 0.03),
  scoped(gun('G36', 'G36', 'auto', 23, 85, 0.014), 3, 0.2, 0.06),
  gun('GROZA', 'Groza', 'auto', 28, 90, 0.022),
  scoped(gun('KAR98K', 'Kar98k', 'semi', 90, 1000, 0.002), 5, 0.116, -0.24),
  gun('M1014', 'M1014', 'semi', 13, 450, 0.05, 8),
  gun('M14', 'M14', 'semi', 42, 200, 0.006),
  gun('M1873', 'Sawed-off', 'semi', 15, 650, 0.085, 10),
  gun('M1917', 'M1917', 'semi', 40, 300, 0.012),
  scoped(gun('M24', 'M24', 'semi', 95, 1100, 0.001), 6, 0.2, 0),
  gun('M249', 'M249', 'auto', 22, 75, 0.028),
  gun('M4A1', 'M4A1', 'auto', 23, 80, 0.013),
  scoped(gun('M82B', 'M82B', 'semi', 130, 1500, 0.002), 8, 0.2, 0.02),
  gun('M9', 'M9', 'semi', 22, 150, 0.014),
  gun('MiniUzi', 'Mini Uzi', 'auto', 16, 60, 0.035),
  gun('SCARL', 'SCAR-L', 'auto', 25, 95, 0.013),
  melee('BaseballBat', 'Baseball Bat', 40, 450, true),
  heavy(melee('FireAxe', 'Fire Axe', 70, 600)),
  melee('Hammer_01', 'Hammer', 45, 450, true),
  heavy(melee('Katana_01', 'Katana', 65, 400)),
  melee('Knife_01', 'Combat Knife', 35, 280),
  melee('Knife_02', 'Kitchen Knife', 32, 280),
  heavy(melee('Knife_03', 'Machete', 55, 400)),
  melee('Pan', 'Frying Pan', 38, 450, true),
  melee('PickAxe', 'Pickaxe', 65, 650),
  melee('PoliceBaton_02', 'Police Baton', 34, 350, true),
  melee('Shovel', 'Shovel', 45, 500, true),
  { ...melee('BoxingGlove', 'Boxing Glove', 38, 260, true), fist: true },
  { ...gun('GrenadeLauncher', 'Grenade Launcher', 'launch', 0, 1100, 0), speed: 27 }, // meters per second
  grenade,
  gun('Spawner', 'NPC Spawner', 'spawn', 0, 600, 0), // every shot is another capuchin
  // The ones above wait around the stump, the ones below lie on tables.
  ...Array(8).fill(bandage),
  ...Array(6).fill(grenade),
  ...Array(10).fill(fireSword), // everybody in the room may have won one
];

/** Capuchins within `radius` of an explosion are torn apart; further out, up to `reach`, it hurts and throws them. */
export const BLAST = { radius: 4.5, reach: 8, damage: 60, monster: 500 };
export const FUSE_MS = 2200; // from letting go of a grenade
export const PUNCH_MS = 350; // between two punches of one hand

export const PART = { head: 0, torso: 1, armL: 2, armR: 3 };
export const PART_DAMAGE = [2.4, 1, 0.7, 0.7];
export const MAX_HP = 100;
export const RESPAWN_MS = 5000;
export const SAFE_MS = 3000; // no damage right after spawning
export const SEVER_DAMAGE = 55; // damage an arm takes before it comes off
export const HEAD_SEVER_DAMAGE = 45; // a killing head hit at least this strong takes the head off
export const STUMP_BLEED = 4; // health per second from a lost arm until it is bandaged
export const WOUND_BLEED = 1.2; // and from every open wound, until it is bandaged or clots
export const CLOT_MS = 20000;

export const MAX_WOUNDS = 8;
export const AID_REACH = 0.24; // band-aid to wound
export const GRAB_REACH = 0.5;
export const WEAPON_RETURN_MS = 25000;

export const STUMP = { inner: 2.7, outer: 3.35, height: 3.3, doors: [0.65, Math.PI - 0.65], doorHalf: 0.24, doorHeight: 1.75, floor: 0.08 };

/** Concrete pads in the forest; y is the top of the pad. */
export const BASES = [{ x: -19, y: 1.35, z: -20, half: 4 }, { x: -6, y: 1.25, z: 24, half: 3.6 }, { x: -23, y: 1.85, z: 16, half: 3.8 }];

/** Where every weapon waits: a ring of plinths around the stump, leaving out the doors and the great tree. */
const HOMES = (() => {
  const gaps = [...STUMP.doors.map((a) => [a, 0.2]), [-Math.PI / 2, 0.66]];
  const free = [];
  for (let a = -Math.PI; a < Math.PI; a += 0.005) {
    if (gaps.every(([g, w]) => Math.abs(Math.atan2(Math.sin(a - g), Math.cos(a - g))) > w)) free.push(a);
  }
  const ring = WEAPONS.slice(0, WEAPONS.indexOf(bandage));
  const homes = ring.map((_, i) => {
    // Step through the ring so guns and melee weapons end up mixed.
    const a = free[Math.floor((((i * 7) % ring.length) + 0.5) * (free.length / ring.length))];
    return { x: Math.cos(a) * 5.2, y: 0.7, z: Math.sin(a) * 5.2, angle: a };
  });
  // Band-aids lie on the computer desk and in the military bases.
  const aids = [[-0.56, 0.43, -2.2], [0.56, 0.43, -2.2], ...BASES.flatMap(({ x, y, z }) => [[x - 0.35, y + 0.85, z + 0.4], [x + 0.35, y + 0.85, z + 0.4]])];
  const grenades = BASES.flatMap(({ x, y, z }) => [[x - 0.1, y + 0.86, z + 0.24], [x + 0.12, y + 0.86, z + 0.27]]);
  return [...homes, ...[...aids, ...grenades].map(([x, y, z]) => ({ x, y, z, flat: true, angle: 0 }))];
})();
const issued = {};
for (const [mesh, at] of Object.entries(PRISON_HOMES)) issued[mesh] = Array.isArray(at[0]) ? [...at] : [at];
const PRISON = WEAPONS.map(({ mesh }) => {
  const at = issued[mesh]?.shift();
  return at ? { x: at[0], y: at[1], z: at[2], flat: true, angle: 0.4 } : null;
});
/** Where weapon `index` waits on a map, or nothing if it is not in use there. `deal`: what the arena's boxes got. */
export function homeOf(zone, index, deal) {
  if (zone !== 'arena') return (zone === 'prison' ? PRISON : HOMES)[index];
  if (WEAPONS[index].kind === 'aid') return aidAt(index - WEAPONS.indexOf(bandage));
  const dealt = deal?.find(([w]) => w === index);
  return dealt && dealtAt(dealt);
}
export const PLINTHS = HOMES.filter((h) => !h.flat);
export const weaponIndex = (mesh) => WEAPONS.findIndex((w) => w.mesh === mesh);
