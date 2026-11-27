// WebGL2 renderer, written by hand. Everything is boxes: the valley is built
// once from the map, and the moving things are rebuilt into one buffer each
// frame. Light is a sun that fades out at dusk, plus the player's flashlight.
import { W, H, CELL, WALL, OPEN, idx } from '../shared/map.js';

const VS = `#version 300 es
in vec3 aPos; in vec3 aNorm; in vec3 aCol;
uniform mat4 uVP;
out vec3 vPos; out vec3 vNorm; out vec3 vCol;
void main() { vPos = aPos; vNorm = aNorm; vCol = aCol; gl_Position = uVP * vec4(aPos, 1.0); }`;

const FS = `#version 300 es
precision highp float;
in vec3 vPos; in vec3 vNorm; in vec3 vCol;
uniform vec3 uEye; uniform vec3 uDir; uniform float uDay; uniform vec3 uSky; uniform float uTorch;
out vec4 o;
void main() {
  vec3 n = normalize(vNorm);
  vec3 sun = normalize(vec3(0.4, 1.0, 0.3));
  float amb = mix(0.05, 0.55, uDay);
  float diff = max(dot(n, sun), 0.0) * 0.55 * uDay;
  vec3 L = vPos - uEye;
  float d = length(L);
  vec3 l = L / max(d, 1e-4);
  float cone = smoothstep(0.84, 0.95, dot(l, uDir));
  float spot = cone * max(dot(n, -l), 0.0) * 9.0 / (1.0 + 0.08 * d * d) * uTorch;
  vec3 col = vCol * (amb + diff + spot);
  float fog = 1.0 - exp(-d * mix(0.07, 0.012, uDay));
  o = vec4(mix(col, uSky, fog), 1.0);
}`;

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src); gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
  return s;
}

// Appends a box (36 vertices, 9 floats each) to arr.
export function addBox(arr, x0, y0, z0, x1, y1, z1, r, g, b) {
  const faces = [
    [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1], [1, 0, 0]],
    [[x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [x0, y0, z0], [-1, 0, 0]],
    [[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [0, 1, 0]],
    [[x0, y0, z1], [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [0, -1, 0]],
    [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1]],
    [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1]],
  ];
  for (const [a, b2, c, d, n] of faces) {
    for (const v of [a, b2, c, a, c, d]) arr.push(v[0], v[1], v[2], n[0], n[1], n[2], r, g, b);
  }
}

function perspective(fovy, aspect, near, far) {
  const f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
  return [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0];
}

function lookDir(eye, dir) {
  const up = [0, 1, 0];
  const f = dir;
  let s = [f[1] * up[2] - f[2] * up[1], f[2] * up[0] - f[0] * up[2], f[0] * up[1] - f[1] * up[0]];
  const sl = Math.hypot(...s); s = s.map(v => v / sl);
  const u = [s[1] * f[2] - s[2] * f[1], s[2] * f[0] - s[0] * f[2], s[0] * f[1] - s[1] * f[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  return [s[0], u[0], -f[0], 0, s[1], u[1], -f[1], 0, s[2], u[2], -f[2], 0, -dot(s, eye), -dot(u, eye), dot(f, eye), 1];
}

function mul(a, b) {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
}

export function createRenderer(canvas) {
  const gl = canvas.getContext('webgl2', { antialias: true });
  if (!gl) throw new Error('WebGL2 is not available');
  const prog = gl.createProgram();
  gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VS));
  gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FS));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  const loc = n => gl.getUniformLocation(prog, n);
  const U = { vp: loc('uVP'), eye: loc('uEye'), dir: loc('uDir'), day: loc('uDay'), sky: loc('uSky'), torch: loc('uTorch') };

  const makeVao = () => {
    const vao = gl.createVertexArray(), buf = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    const stride = 36;
    for (const [name, off] of [['aPos', 0], ['aNorm', 12], ['aCol', 24]]) {
      const l = gl.getAttribLocation(prog, name);
      gl.enableVertexAttribArray(l);
      gl.vertexAttribPointer(l, 3, gl.FLOAT, false, stride, off);
    }
    return { vao, buf, count: 0 };
  };
  const stat = makeVao(), dyn = makeVao();

  function buildStatic(map) {
    const a = [];
    addBox(a, 0, -0.1, 0, W * CELL, 0, H * CELL, 0.22, 0.27, 0.16);
    for (const b of map.buildings) {
      addBox(a, b.x0 * CELL, 0, b.z0 * CELL, (b.x1 + 1) * CELL, 0.02, (b.z1 + 1) * CELL, 0.32, 0.26, 0.2);
    }
    for (let cz = 0; cz < H; cz++) for (let cx = 0; cx < W; cx++) {
      const c = map.grid[idx(cx, cz)];
      const x0 = cx * CELL, z0 = cz * CELL;
      const shade = 0.42 + ((cx * 7 + cz * 13) % 5) * 0.02;
      if (c === WALL) addBox(a, x0, 0, z0, x0 + CELL, 3, z0 + CELL, shade, shade * 0.95, shade * 0.88);
      else if (c === OPEN) addBox(a, x0, 2.3, z0, x0 + CELL, 3, z0 + CELL, shade, shade * 0.95, shade * 0.88);
    }
    const { x, z } = map.car;
    addBox(a, x - 1, 0.3, z - 2.1, x + 1, 1.1, z + 2.1, 0.45, 0.12, 0.1);
    addBox(a, x - 0.9, 1.1, z - 0.9, x + 0.9, 1.7, z + 1.0, 0.35, 0.4, 0.45);
    for (const [ox, oz] of [[-1, -1.4], [1, -1.4], [-1, 1.4], [1, 1.4]]) addBox(a, x + ox - 0.15, 0, z + oz - 0.35, x + ox + 0.15, 0.6, z + oz + 0.35, 0.05, 0.05, 0.05);
    gl.bindBuffer(gl.ARRAY_BUFFER, stat.buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(a), gl.STATIC_DRAW);
    stat.count = a.length / 9;
  }

  // s: { eye:[x,y,z], yaw, pitch, day (0..1), torch (0/1), zombies, players, items, boards (Uint8Array) }
  function frame(s) {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    gl.viewport(0, 0, w, h);
    const sky = [0.05 + 0.5 * s.day, 0.06 + 0.6 * s.day, 0.09 + 0.75 * s.day];
    gl.clearColor(sky[0], sky[1], sky[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);

    const cp = Math.cos(s.pitch);
    const dir = [Math.sin(s.yaw) * cp, Math.sin(s.pitch), -Math.cos(s.yaw) * cp];
    const vp = mul(perspective(1.2, w / h, 0.05, 200), lookDir(s.eye, dir));

    const a = [];
    for (const z of s.zombies) {
      addBox(a, z.x - 0.35, 0, z.z - 0.35, z.x + 0.35, 1.45, z.z + 0.35, 0.3, 0.38, 0.27);
      addBox(a, z.x - 0.22, 1.45, z.z - 0.22, z.x + 0.22, 1.85, z.z + 0.22, 0.45, 0.5, 0.38);
    }
    for (const p of s.players) {
      if (!p.alive) continue;
      addBox(a, p.x - 0.3, 0, p.z - 0.3, p.x + 0.3, 1.5, p.z + 0.3, 0.2, 0.3, 0.6);
      addBox(a, p.x - 0.2, 1.5, p.z - 0.2, p.x + 0.2, 1.85, p.z + 0.2, 0.75, 0.6, 0.5);
    }
    for (const it of s.items) {
      if (it.kind === 100) addBox(a, it.x - 0.5, 0, it.z - 0.15, it.x + 0.5, 0.25, it.z + 0.15, 0.5, 0.35, 0.18);
      else addBox(a, it.x - 0.25, 0, it.z - 0.25, it.x + 0.25, 0.4, it.z + 0.25, 0.9, 0.55, 0.1);
    }
    for (let i = 0; i < s.boards.length; i++) {
      const hp = s.boards[i];
      if (!hp) continue;
      const cx = i % W, cz = (i / W) | 0, x0 = cx * CELL, z0 = cz * CELL;
      const planks = Math.ceil(hp / 25);
      for (let k = 0; k < planks; k++) {
        const y = 0.35 + k * 0.5;
        addBox(a, x0 + 0.1, y, z0 + 0.1, x0 + CELL - 0.1, y + 0.3, z0 + CELL - 0.1, 0.55, 0.4, 0.22);
      }
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, dyn.buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(a), gl.DYNAMIC_DRAW);
    dyn.count = a.length / 9;

    gl.useProgram(prog);
    gl.uniformMatrix4fv(U.vp, false, vp);
    gl.uniform3fv(U.eye, s.eye);
    gl.uniform3fv(U.dir, dir);
    gl.uniform1f(U.day, s.day);
    gl.uniform3fv(U.sky, sky);
    gl.uniform1f(U.torch, s.torch);
    for (const m of [stat, dyn]) {
      if (!m.count) continue;
      gl.bindVertexArray(m.vao);
      gl.drawArrays(gl.TRIANGLES, 0, m.count);
    }
  }

  return { buildStatic, frame };
}
