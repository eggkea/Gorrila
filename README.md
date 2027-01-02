# Gorilla VR

A multiplayer VR game that runs in the browser. You have no legs and no joystick movement: you run, jump and climb by pushing your hands against the world. Everyone starts in a hollow stump ringed with 34 weapons in a gloomy forest with three army posts. The fighting is bloody: blades cut bodies exactly where they pass, wounds bleed until someone puts a band-aid on them, bodies go limp. Built with Three.js and WebXR for Meta Quest 2 and 3, with a small Node.js WebSocket server.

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
| Jump | Push down hard with both hands; the harder, the higher | `Space` |
| Climb, push off | Press a hand on a surface and pull or push | Hold left/right mouse, then look around |
| Pick up, drop, throw a weapon | Hold the grip button near it, let go | `E` |
| Use a weapon | Trigger; swing blades and the boxing glove by hand | Left mouse |
| Punch | Hit somebody with an empty hand, grip open | Left mouse with an empty hand, right mouse with the left hand |
| Grenade | Pull the trigger and throw it, or just throw it hard | Left mouse throws it, `E` puts it down safely |
| Look through a scope | Bring the gun's eyepiece to your eye | Hold right mouse |
| Band-aid | Hold it to a wound, yours or someone else's | Left mouse: whoever is in front of you, or else yourself |
| Put on an accessory, take it off | Touch it on its stand in the wardrobe | Click it |
| Change the game mode | Poke a blue key on the computer in the stump | Click it |
| As the boss: walk, jump | Left thumbstick, right thumbstick up | `WASD`, `Space` |
| As the monster: catch, throw | Grip near a gorilla, swing and let go | `E`, `E` again |
| As the monster: tear apart | Grip with both hands and pull | Hold left mouse while holding someone |
| As the monster: ability | Trigger | `Q` |
| Change room | Poke the keys of the computer in the stump | Click its keys |
| Turn | Right thumbstick | Mouse |
| Microphone on, off | In the menu | `V` |
| Menu | A, B, X or Y | `Esc` |
| Respawn (your arms explode, and nobody else gets hurt) | In the menu | `R` |

Voice chat carries 25 meters: the closer, the louder, and from where the speaker stands. The microphone is off until you turn it on, which the browser asks about the first time: do that on the page before entering VR. The name of whoever talks turns green. The menus can mute whoever talked last, and *Settings* turns all voices off. Voices go through the game server, which records nothing, so players do not learn each other's address.

The wardrobe is under the meadow: follow the sign down the ramp in front of the stump. It has sunglasses, a top hat, a halo, a viking helmet, headphones, a mustache, a mirror, and a crown for whoever won in the arena. Only one thing fits on top of a head. Everyone sees what you wear, and your browser remembers it.
The NPC spawner, the orange gun with a banana in it, shoots capuchins: up to 6 at once, which wander about and run from whoever hurts them. They disappear when a round starts.

Hitting somebody with a fist or a swung weapon also throws you into the air, the harder the higher, up to about four meters.

A capuchin's punch only knocks others back; a monster's punch tears them to pieces, and so do grenades and the grenade launcher within 4.5 meters. Explosions hurt and throw players up to 8 meters away, including whoever caused them. More grenades lie on the tables of the army posts.

Golden and crystal, the last two colors in the menu, are bodies of their own.

Type a code at the computer, or add `?room=NAME` to the address, to share a private room. `PUBLIC` overflows into new rooms of 10.

## Game modes

Anyone can change the mode at the computer between rounds; everybody in the room plays it.

- **Free play**: no rules.
- **Monster** (2 or more players): after 15 seconds in the lobby one random player picks a monster and hunts for 2 minutes. It is twice as big, faster than the gorillas, and has 1500 health plus 1500 per gorilla. *Crystal* makes spikes burst out of the ground; *Grinner* shrieks, so gorillas nearby drop their weapons and can hardly see; the *Boss* walks on its tentacles instead of its hands and drags everyone nearby to itself with them.
- **Prison AI** (1 or more): everyone is an orange prisoner, three computer-controlled cops patrol with guns.
- **Prison VS** (2 or more): two random players (one if there are fewer than four) are blue cops with guns, the rest are prisoners.

- **Arena** (2 or more): everyone starts in a box of their own with three weapons, in a huge arena. For the first 8 seconds nobody can be hurt; the last one alive wins, within 5 minutes. The dead, and whoever joins late, watch from the stands behind glass.

Winning in the arena unlocks a crown in the wardrobe, and every further win makes it grander. Five wins earn the fire sword, which waits in your box from then on: whoever it touches explodes in flames. Die in a round in which you took it, and it takes five more wins. Now and then (4% of boxes) one of the three weapons is a fire sword as well.

Prisoners win by getting outside the wall: through the main gate, through a drain, or over the roofs. Every 45 seconds the lights go out for 30: prisoners still see, cops hardly do.

## Deploy

One service can host everything, which is the simplest setup.

**Render (free, uses `render.yaml`)**: push this repository to GitHub, then in Render choose *New > Blueprint* and pick it. You get an `https://….onrender.com` address that works on Quest. Free services sleep after 15 minutes without traffic, so the first visit afterwards takes about a minute. They also lose their files whenever they sleep, restart or deploy, and bans with them; a paid disk with `BANS_FILE` on it keeps them. Arena wins are kept by each player's browser, signed with `SAVE_SECRET`, which the blueprint makes up by itself. `/health` says `"keepsWins": true` if it is set; without it, wins are lost with every restart.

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
client/src/game/Blast.js        explosions and launched rounds; flight.js is how things fly, here and on the server
client/src/game/Flames.js       fire, on the sword and on what it touched
client/src/game/Gore.js         blood, wounds, severed parts; Ragdoll.js moves the bodies
client/src/game/Round.js        the mode on screen: timer, monster choice, night
client/src/game/Claws.js        what monsters do
client/src/game/Scope.js        magnified view in scopes
client/src/game/Computer.js     the room computer in the stump
client/src/game/Wardrobe.js     accessories on their stands, and the mirror
client/src/player/crown.js      the crown after so many wins; extras.js has the other home-made accessories, hands.js is how hands are held
client/src/player/              local player, VR and desktop input, player model, arm solving
client/src/player/damageShader.js  the inside of bodies, drawn only where one is open
client/src/multiplayer/         connection, interpolation
client/src/voice.js             voice chat: microphone to server, server to speakers; public/mic.js is its part on the audio thread
client/src/ui/                  page menu and in-VR menu
server/                         HTTP, rooms, weapons and damage, rounds (modes.js), AI cops (cops.js)
server/referee.js               the anticheat: checks moves and shots against the real map
server/bans.js, admin.js        who may not play with others, and who decides that
server/crowd.js                 capuchins out of the spawner gun
server/wins.js                  wins in the arena, and the signed record of them
shared/wardrobe.js              where the room under the meadow is
shared/modes.js                 times, health and abilities of the game modes
shared/prison.js                the prison's walls, spawns and patrol routes
shared/arena.js                 the arena's boxes, stands and spawns
shared/cuts.js                  which side of a cut falls off
shared/weapons.js               weapon stats and combat rules used by both sides
shared/protocol.js              wire format and limits used by both sides
```

- **Movement** uses the constants shipped in GorillaLocomotion's prefab, except for stronger, flatter launches and heavier gravity. To change the feel, edit the top of `Locomotion.js`.
- **Timestep** is fixed, and matched to the headset's refresh rate so each frame gets one step from its own tracking data. Tests check that jumps are the same height from 60 to 120 Hz.
- **Networking**: your own movement never waits for the server. Poses are 43 bytes, 20 times a second; others are shown about 110 ms in the past, interpolated.
- **Anticheat**: the server builds the same map and refuses teleports, moves through walls, shots that do not start at the shooter, and hits that were not aimed at anyone or went through a wall. Those, and floating or moving too fast, add suspicion that fades with time; enough of it removes the player for a minute. Clients simulate their own bodies, so it cannot detect a program that aims well or moves believably.
- **Combat**: the client reports what its shot or swing touched; the server checks the weapon, fire rate and distance, and decides damage, cuts, bleeding, death and respawn. Blood and ragdolls are worked out by each client, so bodies can lie differently on two screens.
- **Rendering**: about 25 draw calls and 85k triangles for the map and weapons, plus two draw calls per player. Undamaged bodies use a plain shader; the one that paints flesh, bone and organs is only used on bodies that are open. No real-time shadows; the only textures are inside the `.glb` files.

Movement code is adapted from GorillaLocomotion (MIT), see [THIRD_PARTY.md](THIRD_PARTY.md). This is a fan-made project, not affiliated with Another Axiom or Gorilla Tag.
