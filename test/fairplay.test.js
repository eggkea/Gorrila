import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as path } from 'node:path';
import WebSocket from 'ws';
import { Vector3 } from 'three';
import { Hit } from '../client/src/game/Collision.js';
import { PlayerBody } from '../client/src/game/Physics.js';
import { groundHeight } from '../client/src/game/World.js';
import { Bans, addressOf } from '../server/bans.js';
import { createGameServer } from '../server/index.js';
import { KICK_AT, Referee } from '../server/referee.js';
import { Rooms } from '../server/rooms.js';
import { MONSTERS } from '../shared/modes.js';
import { POSE_BYTES, writePose } from '../shared/protocol.js';
import { PART, weaponIndex } from '../shared/weapons.js';
import { Sim } from './helpers.js';

const referee = new Referee();
const Q = { x: 0, y: 0, z: 0, w: 1 }, CODE = 'TESTCODE7';
const bytes = (head, hands = [{ ...head, x: head.x - 0.3 }, { ...head, x: head.x + 0.3 }]) => {
  const b = Buffer.alloc(POSE_BYTES);
  writePose(new DataView(b.buffer, b.byteOffset, b.length), 0, { flags: 0, parts: [head, ...hands].map((p) => ({ p, q: Q })) });
  return b;
};
const at = (x, y, z) => ({ x, y: groundHeight(x, z) + y, z });

function pair() {
  const rooms = new Rooms(referee), { room, player: a } = rooms.join('FAIR', { readyState: 0 }, { name: 'A' });
  return { room, a, b: room.add({ readyState: 0 }, { name: 'B' }) };
}
/** Send positions every 50 ms from `t`. */
const walk = (p, t, positions) => positions.map((head, i) => p.acceptPose(bytes(head), t + i * 50, referee));

test('honest play raises no suspicion: flailing, climbing and falling all over the map', (t) => {
  const places = [[0, 9], [-20.75, 22.5], [24, -10], [12, 9], [-14, -8], [2, 22]];
  for (const [n, [x, z, scale]] of [...places, [0, 9, 2.1], [12, 9, 2.1], [-14, -8, 2.1]].entries()) {
    const { a } = pair(), start = new Vector3(x, groundHeight(x, z) - 0.4, z);
    let frame = 0, sent = 0;
    const sim = new Sim(referee.world, start, (t) => {
      const s = t + n * 13;
      const sized = ([x, y, z]) => [x * (scale ?? 1), 1.6 + (y - 1.6) * (scale ?? 1), z * (scale ?? 1)];
      return {
        head: [0, 1.6, 0],
        left: sized([-0.25 + 0.6 * Math.sin(s * 8.3), 1.25 + 0.6 * Math.sin(s * 10.1), 0.7 * Math.sin(s * 7.1)]),
        right: sized([0.25 + 0.6 * Math.sin(s * 7.7), 1.25 + 0.6 * Math.sin(s * 11.9 + 1), 0.7 * Math.sin(s * 9.3 + 2)]),
      };
    });
    if (scale) {
      // A monster: the same body, bigger and stronger.
      sim.loco.scale = sim.body.scale = a.place.scale = scale;
      sim.loco.push = 1.5;
      sim.loco.rig.y += 1.2;
      sim.track();
      sim.loco.reset();
    }
    let worst = 0;
    sim.run(12, ({ loco }) => {
      if (frame++ % 4) return; // 18 poses a second out of 72 steps
      const time = 1000 + (frame / 72) * 1000, late = Math.floor(time / 900) % 4 === 3 ? Math.ceil(time / 900) * 900 : time; // now and then the network holds everything up
      if (Math.hypot(loco.head.x, loco.head.z) > 46) return;
      assert.ok(a.acceptPose(bytes(loco.head, loco.hands.map((h) => h.position)), late, referee), `${a.offence} near ${x},${z}`);
      sent++;
      worst = Math.max(worst, a.suspicion);
    });
    assert.ok(sent > 100 && worst < 3, `suspicion ${worst.toFixed(1)} (${a.offence}, ${a.offences} times) near ${x},${z}, size ${scale ?? 1}, ${sent} poses`);
    t.diagnostic(`near ${x},${z}, size ${scale ?? 1}: ${worst.toFixed(1)} ${a.offence}`);
  }
});

test('a boss walks on its tentacles, over steps and slopes, and may', () => {
  const { walks, tall, scale } = MONSTERS.boss, world = referee.world, dt = 1 / 72;
  for (const [n, [x, z, dx, dz]] of [[0, 16.5, 0, 1], [1, 16.5, 1, 0.3], [0, 14, -0.7, 0.7], [-12, 4, 1, 0]].entries()) {
    const body = new PlayerBody(world), head = new Vector3(x, groundHeight(x, z) + 2, z), start = head.clone(), { a } = pair();
    a.place.scale = body.scale = scale;
    body.walk = { way: new Vector3(dx, 0, dz).setLength(walks), tall, jump: false };
    body.reset(head);
    for (let i = 0; i < 72 * 4; i++) {
      body.walk.jump = i % 150 === 149;
      head.add(body.step(dt, head, 0));
      if (i % 4 === 0 && Math.hypot(head.x, head.z) < 45) a.acceptPose(bytes(head.clone()), 1000 + i * dt * 1000, referee);
    }
    assert.ok(head.distanceTo(start) > 3, `walk ${n} got nowhere: ${head.distanceTo(start)}`);
    assert.equal(a.offences, 0, `walk ${n}: ${a.offence}`);
    body.walk.way.set(0, 0, 0);
    body.walk.jump = false;
    for (let i = 0; i < 72 * 3; i++) head.add(body.step(dt, head, 0));
    const hit = new Hit();
    assert.ok(world.sphereCast(head, 0, new Vector3(0, -1, 0), 5, hit) && Math.abs(hit.distance - tall) < 0.1, `walk ${n} stands ${hit.distance} high`);
  }
});

test('grenades land where the map stops them', () => {
  const from = [10, groundHeight(10, 20) + 1, 20], [x, y, z] = referee.lands(from, [0, 3, 6], 5);
  assert.ok(z > 22 && Math.abs(x - 10) < 0.5 && Math.abs(y - groundHeight(x, z)) < 0.4, `${[x, y, z]}`);
  assert.ok(referee.lands(from, [0, 3, 6], 0.2)[1] > from[1], 'or still in the air');
});

test('walls stop cheaters, floating and rushing get noticed', () => {
  const { a } = pair();
  // Straight through the stump's back wall.
  assert.deepEqual(walk(a, 1000, [at(0, 1.6, -1.5), at(0, 1.6, -2), at(0, 1.6, -3.4), at(0, 1.6, -4)]), [true, true, false, false]);
  assert.deepEqual([a.offences, a.offence], [1, 'went through a wall'], 'poses already on their way are not counted again');
  assert.deepEqual([a.lastHead.z, walk(a, 1300, [at(0.2, 1, 0.4)])[0]], [-2, true], 'back at the start it goes on');

  const hover = pair().a;
  walk(hover, 1000, Array(100).fill(at(8, 9, 2)));
  assert.equal(hover.offence, 'floats in the air');
  assert.ok(hover.suspicion > KICK_AT, `only ${hover.suspicion}`);

  const falling = pair().a, y = groundHeight(8, 2) + 14;
  walk(falling, 1000, Array.from({ length: 28 }, (_, i) => ({ x: 8, y: y - 6 * (i * 0.05) ** 2, z: 2 })));
  assert.equal(falling.offences, 0);

  const rush = pair().a;
  walk(rush, 1000, Array.from({ length: 60 }, (_, i) => at(-15 + ((i * 1.2) % 30), 20, 2 + i * 0.01)));
  assert.match(rush.offence, /fast|floats|jumps/);
});

test('shots need an aim, a gun at hand and a free line', () => {
  const { room, a, b } = pair(), ak = weaponIndex('AK47');
  let now = performance.now() + 10_000;
  const stand = (p, head) => {
    p.lastHead = null;
    assert.ok(p.acceptPose(bytes(head), now, referee));
  };
  const shoot = (from, to, d) => {
    now += 300;
    const way = d ?? new Vector3().subVectors(to, from).normalize().toArray(), before = b.body.hp;
    room.combat.handle(a, { t: 'fire', w: ak, o: [from.x, from.y, from.z], d: way }, now);
    room.combat.handle(a, { t: 'hit', w: ak, to: b.id, part: PART.torso, at: [0, 0.1, 0], d: way }, now);
    return b.body.hp < before;
  };
  room.combat.give(a, ak, 1, [0, 0, 0, 1]);
  const here = at(6, 1, 2);
  stand(a, here);
  stand(b, at(6, 1, 5));
  assert.ok(shoot(here, b.lastHead), 'a clean shot');
  assert.ok(!shoot(here, null, [0, 0, -1]), 'backward');
  assert.equal(a.offence, 'hits without aiming');
  assert.ok(!shoot(at(6, 1, 12), b.lastHead), 'from behind the victim');
  assert.equal(a.offence, 'shoots from somewhere else');
  // Across the stump.
  const west = at(-5, 1, -1), east = at(5, 1, -1);
  stand(a, west);
  b.trail.length = 0;
  stand(b, east);
  assert.ok(!shoot(west, east) && a.offence === 'hits through a wall');
});

class Client {
  messages = [];
  constructor(port, join) {
    this.ws = new WebSocket(`ws://localhost:${port}/ws`);
    this.closed = once(this.ws, 'close').then(([code]) => code);
    this.ws.on('open', () => this.say({ t: 'join', ...join }));
    this.ws.on('message', (d, binary) => binary || this.messages.push(JSON.parse(d)));
  }
  say(message) {
    this.ws.send(JSON.stringify(message));
  }
  async until(t, match = () => true) {
    for (let i = 0; i < 300; i++) {
      const found = this.messages.findIndex((m) => m.t === t && match(m));
      if (found >= 0) return this.messages.splice(0, found + 1).at(-1);
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`no ${t} message`);
  }
}
const KEYS = ['a', 'b', 'c'].map((c) => c.repeat(20));

async function serve(t, options) {
  const { http, close } = createGameServer({ adminCode: '', bansFile: null, ...options });
  http.listen(0);
  await once(http, 'listening');
  t.after(close);
  return http.address().port;
}

test('the code opens the list, bans isolate, unbanning lets back in, nobody else can', async (t) => {
  const dir = mkdtempSync(path(tmpdir(), 'bans-')), bansFile = path(dir, 'bans.json');
  t.after(() => rmSync(dir, { recursive: true }));
  const port = await serve(t, { adminCode: CODE, bansFile });
  const boss = new Client(port, { room: 'HOME', name: 'Boss', key: KEYS[0] }), rude = { room: 'HOME', name: 'Rude', key: KEYS[1] };
  await boss.until('welcome');
  const bad = new Client(port, rude);
  await bad.until('welcome');

  // Without the code nothing works, and a wrong one looks like any other room.
  bad.say({ t: 'act', id: 'ban 1' });
  bad.say({ t: 'go', room: 'other-1' });
  assert.deepEqual(await bad.until('go'), { t: 'go', room: 'OTHER1' });
  assert.ok(!bad.messages.some((m) => m.t === 'panel'));

  boss.say({ t: 'go', room: CODE.toLowerCase() });
  const { rows, open } = await boss.until('panel');
  assert.ok(open && !boss.messages.some((m) => m.t === 'go'));
  assert.deepEqual(rows.map((r) => [r.text, r.act]), [['Boss', undefined], ['Rude', 'Ban']]);
  boss.say({ t: 'act', id: 'ban 1' });
  boss.say({ t: 'act', id: rows[1].id });
  assert.equal(await bad.closed, 4005);
  assert.equal(JSON.stringify(boss.messages).includes(CODE), false);
  assert.ok(existsSync(bansFile) && JSON.parse(readFileSync(bansFile)).length === 1);

  const back = new Client(port, rude), welcome = await back.until('welcome');
  assert.deepEqual([welcome.room, welcome.players], ['BANNED', []]);
  back.say({ t: 'go', room: 'HOME' });
  assert.match((await back.until('say')).text, /banned/i);
  back.say({ t: 'go', room: CODE });
  assert.match((await back.until('say')).text, /banned/i);
  const other = new Client(port, { room: 'BANNED', name: 'Cy', key: KEYS[2] });
  assert.deepEqual((await other.until('welcome')).players, [], 'no code leads there');

  const listed = await boss.until('panel', (m) => m.rows.some((r) => r.act === 'Unban'));
  assert.ok(!JSON.stringify(listed).includes(KEYS[1]), 'keys and addresses stay on the server');
  boss.say({ t: 'act', id: listed.rows.find((r) => r.act === 'Unban').id });
  assert.equal(await back.closed, 4005);
  const free = new Client(port, rude);
  assert.equal((await free.until('welcome')).room, 'HOME');
  boss.say({ t: 'act', id: 'close' });

  // The powers, and calling the panel from anywhere: for whoever typed the code, also after changing rooms.
  free.say({ t: 'panel' });
  free.say({ t: 'act', id: 'fly' });
  boss.messages.length = 0;
  boss.say({ t: 'panel' });
  const { tools } = await boss.until('panel', (m) => m.open);
  assert.deepEqual(tools.map((b) => b.id), ['killall', 'fly', 'god', 'might', 'disarm', 'stop']);
  boss.say({ t: 'act', id: 'constructor' });
  boss.say({ t: 'act', id: 'fly' });
  assert.deepEqual(await boss.until('powers'), { t: 'powers', fly: true, god: false, might: false });
  assert.ok((await boss.until('panel', (m) => m.tools[1].on)).tools[1].on);
  assert.ok(!free.messages.some((m) => m.t === 'panel' || m.t === 'powers'), 'nobody else gets an answer');
  boss.ws.close();
  await boss.closed;
  const again = new Client(port, { room: 'ELSEWHERE', name: 'Boss', key: KEYS[0] });
  await again.until('welcome');
  again.say({ t: 'panel' });
  assert.equal((await again.until('panel')).tools[1].on, false, 'powers end with the visit');

  // The code is not a room: joining it leads to the public one.
  const link = new Client(port, { room: CODE, name: 'Di', key: 'd'.repeat(20) });
  assert.deepEqual(await link.until('go'), { t: 'go', room: 'PUBLIC' });
  for (let i = 0; i < 40; i++) other.say({ t: 'go', room: `GUESS${i}` });
  assert.match((await other.until('say')).text, /wait/i, 'guessing is slow');
});

test('without a code set, it is a room like any other', async (t) => {
  const port = await serve(t, {}), a = new Client(port, { room: 'X', name: 'A' });
  await a.until('welcome');
  a.say({ t: 'go', room: CODE });
  assert.equal((await a.until('go')).room, CODE);
  a.say({ t: 'go', room: '' });
  assert.equal((await a.until('go')).room, 'PUBLIC');
});

test('cheaters are removed for a while', async (t) => {
  const port = await serve(t, {}), a = new Client(port, { room: 'X', name: 'A', key: KEYS[0] });
  await a.until('welcome');
  const send = setInterval(() => a.ws.readyState === 1 && a.ws.send(bytes(at(8, 9, 2))), 50);
  t.after(() => clearInterval(send));
  assert.equal(await a.closed, 4003);
  assert.equal(await new Client(port, { room: 'X', name: 'A', key: KEYS[1] }).closed, 4003);
});

test('bans know people by browser or address, and survive a damaged file', (t) => {
  const bans = new Bans();
  bans.add({ name: 'A', key: KEYS[0], ip: '1.2.3.4' });
  bans.add({ name: 'B', key: null, ip: null });
  assert.ok(bans.find({ key: KEYS[0], ip: '9.9.9.9' }) && bans.find({ key: null, ip: '1.2.3.4' }));
  assert.equal(bans.find({ key: null, ip: '' }), null);
  const req = (remoteAddress, headers = {}) => ({ headers, socket: { remoteAddress } });
  assert.equal(addressOf(req('::ffff:1.2.3.4', { 'cf-connecting-ip': '6.6.6.6' })), '1.2.3.4', 'a forged header means nothing');
  assert.equal(addressOf(req('2001:db8:1:2:aaaa::1')), '2001:db8:1:2');
  const dir = mkdtempSync(path(tmpdir(), 'bans-')), file = path(dir, 'bans.json');
  t.after(() => rmSync(dir, { recursive: true }));
  writeFileSync(file, '[{"id":');
  t.mock.method(console, 'error', () => {});
  new Bans(file).add({ name: 'C', key: KEYS[2], ip: null });
  assert.equal(readFileSync(file, 'utf8'), '[{"id":', 'left for a person to repair');
});
