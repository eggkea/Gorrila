import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';
import { MAX_VOICE, POSE_BYTES, POSE_RATE, VOICE, cleanRoom } from '../shared/protocol.js';
import { Admin } from './admin.js';
import { Bans, addressOf } from './bans.js';
import { KICK_AT, Referee } from './referee.js';
import { Rooms, send } from './rooms.js';
import { Wins } from './wins.js';

const MAX_MESSAGES_PER_SECOND = 120; // 20 poses plus shots and hits
const MAX_VOICE_PER_SECOND = 40; // somebody talking sends 25
const JOIN_TIMEOUT = 10_000;
const HEARTBEAT = 15_000;
const MAX_CONNECTIONS = 500;
const MAX_ROOM_CHANGES = 30; // a minute, from one address: enough for a household, too few to guess codes
const TIMEOUT = 60_000; // before someone who was removed may come back

try {
  process.loadEnvFile(); // .env, for running it at home
} catch {
  // there is none
}

/** Serve the game protocol on /ws of an existing HTTP server. Also used by the Vite dev server. */
export function attachGameServer(http, { allowedOrigins = [], adminCode = process.env.ADMIN_CODE, bansFile = process.env.BANS_FILE || 'data/bans.json', saveSecret = process.env.SAVE_SECRET } = {}) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  const referee = new Referee(), rooms = new Rooms(referee), bans = new Bans(bansFile);
  const wins = new Wins(saveSecret), people = new Set(), admin = new Admin(people, bans, adminCode);
  const removed = new Map(); // address -> when they may come back
  let changes = new Map(), changesSince = 0, connections = 0;

  /** Has this address asked for too many rooms? */
  const hurried = (ip, now) => {
    if (now - changesSince > 60_000) [changes, changesSince] = [new Map(), now];
    changes.set(ip, (changes.get(ip) ?? 0) + 1);
    return changes.get(ip) > MAX_ROOM_CHANGES;
  };

  http.on('upgrade', (req, socket, head) => {
    if (req.url.split('?')[0] !== '/ws') return; // leave other upgrades (Vite HMR) alone
    const allowed = !allowedOrigins.length || allowedOrigins.includes(req.headers.origin);
    if (!allowed || wss.clients.size >= MAX_CONNECTIONS) {
      socket.end(`HTTP/1.1 ${allowed ? '503 Service Unavailable' : '403 Forbidden'}\r\nConnection: close\r\n\r\n`);
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  wss.on('connection', (ws, req) => {
    const who = { n: ++connections, ws, key: null, ip: addressOf(req), seat: null, admin: false, watching: false }; // seat: { room, player }
    people.add(who);
    let count = 0, voices = 0, windowStart = 0;
    ws.alive = true;
    const joinTimer = setTimeout(() => ws.close(4000, 'join timeout'), JOIN_TIMEOUT);

    ws.on('pong', () => (ws.alive = true));
    ws.on('error', () => ws.terminate());
    ws.on('close', () => {
      clearTimeout(joinTimer);
      people.delete(who);
      if (who.seat) rooms.leave(who.seat.room, who.seat.player);
      who.seat = null;
    });
    const join = (msg, now) => {
      if (removed.get(who.ip) > now) return ws.close(4003, 'removed');
      removed.delete(who.ip);
      if (/^[\w-]{16,64}$/.test(msg.key)) who.key = msg.key;
      msg.save = wins.load(who.key, msg.save);
      if (bans.find(who)) return void (who.seat = rooms.isolate(ws, msg));
      if (cleanRoom(msg.room) !== 'PUBLIC' && hurried(who.ip, now)) return ws.close(4004, 'too many rooms');
      if (admin.is(msg.room)) return send(ws, { t: 'go', room: 'PUBLIC' }); // only typed at the computer, never kept as someone's room
      who.seat = rooms.join(msg.room, ws, msg);
      if (!who.seat) return ws.close(4002, 'room full');
      who.seat.player.hears = msg.hear === true;
      send(ws, msg.save.message);
      admin.recognize(who);
    };

    /** Typed at the computer: the server says where that leads before the client leaves its room. */
    const go = (msg, now) => {
      if (bans.find(who)) send(ws, { t: 'say', text: 'You are banned' });
      else if (hurried(who.ip, now)) send(ws, { t: 'say', text: 'Too many rooms, wait a minute' });
      else if (admin.is(msg.room)) admin.open(who);
      else send(ws, { t: 'go', room: cleanRoom(msg.room) });
    };

    ws.on('message', (data, isBinary) => {
      const now = performance.now(), { seat } = who;
      if (ws.readyState !== ws.OPEN) return; // on the way out
      if (now - windowStart > 1000) [count, voices, windowStart] = [0, 0, now];
      if (++count > MAX_MESSAGES_PER_SECOND) return void ws.close(4001, 'rate limit');

      if (isBinary) {
        if (seat && data[0] === VOICE && data.length > 1 && data.length <= MAX_VOICE) return void (++voices <= MAX_VOICE_PER_SECOND && seat.room.hear(seat.player, data));
        if (!seat || data.length !== POSE_BYTES) return;
        // The server is the referee: an impossible move is dropped and the player goes back to spawn.
        if (!seat.player.acceptPose(data, now, referee)) send(ws, { t: 'respawn' });
        judge(seat, now);
        return;
      }
      let msg;
      try {
        msg = JSON.parse(data);
      } catch {
        return;
      }
      if (msg?.t === 'join' && !seat) {
        clearTimeout(joinTimer);
        join(msg, now);
      } else if (msg?.t === 'go' && seat) go(msg, now);
      else if (msg?.t === 'act') admin.act(who, msg.id, now);
      else if (msg?.t === 'panel') admin.call(who);
      else if (msg?.t === 'hear' && seat) seat.player.hears = msg.on === true;
      else if (msg?.t === 'profile' && seat) {
        seat.player.setProfile(msg.name, msg.color, msg.wear);
        seat.room.broadcast({ t: 'profile', player: seat.player.info }, seat.player);

      } else if (seat && msg) {
        seat.room.combat.handle(seat.player, msg, now);
        seat.room.round.handle(seat.player, msg, now);
        judge(seat, now);
      }
    });

    const judge = ({ player }, now) => {
      if (player.suspicion < KICK_AT) return;
      console.log(`Removed ${player.name}: ${player.offence}`);
      removed.set(who.ip, now + TIMEOUT);
      ws.close(4003, 'removed');
    };
  });

  const tick = setInterval(() => rooms.tick(performance.now()), 1000 / POSE_RATE);
  const refresh = setInterval(() => admin.refresh(), 2000);
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) {
        ws.terminate();
        continue;
      }
      ws.alive = false;
      ws.ping();
    }
  }, HEARTBEAT);

  const close = () => {
    clearInterval(tick);
    clearInterval(refresh);
    clearInterval(heartbeat);
    for (const ws of wss.clients) ws.terminate();
  };
  return { rooms, close, keepsWins: Boolean(saveSecret) };
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.jpg': 'image/jpeg' };

/** The whole game on one origin: built client, /ws, and /health for the host's checks. */
export function createGameServer({ root = resolve(fileURLToPath(import.meta.url), '../../dist'), ...options } = {}) {
  const http = createServer((req, res) => {
    let path;
    try {
      path = decodeURIComponent(req.url.split('?')[0]);
    } catch {
      return void res.writeHead(400).end();
    }
    if (path === '/health') {
      return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, players: game.rooms.playerCount, keepsWins: game.keepsWins }));
    }
    const file = resolve(join(root, path === '/' ? 'index.html' : path));
    if (path.includes('\0') || !file.startsWith(root + sep) || !existsSync(file) || !statSync(file).isFile()) return void res.writeHead(404).end('Not found');
    res.writeHead(200, {
      'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
      'cache-control': path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
      'x-content-type-options': 'nosniff',
    });
    if (req.method === 'HEAD') return void res.end();
    createReadStream(file).pipe(res);
  });
  const game = attachGameServer(http, options);
  const close = () => {
    http.close();
    game.close(); // upgraded sockets are ours to end, http.close() would wait for them
  };
  return { http, close };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT) || 8080;
  const allowedOrigins = (process.env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const { http, close } = createGameServer({ allowedOrigins });
  process.once('SIGTERM', close); // hosts send this on every deploy
  http.listen(port, () => console.log(`Gorilla VR server on http://localhost:${port}`));
}
