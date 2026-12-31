// The room under the meadow: a ramp leads down into it from the clearing in front of the stump.
export const TERRAIN = { size: 100, cells: 92 };
const line = (i) => (i * TERRAIN.size) / TERRAIN.cells - TERRAIN.size / 2;

/** hole: the opening in the ground, along the grid of the terrain (half its width, where it starts and ends). */
export const WARDROBE = { hole: { x: line(48), from: line(53), to: line(60) }, floor: -5.2, ceiling: -1.9, half: 5, front: 16.6, back: 26.6 };

export const MIRROR = { z: WARDROBE.back - 0.06, y: WARDROBE.floor + 1.2, w: 2.6, h: 2 };

/** Stands beside the mirror, in the order of ACCESSORIES. */
export const STANDS = [-2.5, 2.5].map((x) => ({ x, z: 25.2, top: WARDROBE.floor + 0.5 }));

/** The block in the corner with the acid capuchin on it. */
export const FIGURE = { x: 4.15, z: 25.75, r: 0.42, top: WARDROBE.floor + 0.3 };

export const overHole = (x, z, slack = 0) => Math.abs(x) < WARDROBE.hole.x + slack && z > WARDROBE.hole.from - slack && z < WARDROBE.hole.to + slack;
