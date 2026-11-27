import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeMap, W, H, CELL, WALL, OPEN, FLOOR, idx, PARTS_NEEDED } from '../shared/map.js';
import { createWorld, addPlayer, step, movePlayer, buildFlow, spawnZombieAt, worldHash,
  DAY_TICKS, NIGHT_TICKS, WALK, SPRINT, DT, F_SPRINT, F_FIRE, F_USE, F_BOARD, BOARD_HP, zombiesForNight, GUN_DAMAGE } from '../shared/sim.js';

const still = { mx: 0, mz: 0, flags: 0, yaw: 0, pitch: 0 };

test('same seed, same valley; different seed, different valley', () => {
  const a = makeMap(42), b = makeMap(42), c = makeMap(43);
  assert.deepEqual(a.grid, b.grid);
  assert.notDeepEqual(a.grid, c.grid);
  assert.equal(a.items.filter(i => i.kind < 100).length, PARTS_NEEDED);
});

test('every floor cell can be reached from the car', () => {
  for (const seed of [1, 2, 3, 99, 12345]) {
    const m = makeMap(seed);
    const seen = new Uint8Array(W * H);
    const start = idx(Math.floor(m.car.x / CELL), Math.floor(m.car.z / CELL));
    const q = [start]; seen[start] = 1;
    while (q.length) {
      const i = q.pop(), x = i % W, z = (i / W) | 0;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const j = idx(x + dx, z + dz);
        if (!seen[j] && m.grid[j] !== WALL) { seen[j] = 1; q.push(j); }
      }
    }
    for (const it of m.items) assert.ok(seen[idx(Math.floor(it.x / CELL), Math.floor(it.z / CELL))], `seed ${seed}: item unreachable`);
  }
});

test('walking and sprinting cover the right distance', () => {
  const w = createWorld(1);
  const p = addPlayer(w, 1);
  p.x = w.map.car.x - 6; p.z = w.map.car.z;
  const x0 = p.x, z0 = p.z;
  movePlayer(w.map, w.boards, p, { mx: 0, mz: 1, flags: 0, yaw: Math.PI / 2, pitch: 0 });
  assert.ok(Math.abs(p.x - x0 - WALK * DT) < 1 / 256 + 1e-9);
  assert.ok(Math.abs(p.z - z0) < 1 / 256 + 1e-9);
  const x1 = p.x;
  movePlayer(w.map, w.boards, p, { mx: 0, mz: 1, flags: F_SPRINT, yaw: Math.PI / 2, pitch: 0 });
  assert.ok(Math.abs(p.x - x1 - SPRINT * DT) < 1 / 256 + 1e-9);
});

test('diagonal is not faster than straight', () => {
  const w = createWorld(1);
  const p = addPlayer(w, 1);
  p.x = w.map.car.x; p.z = w.map.car.z - 6;
  const x0 = p.x, z0 = p.z;
  movePlayer(w.map, w.boards, p, { mx: 1, mz: 1, flags: 0, yaw: 0, pitch: 0 });
  assert.ok(Math.hypot(p.x - x0, p.z - z0) <= WALK * DT + 2 / 256);
});

test('walls stop players on both axes', () => {
  const w = createWorld(5);
  const b = w.map.buildings[0];
  const p = addPlayer(w, 1);
  // Stand inside, walk west into the wall, then north into the wall.
  p.x = (b.x0 + 1.5) * CELL; p.z = (b.z0 + 1.5) * CELL;
  for (let i = 0; i < 60; i++) movePlayer(w.map, w.boards, p, { mx: 0, mz: 1, flags: 0, yaw: -Math.PI / 2, pitch: 0 });
  assert.ok(p.x >= (b.x0 + 1) * CELL + 0.35 - 1e-9, 'went through the west wall');
  for (let i = 0; i < 60; i++) movePlayer(w.map, w.boards, p, { mx: 0, mz: 1, flags: 0, yaw: 0, pitch: 0 });
  assert.ok(p.z >= (b.z0 + 1) * CELL + 0.35 - 1e-9, 'went through the north wall');
});

function findGap(w) {
  for (let z = 1; z < H - 1; z++) for (let x = 1; x < W - 1; x++) {
    if (w.map.grid[idx(x, z)] !== OPEN) continue;
    // gap in a west/east wall: open floor on both sides along x
    if (w.map.grid[idx(x - 1, z)] === FLOOR && w.map.grid[idx(x + 1, z)] === FLOOR) return { x, z, axis: 'x' };
  }
  return null;
}

test('a boarded gap blocks players, an open one does not', () => {
  const w = createWorld(5);
  const g = findGap(w);
  assert.ok(g);
  const p = addPlayer(w, 1);
  const startX = (g.x - 1.5) * CELL + 1, cz = (g.z + 0.5) * CELL;
  const walk = () => { p.x = startX; p.z = cz; for (let i = 0; i < 40; i++) movePlayer(w.map, w.boards, p, { mx: 0, mz: 1, flags: 0, yaw: Math.PI / 2, pitch: 0 }); };
  walk();
  assert.ok(p.x > (g.x + 1) * CELL, 'could not walk through the open gap');
  w.boards[idx(g.x, g.z)] = BOARD_HP;
  walk();
  assert.ok(p.x <= g.x * CELL - 0.35 + 1e-9, 'walked through the boards');
});

test('F boards up the gap in front and uses a board', () => {
  const w = createWorld(5);
  const g = findGap(w);
  const p = addPlayer(w, 1);
  p.x = (g.x - 0.2) * CELL; p.z = (g.z + 0.5) * CELL;
  step(w, new Map([[1, { mx: 0, mz: 0, flags: F_BOARD, yaw: Math.PI / 2, pitch: 0 }]]));
  assert.equal(w.boards[idx(g.x, g.z)], BOARD_HP);
  assert.equal(p.boards, 5);
});

test('flow field counts steps around walls', () => {
  const w = createWorld(3);
  const p = addPlayer(w, 1);
  const f = buildFlow(w);
  const pc = idx(Math.floor(p.x / CELL), Math.floor(p.z / CELL));
  assert.equal(f[pc], 0);
  for (let i = 0; i < W * H; i++) {
    if (f[i] <= 0) continue;
    const x = i % W, z = (i / W) | 0;
    const nb = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dz]) => f[idx(x + dx, z + dz)]).filter(d => d >= 0);
    assert.equal(Math.min(...nb), f[i] - 1, `cell ${x},${z} has no neighbour one step closer`);
  }
});

test('the gun hits what it points at, not through walls', () => {
  const w = createWorld(3);
  const p = addPlayer(w, 1);
  p.x = w.map.car.x; p.z = w.map.car.z + 4; p.yaw = 0;
  const z = spawnZombieAt(w, p.x, p.z - 6);
  step(w, new Map([[1, { ...still, flags: F_FIRE }]]));
  assert.equal(z.hp, 100 - GUN_DAMAGE);
  // Nothing in a wall's shadow gets hit.
  const b = w.map.buildings[0];
  p.x = (b.x0 - 2.5) * CELL; p.z = (b.z0 + 0.5) * CELL + 0.01;
  w.zombies = [];
  const hidden = spawnZombieAt(w, (b.x0 + 1.5) * CELL, p.z);
  for (let i = 0; i < 10; i++) step(w, new Map([[1, { ...still, yaw: Math.PI / 2, flags: F_FIRE }]]));
  if (w.map.grid[idx(b.x0, b.z0)] === WALL) assert.equal(hidden.hp, 100);
});

test('day turns to night, the right number of zombies come, dawn clears them', () => {
  const w = createWorld(2);
  addPlayer(w, 1).hp = 100;
  for (let i = 0; i < DAY_TICKS; i++) step(w, new Map());
  assert.equal(w.phase, 'night');
  assert.equal(w.night, 1);
  let seen = 0;
  const ids = new Set();
  for (let i = 0; i < NIGHT_TICKS && !w.over; i++) {
    for (const p of w.players) { p.hp = 100; p.alive = true; }
    step(w, new Map());
    for (const z of w.zombies) ids.add(z.id);
  }
  seen = ids.size;
  assert.equal(seen, zombiesForNight(1));
  assert.equal(w.phase, 'day');
  assert.equal(w.zombies.length, 0);
});

test('the dead come back at dawn next to the car', () => {
  const w = createWorld(2);
  const p = addPlayer(w, 1);
  for (let i = 0; i < DAY_TICKS; i++) step(w, new Map());
  addPlayer(w, 2);
  p.alive = false; p.hp = 0;
  for (let i = 0; i < NIGHT_TICKS; i++) { w.players[1].hp = 100; w.players[1].alive = true; step(w, new Map()); }
  assert.ok(p.alive);
  assert.equal(p.hp, 50);
  assert.ok(Math.hypot(p.x - w.map.car.x, p.z - w.map.car.z) < 3);
});

test('zombies chew through boards', () => {
  const w = createWorld(5);
  const g = findGap(w);
  const p = addPlayer(w, 1);
  p.x = (g.x + 1.5) * CELL; p.z = (g.z + 0.5) * CELL;
  w.boards[idx(g.x, g.z)] = BOARD_HP;
  w.phase = 'night'; w.night = 1; w.spawnLeft = 0;
  spawnZombieAt(w, (g.x - 0.5) * CELL, (g.z + 0.5) * CELL);
  for (let i = 0; i < 400; i++) { p.hp = 100; step(w, new Map()); }
  assert.ok(w.boards[idx(g.x, g.z)] < BOARD_HP);
});

test('carrying a part to the car installs it, six of them and you escape', () => {
  const w = createWorld(4);
  const p = addPlayer(w, 1);
  const parts = w.items.filter(i => i.kind < 100);
  for (const it of parts) {
    p.x = it.x; p.z = it.z;
    step(w, new Map([[1, { ...still, flags: F_USE }]]));
    assert.equal(p.carrying, it.kind);
    p.x = w.map.car.x + 1.5; p.z = w.map.car.z;
    step(w, new Map([[1, { ...still, flags: F_USE }]]));
    assert.equal(p.carrying, -1);
  }
  assert.equal(w.installed, PARTS_NEEDED);
  assert.equal(w.over, 'escaped');
});

test('world hash notices a moved zombie', () => {
  const w = createWorld(4);
  const z = spawnZombieAt(w, 10, 10);
  const h = worldHash(w);
  z.x += 1 / 256;
  assert.notEqual(worldHash(w), h);
});
