import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import WebSocket from 'ws';
import { groundHeight } from '../client/src/game/World.js';
import { createGameServer } from '../server/index.js';
import { dealWeapons } from '../server/modes.js';
import { Referee } from '../server/referee.js';
import { Rooms } from '../server/rooms.js';
import { Wins } from '../server/wins.js';
import { ARENA, ARENA_Y, dealtAt } from '../shared/arena.js';
import { ARENA_MS, ARM_MS, CHEER_MS, LOBBY_MS, SWORD_WINS } from '../shared/modes.js';
import { CROWN, HATS, POSE_BYTES, writePose } from '../shared/protocol.js';
import { MAX_HP, PART, RESPAWN_MS, WEAPONS } from '../shared/weapons.js';

const referee = new Referee(), KEYS = ['a', 'b', 'c'].map((c) => c.repeat(20));
const socket = () => ({ readyState: 1, bufferedAmount: 0, inbox: [], send(m) { typeof m === 'string' && this.inbox.push(JSON.parse(m)); } });

/** A room in arena mode with its players, and a clock of its own. */
function arena(count = 3, wins = new Wins('secret')) {
  const rooms = new Rooms(referee), players = [], t = { now: performance.now() };
  let room;
  for (let i = 0; i < count; i++) {
    const seat = rooms.join('ARENA', socket(), { name: 'ABC'[i], wear: 7, save: wins.load(KEYS[i]) });
    ({ room } = seat);
    players.push(seat.player);
  }
  const run = (ms) => { for (const end = t.now + ms; t.now < end;) rooms.tick((t.now += 50)); };
  const say = (p, m) => (room.combat.handle(p, m, t.now), room.round.handle(p, m, t.now));
  const stand = (p, x, y, z) => {
    const b = Buffer.alloc(POSE_BYTES), q = { x: 0, y: 0, z: 0, w: 1 };
    writePose(new DataView(b.buffer, b.byteOffset, b.length), 0, { flags: 0, parts: [0, -0.3, 0.3].map((d) => ({ p: { x: x + d, y: y - (d ? 0.3 : 0), z }, q })) });
    p.lastHead = null;
    p.movedAt = 0;
    assert.ok(p.acceptPose(b, t.now, null));
  };
  const last = (type, p = players[0]) => p.socket.inbox.findLast((m) => m.t === type);
  const start = () => {
    run(LOBBY_MS + 100);
    assert.equal(room.round.zone, 'arena');
    for (const p of players) stand(p, p.place.spawn.x, ARENA_Y + 0.8, p.place.spawn.z);
  };
  const sword = WEAPONS.findIndex((w) => w.fire);
  const strike = (from, to, w = sword) => (room.combat.give(from, w, 1, [0, 0, 0, 1]), stand(from, 0, ARENA_Y + 5, 0), stand(to, 1, ARENA_Y + 5, 0), say(from, { t: 'hit', w, to: to.id, part: PART.armL, at: [-0.3, 0.2, 0], d: [1, 0, 0], n: 1 }));
  say(players[0], { t: 'mode', mode: 'arena' });
  return { room, players, t, run, say, stand, last, start, strike, sword, wins };
}

test('every box gets three different weapons, something that shoots and something that does not', () => {
  let burning = 0;
  for (let n = 0; n < 400; n++) {
    const boxes = Array.from({ length: 10 }, (_, box) => ({ box, sword: n % 2 === 0 && box < 4 })), deal = dealWeapons(boxes);
    assert.equal(new Set(deal.map(([w]) => w)).size, deal.length, 'nothing is in two places');
    for (const { box, sword } of boxes) {
      const mine = deal.filter((d) => d[1] === box), found = mine.filter((d) => d[2] < 3).map(([w]) => WEAPONS[w]);
      assert.equal(found.length, 3);
      assert.ok(found.every((w) => w && w.kind !== 'aid'));
      assert.equal(mine.some((d) => d[2] === 3 && WEAPONS[d[0]].fire), sword, 'whoever won a sword finds it');
      if (!sword) burning += found.some((w) => w.fire);
    }
  }
  assert.ok(burning > 60 && burning < 210, `a sword by luck is rare: ${burning} in 3200 boxes`);
});

test('an arena round: arm in peace, fight, watch from the stands, the last one wins', () => {
  const { room, players: [a, b, c], t, run, say, stand, last, start, strike } = arena();
  start();
  const { deal, arming, alive } = last('round');
  assert.deepEqual([a.role, b.role, c.role, alive, deal.length], ['fighter', 'fighter', 'fighter', 3, 9]);
  assert.ok(arming > ARM_MS - 1000 && last('spawn').zone === 'arena');
  assert.equal(a.wear, 7 & ~CROWN, 'no crown without a win');

  // Take a weapon from one's own box, not from across the arena.
  const [w] = deal.find((d) => d[1] === a.box), [other] = deal.find((d) => d[1] === b.box), at = dealtAt(deal.find((d) => d[1] === a.box));
  stand(a, at.x, at.y + 0.5, at.z);
  say(a, { t: 'grab', w: other, hand: 0, aim: [0, 0, 0, 1] });
  say(a, { t: 'grab', w, hand: 1, aim: [0, 0, 0, 1] });
  assert.deepEqual([room.combat.weapons[other].holder, room.combat.weapons[w].holder], [-1, a.id]);
  say(a, { t: 'drop', w, from: [at.x, at.y, at.z], v: [0, 0, 0], p: [at.x, at.y, at.z], yaw: 0 });

  strike(a, b);
  assert.equal(b.body.hp, MAX_HP, 'nobody is hurt while they arm themselves');
  run(ARM_MS);
  strike(a, b);
  const { by, burst, fire } = last('die');
  assert.deepEqual([b.body.dead, by, burst, fire], [true, a.id, true, true], 'one touch of the fire sword');
  assert.equal(last('round').alive, 2);
  run(RESPAWN_MS + 100);
  assert.deepEqual([b.role, b.body.dead, last('spawn').role], ['watcher', false, 'watcher']);
  assert.ok(Math.hypot(b.place.spawn.x, b.place.spawn.z) > ARENA.radius && b.place.spawn.y > ARENA_Y, 'on the edge');

  stand(b, b.place.spawn.x, b.place.spawn.y + 0.8, b.place.spawn.z);
  t.now += 4000;
  strike(a, b); // puts the watcher on the arena floor
  assert.equal(b.body.hp, MAX_HP, 'who watches is out of it');
  say(b, { t: 'grab', w, hand: 1, aim: [0, 0, 0, 1] });
  assert.equal(room.combat.weapons[w].holder, -1, 'and takes nothing');
  run(60);
  assert.ok(last('respawn', b) && b.lastHead === null, 'and goes back behind the glass');

  room.combat.release(a);
  strike(c, a);
  run(60);
  assert.match(last('round').text, /^C wins the arena! \(1\)$/);
  const won = last('save', c);
  assert.deepEqual([won.wins, won.run, won.sword], [1, 1, false]);
  assert.equal(last('profile', a).player.wins, 1);
  c.setProfile('C', 0, HATS);
  assert.ok(c.wear & CROWN, 'may wear the crown now');
  strike(c, a);
  run(CHEER_MS + 100);
  assert.deepEqual([room.round.zone, room.round.phase, a.role, c.role, room.round.deal], ['forest', 'lobby', null, null, null]);
});

test('five wins give the fire sword, dying with it takes it away, dying without it does not', () => {
  const { room, players: [a, b], run, last, start } = arena(2);
  const finish = (winner, loser) => {
    start();
    run(ARM_MS);
    room.combat.damage(loser, { by: winner, part: PART.torso, amount: 1e6, at: [0, 0, 0], dir: [0, 1, 0] }, performance.now() + 1e7);
    run(CHEER_MS + 200);
  };
  for (let i = 0; i < SWORD_WINS; i++) finish(a, b);
  assert.deepEqual([a.save.wins, a.save.sword, a.save.run], [5, true, 0]);
  assert.match(last('save').text, /FIRE SWORD/);
  finish(b, a);
  assert.ok(a.save.sword, 'it was still in the box');
  start();
  const [w, box] = last('round').deal.find((d) => d[2] === 3);
  assert.ok(box === a.box && WEAPONS[w].fire);
  room.combat.give(a, w, 1, [0, 0, 0, 1]);
  run(ARM_MS);
  room.combat.damage(a, { by: b, part: PART.torso, amount: 1e6, at: [0, 0, 0], dir: [0, 1, 0] }, performance.now() + 1e7);
  assert.deepEqual([a.save.sword, a.save.run, a.save.wins], [false, 0, 5]);
  run(CHEER_MS + 200);
  finish(a, b);
  assert.deepEqual([a.save.wins, a.save.run, a.save.sword], [6, 1, false], 'the crown keeps growing, the sword starts over');
});

test('time runs out, latecomers watch, leaving ends it', () => {
  const { room, players: [a, b], run, last, start } = arena(2);
  start();
  const late = room.add(socket(), { name: 'Late' });
  assert.deepEqual([late.role, room.round.state().alive], ['watcher', 2]);
  run(ARENA_MS);
  assert.match(last('round').text, /nobody wins/);
  run(CHEER_MS + 100);
  room.remove(late);
  start();
  room.remove(b);
  run(60);
  assert.equal(a.save.wins, 1);
});

test('nobody can write themselves a crown', async (t) => {
  const wins = new Wins('secret'), save = wins.load(KEYS[0]);
  for (let i = 0; i < 6; i++) save.won();
  const old = save.message.save;
  save.burnOut();
  const { save: token } = save.message;
  assert.equal(wins.load(KEYS[0], old).sword, false, 'an older record does not bring a lost sword back');
  const later = (key, told, secret = 'secret') => new Wins(secret).load(key, told).wins;
  assert.deepEqual([later(KEYS[0], token), later(KEYS[1], token), later(KEYS[0], token, 'other'), later(KEYS[0], token.replace(/^6/, '9')), later(null, token), later(KEYS[0], {}), later(KEYS[0], 'x')], [6, 0, 0, 0, 0, 0, 0]);

  const { http, close } = createGameServer({ adminCode: '', bansFile: null, saveSecret: 'secret' });
  t.after(close);
  http.listen(0);
  await once(http, 'listening');
  const ws = new WebSocket(`ws://localhost:${http.address().port}/ws`), inbox = [];
  ws.on('message', (d) => inbox.push(JSON.parse(d)));
  await once(ws, 'open');
  ws.send(JSON.stringify({ t: 'join', room: 'KEEP', key: KEYS[0], save: token, wear: CROWN }));
  while (!inbox.some((m) => m.t === 'save')) await once(ws, 'message');
  assert.equal(inbox.find((m) => m.t === 'save').wins, 6, 'a restarted server believes its own signature');
});

test('starting over costs the arms of whoever asks, and nobody else anything', () => {
  const { room, players: [a, b], t, run, say, stand, last } = arena(2);
  say(a, { t: 'mode', mode: 'free' });
  t.now += 4000;
  stand(a, 10, 1, 4);
  stand(b, 10.5, 1, 4);
  say(a, { t: 'respawn' });
  assert.deepEqual([a.body.dead, last('die').arms, last('die').by, a.kills], [true, true, a.id, 0]);
  assert.deepEqual([b.body.hp, last('boom'), last('shove')], [MAX_HP, undefined, undefined], 'the neighbor is fine');
  const died = last('die');
  say(a, { t: 'respawn' });
  assert.equal(last('die'), died, 'once is enough');
  run(RESPAWN_MS + 100);
  assert.deepEqual([a.body.dead, a.body.cuts, a.body.hp], [false, [0, 0], MAX_HP], 'then they are whole again');
  a.body.held = { hand: 0, until: Infinity };
  say(a, { t: 'respawn' });
  assert.equal(a.body.dead, false, 'there is no way out of a monster\'s hand');
  assert.equal(room.players.size, 2);
});

test('the spawner gun makes capuchins that walk, flee, die and make room', () => {
  const { room, players: [a, b], t, run, say, stand, last } = arena(2), gun = WEAPONS.findIndex((w) => w.kind === 'spawn'), npcs = () => [...room.players.values()].filter((p) => p.npc);
  say(a, { t: 'mode', mode: 'free' });
  t.now += 4000;
  const shoot = (d = [0, -0.5, 0.866]) => (stand(a, 10, groundHeight(10, 14) + 0.9, 14), (t.now += 700), say(a, { t: 'fire', w: gun, o: [10, groundHeight(10, 14) + 0.9, 14], d }));
  shoot();
  assert.equal(npcs().length, 0, 'not without the gun');
  room.combat.give(a, gun, 1, [0, 0, 0, 1]);
  shoot();
  const [one] = npcs();
  assert.ok(one && last('join').player.npc && !(one.wear & CROWN));
  run(500);
  const start = { ...one.lastHead };
  for (let i = 0; i < 300; i++) {
    run(100);
    const { x, y, z } = one.lastHead, far = y - groundHeight(x, z);
    assert.ok(far > 0.3, `in the ground at ${x}, ${y}, ${z}`);
  }
  assert.ok(Math.hypot(one.lastHead.x - start.x, one.lastHead.z - start.z) > 1, 'it wanders');

  const { x, y, z } = one.lastHead, away = () => Math.hypot(one.lastHead.x - x, one.lastHead.z - z);
  stand(b, x + 0.8, y, z);
  say(b, { t: 'punch', to: one.id, hand: 0, part: PART.torso, at: [0, 0.1, -0.1], d: [-1, 0, 0], speed: 5 });
  assert.equal(last('shove').id, one.id);
  run(500);
  assert.ok(away() > 0.8, 'it flies');
  run(2000);
  const gap = () => Math.hypot(one.lastHead.x - b.lastHead.x, one.lastHead.z - b.lastHead.z);
  stand(b, one.lastHead.x + 0.5, one.lastHead.y, one.lastHead.z);
  room.combat.damage(one, { by: b, part: PART.torso, amount: 10, at: [0, 0.1, -0.1], dir: [1, 0, 0] }, t.now);
  run(2500);
  assert.ok(gap() > 2, `it runs from who hurt it: ${gap()}`);
  room.combat.damage(one, { by: b, part: PART.torso, amount: 1e6, at: [0, 0.1, -0.1], dir: [1, 0, 0] }, t.now);
  run(100);
  assert.deepEqual([npcs().length, last('leave').id, last('die').id], [0, one.id, one.id], 'dead ones do not come back');

  for (let i = 0; i < 9; i++) shoot([Math.sin(i), -0.3, Math.cos(i)]);
  assert.equal(npcs().length, 6, 'only so many at once');
  say(a, { t: 'mode', mode: 'arena' });
  run(LOBBY_MS + 200);
  assert.deepEqual([room.round.zone, npcs().length, room.players.size], ['arena', 0, 2], 'rounds start without them');
  room.combat.give(a, gun, 1, [0, 0, 0, 1]);
  stand(a, a.place.spawn.x, ARENA_Y + 0.8, a.place.spawn.z);
  say(a, { t: 'fire', w: gun, o: [a.lastHead.x, a.lastHead.y, a.lastHead.z], d: [0, -1, 0] });
  assert.deepEqual([npcs().length, last('say').text], [0, 'Not during a round']);
});
