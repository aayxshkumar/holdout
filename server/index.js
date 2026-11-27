// HTTP + WebSocket server. Serves the client and runs one game at 20 Hz.
//   node server/index.js            (PORT=8080, SEED=random)
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, normalize, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { attachWebSocket } from './ws.js';
import { Room } from './room.js';
import { TICK_HZ } from '../shared/sim.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };

export function startServer({ port = 8080, seed = (Math.random() * 2 ** 32) >>> 0, quiet = false } = {}) {
  let room = new Room(seed);
  const conns = new Map();

  const http = createServer(async (req, res) => {
    let path = new URL(req.url, 'http://x').pathname;
    if (path === '/') { res.writeHead(302, { location: '/client/index.html' }); res.end(); return; }
    if (!path.startsWith('/client/') && !path.startsWith('/shared/')) { res.writeHead(404); res.end(); return; }
    const file = normalize(join(ROOT, path));
    if (!file.startsWith(ROOT)) { res.writeHead(403); res.end(); return; }
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(body);
    } catch { res.writeHead(404); res.end(); }
  });

  attachWebSocket(http, '/ws', conn => {
    const j = room.join();
    if (!j) { conn.close(1013); return; }
    conns.set(j.id, conn);
    conn.send(j.welcome);
    conn.onmessage = m => { if (typeof m !== 'string') room.receive(j.id, m); };
    conn.onclose = () => { conns.delete(j.id); room.leave(j.id); };
  });

  const period = 1000 / TICK_HZ;
  let next = performance.now() + period;
  let timer = null;
  const loop = () => {
    const now = performance.now();
    let ran = 0;
    while (now >= next && ran < 5) {
      const out = room.tick();
      for (const [id, bytes] of out) conns.get(id)?.send(bytes);
      next += period; ran++;
      if (room.world.over) {
        if (!quiet) console.log(`game over: ${room.world.over} on night ${room.world.night}`);
        room = restart(room);
      }
    }
    if (now - next > 1000) next = now + period;
    timer = setTimeout(loop, Math.max(0, next - performance.now()));
  };
  const restart = old => {
    for (const c of conns.values()) c.close(1000);
    conns.clear();
    return new Room((old.seed + 1) >>> 0);
  };
  loop();

  return new Promise(resolve => {
    http.listen(port, () => {
      if (!quiet) console.log(`holdout on http://localhost:${http.address().port}  seed ${seed}`);
      resolve({
        port: http.address().port,
        get room() { return room; },
        conns,
        close: () => new Promise(r => { clearTimeout(timer); for (const c of conns.values()) c.close(); http.close(() => r()); }),
      });
    });
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  startServer({ port: Number(process.env.PORT || 8080), seed: process.env.SEED ? Number(process.env.SEED) : undefined });
}
