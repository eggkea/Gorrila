import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import WebSocket from 'ws';
import { createGameServer } from '../server/index.js';
import { validPose } from '../server/players.js';
import { POSE_BYTES, SPAWN, cleanName, cleanRoom, readPose, writePose } from '../shared/protocol.js';

const Q = { x: 0, y: 0, z: 0, w: 1 };
const poseAt = (x, y, z, reach = 0.5) => ({ flags: 1, parts: [{ p: { x, y, z }, q: Q }, { p: { x: x - reach, y, z }, q: Q }, { p: { x: x + reach, y, z }, q: Q }] });
const bytes = (pose) => {
  const b = Buffer.alloc(POSE_BYTES);
  writePose(new DataView(b.buffer, b.byteOffset, b.length), 0, pose);
  return b;
};

test('poses survive the wire format', () => {
  const out = poseAt(0, 0, 0);
  out.parts.forEach((p) => (p.p = {}, p.q = {}));
  const b = bytes({ flags: 3, parts: [{ p: { x: -44.321, y: 12.5, z: 3 }, q: { x: 0.5, y: -0.5, z: 0.5, w: -0.5 } }, ...poseAt(1, 2, 3).parts.slice(1)] });
  readPose(new DataView(b.buffer, b.byteOffset, b.length), 0, out);
  assert.equal(out.flags, 3);
  assert.ok(Math.abs(out.parts[0].p.x + 44.321) < 0.002 && Math.abs(out.parts[0].q.y + 0.5) < 1e-3);
});

test('impossible poses are rejected', () => {
  const last = { x: 20, y: 2, z: 0 };
  assert.ok(validPose(poseAt(20.4, 2, 0), last, 0.05));
  assert.ok(!validPose(poseAt(-20, 2, 0), last, 0.05), 'teleport');
  assert.ok(validPose(poseAt(SPAWN.x, 1, SPAWN.z), last, 0.05), 'respawn is allowed');
  assert.ok(!validPose(poseAt(20, 2, 0, 3), last, 0.05), 'long arms');
  assert.ok(!validPose(poseAt(60, 2, 0), { x: 59.9, y: 2, z: 0 }, 0.05), 'out of bounds');
  assert.ok(validPose(poseAt(20, 2, 0), null, 0), 'reconnect in place');
});

test('names and rooms are sanitized', () => {
  assert.equal(cleanName('  <b>Ko\u0000ko</b>  the   great ape '), 'bKokob the great');
  assert.equal(cleanName('<>'), 'Gorilla');
  assert.equal(cleanRoom('my room-1!'), 'MYROOM1');
  assert.equal(cleanRoom(undefined), 'PUBLIC');
});

class Client {
  messages = [];
  constructor(port, join) {
    this.ws = new WebSocket(`ws://localhost:${port}/ws`);
    this.ws.on('open', () => this.ws.send(JSON.stringify({ t: 'join', ...join })));
    this.ws.on('message', (d, binary) => this.messages.push(binary ? { t: 'snapshot', data: d } : JSON.parse(d)));
  }
  async until(t, match = () => true) {
    for (let i = 0; i < 200; i++) {
      const m = this.messages.find((m) => m.t === t && match(m));
      if (m) return m;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`no ${t} message`);
  }
}

test('players see each other join, move, change profile and leave', async (t) => {
  const { http, close } = createGameServer({ root: process.cwd() });
  http.listen(0);
  await once(http, 'listening');
  const { port } = http.address();
  t.after(close);

  const a = new Client(port, { room: 'test', name: 'Ada', color: 0x112233 });
  await a.until('welcome');
  const b = new Client(port, { room: 'TEST', name: 'Bo', color: -5 });
  const welcome = await b.until('welcome');
  assert.deepEqual(welcome.players, [{ id: 0, name: 'Ada', color: 0x112233 }]);
  assert.equal((await a.until('join')).player.name, 'Bo');
  const other = new Client(port, { room: 'OTHER', name: 'Cy' });
  await other.until('welcome');

  b.ws.send(bytes(poseAt(SPAWN.x, 1, SPAWN.z)));
  const { data } = await a.until('snapshot');
  assert.equal(data.readUInt8(4), 1);
  assert.equal(data.readUInt8(5), 1, "carries B's id");

  b.ws.send(bytes(poseAt(30, 1, 30)));
  await b.until('respawn');
  b.ws.send('{not json');
  b.ws.send(JSON.stringify({ t: 'profile', name: 'Bobo', color: 0xff0000 }));
  assert.equal((await a.until('profile')).player.name, 'Bobo');
  b.ws.terminate();
  assert.equal((await a.until('leave')).id, 1);
  assert.ok(!other.messages.some((m) => m.t !== 'welcome'), 'rooms are isolated');

  const base = `http://localhost:${port}`;
  assert.equal((await (await fetch(`${base}/health`)).json()).players, 2);
  assert.equal((await fetch(`${base}/package.json`)).status, 200);
  assert.equal((await fetch(`${base}/..%2f..%2fsecret`)).status, 404);
});

test('a full public room overflows, a full private room refuses', async () => {
  const { Rooms } = await import('../server/rooms.js');
  const rooms = new Rooms(), socket = { readyState: 0 };
  for (let i = 0; i < 10; i++) assert.equal(rooms.join('', socket, {}).room.name, 'PUBLIC');
  assert.equal(rooms.join('PUBLIC', socket, {}).room.name, 'PUBLIC2');
  for (let i = 0; i < 10; i++) rooms.join('MINE', socket, {});
  assert.equal(rooms.join('MINE', socket, {}), null);
});
