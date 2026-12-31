// Weapon stats and combat rules shared by the client (feel) and the server (truth).
// `mesh` is the object name in client/src/assets/weapons.glb. Damage is per bullet, pellet or swing.
const gun = (mesh, name, kind, damage, interval, spread = 0.01, pellets = 1) => ({ mesh, name, kind, damage, interval, spread, pellets, range: 120 });
const melee = (mesh, name, damage, interval, blunt = false) => ({ mesh, name, kind: 'melee', damage, interval, blunt, pellets: 1, range: 2.6 });

export const WEAPONS = [
  gun('AK47', 'AK-47', 'auto', 27, 105, 0.018),
  gun('AN94', 'AN-94', 'auto', 25, 95, 0.015),
  gun('AWP', 'AWP', 'semi', 115, 1300, 0.001),
  gun('DesertEagle', 'Desert Eagle', 'semi', 48, 330, 0.012),
  gun('G18', 'G18', 'auto', 15, 60, 0.03),
  gun('G36', 'G36', 'auto', 23, 85, 0.014),
  gun('GROZA', 'Groza', 'auto', 28, 90, 0.022),
  gun('KAR98K', 'Kar98k', 'semi', 90, 1000, 0.002),
  gun('M1014', 'M1014', 'semi', 13, 450, 0.05, 8),
  gun('M14', 'M14', 'semi', 42, 200, 0.006),
  gun('M1873', 'Sawed-off', 'semi', 15, 650, 0.085, 10),
  gun('M1917', 'M1917', 'semi', 40, 300, 0.012),
  gun('M24', 'M24', 'semi', 95, 1100, 0.001),
  gun('M249', 'M249', 'auto', 22, 75, 0.028),
  gun('M4A1', 'M4A1', 'auto', 23, 80, 0.013),
  gun('M82B', 'M82B', 'semi', 130, 1500, 0.002),
  gun('M9', 'M9', 'semi', 22, 150, 0.014),
  gun('MiniUzi', 'Mini Uzi', 'auto', 16, 60, 0.035),
  gun('SCARL', 'SCAR-L', 'auto', 25, 95, 0.013),
  melee('BaseballBat', 'Baseball Bat', 40, 450, true),
  melee('FireAxe', 'Fire Axe', 70, 600),
  melee('Hammer_01', 'Hammer', 45, 450, true),
  melee('Katana_01', 'Katana', 65, 400),
  melee('Knife_01', 'Combat Knife', 35, 280),
  melee('Knife_02', 'Kitchen Knife', 32, 280),
  melee('Knife_03', 'Machete', 55, 400),
  melee('Pan', 'Frying Pan', 38, 450, true),
  melee('PickAxe', 'Pickaxe', 65, 650),
  melee('PoliceBaton_02', 'Police Baton', 34, 350, true),
  melee('Shovel', 'Shovel', 45, 500, true),
];

export const PART = { head: 0, torso: 1, armL: 2, armR: 3 };
export const PART_DAMAGE = [2.4, 1, 0.7, 0.7];
export const MAX_HP = 100;
export const RESPAWN_MS = 5000;
export const SAFE_MS = 3000; // no damage right after spawning
export const SEVER_DAMAGE = 55; // damage an arm takes before it comes off
export const HEAD_SEVER_DAMAGE = 45; // a killing head hit at least this strong takes the head off
export const BLEED_PER_SECOND = 4; // per lost arm, so nobody is stuck without hands for long
export const GRAB_REACH = 0.5;
export const WEAPON_RETURN_MS = 25000;

export const STUMP = { inner: 2.7, outer: 3.35, height: 3.3, doors: [0.65, Math.PI - 0.65], doorHalf: 0.24, doorHeight: 1.75, floor: 0.08 };

/** Where every weapon waits: a ring of plinths around the stump, leaving out the doors and the great tree. */
export const HOMES = (() => {
  const gaps = [...STUMP.doors.map((a) => [a, 0.2]), [-Math.PI / 2, 0.66]];
  const free = [];
  for (let a = -Math.PI; a < Math.PI; a += 0.005) {
    if (gaps.every(([g, w]) => Math.abs(Math.atan2(Math.sin(a - g), Math.cos(a - g))) > w)) free.push(a);
  }
  return WEAPONS.map((_, i) => {
    // Step through the ring so guns and melee weapons end up mixed.
    const a = free[Math.floor((((i * 7) % WEAPONS.length) + 0.5) * (free.length / WEAPONS.length))];
    return { x: Math.cos(a) * 5.2, y: 0.7, z: Math.sin(a) * 5.2, angle: a };
  });
})();
