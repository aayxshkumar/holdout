// Server cost and snapshot size as the horde grows.
//   node tools/bench.mjs
import { createWorld, addPlayer, step, spawnZombieAt, TICK_HZ } from '../shared/sim.js';
import { encodeSnapshot } from '../shared/protocol.js';
import { makeRng } from '../shared/rng.js';

console.log('zombies  ms/tick  snapshot bytes  KB/s per client');
for (const n of [100, 250, 500, 1000, 2000, 4000]) {
  const w = createWorld(8);
  for (let k = 1; k <= 4; k++) addPlayer(w, k);
  w.phase = 'night'; w.night = 5; w.spawnLeft = 0;
  const rng = makeRng(2);
  for (let i = 0; i < n; i++) {
    const [cx, cz] = w.map.spawns[rng.int(0, w.map.spawns.length - 1)];
    spawnZombieAt(w, (cx + 0.5) * 2, (cz + 0.5) * 2);
  }
  for (let i = 0; i < 3; i++) step(w, new Map());
  const ticks = n > 2000 ? 10 : 40;
  const s = performance.now();
  for (let i = 0; i < ticks; i++) { for (const p of w.players) p.hp = 100; step(w, new Map()); }
  const ms = (performance.now() - s) / ticks;
  const bytes = encodeSnapshot(w, 1).byteLength;
  console.log(`${String(n).padStart(7)}  ${ms.toFixed(2).padStart(7)}  ${String(bytes).padStart(14)}  ${(bytes * TICK_HZ / 1000).toFixed(1).padStart(15)}`);
}
