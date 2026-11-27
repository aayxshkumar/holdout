// One game. Knows nothing about sockets: bytes in, bytes out, so the check
// harness can run it against fake networks.
import { createWorld, addPlayer, removePlayer, step, TICK_HZ } from '../shared/sim.js';
import { decodeInput, encodeSnapshot, encodeWelcome, T_HELLO, T_INPUT } from '../shared/protocol.js';

export const MAX_PLAYERS = 8;

export class Room {
  constructor(seed) {
    this.seed = seed >>> 0;
    this.world = createWorld(this.seed);
    this.clients = new Map(); // id -> { name, latest, ackSeq }
    this.log = [];            // [tick, id, input] for replays
  }

  join() {
    if (this.clients.size >= MAX_PLAYERS) return null;
    let id = 1;
    while (this.clients.has(id)) id++;
    this.clients.set(id, { name: 'player', latest: null, ackSeq: 0 });
    addPlayer(this.world, id);
    return { id, welcome: encodeWelcome(this.seed, id, TICK_HZ) };
  }

  leave(id) {
    this.clients.delete(id);
    removePlayer(this.world, id);
  }

  receive(id, bytes) {
    const c = this.clients.get(id);
    if (!c || !bytes.byteLength) return;
    if (bytes[0] === T_HELLO) {
      c.name = new TextDecoder().decode(bytes.subarray(2, 2 + bytes[1]));
    } else if (bytes[0] === T_INPUT && bytes.byteLength === 12) {
      const inp = decodeInput(bytes);
      if (inp.seq <= c.ackSeq) return;
      // The newest input wins. It's used on the next tick.
      c.latest = inp;
    }
  }

  // Advance one tick and return the snapshot for each client.
  tick() {
    const inputs = new Map();
    for (const [id, c] of this.clients) {
      if (!c.latest) continue;
      inputs.set(id, c.latest);
      this.log.push([this.world.tick, id, c.latest]);
      if (c.latest.seq > c.ackSeq) c.ackSeq = c.latest.seq;
    }
    step(this.world, inputs);
    const out = new Map();
    for (const [id, c] of this.clients) out.set(id, encodeSnapshot(this.world, c.ackSeq));
    return out;
  }
}
