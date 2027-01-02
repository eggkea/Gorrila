import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Vector3 } from 'three';
import WebSocket from 'ws';
import { groundHeight } from '../client/src/game/World.js';
import { createGameServer } from '../server/index.js';
import { validPose } from '../server/players.js';
import { COLORS, CRYSTAL, GOLDEN, MAX_VOICE, POSE_BYTES, SPAWN, VOICE, VOICE_RANGE, bodyOf, cleanColor, cleanWear, cleanName, cleanRoom, readPose, writePose } from '../shared/protocol.js';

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

/** A whole server for one test: its port. Whatever is set up on this machine stays out of it. */
async function serve(t, options) {
  const { http, close } = createGameServer({ adminCode: '', bansFile: null, ...options });
  http.listen(0);
  await once(http, 'listening');
  t.after(close);
  return http.address().port;
}

class Client {
  messages = [];
  constructor(port, join) {
    this.ws = new WebSocket(`ws://localhost:${port}/ws`);
    this.ws.on('open', () => this.ws.send(JSON.stringify({ t: 'join', ...join })));
    this.ws.on('message', (d, binary) => this.messages.push(binary ? { t: 'snapshot', data: d } : JSON.parse(d)));
  }
  say(message) {
    this.ws.send(JSON.stringify(message));
  }
  /** The first message like that since the last `clear`. */
  clear() {
    this.messages = [];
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
  const port = await serve(t, { root: process.cwd() });
  const a = new Client(port, { room: 'test', name: 'Ada', color: 0x112233, wear: 129 });
  await a.until('welcome');
  const b = new Client(port, { room: 'TEST', name: 'Bo', color: -5 });
  const welcome = await b.until('welcome');
  assert.deepEqual(welcome.players, [{ id: 0, name: 'Ada', color: 0x112233, wear: 1, wins: 0, kills: 0, role: null, kind: null, cuts: [0, 0], dead: false }]);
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
  assert.ok(!other.messages.some((m) => !['welcome', 'save'].includes(m.t)), 'rooms are isolated');

  const base = `http://localhost:${port}`;
  assert.equal((await (await fetch(`${base}/health`)).json()).players, 2);
  assert.equal((await fetch(`${base}/package.json`)).status, 200);
  assert.equal((await fetch(`${base}/..%2f..%2fsecret`)).status, 404);
});

test('voices reach whoever is near and wants them', async (t) => {
  const port = await serve(t), people = [];
  // Ada talks; Bo is near, Cy is too far away, Di does not want to hear anybody and Ed is in another room.
  for (const [name, x, hear, room] of [['Ada', 0, true], ['Bo', 3, true], ['Cy', VOICE_RANGE + 3, true], ['Di', 4, false], ['Ed', 0, true, 'OTHER']]) {
    const c = new Client(port, { room: room ?? 'TALK', name, hear });
    await c.until('welcome');
    c.ws.send(bytes(poseAt(SPAWN.x + x, groundHeight(SPAWN.x + x, SPAWN.z) + 0.6, SPAWN.z)));
    people.push(c);
  }
  const [ada, , , di] = people, said = Buffer.from([VOICE, 7, 8, 9]);
  const voices = (c) => c.messages.filter((m) => m.t === 'snapshot' && m.data[4] === VOICE).map((m) => m.data);
  await new Promise((r) => setTimeout(r, 150));
  ada.ws.send(said);
  ada.ws.send(Buffer.alloc(MAX_VOICE + 1, VOICE)); // too long
  ada.ws.send(said.subarray(0, 1)); // nothing in it
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual(people.map((c) => voices(c).length), [0, 1, 0, 0, 0]);
  assert.deepEqual([...voices(people[1])[0]], [0, 0, 0, 0, ...said], 'with the id of who said it');

  di.say({ t: 'hear', on: true });
  await new Promise((r) => setTimeout(r, 1100)); // a new second for the limit
  for (let i = 0; i < 60; i++) ada.ws.send(said);
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(voices(di).length, 40, 'more than anybody can say is dropped');
  assert.ok(people.every((c) => c.ws.readyState === 1));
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
  const { homeOf, PART, WEAPONS } = await import('../shared/weapons.js');
  const HOMES = WEAPONS.map((_, i) => homeOf('forest', i));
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
  assert.deepEqual(last('hit').cut, { part: PART.armL, plane: [-1, 0, 0, 0.3], rough: 1 }, 'the hand side comes off');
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
  assert.ok(b.acceptPose(bytes(poseAt(20, 1, 0)), now) && b.lastHead === null, 'poses from before the respawn do not count');
  assert.ok(!b.acceptPose(bytes(poseAt(20, 1, 0)), now + 3000), 'and respawning somewhere else is not on');
  stand(b, SPAWN.x, 1, SPAWN.z);
  b.lastHead = null;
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

const { comesOff, makeCut, partAt } = await import('../shared/cuts.js');
const { FUSE_MS, homeOf, MAX_HP, PART, RESPAWN_MS, WEAPONS, weaponIndex } = await import('../shared/weapons.js');
const { DAY_MS, NIGHT_MS, HUNT_MS, LOBBY_MS, MONSTERS } = await import('../shared/modes.js');
const referee = new (await import('../server/referee.js')).Referee();
const { EDGES, NODES, PRISONER_SPAWNS, PRISON_Y, clear } = await import('../shared/prison.js');

/** A room without sockets whose clock the test owns. */
async function setup(names) {
  const { Rooms } = await import('../server/rooms.js');
  const rooms = new Rooms(referee), log = [], sent = [];
  const join = (name) => rooms.join('T', { readyState: 1, send: (m) => typeof m === 'string' && sent.push({ to: name, ...JSON.parse(m) }) }, { name });
  const first = join(names[0]), { room } = first, players = [first.player, ...names.slice(1).map((n) => join(n).player)];
  const broadcast = room.broadcast.bind(room);
  room.broadcast = (m, except) => (log.push(m), broadcast(m, except));
  const t = { now: performance.now() + 10_000 };
  return {
    rooms, room, players, log, sent, t, join,
    last: (type) => log.findLast((m) => m.t === type),
    run(ms, each) {
      for (let left = ms; left > 0; left -= 50) {
        t.now += 50;
        each?.();
        rooms.tick(t.now);
      }
    },
    say: (p, msg) => (room.combat.handle(p, msg, t.now), room.round.handle(p, msg, t.now)),
    stand(p, x, y, z, reach = 0.2) {
      p.lastHead = null;
      p.movedAt = 0;
      assert.ok(p.acceptPose(bytes(poseAt(x, y, z, reach)), t.now), `${p.name} cannot stand at ${x},${y},${z}`);
    },
  };
}

test('cuts take off exactly what lies beyond the blade', () => {
  assert.equal(partAt([0, 0.4, 0]), PART.head);
  const slanted = makeCut(PART.armR, [0.8, 0.6, 0], [0.4, 0.22, 0.05]);
  assert.ok(comesOff(slanted, [0.7, 0.22, 0.05]) && !comesOff(slanted, [0.3, 0.22, 0.05]));
  assert.ok(!comesOff(slanted, [0.37, 0.2, 0.05]) && comesOff(slanted, [0.37, 0.28, 0.05]), 'the plane is slanted');
  assert.ok(!comesOff(slanted, [-0.7, 0.22, 0]) && !comesOff(slanted, [0, 0.5, 0]), 'nothing else is touched');
  assert.deepEqual(makeCut(PART.armR, [-0.8, -0.6, 0], [0.4, 0.22, 0.05]), slanted, 'either side of the blade is the same cut');
  const shoulder = makeCut(PART.torso, [0.7, 0.7, 0], [0, 0.12, 0]);
  assert.ok(comesOff(shoulder, [0.6, 0.22, 0]) && comesOff(shoulder, [0, 0.45, 0]) && !comesOff(shoulder, [-0.6, 0.22, 0]), 'head and one arm go with that half');
  assert.ok(!comesOff(makeCut(PART.head, [0, 1, 0.2], [0, 0.42, 0]), [0, 0.3, 0]), 'half a head stays on');
});

test('blades cut where they pass, wounds bleed, band-aids stop it', async () => {
  const { room, players: [a, b], last, run, say, stand, sent, t } = await setup(['A', 'B']);
  const katana = weaponIndex('Katana_01'), aid = weaponIndex('Bandage'), knife = weaponIndex('Knife_01'), home = homeOf('forest', katana);
  const near = () => (stand(a, home.x, 0.7, home.z), stand(b, home.x + 1, 0.7, home.z));
  near();
  room.combat.give(a, knife, 1, [0, 0, 0, 1]);
  say(a, { t: 'grab', w: katana, hand: 0, aim: [0, 0, 0, 1] });
  say(a, { t: 'hit', w: knife, to: b.id, part: PART.torso, at: [0, 0.1, -0.1], d: [1, 0, 0], plane: [0, 0.6, 0.8] });
  assert.equal(last('hit').cut, null);
  const { wound } = last('hit'), before = b.body.hp;
  run(2000);
  assert.ok(b.body.hp < before - 1.5, 'an open wound bleeds');
  assert.deepEqual(sent.findLast((m) => m.t === 'hp').bleeding, [wound]);
  near();
  say(a, { t: 'patch', w: aid, to: b.id, wound });
  assert.equal(b.body.wounds.length, 1, 'only with a band-aid in hand');
  say(a, { t: 'drop', w: knife, from: [home.x, 0.7, home.z], v: [0, 0, 0], p: [home.x, 0.1, home.z], yaw: 0 });
  room.combat.give(a, aid, 1, [0, 0, 0, 1]);
  say(a, { t: 'patch', w: aid, to: b.id, wound: 'x' });
  say(a, { t: 'patch', w: aid, to: b.id, wound });
  assert.equal(b.body.wounds.length, 0);
  assert.equal(room.combat.weapons[aid].holder, -1, 'it is used up');
  const healed = b.body.hp;
  run(2000);
  assert.equal(b.body.hp, healed);

  t.now += 1000;
  near();
  say(a, { t: 'hit', w: katana, to: b.id, part: PART.armR, at: [0.5, 0.22, 0.05], d: [0, -1, 0], plane: [0.8, 0, 0.6] });
  const { cut } = last('hit');
  assert.deepEqual([cut.part, ...cut.plane.slice(0, 3)], [PART.armR, 0.8, 0, 0.6], 'a sword goes through at its own angle');
  t.now += 1000;
  near();
  say(a, { t: 'hit', w: katana, to: b.id, part: PART.torso, at: [0, 0.1, -0.1], d: [0, -1, 0], plane: [0.6, 0.8, 0] });
  assert.equal(last('hit').cut.part, PART.torso, 'a killing blow splits the body');
  assert.equal(last('die').id, b.id);
});

test('monster mode: lobby, choice, seizing, tearing, throwing, abilities, two minutes', async () => {
  const { room, players: [a, b], last, run, say, stand, t } = await setup(['A', 'B']);
  const { round } = room;
  say(a, { t: 'mode', mode: 'toString' });
  assert.equal(round.mode, 'free');
  say(a, { t: 'mode', mode: 'monster' });
  assert.ok(last('round').left > LOBBY_MS - 100);
  run(LOBBY_MS + 100);
  assert.equal(round.phase, 'choose');
  const beast = room.players.get(round.monster.id), prey = beast === a ? b : a;
  say(prey, { t: 'pick', kind: 'grinner' });
  say(beast, { t: 'pick', kind: 'constructor' });
  assert.equal(round.phase, 'choose', 'only the chosen one picks, from the list');
  say(beast, { t: 'pick', kind: 'crystal' });
  assert.deepEqual([round.phase, beast.role, last('spawn').kind], ['play', 'monster', 'crystal']);
  assert.equal(beast.body.hp, 3000);

  t.now += 4000;
  const meet = () => (stand(beast, 0, 1.2, 14, 1), stand(prey, 1, 1, 14));
  meet();
  say(beast, { t: 'grab', w: 0, hand: 0, aim: [0, 0, 0, 1] });
  assert.equal(last('grab'), undefined, 'monsters use their hands');
  say(prey, { t: 'seize', to: beast.id, hand: 0, part: PART.torso });
  assert.equal(last('seize'), undefined);
  say(beast, { t: 'seize', to: prey.id, hand: 1, part: PART.torso });
  say(beast, { t: 'rip', to: prey.id, part: PART.armL });
  assert.deepEqual(prey.body.cuts, [0, 0], 'tearing takes two hands');
  meet();
  say(beast, { t: 'seize', to: prey.id, hand: 0, part: PART.armL });
  say(beast, { t: 'rip', to: prey.id, part: PART.armL });
  assert.ok(prey.body.cuts[0] && last('hit').cut.rough === 1);
  say(beast, { t: 'letgo', hand: 1, v: [40, 0, 0] });
  assert.deepEqual([last('throw').id, last('throw').v], [prey.id, [22, 0, 0]], 'no harder than allowed');
  const hp = prey.body.hp;
  say(prey, { t: 'slam', speed: 12 });
  say(prey, { t: 'slam', speed: 12 });
  assert.equal(hp - prey.body.hp, 49, 'one throw, one crash');
  say(beast, { t: 'ability' });
  assert.deepEqual(last('ability').hit, [prey.id]);
  const shown = last('ability');
  say(beast, { t: 'ability' });
  assert.equal(last('ability'), shown, 'it has to recharge');
  assert.ok(prey.body.dead, 'the crystals finished it');
  run(HUNT_MS + 200);
  assert.deepEqual([round.phase, beast.role, round.zone], ['lobby', null, 'forest']);
  run(LOBBY_MS + 100);
  assert.equal(round.monster.id, prey.id, 'then it is somebody else');
  room.remove(prey);
  assert.equal(round.phase, 'lobby', 'a round without its monster ends');
});

test('monster mode: the boss drags everyone nearby in', async () => {
  const { room, players: [a, b], last, run, say, stand, t } = await setup(['A', 'B']);
  const { round } = room;
  say(a, { t: 'mode', mode: 'monster' });
  run(LOBBY_MS + 100);
  const boss = room.players.get(round.monster.id), prey = boss === a ? b : a;
  say(boss, { t: 'pick', kind: 'boss' });
  assert.equal(last('spawn').kind, 'boss');
  t.now += 4000;
  stand(boss, 0, 1.2, 14, 1);
  stand(prey, 1, 1, 24);
  const { hp } = prey.body;
  say(boss, { t: 'ability' });
  assert.deepEqual([last('ability').kind, last('ability').hit], ['boss', [prey.id]]);
  assert.ok(prey.body.thrown.until > t.now && prey.body.hp === hp, 'the pull itself is harmless');
  stand(boss, 0, 1.2, 14, 1);
  stand(prey, 1, 1, 14);
  prey.powers.god = true;
  for (const hand of [0, 1]) say(boss, { t: 'seize', to: prey.id, hand, part: PART.armL });
  say(boss, { t: 'rip', to: prey.id, part: PART.armL });
  assert.deepEqual([prey.body.cuts, prey.body.hp], [[0, 0], hp], 'nobody tears the invincible');
  round.stop(t.now);
  assert.deepEqual([round.phase, boss.role], ['lobby', null]);
});

test('punches: a capuchin knocks others back, a monster tears them apart', async () => {
  const { room, players: [a, b], last, run, say, stand, log, t } = await setup(['A', 'B']);
  const { round } = room, punch = (from, to, more) => say(from, { t: 'punch', to: to.id, hand: 1, part: PART.torso, at: [0, 0.1, -0.1], d: [1, 0, 0], speed: 5, ...more });
  t.now += 4000;
  stand(a, 10, 1, 4);
  stand(b, 11, 1, 4);
  punch(a, b);
  const { v } = last('shove');
  assert.ok(last('shove').id === b.id && v[0] > 5 && v[1] > 2 && b.body.hp === MAX_HP, 'away from the fist, unhurt');
  assert.ok(b.body.shovedUntil > t.now, 'and the anticheat knows');
  log.length = 0;
  punch(a, b);
  assert.equal(last('shove'), undefined, 'not twice at once');
  t.now += 500;
  stand(b, 18, 1, 4);
  punch(a, b);
  punch(a, b, { hand: 0, part: 9 });
  assert.equal(last('shove'), undefined, 'arms are only so long');

  say(a, { t: 'mode', mode: 'monster' });
  run(LOBBY_MS + 100);
  const boss = room.players.get(round.monster.id), prey = boss === a ? b : a;
  say(boss, { t: 'pick', kind: 'boss' });
  t.now += 4000;
  stand(boss, 0, 1.2, 14, 1);
  stand(prey, 1, 1, 14);
  punch(prey, boss);
  assert.equal(last('shove'), undefined, 'monsters do not budge');
  prey.powers.god = true;
  punch(boss, prey);
  assert.equal(prey.body.dead, false, 'nor do the invincible');
  prey.powers.god = false;
  t.now += 500;
  punch(boss, prey);
  assert.deepEqual([prey.body.dead, last('die').id, last('die').by, last('die').burst], [true, prey.id, boss.id, true]);
});

test('a hit that lands carries whoever strikes up, the harder the higher', async () => {
  const { players: [a, b], room, sent, say, stand, t } = await setup(['A', 'B']), knife = weaponIndex('Knife_01');
  const lifted = (msg, x = 11) => {
    t.now += 4000;
    stand(a, 10, 1, 4);
    stand(b, x, 1, 4);
    sent.length = a.body.shovedUntil = 0;
    say(a, { to: b.id, hand: 1, part: PART.torso, at: [0, 0.1, -0.1], d: [1, 0, 0], ...msg });
    const ups = sent.filter((m) => m.t === 'lift');
    assert.ok(ups.every((m) => m.to === 'A') && a.body.shovedUntil > t.now === ups.length > 0, 'only the one who strikes, and the anticheat knows');
    return ups[0]?.up ?? 0;
  };
  const punches = [1.6, 3, 5, 1e9].map((speed) => lifted({ t: 'punch', speed }));
  assert.ok(punches[0] === 0 && punches[1] > 3 && punches[2] > punches[1] + 2 && punches[3] === 10, `${punches}`);
  assert.equal(lifted({ t: 'punch', speed: 8 }, 18), 0, 'a miss does nothing');
  assert.deepEqual([undefined, 'x', [], -5].map((speed) => lifted({ t: 'punch', speed })), [0, 0, 0, 0]);
  room.combat.give(a, knife, 1, [0, 0, 0, 1]);
  const light = lifted({ t: 'hit', w: knife, speed: 5 });
  assert.ok(light > 3 && lifted({ t: 'hit', w: knife, speed: 10 }) > light + 2);
});

test('explosions: grenades after their fuse, rounds on impact, by distance', async () => {
  const { room, players: [a, b, c], last, run, say, stand, log, t } = await setup(['A', 'B', 'C']);
  const { combat } = room, grenade = weaponIndex('Grenade'), launcher = weaponIndex('GrenadeLauncher');
  const y = groundHeight(10, 20) + 1, on = (p, x, z) => stand(p, x, groundHeight(x, z) + 0.8, z);
  const toss = (lit) => (combat.give(a, grenade, 1, [0, 0, 0, 1]), say(a, { t: 'drop', w: grenade, from: [10, y, 20], v: [0, 3, 6], p: [10, y, 20], yaw: 0, lit }));
  t.now += 4000;
  on(a, 10, 18);
  toss(false);
  run(FUSE_MS + 200);
  assert.equal(last('boom'), undefined, 'put down with its pin in');
  combat.weapons[grenade].rest = null;
  toss(true);
  const [x, , z] = last('drop').p;
  assert.ok(z > 22, 'it lies where the map stops it, whatever the thrower says');
  on(b, x + 1.5, z + 0.5);
  on(c, x, z + 6);
  run(FUSE_MS - 300);
  assert.equal(last('boom'), undefined);
  run(500);
  assert.ok(Math.hypot(last('boom').at[0] - x, last('boom').at[2] - z) < 0.02 && last('home').w === grenade);
  assert.deepEqual([b.body.dead, last('die').burst, last('die').by, a.kills], [true, true, a.id, 1], 'torn apart close by');
  assert.ok(!c.body.dead && c.body.hp < MAX_HP && log.some((m) => m.t === 'shove' && m.id === c.id), 'hurt and thrown further out');

  run(RESPAWN_MS + 4000);
  assert.ok(!b.body.dead);
  on(a, 10, 18);
  on(b, x + 1.5, z + 0.5);
  log.length = 0;
  combat.give(a, launcher, 1, [0, 0, 0, 1]);
  const way = new Vector3(x, groundHeight(x, z), z).sub(new Vector3(10, y, 20)).normalize().toArray();
  say(a, { t: 'fire', w: launcher, o: [10, y, 20], d: way });
  say(a, { t: 'hit', w: launcher, to: b.id, part: PART.head, at: [0, 0.4, 0], d: way, n: 1 });
  assert.equal(b.body.hp, MAX_HP, 'the round has to get there first');
  run(600);
  assert.ok(last('boom') && b.body.dead, 'and goes off where it hits');
  combat.explode([10, y - 0.7, 18.5], a.id, t.now + 9000);
  assert.deepEqual([a.body.dead, last('die').id, last('die').by], [true, a.id, a.id], 'too close to its owner');
});

test('forms: skins are colors, monsters come first', () => {
  assert.deepEqual([GOLDEN, CRYSTAL, 0xffffff].map(cleanColor), [GOLDEN, CRYSTAL, 0xffffff]);
  assert.equal(cleanColor(CRYSTAL + 1), COLORS[0]);
  assert.equal(cleanWear(255), 127);
  assert.deepEqual([[null, GOLDEN], [null, CRYSTAL], [null, 5], ['boss', GOLDEN]].map(([kind, color]) => bodyOf({ kind, color })), ['golden', 'glass', 'gorilla', 'boss']);
});

test('prison with computer cops: they patrol, find, shoot, and see badly at night', async () => {
  const { room, rooms, players: [a], last, run, say, stand, log, t } = await setup(['A']);
  const { round } = room;
  say(a, { t: 'mode', mode: 'cops' });
  run(LOBBY_MS + 100);
  assert.deepEqual([round.zone, a.role, a.color], ['prison', 'prisoner', 0xff6a00]);
  const cops = [...room.players.values()].filter((p) => p.npc);
  assert.deepEqual(cops.map((c) => [c.role, c.color]), Array(3).fill(['cop', 0x1f55ff]));
  assert.equal(rooms.playerCount, 1, 'cops take nobody\'s place');
  assert.ok(room.combat.weapons.filter((w) => cops.some((c) => c.id === w.holder)).length === 3, 'armed');
  assert.ok(a.acceptPose(bytes(poseAt(PRISONER_SPAWNS[a.id][0], PRISON_Y + 1, PRISONER_SPAWNS[a.id][2], 0.2)), t.now), 'the prisoner can move there');

  // On patrol nobody walks through walls, and they get around.
  a.lastHead = null;
  const seen = cops.map(() => new Set()), was = cops.map((c) => ({ ...c.lastHead }));
  run(40_000, () => cops.forEach((c, i) => {
    const p = c.lastHead, from = [was[i].x, PRISON_Y + 0.5, was[i].z], to = [p.x, PRISON_Y + 0.5, p.z];
    assert.ok(clear(from, to), `through a wall at ${to}`);
    seen[i].add(`${Math.round(p.x / 5)},${Math.round(p.z / 5)}`);
    was[i] = { ...p };
  }));
  assert.ok(seen.every((s) => s.size > 5), 'they patrol');

  // In the open: they come and shoot, at the latest when the night is over. The prisoner bleeds, dies and is back in a cell.
  t.now += 10;
  let shots = 0;
  const show = () => !a.body.dead && stand(a, 0, PRISON_Y + 0.8, 8);
  run(DAY_MS + NIGHT_MS + 20_000, show);
  shots = log.filter((m) => m.t === 'fire').length;
  assert.ok(shots > 5, `${shots} shots`);
  assert.ok(log.some((m) => m.t === 'hit' && m.to === a.id));

  // Over the wall is out.
  a.body.dead = false;
  a.body.hp = 100;
  stand(a, 0, PRISON_Y + 1, 22);
  run(100);
  assert.equal(log.findLast((m) => m.t === 'escaped').id, a.id);
  assert.match(last('round').text, /escaped/);
  assert.deepEqual([round.phase, round.zone, room.players.size, a.role], ['lobby', 'forest', 1, null], 'and back to the stump without cops');
  assert.ok(EDGES.every((e) => e.length) && NODES.length);
});

test('prison with player cops: armed, blue, two of them, no friendly fire', async () => {
  const { room, players, run, say, sent, t, stand } = await setup(['A', 'B', 'C', 'D', 'E']);
  const { round } = room;
  say(players[0], { t: 'mode', mode: 'prison' });
  run(LOBBY_MS + 100);
  const cops = players.filter((p) => p.role === 'cop'), inmates = players.filter((p) => p.role === 'prisoner');
  assert.deepEqual([cops.length, inmates.length, room.players.size], [2, 3, 5]);
  assert.ok(!round.canHurt(cops[0], cops[1]) && !round.canHurt(inmates[0], inmates[1]) && round.canHurt(inmates[0], cops[0]));
  const { w } = sent.find((m) => m.t === 'issue' && m.to === cops[0].name);
  stand(inmates[0], 8, PRISON_Y + 1, 15);
  say(inmates[0], { t: 'grab', w, hand: 1, aim: [0, 0, 0, 1] });
  assert.equal(room.combat.weapons[w].holder, -1, 'a cop\'s gun is for that cop');
  stand(cops[0], 8, PRISON_Y + 1, 15);
  say(cops[0], { t: 'grab', w, hand: 1, aim: [0, 0, 0, 1] });
  assert.equal(room.combat.weapons[w].holder, cops[0].id);
  run(46_000);
  assert.ok(round.night, 'lights out');
  run(31_000);
  assert.ok(!round.night, 'for 30 seconds');
  say(players[0], { t: 'mode', mode: 'free' });
  assert.equal(round.mode, 'prison', 'no spoiling a round');
  for (const c of cops) room.remove(c);
  assert.equal(round.phase, 'lobby');
});
