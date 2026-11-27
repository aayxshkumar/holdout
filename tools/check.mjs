// Measures the game against the bars in the README.
//   node tools/check.mjs            full run
//   node tools/check.mjs --quick    shorter runs (used by mutants.mjs)
// Exit code 1 if any row FAILs. KNOWN GAP rows are measured but don't fail.
import { simulate, wanderBot } from './netsim.mjs';
import { Room } from '../server/room.js';
import { createWorld, addPlayer, step, worldHash, spawnZombieAt, DAY_TICKS, TICK_HZ, F_FIRE, GUN_COOLDOWN } from '../shared/sim.js';
import { encodeSnapshot, decodeSnapshot, encodeInput, decodeInput } from '../shared/protocol.js';
import { makeRng } from '../shared/rng.js';
import { startServer } from '../server/index.js';

const quick = process.argv.includes('--quick');
const rows = [];
const row = (name, value, threshold, gap, measures, fmt = v => v.toFixed(3)) => {
  const ok = value <= threshold;
  rows.push({ name, result: ok ? 'PASS' : gap ? 'KNOWN GAP' : 'FAIL', value: fmt(value), threshold: String(threshold), measures });
};
const t0 = performance.now();

// determinism: the same seed and inputs give the same world, and replaying
// the server's input log rebuilds it exactly.
{
  const run = () => simulate({ seed: 11, bots: [wanderBot(1), wanderBot(2), wanderBot(3)], ms: quick ? 6000 : 15000 });
  const a = run(), b = run();
  const ha = worldHash(a.room.world), hb = worldHash(b.room.world);
  const w = createWorld(11);
  for (const p of a.room.world.players) addPlayer(w, p.id);
  const byTick = new Map();
  for (const [tick, id, inp] of a.room.log) {
    if (!byTick.has(tick)) byTick.set(tick, new Map());
    byTick.get(tick).set(id, inp);
  }
  while (w.tick < a.room.world.tick) step(w, byTick.get(w.tick) || new Map());
  const bad = (ha !== hb ? 1 : 0) + (worldHash(w) !== ha ? 1 : 0);
  row('determinism', bad, 0, false, 'runs out of 2 (rerun, replay from input log) that end on a different world hash', v => String(v));
}

// protocol: snapshots and inputs decode to exactly what was encoded.
{
  const rng = makeRng(5);
  let bad = 0, n = quick ? 40 : 200;
  for (let i = 0; i < n; i++) {
    const w = createWorld(rng.int(1, 1e9));
    for (let k = 1; k <= rng.int(1, 8); k++) {
      const p = addPlayer(w, k);
      p.x = Math.round(rng.next() * 140 * 256) / 256; p.hp = rng.int(0, 100); p.ammo = rng.int(0, 999); p.carrying = rng.int(-1, 5);
      p.yaw = Math.round((rng.next() * 6.28 - 3.14) * 1e4) / 1e4;
    }
    for (let k = 0; k < rng.int(0, 300); k++) spawnZombieAt(w, rng.next() * 140, rng.next() * 140).hp = rng.int(1, 100);
    for (let k = 0; k < 20; k++) w.boards[rng.int(0, w.boards.length - 1)] = rng.int(0, 100);
    w.night = rng.int(0, 60); w.phaseTick = rng.int(0, 5000); w.tick = rng.int(0, 1e6);
    const s = decodeSnapshot(encodeSnapshot(w, 12345));
    const same = s.tick === w.tick && s.night === w.night && s.ackSeq === 12345 &&
      s.players.every((p, j) => { const q = w.players[j]; return p.id === q.id && p.x === q.x && p.z === q.z && p.hp === q.hp && p.ammo === q.ammo && p.carrying === q.carrying && Math.abs(p.yaw - q.yaw) < 1e-9; }) &&
      s.zombies.length === w.zombies.length && s.zombies.every((z, j) => z.id === w.zombies[j].id && z.x === w.zombies[j].x && z.hp === w.zombies[j].hp) &&
      s.boards.length === [...w.boards].filter(Boolean).length;
    const inp = { seq: rng.int(1, 2 ** 31), mx: rng.int(-1, 1), mz: rng.int(-1, 1), flags: rng.int(0, 15), yaw: rng.next() * 6 - 3, pitch: rng.next() * 2 - 1 };
    const d = decodeInput(encodeInput(inp));
    if (!same || d.seq !== inp.seq || d.mx !== inp.mx || d.flags !== inp.flags || Math.abs(d.yaw - inp.yaw) > 6e-5) bad++;
  }
  row('protocol', bad / n, 0, false, `fraction of ${n} random worlds and inputs that don't survive encode/decode`);
}

// websocket: the real server over real sockets.
{
  const srv = await startServer({ port: 0, seed: 3, quiet: true });
  const { GameClient } = await import('../shared/client.js');
  const mk = () => new Promise((resolve, reject) => {
    const c = new GameClient('ws');
    const ws = new WebSocket(`ws://localhost:${srv.port}/ws`);
    ws.binaryType = 'arraybuffer';
    let snaps = 0;
    ws.onopen = () => ws.send(c.hello());
    ws.onmessage = e => { c.receive(new Uint8Array(e.data), performance.now()); snaps++; };
    ws.onerror = reject;
    resolve({ c, ws, get snaps() { return snaps; } });
  });
  const a = await mk(), b = await mk();
  await new Promise(r => setTimeout(r, 300));
  const startZ = a.c.me ? a.c.me.z : 0;
  const iv = setInterval(() => { if (a.c.me) a.ws.send(a.c.input({ mz: 1, yaw: 0 })); }, 50);
  await new Promise(r => setTimeout(r, 1500));
  clearInterval(iv);
  await new Promise(r => setTimeout(r, 300));
  const server = srv.room.world.players.find(p => p.id === a.c.id);
  const problems = [
    a.snaps < 20, b.snaps < 20, !a.c.me, !b.c.me,
    !server || server.z > startZ - 1,                         // walked north
    !b.c.last || b.c.last.players.length !== 2,               // b sees both
  ].filter(Boolean).length;
  a.ws.close(); b.ws.close();
  await srv.close();
  row('websocket', problems, 0, false, 'problems in a 2 s game over real sockets (snapshots, join, movement, seeing each other)', v => String(v));
}

// prediction: how often the client has to snap the local player back.
const predict = (net, ms) => {
  const r = simulate({ seed: 4, bots: [wanderBot(10), wanderBot(11), wanderBot(12), wanderBot(13)], net, ms });
  let n = 0, bad = 0, worst = 0;
  for (const p of r.peers) for (const c of p.client.corrections) { n++; if (c > 1e-6) bad++; worst = Math.max(worst, c); }
  return { frac: bad / n, worst };
};
{
  const lan = predict({}, quick ? 5000 : 15000);
  row('predict-lan', lan.frac, 0, false, `fraction of snapshots that move the local player, no lag (worst ${(lan.worst * 100).toFixed(1)} cm)`);
  const wan = predict({ latency: 60, jitter: 40, spike: 0.02 }, quick ? 5000 : 30000);
  row('predict-wan', wan.frac, 0, true, `same at 60 ms + 0-40 ms jitter + 2% 200 ms stalls (worst ${(wan.worst * 100).toFixed(1)} cm)`);
}

// lag compensation: bots aim dead centre at the zombie they see and fire.
// The fraction the server counts as a miss.
{
  const aimBot = k => {
    let cd = 0;
    return (client, now) => {
      const v = client.view(now);
      const me = client.me;
      const zs = v.zombies.slice().sort((a, b) => a.id - b.id);
      if (!zs.length) return { yaw: 0 };
      const z = zs[k % zs.length];
      const yaw = Math.atan2(z.x - me.x, -(z.z - me.z));
      let flags = 0;
      const t = client.last.tick % 60; // the ring is reset every 60 ticks, skip the jump
      if (cd-- <= 0 && t > 12 && t < 55) { flags = F_FIRE; cd = GUN_COOLDOWN + 1; }
      return { yaw, flags };
    };
  };
  let shots = 0, hits = 0, lan = '';
  for (const lat of [0, 100]) {
    const r = simulate({
      seed: 6, bots: [aimBot(0), aimBot(1), aimBot(2), aimBot(3)], net: { latency: lat, jitter: 0 }, ms: quick ? 8000 : 20000,
      hooks: {
        setup(room) {
          const w = room.world;
          w.phase = 'night'; w.night = 1; w.phaseTick = 0; w.spawnLeft = 0;
        },
        beforeTick(room) {
          // Every 3 s put 6 zombies back on a ring 9 m out, inside the clearing, so they're always walking in.
          const w = room.world;
          if (w.tick % 60 === 0) {
            const { x, z } = w.map.car;
            w.zombies = [];
            for (let i = 0; i < 6; i++) { const a = i * 1.047 + w.tick * 0.01; spawnZombieAt(w, x + Math.cos(a) * 9, z + Math.sin(a) * 9); }
          }
          for (const p of w.players) { p.hp = 100; p.ammo = 90; }
          for (const z of w.zombies) z.hp = 100;
          w.phaseTick = 0;
        },
      },
    });
    const st = r.room.world.stats;
    if (lat > 0) { shots = st.shots; hits = st.hits; } else lan = (1 - st.hits / st.shots).toFixed(3);
  }
  row('lagcomp', shots ? 1 - hits / shots : 1, 0.01, true, `fraction of ${shots} on-target shots the server misses at 100 ms each way, ${lan} with no lag (bots aim at the zombie they see)`);
}

// horde: server time per tick with a big horde on the map.
{
  const w = createWorld(8);
  for (let k = 1; k <= 4; k++) addPlayer(w, k);
  w.phase = 'night'; w.night = 5; w.spawnLeft = 0;
  const rng = makeRng(2);
  const N = 2000;
  for (let i = 0; i < N; i++) {
    const [cx, cz] = w.map.spawns[rng.int(0, w.map.spawns.length - 1)];
    spawnZombieAt(w, (cx + 0.5) * 2, (cz + 0.5) * 2);
  }
  const ticks = quick ? 10 : 40;
  for (let i = 0; i < 3; i++) step(w, new Map());
  const s = performance.now();
  for (let i = 0; i < ticks; i++) { for (const p of w.players) p.hp = 100; step(w, new Map()); }
  const ms = (performance.now() - s) / ticks;
  row('horde', ms, 4, true, `ms per server tick with ${N} zombies and 4 players (budget is 50 ms for the whole server)`, v => v.toFixed(1));
}

// bandwidth: bytes per second to each client on a busy night.
{
  const w = createWorld(9);
  for (let k = 1; k <= 4; k++) addPlayer(w, k);
  const rng = makeRng(3);
  for (let i = 0; i < 300; i++) spawnZombieAt(w, 20 + rng.next() * 100, 20 + rng.next() * 100);
  const bytes = encodeSnapshot(w, 1).byteLength * TICK_HZ;
  row('bandwidth', bytes, 16000, true, 'bytes per second to each client with 300 zombies out', v => String(v));
}

const pad = (s, n) => String(s).padEnd(n);
console.log(`${pad('check', 13)}${pad('result', 11)}${pad('value', 10)}${pad('threshold', 10)}measures`);
for (const r of rows) console.log(`${pad(r.name, 13)}${pad(r.result, 11)}${pad(r.value, 10)}${pad(r.threshold, 10)}${r.measures}`);
const failed = rows.filter(r => r.result === 'FAIL').length, gaps = rows.filter(r => r.result === 'KNOWN GAP').length;
console.log(`\n${failed} failed, ${gaps} known gaps (${((performance.now() - t0) / 1000).toFixed(1)} s)`);
process.exit(failed ? 1 : 0);
