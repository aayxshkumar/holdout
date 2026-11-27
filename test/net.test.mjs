import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Room } from '../server/room.js';
import { GameClient } from '../shared/client.js';
import { encodeInput } from '../shared/protocol.js';
import { simulate, wanderBot } from '../tools/netsim.mjs';

test('join hands out ids and refuses the ninth player', () => {
  const r = new Room(1);
  const ids = [];
  for (let i = 0; i < 8; i++) ids.push(r.join().id);
  assert.deepEqual(ids, [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(r.join(), null);
  r.leave(3);
  assert.equal(r.join().id, 3);
});

test('old inputs are ignored once a newer one is acked', () => {
  const r = new Room(1);
  const { id } = r.join();
  r.receive(id, encodeInput({ seq: 5, mx: 0, mz: 1, flags: 0, yaw: 0, pitch: 0 }));
  r.tick();
  const z = r.world.players[0].z;
  r.receive(id, encodeInput({ seq: 4, mx: 0, mz: -1, flags: 0, yaw: 0, pitch: 0 }));
  assert.equal(r.clients.get(id).latest.seq, 5);
  assert.ok(z < r.world.players[0].z + 1e-9);
});

test('with no lag the client never has to correct itself', () => {
  const r = simulate({ seed: 2, bots: [wanderBot(1), wanderBot(2)], ms: 4000 });
  for (const p of r.peers) {
    assert.ok(p.client.corrections.length > 50);
    assert.equal(p.client.corrections.filter(c => c > 1e-6).length, 0);
  }
});

test('the client predicts moving straight away, before the server answers', () => {
  const room = new Room(1);
  const { welcome, id } = room.join();
  const c = new GameClient();
  c.receive(welcome, 0);
  c.receive(room.tick().get(id), 0);
  const z0 = c.me.z;
  room.receive(id, c.input({ mz: 1, yaw: 0 }));
  assert.ok(c.me.z < z0);
});
