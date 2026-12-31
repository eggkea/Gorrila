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
  assert.deepEqual(welcome.players, [{ id: 0, name: 'Ada', color: 0x112233, kills: 0, cuts: [0, 0], dead: false }]);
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

test('weapons, damage, dismemberment, death and respawn are decided by the server', async () => {
  const { Rooms } = await import('../server/rooms.js');
  const { HOMES, PART, WEAPONS } = await import('../shared/weapons.js');
  const { room, player: a } = new Rooms().join('FIGHT', { readyState: 0 }, { name: 'A' });
  const b = room.add({ readyState: 0 }, { name: 'B' });
  const log = [];
  room.broadcast = (m) => log.push(m);
  const { combat } = room, last = (t) => log.findLast((m) => m.t === t);
  let now = performance.now() + 4000; // past spawn protection
  const stand = (p, x, y, z) => p.acceptPose(bytes(poseAt(x, y, z, 0.1)), now);
  const ak = 0, katana = WEAPONS.findIndex((w) => w.mesh === 'Katana_01'), d = [1, 0, 0];

  stand(a, 0, 1, 0);
  combat.handle(a, { t: 'grab', w: ak, hand: 0, aim: [0, 0, 0, 1] }, now);
  assert.equal(last('grab'), undefined, 'out of reach');
  a.lastHead = null;
  stand(a, HOMES[ak].x, 0.7, HOMES[ak].z);
  stand(b, HOMES[ak].x + 3, 0.7, HOMES[ak].z);
  combat.handle(a, { t: 'grab', w: ak, hand: 0, aim: [0, 0, 0, 1] }, now);
  assert.equal(last('grab').id, a.id);
  combat.handle(b, { t: 'grab', w: ak, hand: 0, aim: [0, 0, 0, 1] }, now);
  assert.equal(combat.weapons[ak].holder, a.id, 'no stealing out of a hand');

  const shoot = (part, at) => {
    now += 200;
    combat.handle(a, { t: 'fire', w: ak, o: [0, 1, 0], d }, now);
    combat.handle(a, { t: 'hit', w: ak, to: b.id, part, at, d }, now);
  };
  combat.handle(a, { t: 'hit', w: ak, to: b.id, part: PART.torso, at: [0, 0, 0], d }, now);
  assert.equal(b.body.hp, 100, 'a hit needs a shot');
  combat.handle(a, { t: 'hit', w: katana, to: b.id, part: PART.torso, at: [0, 0, 0], d }, now);
  assert.equal(b.body.hp, 100, 'and the weapon in hand');
  shoot(PART.armL, [-0.3, 0.2, 0]);
  combat.handle(a, { t: 'hit', w: ak, to: b.id, part: PART.torso, at: [0, 0, 0], d }, now);
  assert.equal(b.body.hp, 100 - 27 * 0.7, 'one bullet, one hit');
  shoot(PART.armL, [-0.3, 0.2, 0]);
  shoot(PART.armL, [-0.3, 0.2, 0]);
  assert.deepEqual(last('hit').cut, { part: PART.armL, at: 0.3 });
  shoot(PART.armL, [-0.5, 0.2, 0]);
  assert.equal(Math.round(b.body.hp), 43, 'a missing hand cannot be hit');
  shoot(PART.head, [0, 0.4, 0]);
  assert.equal(last('hit').cut.part, PART.head);
  assert.deepEqual([last('die').id, last('die').by, a.kills], [b.id, a.id, 1]);
  shoot(PART.torso, [0, 0, 0]);
  assert.equal(log.filter((m) => m.t === 'die').length, 1, 'no killing the dead');

  now += 5100;
  combat.tick(now);
  assert.equal(last('spawn').id, b.id);
  assert.deepEqual([b.body.hp, b.body.cuts], [100, [0, 0]]);
  stand(b, HOMES[ak].x + 3, 0.7, HOMES[ak].z);
  shoot(PART.torso, [0, 0, 0]);
  assert.equal(b.body.hp, 100, 'spawn protection');

  combat.handle(a, { t: 'drop', w: ak, from: [HOMES[ak].x, 0.7, HOMES[ak].z], v: [0, 0, 0], p: [HOMES[ak].x, 0.1, HOMES[ak].z], yaw: 0 }, now);
  assert.equal(combat.state[0].rest.p[1], 0.1);
  combat.tick(now + 26000);
  assert.equal(combat.state.length, 0, 'forgotten weapons go home');
  // Hostile input: words that happen to exist on arrays and objects must not count as body parts or weapons.
  combat.handle(a, { t: 'grab', w: ak, hand: 0, aim: [9, 9, 9, 9] }, now);
  assert.equal(combat.weapons[ak].holder, -1);
  combat.handle(a, { t: 'grab', w: ak, hand: 0, aim: [0, 0, 0, 1] }, now);
  for (const part of ['length', 'constructor', '0', 9, -1, null]) {
    now += 4000;
    combat.handle(a, { t: 'fire', w: ak, o: [0, 1, 0], d }, now);
    combat.handle(a, { t: 'hit', w: ak, to: b.id, part, at: [0, 0, 0], d }, now);
    assert.equal(b.body.hp, 100, String(part));
  }
  combat.handle(a, { t: 'fire', w: 'x', o: null }, now);
  combat.handle(a, { t: 'hit', w: ak, to: b.id, part: 'constructor', at: [NaN, 0, 0], d }, now);
});
