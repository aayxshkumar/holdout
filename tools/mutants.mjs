// Plants one bug at a time in a copy of the repo and reports whether the
// unit tests or check.mjs --quick notice. A bug that gets through means a
// rule nothing is checking.
//   node tools/mutants.mjs [name ...]
import { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export const MUTANTS = [
  ['sprint-ignored', 'shared/sim.js', '(input.flags & F_SPRINT) ? SPRINT : WALK', '(input.flags & F_SPRINT) ? WALK : WALK'],
  ['south-walls-ignored', 'shared/sim.js', 'if (solidAt(map, boards, cx, cz)) return cz * CELL - r;', 'if (solidAt(map, boards, cx, cz)) return nz;'],
  ['diagonal-fast', 'shared/sim.js', 'mx /= len; mz /= len;', ''],
  ['boards-not-solid', 'shared/map.js', 'if (c === OPEN && boards[idx(cx, cz)] > 0) return true;', ''],
  ['boards-unbreakable', 'shared/sim.js', 'world.boards[target] - 12', 'world.boards[target] - 0'],
  ['flow-misses-north', 'shared/sim.js', 'for (const [ox, oz] of [[1, 0], [-1, 0], [0, 1], [0, -1]])', 'for (const [ox, oz] of [[1, 0], [-1, 0], [0, 1]])'],
  ['zombie-hp-halved-on-wire', 'shared/protocol.js', 'v.setUint8(o, Math.max(0, z.hp)); o += 1;', 'v.setUint8(o, Math.max(0, z.hp) >> 1); o += 1;'],
  ['no-replay-after-reconcile', 'shared/client.js', 'for (const inp of this.pending) movePlayer(this.map, this.boards, me, inp);', ''],
  ['bad-unmask', 'server/ws.js', 'payload[i] ^= mask[i & 3];', 'payload[i] ^= mask[i & 1];'],
  ['ack-one-behind', 'server/room.js', 'if (c.latest.seq > c.ackSeq) c.ackSeq = c.latest.seq;', 'if (c.latest.seq > c.ackSeq) c.ackSeq = c.latest.seq - 1;'],
  ['respawn-full-hp', 'shared/sim.js', 'p.alive = true; p.hp = 50;', 'p.alive = true; p.hp = 100;'],
  ['interp-200ms', 'shared/client.js', 'export const INTERP_MS = 100;', 'export const INTERP_MS = 200;'],
  ['no-separation', 'shared/sim.js', 'if (d2 < min * min && d2 > 1e-9) {', 'if (false) {'],
  ['pickup-across-room', 'shared/sim.js', 'if (Math.hypot(it.x - p.x, it.z - p.z) < 1.6) {', 'if (Math.hypot(it.x - p.x, it.z - p.z) < 16) {'],
];

function run(dir, args) {
  const r = spawnSync(process.execPath, args, { cwd: dir, encoding: 'utf8', timeout: 180000 });
  return r.status === 0;
}

const only = process.argv.slice(2);
const list = only.length ? MUTANTS.filter(m => only.includes(m[0])) : MUTANTS;
let caught = 0;
const t0 = performance.now();
for (const [name, file, from, to] of list) {
  const dir = mkdtempSync(join(tmpdir(), 'holdout-mut-'));
  for (const d of ['shared', 'server', 'tools', 'test', 'client', 'package.json']) cpSync(join(ROOT, d), join(dir, d), { recursive: true });
  const path = join(dir, file);
  const src = readFileSync(path, 'utf8');
  if (!src.includes(from)) { console.log(`${name.padEnd(28)}PATTERN NOT FOUND`); rmSync(dir, { recursive: true }); continue; }
  writeFileSync(path, src.replace(from, to));
  const tests = readdirSync(join(dir, 'test')).filter(f => f.endsWith('.test.mjs')).map(f => join('test', f));
  const by = [];
  if (!run(dir, ['--test', ...tests])) by.push('tests');
  if (!run(dir, ['tools/check.mjs', '--quick'])) by.push('check');
  if (by.length) caught++;
  console.log(`${name.padEnd(28)}${by.length ? 'caught by ' + by.join(' + ') : 'SURVIVED'}`);
  rmSync(dir, { recursive: true });
}
console.log(`\n${caught} of ${list.length} caught (${((performance.now() - t0) / 1000).toFixed(0)} s)`);
