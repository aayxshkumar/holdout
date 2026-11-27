// The valley: a grid of 2 m cells. Buildings are rings of wall with door and
// window gaps (OPEN cells) that players can board up. The car sits in a
// clearing in the middle.
import { makeRng } from './rng.js';

export const CELL = 2;
export const W = 72, H = 72;
export const FLOOR = 0, WALL = 1, OPEN = 2;
export const PARTS_NEEDED = 6;
export const PART_NAMES = ['battery', 'fuel can', 'fan belt', 'spark plugs', 'radiator hose', 'tyre'];

export function idx(cx, cz) { return cz * W + cx; }

export function makeMap(seed) {
  const rng = makeRng(seed ^ 0x9e3779b9);
  const grid = new Uint8Array(W * H);
  for (let x = 0; x < W; x++) { grid[idx(x, 0)] = WALL; grid[idx(x, H - 1)] = WALL; }
  for (let z = 0; z < H; z++) { grid[idx(0, z)] = WALL; grid[idx(W - 1, z)] = WALL; }

  const carCx = W >> 1, carCz = H >> 1;
  const taken = [{ x0: carCx - 5, z0: carCz - 5, x1: carCx + 5, z1: carCz + 5 }];
  const buildings = [];
  for (let tries = 0; tries < 400 && buildings.length < 14; tries++) {
    const w = rng.int(5, 9), h = rng.int(5, 8);
    const x0 = rng.int(3, W - w - 4), z0 = rng.int(3, H - h - 4);
    const x1 = x0 + w - 1, z1 = z0 + h - 1;
    if (taken.some(t => x0 <= t.x1 + 2 && x1 >= t.x0 - 2 && z0 <= t.z1 + 2 && z1 >= t.z0 - 2)) continue;
    taken.push({ x0, z0, x1, z1 });
    const edge = [];
    for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
      const onEdge = x === x0 || x === x1 || z === z0 || z === z1;
      if (onEdge) {
        grid[idx(x, z)] = WALL;
        const corner = (x === x0 || x === x1) && (z === z0 || z === z1);
        if (!corner) edge.push([x, z]);
      }
    }
    const gaps = rng.int(2, 4);
    for (let g = 0; g < gaps; g++) {
      const [gx, gz] = rng.pick(edge);
      grid[idx(gx, gz)] = OPEN;
    }
    const interior = [];
    for (let x = x0 + 1; x < x1; x++) for (let z = z0 + 1; z < z1; z++) interior.push([x, z]);
    buildings.push({ x0, z0, x1, z1, interior });
  }

  // Parts go in the buildings, at most one per building, far ones first.
  const byDist = buildings.slice().sort((a, b) =>
    (Math.hypot(b.x0 - carCx, b.z0 - carCz)) - (Math.hypot(a.x0 - carCx, a.z0 - carCz)));
  const items = [];
  for (let i = 0; i < PARTS_NEEDED && i < byDist.length; i++) {
    const [cx, cz] = rng.pick(byDist[i].interior);
    items.push({ kind: i, x: (cx + 0.5) * CELL, z: (cz + 0.5) * CELL });
  }
  // Plank piles in the rest of the buildings.
  for (let i = PARTS_NEEDED; i < byDist.length; i++) {
    const [cx, cz] = rng.pick(byDist[i].interior);
    items.push({ kind: 100, x: (cx + 0.5) * CELL, z: (cz + 0.5) * CELL });
  }

  const spawns = [];
  for (let x = 1; x < W - 1; x++) for (const z of [1, H - 2]) if (grid[idx(x, z)] === FLOOR) spawns.push([x, z]);
  for (let z = 2; z < H - 2; z++) for (const x of [1, W - 2]) if (grid[idx(x, z)] === FLOOR) spawns.push([x, z]);

  return {
    seed, grid, buildings, items, spawns,
    car: { x: (carCx + 0.5) * CELL, z: (carCz + 0.5) * CELL },
  };
}

// Solid for movement: walls always, OPEN cells only while boarded.
export function solidAt(map, boards, cx, cz) {
  if (cx < 0 || cz < 0 || cx >= W || cz >= H) return true;
  const c = map.grid[idx(cx, cz)];
  if (c === WALL) return true;
  if (c === OPEN && boards[idx(cx, cz)] > 0) return true;
  return false;
}
