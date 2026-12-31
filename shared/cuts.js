import { PART } from './weapons.js';

// Cuts are planes through the resting (T-pose) body, so they mean the same on every client and on the server.
// { part, plane: [x, y, z, d], rough }: what lies beyond the plane comes off. A cut through the torso also takes the
// head and arms whose joints are beyond it.
export const TORSO_HALF = 0.14; // everything further out than this is arm
export const NECK = 0.245; // everything higher than this, between the arms, is head
const ENDS = [[0, 0.5, 0], [0, 0.26, 0], [-0.83, 0.22, 0.04], [0.83, 0.22, 0.04]]; // by PART: the end that falls off
const ROOTS = [[0, 0.262, 0], null, [-0.122, 0.218, 0], [0.122, 0.218, 0]]; // by PART: where it joins the torso

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const partAt = ([x, y]) => (Math.abs(x) > TORSO_HALF ? (x < 0 ? PART.armL : PART.armR) : y > NECK ? PART.head : PART.torso);

/** A cut across `part` through the point `at`. */
export function makeCut(part, normal, at, rough = 0) {
  const length = Math.hypot(...normal), n = normal.map((v) => v / length);
  const p = part >= PART.armL ? [Math.sign(at[0] || ENDS[part][0]) * Math.min(0.68, Math.max(0.165, Math.abs(at[0]))), at[1], at[2]] : at;
  let d = dot(n, p);
  if (dot(n, ENDS[part]) < d) [n[0], n[1], n[2], d] = [-n[0], -n[1], -n[2], -d];
  return { part, plane: [...n, d].map((v) => Math.round(v * 1e4) / 1e4 + 0), rough };
}

/** Straight across the limb, for bullets and tearing. */
export const straightCut = (part, at, rough = 1) => makeCut(part, part >= PART.armL ? [1, 0, 0] : [0, 1, 0], at, rough);

export const takes = ({ part, plane }, other) => (other === part ? true : part === PART.torso && dot(plane, ROOTS[other]) > plane[3]);

/** Is a resting-body point on the piece that this cut removes? */
export function comesOff(cut, at) {
  const own = partAt(at);
  return own === cut.part ? dot(cut.plane, at) > cut.plane[3] : takes(cut, own);
}
