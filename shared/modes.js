// Game modes: rules shared by the client (display) and the server (truth).
export const MODES = [
  { id: 'free', name: 'FREE PLAY', about: 'No rounds. Everyone against everyone.', players: 1 },
  { id: 'monster', name: 'MONSTER', about: 'One of you becomes a monster for 2 minutes.', players: 2 },
  { id: 'cops', name: 'PRISON AI', about: 'Everyone escapes from 3 computer cops.', players: 1 },
  { id: 'prison', name: 'PRISON VS', about: '2 players are cops, the rest must escape.', players: 2 },
  { id: 'arena', name: 'ARENA', about: '3 weapons each. The last one alive wins a crown.', players: 2 },
];
export const ARENA_MS = 300_000;
export const ARM_MS = 8000; // nobody can be hurt while everyone takes their weapons
export const CHEER_MS = 6000;
export const SWORD_WINS = 5; // for a fire sword, and again after dying with it
export const SWORD_CHANCE = 0.04; // that one of a box's three weapons is one
export const LOBBY_MS = 15_000;
export const CHOOSE_MS = 12_000;
export const HUNT_MS = 120_000;
export const PRISON_MS = 300_000;
export const DAY_MS = 45_000;
export const NIGHT_MS = 30_000;
export const HOLD_MS = 9000; // a caught gorilla wriggles free after this

export const ROLE_COLORS = { prisoner: 0xff6a00, escaped: 0xff6a00, cop: 0x1f55ff };

/** scale: size of the player inside it, so arms reach and run that much further. push: launch strength. */
export const MONSTERS = { // walks: moves by itself, at so many meters per second; tall: from the eyes to the ground
  crystal: { name: 'Crystal', scale: 2.1, push: 1.35, ability: 'Crystal burst', about: 'Spikes erupt around you', cooldown: 11_000, radius: 7 },
  grinner: { name: 'Grinner', scale: 2.1, push: 1.5, ability: 'Shriek', about: 'Victims drop their weapons and go half blind', cooldown: 14_000, radius: 15 },
  boss: { name: 'Boss', scale: 2.1, push: 1.4, walks: 7.5, tall: 1.72, ability: 'Tentacle pull', about: 'Walks on tentacles, drags everyone to it', cooldown: 9000, radius: 18 },
};
export const monsterHealth = (gorillas) => 1500 + 1500 * gorillas;
export const SEIZE_REACH = 0.9; // from the monster's hand to the body, for the client
export const BURST_DAMAGE = 35;
