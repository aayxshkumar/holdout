# holdout

A co-op survival FPS that runs in the browser. Your car died in the middle of a valley. By day you go through the houses for the six parts it needs. At night the dead come out of the dark, more each night, and you board up wherever you are and hold until dawn. Get all six parts in and you drive out.

It has no dependencies. The server is plain Node 22 with its own WebSocket implementation, running an authoritative 20 Hz simulation. The client is a hand-written WebGL2 renderer. Each player's own movement is predicted locally and corrected against the server, and everything else is interpolated between snapshots.

The long-term goal is a game that holds up for 8 players on a bad connection with a horde of thousands. That needs prediction that never snaps, lag-compensated shooting, delta-compressed snapshots, a horde that paths around barricades and scales, and then the game itself on top: weapons, crafting, more maps, audio, and a reason to come back for night 10.

```
$ node tools/check.mjs
check        result     value     threshold measures
determinism  PASS       0         0         runs out of 2 (rerun, replay from input log) that end on a different world hash
protocol     PASS       0.000     0         fraction of 200 random worlds and inputs that don't survive encode/decode
websocket    PASS       0         0         problems in a 2 s game over real sockets (snapshots, join, movement, seeing each other)
predict-lan  PASS       0.000     0         fraction of snapshots that move the local player, no lag (worst 0.0 cm)
predict-wan  KNOWN GAP  0.263     0         same at 60 ms + 0-40 ms jitter + 2% 200 ms stalls (worst 130.2 cm)
lagcomp      KNOWN GAP  0.300     0.01      fraction of 160 on-target shots the server misses at 100 ms each way, 0.000 with no lag (bots aim at the zombie they see)
horde        KNOWN GAP  6.0       4         ms per server tick with 2000 zombies and 4 players (budget is 50 ms for the whole server)
bandwidth    KNOWN GAP  82520     16000     bytes per second to each client with 300 zombies out

0 failed, 4 known gaps (2.6 s)
```

Measured with Node 25 on an M4 Mac. The network rows don't depend on the machine because they run on a fake clock. horde does.

## Run it

```
node server/index.js                 # http://localhost:8080, PORT and SEED env vars
npm test                             # unit tests (node --test)
node tools/check.mjs                 # the table above
node tools/bench.mjs                 # server cost and snapshot size by horde size
node tools/mutants.mjs               # plants bugs, reports what catches each
```

Open it in two windows to play co-op. WASD to move, shift to sprint, mouse to look, click to shoot. E picks up a part and installs it at the car, and F boards up the door or window you're facing. Boards come from plank piles in the houses.

## How it's checked

`tools/netsim.mjs` runs the real `Room` and real `GameClient`s over a fake network on a fake clock. Links are in order like TCP, with latency, jitter and the odd 200 ms stall where a retransmit holds up everything behind it. Bots wander around, or aim at the zombie they can see and fire. Because it all runs on a fake clock, a run is the same every time, and a 30 second game takes well under a second.

- **predict** counts how often a snapshot moves the local player away from where the client predicted. With the same inputs the server and client compute the same position bit for bit (positions live on a 1/256 m grid so snapshots carry them exactly), so the right number is 0.
- **lagcomp** has bots aim at the centre of the zombie they see and fire, then counts how many of those shots the server calls a miss.
- **determinism** reruns a game and also replays the server's input log into a fresh world. Both have to end on the same hash.

## Known gaps

These are measured. They are the roadmap.

1. **Prediction snaps on a real connection.** On a clean link the client never corrects, but at 60 ms plus jitter, 26% of snapshots move the player, by up to 1.3 m. The server keeps only the newest input from each client and uses it once per tick. When two inputs arrive in the same tick one is lost, and when none arrive the last one is used again. The client predicted every one of them exactly once.
2. **No lag compensation.** The server checks shots against where zombies are now. The shooter saw them a round trip plus 100 ms of interpolation ago. At 100 ms each way, 30% of shots that were dead on target on the player's screen miss.
3. **The horde doesn't scale.** Every pair of zombies is checked for overlap, so 2,000 zombies take about 5 ms a tick and 4,000 take about 19. The flow field also treats a boarded gap as open floor, so the horde piles onto boards even when an open door is a few metres away.
4. **Snapshots are the whole world, every tick.** 300 zombies is 80 KB/s to each player. There are no deltas, no interest management and no quantised angles beyond 1e-4 rad.
5. **The tests miss things.** `tools/mutants.mjs` plants 14 bugs and 9 are caught. These five survive:
   - walls are ignored when walking south (the wall test only walks north and west)
   - the client doesn't replay unacked inputs after a correction
   - interpolation delay doubled to 200 ms
   - zombies stop pushing apart and stack into one point
   - parts can be picked up from 16 m away
6. **The renderer is unchecked.** Nothing compares what's drawn with what the server says is there. It's all boxes, with no textures, animation, sound or muzzle flash.

## Layout

```
shared/rng.js       seeded RNG
shared/map.js       the valley: grid, buildings, gaps, parts, spawn points
shared/sim.js       the authoritative simulation: movement, gun, boards, horde, day and night
shared/protocol.js  binary messages
shared/client.js    client state: prediction, reconciliation, interpolation (no DOM)
server/ws.js        WebSocket server on node:http
server/room.js      one game: bytes in, snapshots out
server/index.js     HTTP + WebSocket + 20 Hz loop
client/             index.html, main.js (input, HUD), gl.js (WebGL2 renderer)
tools/netsim.mjs    fake network and bots
tools/check.mjs     the table above
tools/bench.mjs     horde cost and snapshot size
tools/mutants.mjs   planted bugs
test/               unit tests
```

## Licence

MIT, see LICENSE.
