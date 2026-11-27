// Runs a Room and some GameClients against a fake network, on a fake clock.
// WebSocket is TCP, so nothing is lost or reordered. Lag shows up as delay,
// jitter, and the odd retransmit that holds up everything behind it.
import { Room } from '../server/room.js';
import { GameClient, MS_PER_TICK } from '../shared/client.js';
import { makeRng } from '../shared/rng.js';

export class Link {
  constructor(rng, { latency = 0, jitter = 0, spike = 0, spikeMs = 200 }) {
    Object.assign(this, { rng, latency, jitter, spike, spikeMs });
    this.queue = [];
    this.lastAt = 0;
  }
  send(now, bytes) {
    let at = now + this.latency + this.rng.next() * this.jitter;
    if (this.spike && this.rng.next() < this.spike) at += this.spikeMs;
    at = Math.max(at, this.lastAt); // in order
    this.lastAt = at;
    this.queue.push({ at, bytes });
  }
  due(now) {
    const out = [];
    while (this.queue.length && this.queue[0].at <= now) out.push(this.queue.shift().bytes);
    return out;
  }
}

// bots: array of functions (client, now, room) -> input fields, called once per client tick.
// hooks.beforeTick(room) runs before every server tick.
export function simulate({ seed = 1, bots, net = {}, ms = 20000, hooks = {}, netSeed = 99 }) {
  const room = new Room(seed);
  const rng = makeRng(netSeed);
  const peers = bots.map((bot, k) => {
    const j = room.join();
    const client = new GameClient('bot' + k);
    return {
      id: j.id, bot, client,
      up: new Link(rng, net), down: new Link(rng, net),
      phase: (k * 13.7) % MS_PER_TICK + 1, // clients aren't in step with the server
      pendingWelcome: j.welcome,
    };
  });
  for (const p of peers) { p.down.send(0, p.pendingWelcome); p.up.send(0, p.client.hello()); }
  hooks.setup?.(room, peers);

  let nextServer = MS_PER_TICK;
  for (let now = 0; now <= ms; now += 1) {
    for (const p of peers) for (const b of p.up.due(now)) room.receive(p.id, b);
    if (now >= nextServer) {
      hooks.beforeTick?.(room, peers, now);
      const out = room.tick();
      for (const p of peers) p.down.send(now, out.get(p.id));
      nextServer += MS_PER_TICK;
    }
    for (const p of peers) {
      for (const b of p.down.due(now)) p.client.receive(b, now);
      if (now >= p.phase && p.client.me) {
        const fields = p.bot(p.client, now, room);
        p.up.send(now, p.client.input(fields));
        p.phase += MS_PER_TICK;
      } else if (now >= p.phase) p.phase += MS_PER_TICK;
    }
  }
  return { room, peers };
}

// Walks around at random, changing its mind every so often, sprinting sometimes.
export function wanderBot(seed) {
  const rng = makeRng(seed);
  let mx = 0, mz = 1, flags = 0, yaw = rng.next() * 6.28, left = 0;
  return () => {
    if (left-- <= 0) {
      left = rng.int(3, 15);
      mx = rng.int(-1, 1); mz = rng.int(-1, 1);
      flags = rng.next() < 0.4 ? 1 : 0;
      yaw += (rng.next() - 0.5) * 2;
    }
    yaw += (rng.next() - 0.5) * 0.1;
    return { mx, mz, flags, yaw, pitch: 0 };
  };
}
