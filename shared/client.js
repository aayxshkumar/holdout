// Client side game state, with no DOM so the check harness can drive it.
//
// The local player is predicted: every input is applied right away with the
// same movePlayer() the server uses, and kept until the server acks it. When
// a snapshot arrives, the player is reset to the server's position for the
// acked input and the unacked inputs are replayed on top. If the server and
// client agree, that reset moves nothing. `corrections` records how far it
// did move.
//
// Everything else (zombies, other players) is drawn INTERP_MS in the past,
// between the two snapshots around that time.
import { makeMap, W, H } from './map.js';
import { movePlayer, TICK_HZ } from './sim.js';
import { encodeInput, decodeInput, decodeSnapshot, decodeWelcome, encodeHello, T_SNAPSHOT, T_WELCOME } from './protocol.js';

export const INTERP_MS = 100;

export class GameClient {
  constructor(name = 'player') {
    this.name = name;
    this.map = null;
    this.id = -1;
    this.seq = 0;
    this.pending = [];          // inputs sent but not acked yet
    this.me = null;             // predicted local player
    this.boards = new Uint8Array(W * H);
    this.snaps = [];            // [{time, snap}] newest last
    this.last = null;           // newest snapshot
    this.corrections = [];      // distance moved by each reconcile
    this.bytesIn = 0;
  }

  hello() { return encodeHello(this.name); }

  // Build, apply and return the bytes for one input. The input goes through
  // encode/decode first so the client predicts with exactly what the server
  // will read.
  input({ mx = 0, mz = 0, flags = 0, yaw = 0, pitch = 0 }) {
    this.seq++;
    const bytes = encodeInput({ seq: this.seq, mx, mz, flags, yaw, pitch });
    const inp = decodeInput(bytes);
    if (this.me) {
      movePlayer(this.map, this.boards, this.me, inp);
      this.pending.push(inp);
    }
    return bytes;
  }

  receive(bytes, now) {
    this.bytesIn += bytes.byteLength;
    if (bytes[0] === T_WELCOME) {
      const w = decodeWelcome(bytes);
      this.id = w.id;
      this.map = makeMap(w.seed);
      return;
    }
    if (bytes[0] !== T_SNAPSHOT || !this.map) return;
    const snap = decodeSnapshot(bytes);
    this.last = snap;
    this.snaps.push({ time: now, snap });
    while (this.snaps.length > 40) this.snaps.shift();

    this.boards.fill(0);
    for (const [cell, hp] of snap.boards) this.boards[cell] = hp;

    const server = snap.players.find(p => p.id === this.id);
    if (!server) return;
    if (!this.me) { this.me = { ...server }; this.pending = []; return; }

    const before = { x: this.me.x, z: this.me.z };
    this.pending = this.pending.filter(i => i.seq > snap.ackSeq);
    const me = { ...server };
    for (const inp of this.pending) movePlayer(this.map, this.boards, me, inp);
    this.corrections.push(Math.hypot(me.x - before.x, me.z - before.z));
    this.me = me;
  }

  // Zombies and other players as they should be drawn at time `now`.
  view(now) {
    const t = now - INTERP_MS;
    const s = this.snaps;
    if (!s.length) return { zombies: [], players: [] };
    let a = s[0], b = s[0];
    for (let i = s.length - 1; i >= 0; i--) {
      if (s[i].time <= t) { a = s[i]; b = s[Math.min(i + 1, s.length - 1)]; break; }
    }
    const span = b.time - a.time;
    const f = span > 0 ? Math.min(1, Math.max(0, (t - a.time) / span)) : 0;
    const lerpList = (la, lb) => {
      const byId = new Map(la.map(e => [e.id, e]));
      return lb.map(e => {
        const o = byId.get(e.id);
        if (!o) return { ...e };
        return { ...e, x: o.x + (e.x - o.x) * f, z: o.z + (e.z - o.z) * f };
      });
    };
    return {
      zombies: lerpList(a.snap.zombies, b.snap.zombies),
      players: lerpList(a.snap.players, b.snap.players).filter(p => p.id !== this.id),
      tickF: a.snap.tick + (b.snap.tick - a.snap.tick) * f,
    };
  }
}

export const MS_PER_TICK = 1000 / TICK_HZ;
