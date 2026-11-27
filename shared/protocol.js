// Binary messages. Little endian throughout.
//
// client -> server
//   HELLO  [u8 0][u8 len][name bytes]
//   INPUT  [u8 1][u32 seq][i8 mx][i8 mz][u8 flags][i16 yaw*1e4][i16 pitch*1e4]
// server -> client
//   WELCOME  [u8 3][u32 seed][u8 yourId][u8 tickHz]
//   SNAPSHOT [u8 2][u32 tick][u32 ackSeq][u8 phase][u16 night][u32 phaseTick][u8 installed][u8 over]
//            [u8 nPlayers]  { u8 id, i32 x*256, i32 z*256, i16 yaw, i16 pitch, u8 hp, u8 alive, u16 ammo, u8 boards, i8 carrying }
//            [u16 nZombies] { u32 id, i32 x*256, i32 z*256, u8 hp }
//            [u8 nItems]    { u8 kind, i32 x*256, i32 z*256 }
//            [u16 nBoards]  { u16 cell, u8 hp }
// Every snapshot is the full state, sent every tick.
import { Q } from './sim.js';

export const T_HELLO = 0, T_INPUT = 1, T_SNAPSHOT = 2, T_WELCOME = 3;
const PHASES = ['day', 'night'];
const OVERS = [null, 'escaped', 'overrun'];

export function encodeHello(name) {
  const bytes = new TextEncoder().encode(name.slice(0, 32));
  const b = new Uint8Array(2 + bytes.length);
  b[0] = T_HELLO; b[1] = bytes.length; b.set(bytes, 2);
  return b;
}

export function encodeInput(inp) {
  const b = new ArrayBuffer(12), v = new DataView(b);
  v.setUint8(0, T_INPUT);
  v.setUint32(1, inp.seq >>> 0, true);
  v.setInt8(5, inp.mx); v.setInt8(6, inp.mz);
  v.setUint8(7, inp.flags);
  v.setInt16(8, Math.round(wrapAngle(inp.yaw) * 10000), true);
  v.setInt16(10, Math.round(Math.max(-1.5, Math.min(1.5, inp.pitch)) * 10000), true);
  return new Uint8Array(b);
}

export function decodeInput(bytes) {
  const v = view(bytes);
  return {
    seq: v.getUint32(1, true), mx: v.getInt8(5), mz: v.getInt8(6), flags: v.getUint8(7),
    yaw: v.getInt16(8, true) / 10000, pitch: v.getInt16(10, true) / 10000,
  };
}

// Keeps yaw inside what an i16 * 1e-4 can hold.
export function wrapAngle(a) {
  a = a % (Math.PI * 2);
  if (a > Math.PI) a -= Math.PI * 2;
  if (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function encodeWelcome(seed, id, hz) {
  const b = new ArrayBuffer(7), v = new DataView(b);
  v.setUint8(0, T_WELCOME); v.setUint32(1, seed >>> 0, true); v.setUint8(5, id); v.setUint8(6, hz);
  return new Uint8Array(b);
}

export function decodeWelcome(bytes) {
  const v = view(bytes);
  return { seed: v.getUint32(1, true), id: v.getUint8(5), hz: v.getUint8(6) };
}

export function encodeSnapshot(world, ackSeq) {
  const boards = [];
  for (let i = 0; i < world.boards.length; i++) if (world.boards[i]) boards.push(i);
  const size = 1 + 4 + 4 + 1 + 2 + 4 + 1 + 1
    + 1 + world.players.length * 19
    + 2 + world.zombies.length * 13
    + 1 + world.items.length * 9
    + 2 + boards.length * 3;
  const b = new ArrayBuffer(size), v = new DataView(b);
  let o = 0;
  v.setUint8(o, T_SNAPSHOT); o += 1;
  v.setUint32(o, world.tick, true); o += 4;
  v.setUint32(o, ackSeq >>> 0, true); o += 4;
  v.setUint8(o, PHASES.indexOf(world.phase)); o += 1;
  v.setUint16(o, world.night, true); o += 2;
  v.setUint32(o, world.phaseTick, true); o += 4;
  v.setUint8(o, world.installed); o += 1;
  v.setUint8(o, OVERS.indexOf(world.over)); o += 1;
  v.setUint8(o, world.players.length); o += 1;
  for (const p of world.players) {
    v.setUint8(o, p.id); o += 1;
    v.setInt32(o, Math.round(p.x * Q), true); o += 4;
    v.setInt32(o, Math.round(p.z * Q), true); o += 4;
    v.setInt16(o, Math.round(p.yaw * 10000), true); o += 2;
    v.setInt16(o, Math.round(p.pitch * 10000), true); o += 2;
    v.setUint8(o, Math.max(0, p.hp)); o += 1;
    v.setUint8(o, p.alive ? 1 : 0); o += 1;
    v.setUint16(o, p.ammo, true); o += 2;
    v.setUint8(o, p.boards); o += 1;
    v.setInt8(o, p.carrying); o += 1;
  }
  v.setUint16(o, world.zombies.length, true); o += 2;
  for (const z of world.zombies) {
    v.setUint32(o, z.id, true); o += 4;
    v.setInt32(o, Math.round(z.x * Q), true); o += 4;
    v.setInt32(o, Math.round(z.z * Q), true); o += 4;
    v.setUint8(o, Math.max(0, z.hp)); o += 1;
  }
  v.setUint8(o, world.items.length); o += 1;
  for (const it of world.items) {
    v.setUint8(o, it.kind); o += 1;
    v.setInt32(o, Math.round(it.x * Q), true); o += 4;
    v.setInt32(o, Math.round(it.z * Q), true); o += 4;
  }
  v.setUint16(o, boards.length, true); o += 2;
  for (const i of boards) {
    v.setUint16(o, i, true); o += 2;
    v.setUint8(o, world.boards[i]); o += 1;
  }
  return new Uint8Array(b);
}

export function decodeSnapshot(bytes) {
  const v = view(bytes);
  let o = 1;
  const s = {};
  s.tick = v.getUint32(o, true); o += 4;
  s.ackSeq = v.getUint32(o, true); o += 4;
  s.phase = PHASES[v.getUint8(o)]; o += 1;
  s.night = v.getUint16(o, true); o += 2;
  s.phaseTick = v.getUint32(o, true); o += 4;
  s.installed = v.getUint8(o); o += 1;
  s.over = OVERS[v.getUint8(o)]; o += 1;
  const np = v.getUint8(o); o += 1;
  s.players = [];
  for (let i = 0; i < np; i++) {
    const p = {};
    p.id = v.getUint8(o); o += 1;
    p.x = v.getInt32(o, true) / Q; o += 4;
    p.z = v.getInt32(o, true) / Q; o += 4;
    p.yaw = v.getInt16(o, true) / 10000; o += 2;
    p.pitch = v.getInt16(o, true) / 10000; o += 2;
    p.hp = v.getUint8(o); o += 1;
    p.alive = v.getUint8(o) === 1; o += 1;
    p.ammo = v.getUint16(o, true); o += 2;
    p.boards = v.getUint8(o); o += 1;
    p.carrying = v.getInt8(o); o += 1;
    s.players.push(p);
  }
  const nz = v.getUint16(o, true); o += 2;
  s.zombies = [];
  for (let i = 0; i < nz; i++) {
    const z = {};
    z.id = v.getUint32(o, true); o += 4;
    z.x = v.getInt32(o, true) / Q; o += 4;
    z.z = v.getInt32(o, true) / Q; o += 4;
    z.hp = v.getUint8(o); o += 1;
    s.zombies.push(z);
  }
  const ni = v.getUint8(o); o += 1;
  s.items = [];
  for (let i = 0; i < ni; i++) {
    const it = {};
    it.kind = v.getUint8(o); o += 1;
    it.x = v.getInt32(o, true) / Q; o += 4;
    it.z = v.getInt32(o, true) / Q; o += 4;
    s.items.push(it);
  }
  const nb = v.getUint16(o, true); o += 2;
  s.boards = [];
  for (let i = 0; i < nb; i++) {
    const cell = v.getUint16(o, true); o += 2;
    const hp = v.getUint8(o); o += 1;
    s.boards.push([cell, hp]);
  }
  return s;
}

function view(bytes) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}
