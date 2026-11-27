import { createRenderer } from './gl.js';
import { GameClient, MS_PER_TICK } from '../shared/client.js';
import { F_SPRINT, F_FIRE, F_USE, F_BOARD, DAY_TICKS, NIGHT_TICKS, TICK_HZ } from '../shared/sim.js';
import { PART_NAMES, PARTS_NEEDED } from '../shared/map.js';
import { wrapAngle } from '../shared/protocol.js';

const canvas = document.getElementById('c');
const hud = document.getElementById('hud'), top = document.getElementById('top'), net = document.getElementById('net');
const start = document.getElementById('start');
const r = createRenderer(canvas);
const client = new GameClient('player');
let ws = null, built = false, yaw = 0, pitch = 0;
const keys = new Set();
let mouseDown = false, once = 0;
let prev = null, lastInputAt = 0;

function connect() {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.binaryType = 'arraybuffer';
  ws.onopen = () => ws.send(client.hello());
  ws.onmessage = e => {
    client.receive(new Uint8Array(e.data), performance.now());
    if (client.map && !built) { r.buildStatic(client.map); built = true; }
  };
  ws.onclose = () => { top.textContent = 'disconnected, reload to join again'; };
}

start.onclick = () => { canvas.requestPointerLock(); start.style.display = 'none'; if (!ws) connect(); };
canvas.onclick = () => canvas.requestPointerLock();
document.addEventListener('mousemove', e => {
  if (document.pointerLockElement !== canvas) return;
  yaw = wrapAngle(yaw + e.movementX * 0.0025);
  pitch = Math.max(-1.4, Math.min(1.4, pitch - e.movementY * 0.0025));
});
document.addEventListener('mousedown', () => { mouseDown = true; });
document.addEventListener('mouseup', () => { mouseDown = false; });
document.addEventListener('keydown', e => {
  keys.add(e.code);
  if (e.code === 'KeyE') once |= F_USE;
  if (e.code === 'KeyF') once |= F_BOARD;
});
document.addEventListener('keyup', e => keys.delete(e.code));

// Inputs go out at the tick rate, one per tick.
setInterval(() => {
  if (!ws || ws.readyState !== 1 || !client.me) return;
  const mx = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0);
  const mz = (keys.has('KeyW') ? 1 : 0) - (keys.has('KeyS') ? 1 : 0);
  let flags = once; once = 0;
  if (keys.has('ShiftLeft') || keys.has('ShiftRight')) flags |= F_SPRINT;
  if (mouseDown && document.pointerLockElement === canvas) flags |= F_FIRE;
  prev = { x: client.me.x, z: client.me.z };
  ws.send(client.input({ mx, mz, flags, yaw, pitch }));
  lastInputAt = performance.now();
}, MS_PER_TICK);

function dayLight(s) {
  const fade = 10 * TICK_HZ;
  if (s.phase === 'day') return Math.min(1, s.phaseTick / fade, (DAY_TICKS - s.phaseTick) / fade + 0.0);
  return 0;
}

function render() {
  requestAnimationFrame(render);
  const s = client.last;
  if (!built || !s || !client.me) return;
  const now = performance.now();
  const me = client.me;
  const f = prev ? Math.min(1, (now - lastInputAt) / MS_PER_TICK) : 1;
  const ex = prev ? prev.x + (me.x - prev.x) * f : me.x;
  const ez = prev ? prev.z + (me.z - prev.z) * f : me.z;
  const v = client.view(now);
  const day = dayLight(s);
  r.frame({
    eye: [ex, me.alive ? 1.6 : 0.4, ez], yaw, pitch, day, torch: me.alive ? 1 - 0.85 * day : 0,
    zombies: v.zombies, players: v.players, items: s.items, boards: client.boards,
  });

  const left = Math.ceil(((s.phase === 'day' ? DAY_TICKS : NIGHT_TICKS) - s.phaseTick) / TICK_HZ);
  top.textContent = s.over ? (s.over === 'escaped' ? 'you got the car running. you made it out.' : 'overrun. everyone is gone.')
    : s.phase === 'day' ? `day ${s.night + 1}  ·  dark in ${left}s` : `night ${s.night}  ·  dawn in ${left}s  ·  ${s.zombies.length} out there`;
  const carrying = me.carrying >= 0 ? PART_NAMES[me.carrying] : 'nothing';
  hud.textContent = `${me.alive ? `hp ${me.hp}` : 'dead until dawn'}   ammo ${me.ammo}   boards ${me.boards}\n` +
    `carrying ${carrying}   car ${s.installed}/${PARTS_NEEDED}`;
  const c = client.corrections;
  const recent = c.slice(-60);
  net.textContent = `${s.players.length} players  tick ${s.tick}\n` +
    `corrections ${recent.filter(x => x > 1e-6).length}/60  max ${(Math.max(0, ...recent) * 100).toFixed(1)} cm`;
}
render();
