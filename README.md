# Gorilla VR

A multiplayer VR game that runs in the browser. You have no legs and no joystick movement: you run, jump and climb by pushing your hands against the world. Everyone starts in a hollow stump ringed with 30 weapons, and the fighting is bloody: wounds open, arms and heads come off, bodies go limp. Built with Three.js and WebXR for Meta Quest 2 and 3, with a small Node.js WebSocket server.

## Run it

Needs Node 22 or newer.

```sh
npm install
npm run dev      # game + multiplayer server on http://localhost:5173
npm test         # physics, map and server tests
npm run build    # production client in dist/
npm start        # production: serves dist/ and multiplayer on PORT (default 8080)
```

### On a Quest during development

WebXR needs HTTPS or `localhost`. With the headset in developer mode and connected by USB:

```sh
adb reverse tcp:5173 tcp:5173
```

Then open `http://localhost:5173` in the Quest Browser.

### Without a headset

- **Desktop play**: click *Play on desktop*. The keys only move the hands; the same physics decides the rest.
- **Emulated Quest 3**: open `http://localhost:5173/?emulate` (dev server only), then *Enter VR*. Script the headset and controllers through `window.xrDevice` ([IWER](https://github.com/meta-quest/immersive-web-emulation-runtime)).

## Controls

| | VR | Desktop |
|---|---|---|
| Run | Push the ground backward, hand over hand | `WASD` |
| Jump | Push down hard with both hands | `Space` |
| Climb, push off | Press a hand on a surface and pull or push | Hold left/right mouse, then look around |
| Pick up, drop, throw a weapon | Hold the grip button near it, let go | `E` |
| Use a weapon | Trigger; swing blades by hand | Left mouse |
| Change room | Poke the keys of the computer in the stump | Click its keys |
| Turn | Right thumbstick | Mouse |
| Menu | A, B, X or Y | `Esc` |
| Respawn | In the menu | `R` |

Type a code at the computer, or add `?room=NAME` to the address, to share a private room. `PUBLIC` overflows into new rooms of 10.

## Deploy

One service can host everything, which is the simplest setup.

**Render (free, uses `render.yaml`)**: push this repository to GitHub, then in Render choose *New > Blueprint* and pick it. You get an `https://….onrender.com` address that works on Quest. Free services sleep after 15 minutes without traffic, so the first visit afterwards takes about a minute.

**Anywhere else (Railway, Fly.io, a VPS)**: build with `npm ci --include=dev && npm run build`, start with `npm start`. The server listens on `PORT`, answers `/health`, and needs HTTPS in front.

**Frontend on GitHub Pages, server elsewhere**: set Pages' source to *GitHub Actions*, add the repository variable `VITE_SERVER_URL` (for example `wss://your-server.example.com/ws`), and set `ALLOWED_ORIGINS` on the server to your Pages origin. `pages.yml` then deploys on every push to `main`.

See [.env.example](.env.example) for all settings.

## How it works

```text
client/src/game/Locomotion.js   hands -> movement, a port of GorillaLocomotion's Player.cs
client/src/game/Physics.js      gravity, momentum, friction, head and body collision
client/src/game/Collision.js    continuous sphere casts against the map's triangles
client/src/game/World.js        the generated map and its baked lighting
client/src/game/Weapons.js      holding, throwing, shooting and swinging
client/src/game/Gore.js         blood, wounds, severed parts; Ragdoll.js moves the bodies
client/src/game/Computer.js     the room computer in the stump
client/src/player/              local player, VR and desktop input, player model, its insides, arm solving
client/src/multiplayer/         connection, interpolation
client/src/ui/                  page menu and in-VR menu
server/                         HTTP, rooms, movement validation, weapons and damage
shared/weapons.js               weapon stats and combat rules used by both sides
shared/protocol.js              wire format and limits used by both sides
```

- **Movement** uses the constants shipped in GorillaLocomotion's prefab, except for stronger, flatter launches and heavier gravity. To change the feel, edit the top of `Locomotion.js`.
- **Timestep** is fixed, and matched to the headset's refresh rate so each frame gets one step from its own tracking data. Tests check that jumps are the same height from 60 to 120 Hz.
- **Networking**: your own movement never waits for the server. Poses are 43 bytes, 20 times a second; others are shown about 110 ms in the past, interpolated. The server rejects impossible moves and sends that player to spawn. It cannot detect subtler cheating, because clients simulate themselves.
- **Combat**: the client reports what its shot or swing touched; the server checks the weapon, fire rate and distance, and decides damage, lost arms, death and respawn. It does not check line of sight or aim. Blood and ragdolls are worked out by each client, so bodies can lie differently on two screens.
- **Rendering**: about 25 draw calls and 85k triangles for the map and weapons, plus two draw calls per player, three once wounded. No real-time shadows; the only textures are inside the two `.glb` files.

Movement code is adapted from GorillaLocomotion (MIT), see [THIRD_PARTY.md](THIRD_PARTY.md). This is a fan-made project, not affiliated with Another Axiom or Gorilla Tag.
