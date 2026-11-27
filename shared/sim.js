// The authoritative game simulation. The server runs step() 20 times a
// second. The client runs movePlayer() on its own inputs to predict where it
// is before the server answers, so movePlayer has to give the server's answer
// bit for bit given the same position, input and boards.
import { makeRng } from './rng.js';
import { makeMap, solidAt, idx, CELL, W, H, OPEN, PARTS_NEEDED } from './map.js';

export const TICK_HZ = 20;
export const DT = 1 / TICK_HZ;
export const DAY_TICKS = 60 * TICK_HZ;
export const NIGHT_TICKS = 90 * TICK_HZ;
export const PLAYER_R = 0.35;
export const ZOMBIE_R = 0.4;
export const WALK = 4.0, SPRINT = 6.5;
export const GUN_RANGE = 30, GUN_DAMAGE = 35, GUN_COOLDOWN = 5;
export const BOARD_HP = 100;
export const Q = 256; // positions are kept on a 1/256 m grid so snapshots carry them exactly

// Input flags
export const F_SPRINT = 1, F_FIRE = 2, F_USE = 4, F_BOARD = 8;

export function quant(v) { return Math.round(v * Q) / Q; }
export function quantAngle(a) { return Math.round(a * 10000) / 10000; }

export function createWorld(seed) {
  const map = makeMap(seed);
  return {
    seed, map, tick: 0,
    phase: 'day', night: 0, phaseTick: 0,
    players: [], zombies: [], nextZombieId: 1,
    boards: new Uint8Array(W * H),
    items: map.items.map(it => ({ ...it })),
    installed: 0,
    over: null,
    rng: makeRng(seed),
    flow: null, flowTick: -1,
    spawnLeft: 0,
    stats: { shots: 0, hits: 0, kills: 0 },
  };
}

export function addPlayer(world, id) {
  const a = (id * 2.399) % (Math.PI * 2);
  const p = {
    id, x: quant(world.map.car.x + Math.cos(a) * 3), z: quant(world.map.car.z + Math.sin(a) * 3),
    yaw: 0, pitch: 0, hp: 100, alive: true, ammo: 90, boards: 6, carrying: -1,
    cooldown: 0, attackCd: 0,
  };
  world.players.push(p);
  world.players.sort((a, b) => a.id - b.id);
  return p;
}

export function removePlayer(world, id) {
  world.players = world.players.filter(p => p.id !== id);
}

function forward(yaw) { return [Math.sin(yaw), -Math.cos(yaw)]; }

// Push a circle at (x, z) out of solid cells along one axis.
function collideAxis(map, boards, x, z, r, axis, delta) {
  if (axis === 0) {
    const nx = x + delta;
    const cz0 = Math.floor((z - r) / CELL), cz1 = Math.floor((z + r - 1e-9) / CELL);
    if (delta > 0) {
      const cx = Math.floor((nx + r) / CELL);
      for (let cz = cz0; cz <= cz1; cz++) if (solidAt(map, boards, cx, cz)) return cx * CELL - r;
    } else if (delta < 0) {
      const cx = Math.floor((nx - r) / CELL);
      for (let cz = cz0; cz <= cz1; cz++) if (solidAt(map, boards, cx, cz)) return (cx + 1) * CELL + r;
    }
    return nx;
  } else {
    const nz = z + delta;
    const cx0 = Math.floor((x - r) / CELL), cx1 = Math.floor((x + r - 1e-9) / CELL);
    if (delta > 0) {
      const cz = Math.floor((nz + r) / CELL);
      for (let cx = cx0; cx <= cx1; cx++) if (solidAt(map, boards, cx, cz)) return cz * CELL - r;
    } else if (delta < 0) {
      const cz = Math.floor((nz - r) / CELL);
      for (let cx = cx0; cx <= cx1; cx++) if (solidAt(map, boards, cx, cz)) return (cz + 1) * CELL + r;
    }
    return nz;
  }
}

// Moves a player one tick. Pure: same in, same out, on server and client.
export function movePlayer(map, boards, p, input) {
  p.yaw = quantAngle(input.yaw);
  p.pitch = quantAngle(input.pitch);
  if (!p.alive) return;
  let mx = input.mx, mz = input.mz;
  if (mx === 0 && mz === 0) return;
  const len = Math.hypot(mx, mz);
  mx /= len; mz /= len;
  const [fx, fz] = forward(p.yaw);
  const rx = -fz, rz = fx;
  const speed = (input.flags & F_SPRINT) ? SPRINT : WALK;
  const dx = (fx * mz + rx * mx) * speed * DT;
  const dz = (fz * mz + rz * mx) * speed * DT;
  p.x = quant(collideAxis(map, boards, p.x, p.z, PLAYER_R, 0, dx));
  p.z = quant(collideAxis(map, boards, p.x, p.z, PLAYER_R, 1, dz));
}

// Distance to the first wall along a ray, sampled every 10 cm.
function wallDistance(world, x, z, dx, dz, max) {
  for (let t = 0; t < max; t += 0.1) {
    const cx = Math.floor((x + dx * t) / CELL), cz = Math.floor((z + dz * t) / CELL);
    if (solidAt(world.map, world.boards, cx, cz)) return t;
  }
  return max;
}

// Hitscan against the zombies as they are on the server right now.
export function fire(world, p) {
  const [dx, dz] = forward(p.yaw);
  const wall = wallDistance(world, p.x, p.z, dx, dz, GUN_RANGE);
  let best = null, bestT = wall;
  for (const zb of world.zombies) {
    const ox = zb.x - p.x, oz = zb.z - p.z;
    const t = ox * dx + oz * dz;
    if (t < 0 || t > bestT) continue;
    const px = ox - dx * t, pz = oz - dz * t;
    if (px * px + pz * pz <= ZOMBIE_R * ZOMBIE_R) { best = zb; bestT = t; }
  }
  world.stats.shots++;
  if (best) {
    world.stats.hits++;
    best.hp -= GUN_DAMAGE;
    if (best.hp <= 0) world.stats.kills++;
  }
  return best;
}

function facingCell(p, dist) {
  const [fx, fz] = forward(p.yaw);
  return [Math.floor((p.x + fx * dist) / CELL), Math.floor((p.z + fz * dist) / CELL)];
}

function act(world, p, input) {
  if (!p.alive) return;
  if (p.cooldown > 0) p.cooldown--;
  if ((input.flags & F_FIRE) && p.cooldown === 0 && p.ammo > 0) {
    p.ammo--; p.cooldown = GUN_COOLDOWN;
    fire(world, p);
  }
  if (input.flags & F_USE) {
    const car = world.map.car;
    if (p.carrying >= 0 && Math.hypot(p.x - car.x, p.z - car.z) < 3.5) {
      p.carrying = -1;
      world.installed++;
    } else if (p.carrying < 0) {
      for (let i = 0; i < world.items.length; i++) {
        const it = world.items[i];
        if (Math.hypot(it.x - p.x, it.z - p.z) < 1.6) {
          if (it.kind === 100) p.boards += 3; else p.carrying = it.kind;
          world.items.splice(i, 1);
          break;
        }
      }
    }
  }
  if ((input.flags & F_BOARD) && p.boards > 0) {
    for (const d of [1.2, 2.0]) {
      const [cx, cz] = facingCell(p, d);
      if (cx < 0 || cz < 0 || cx >= W || cz >= H) break;
      const i = idx(cx, cz);
      if (world.map.grid[i] === OPEN && world.boards[i] === 0) {
        // Don't board a gap someone is standing in.
        const cxm = (cx + 0.5) * CELL, czm = (cz + 0.5) * CELL;
        const blocked = world.players.some(q => Math.abs(q.x - cxm) < CELL / 2 + PLAYER_R && Math.abs(q.z - czm) < CELL / 2 + PLAYER_R);
        if (!blocked) { world.boards[i] = BOARD_HP; p.boards--; }
        break;
      }
    }
  }
}

// Distance field over the grid from every living player. Boarded gaps count
// as passable so the horde goes and beats on them.
export function buildFlow(world) {
  const dist = new Int32Array(W * H).fill(-1);
  const q = new Int32Array(W * H);
  let head = 0, tail = 0;
  for (const p of world.players) {
    if (!p.alive) continue;
    const i = idx(Math.floor(p.x / CELL), Math.floor(p.z / CELL));
    if (dist[i] < 0) { dist[i] = 0; q[tail++] = i; }
  }
  while (head < tail) {
    const i = q[head++];
    const cx = i % W, cz = (i / W) | 0;
    for (const [ox, oz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = cx + ox, nz = cz + oz;
      if (nx < 0 || nz < 0 || nx >= W || nz >= H) continue;
      const j = idx(nx, nz);
      if (dist[j] >= 0 || world.map.grid[j] === 1) continue;
      dist[j] = dist[i] + 1;
      q[tail++] = j;
    }
  }
  return dist;
}

export function zombieSpeed(night) { return 2.2 + 0.15 * night; }
export function zombiesForNight(night) { return 10 + 14 * night; }

function spawnZombie(world, cx, cz) {
  const zb = {
    id: world.nextZombieId++, x: quant((cx + 0.5) * CELL), z: quant((cz + 0.5) * CELL),
    hp: 100, attackCd: 0,
  };
  world.zombies.push(zb);
  return zb;
}

export function spawnZombieAt(world, x, z) {
  const zb = spawnZombie(world, 0, 0);
  zb.x = quant(x); zb.z = quant(z);
  return zb;
}

function stepZombies(world) {
  if (world.tick - world.flowTick >= 10 || !world.flow) {
    world.flow = buildFlow(world);
    world.flowTick = world.tick;
  }
  const flow = world.flow;
  const speed = zombieSpeed(world.night) * DT;
  const zs = world.zombies;
  for (const zb of zs) {
    if (zb.attackCd > 0) zb.attackCd--;
    // Bite whoever is in reach.
    let bit = false;
    for (const p of world.players) {
      if (!p.alive) continue;
      if (Math.hypot(p.x - zb.x, p.z - zb.z) < PLAYER_R + ZOMBIE_R + 0.25) {
        if (zb.attackCd === 0) {
          p.hp -= 15; zb.attackCd = 20;
          if (p.hp <= 0) { p.hp = 0; p.alive = false; if (p.carrying >= 0) { world.items.push({ kind: p.carrying, x: p.x, z: p.z }); p.carrying = -1; } }
        }
        bit = true;
        break;
      }
    }
    if (bit) continue;
    const cx = Math.floor(zb.x / CELL), cz = Math.floor(zb.z / CELL);
    const here = flow[idx(cx, cz)];
    let tx = zb.x, tz = zb.z, best = here < 0 ? 1e9 : here, target = -1;
    for (const [ox, oz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = cx + ox, nz = cz + oz;
      if (nx < 0 || nz < 0 || nx >= W || nz >= H) continue;
      const d = flow[idx(nx, nz)];
      if (d >= 0 && d < best) { best = d; tx = (nx + 0.5) * CELL; tz = (nz + 0.5) * CELL; target = idx(nx, nz); }
    }
    if (here === 0) {
      // Same cell as a player: go straight for the closest one.
      let bd = 1e9;
      for (const p of world.players) {
        if (!p.alive) continue;
        const d = Math.hypot(p.x - zb.x, p.z - zb.z);
        if (d < bd) { bd = d; tx = p.x; tz = p.z; }
      }
    }
    // A boarded gap in the way gets hit instead of walked through.
    if (target >= 0 && world.boards[target] > 0) {
      const dist = Math.max(Math.abs(tx - zb.x), Math.abs(tz - zb.z));
      if (dist < CELL / 2 + ZOMBIE_R + 0.1) {
        if (zb.attackCd === 0) {
          world.boards[target] = Math.max(0, world.boards[target] - 12);
          zb.attackCd = 20;
        }
        continue;
      }
    }
    let dx = tx - zb.x, dz = tz - zb.z;
    const len = Math.hypot(dx, dz);
    if (len > 1e-6) { dx = dx / len * speed; dz = dz / len * speed; }
    zb.x = quant(collideAxis(world.map, world.boards, zb.x, zb.z, ZOMBIE_R, 0, dx));
    zb.z = quant(collideAxis(world.map, world.boards, zb.x, zb.z, ZOMBIE_R, 1, dz));
  }
  // Keep them from stacking into one point: every pair pushes apart.
  for (let i = 0; i < zs.length; i++) {
    const a = zs[i];
    for (let j = i + 1; j < zs.length; j++) {
      const b = zs[j];
      const dx = b.x - a.x, dz = b.z - a.z;
      const d2 = dx * dx + dz * dz;
      const min = ZOMBIE_R * 2;
      if (d2 < min * min && d2 > 1e-9) {
        const d = Math.sqrt(d2), push = (min - d) / 2;
        const ux = dx / d * push, uz = dz / d * push;
        a.x = quant(collideAxis(world.map, world.boards, a.x, a.z, ZOMBIE_R, 0, -ux));
        a.z = quant(collideAxis(world.map, world.boards, a.x, a.z, ZOMBIE_R, 1, -uz));
        b.x = quant(collideAxis(world.map, world.boards, b.x, b.z, ZOMBIE_R, 0, ux));
        b.z = quant(collideAxis(world.map, world.boards, b.x, b.z, ZOMBIE_R, 1, uz));
      }
    }
  }
}

// One server tick. inputs: Map of player id -> input for this tick (or none).
export function step(world, inputs) {
  if (world.over) return;
  for (const p of world.players) {
    const input = inputs.get(p.id);
    if (!input) continue;
    movePlayer(world.map, world.boards, p, input);
    act(world, p, input);
  }

  if (world.phase === 'night') {
    if (world.spawnLeft > 0 && world.phaseTick % 8 === 0 && world.map.spawns.length) {
      const [cx, cz] = world.map.spawns[Math.floor(world.rng.next() * world.map.spawns.length)];
      spawnZombie(world, cx, cz);
      world.spawnLeft--;
    }
    stepZombies(world);
  }
  world.zombies = world.zombies.filter(z => z.hp > 0);

  world.phaseTick++;
  if (world.phase === 'day' && world.phaseTick >= DAY_TICKS) {
    world.phase = 'night'; world.night++; world.phaseTick = 0;
    world.spawnLeft = zombiesForNight(world.night);
    world.flow = null;
  } else if (world.phase === 'night' && world.phaseTick >= NIGHT_TICKS) {
    world.phase = 'day'; world.phaseTick = 0;
    world.zombies = [];
    for (const p of world.players) {
      if (!p.alive) {
        p.alive = true; p.hp = 50;
        p.x = quant(world.map.car.x); p.z = quant(world.map.car.z + 2.5);
      }
    }
  }

  if (world.installed >= PARTS_NEEDED) world.over = 'escaped';
  else if (world.phase === 'night' && world.players.length && world.players.every(p => !p.alive)) world.over = 'overrun';
  world.tick++;
}

// FNV-1a over everything that matters, for replay and determinism checks.
export function worldHash(world) {
  let h = 0x811c9dc5;
  const mix = v => { h ^= v & 0xffffffff; h = Math.imul(h, 0x01000193) >>> 0; };
  mix(world.tick); mix(world.night); mix(world.phaseTick); mix(world.installed);
  for (const p of world.players) {
    mix(p.id); mix(Math.round(p.x * Q)); mix(Math.round(p.z * Q)); mix(p.hp); mix(p.ammo); mix(p.boards); mix(p.carrying);
  }
  for (const z of world.zombies) { mix(z.id); mix(Math.round(z.x * Q)); mix(Math.round(z.z * Q)); mix(z.hp); }
  for (let i = 0; i < world.boards.length; i++) if (world.boards[i]) { mix(i); mix(world.boards[i]); }
  for (const it of world.items) { mix(it.kind); mix(Math.round(it.x * Q)); mix(Math.round(it.z * Q)); }
  return h >>> 0;
}
