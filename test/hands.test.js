import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Euler, Quaternion, Vector3 } from 'three';
import { VRInput, newTracked } from '../client/src/player/VRInput.js';

const pose = (q) => ({ transform: { position: { x: 0, y: 1, z: 0 }, orientation: q } });
const deg = Math.PI / 180;

test('hands point where the controller points, palm down, however it is turned and whatever else the headset tracks', () => {
  const head = new Quaternion().setFromEuler(new Euler(-0.3, 0.8, 0, 'YXZ'));
  for (const side of [0, 1]) for (const roll of [0, 40, 90]) for (const pitch of [0, -50, 30]) for (const hand of [null, new Map()]) {
    const inward = side ? 1 : -1, ray = new Quaternion().setFromEuler(new Euler(pitch * deg, 0.8, roll * inward * deg, 'YXZ'));
    const grip = ray.clone().multiply(new Quaternion().setFromEuler(new Euler(45 * deg, -7 * inward * deg, 0)));
    const source = { handedness: side ? 'right' : 'left', gripSpace: 'grip', targetRaySpace: 'ray', profiles: ['meta-quest-touch-plus', 'generic-trigger-squeeze-thumbstick'], hand };
    const frame = { getViewerPose: () => pose(head), getPose: (space) => pose(space === 'grip' ? grip : ray), session: { inputSources: [source] } };
    const tracked = newTracked();
    new VRInput().read(frame, null, tracked);
    const { q } = tracked.hands[side], fingers = new Vector3(0, -1, 0).applyQuaternion(q), thumb = new Vector3(0, 0, -1).applyQuaternion(q);
    assert.ok(fingers.distanceTo(new Vector3(0, 0, -1).applyQuaternion(ray)) < 1e-6, `fingers, roll ${roll} pitch ${pitch}`);
    const across = new Vector3(-inward, 0, 0).applyAxisAngle(new Vector3(0, 1, 0), 0.8); // toward the other hand
    assert.ok(thumb.distanceTo(across) < 1e-6, `thumb, roll ${roll} pitch ${pitch}`);
  }
});

test('turning the palm up turns the hand over', () => {
  const ray = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), -Math.PI / 2);
  const source = { handedness: 'right', gripSpace: 'grip', targetRaySpace: 'ray', profiles: [], hand: null };
  const tracked = newTracked();
  new VRInput().read({ getViewerPose: () => null, getPose: () => pose(ray), session: { inputSources: [source] } }, null, tracked);
  assert.ok(new Vector3(0, 0, -1).applyQuaternion(tracked.hands[1].q).distanceTo(new Vector3(1, 0, 0)) < 1e-6);
});
