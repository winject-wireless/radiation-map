// 3D radiation pattern of the directional antennas, drawn on the map with the same beam
// model as the links (patternLoss in rf.mjs). The surface is where the signal falls to a chosen
// level in free space: the distance there is in proportion to the field strength, so the size
// depends on the EIRP and the frequency and the shape only on the antenna.
import { C, R, deg, patternLoss, rad } from "./rf.mjs?v=beams";
import { mercator } from "./terrain.mjs?v=beams";

const FLOOR = Math.sqrt(30 / 12) * 1.02, // beamwidths from the axis to the 30 dB limit
  INNER = 22, // steps from the axis to that limit
  OUTER = 5; // steps over the rest

// Metres to the place where an isotropic receiver gets `level` dBm in free space.
export const signalRange = (eirp, level, hz) =>
  (C / (4 * Math.PI * hz)) * 10 ** ((eirp - level) / 20);

// Angles from -end to end in degrees, close together up to `beam`.
function steps(beam, end) {
  const inner = beam > 0 ? Math.min(end, beam) : end,
    half = [];
  for (let i = 1; i <= INNER; i++) half.push((inner * i) / INNER);
  for (let i = 1; i <= OUTER; i++) half.push(inner + ((end - inner) * i) / OUTER);
  return [...half.map((x) => -x).reverse(), 0, ...half];
}
// Unit direction [east, north, up] of an antenna aimed at peak = { azimuth, tilt }: `side`
// degrees around its own upright axis (clockwise) and `v` degrees above its beam plane.
export function direction(side, v, peak) {
  const [s, w, t, z] = [side, v, peak.tilt, peak.azimuth].map(rad),
    forward = Math.cos(w) * Math.cos(s),
    right = Math.cos(w) * Math.sin(s),
    ahead = forward * Math.cos(t) - Math.sin(w) * Math.sin(t);
  return [
    ahead * Math.sin(z) + right * Math.cos(z),
    ahead * Math.cos(z) - right * Math.sin(z),
    forward * Math.sin(t) + Math.sin(w) * Math.cos(t),
  ];
}
export const NUMBERS = 9; // per vertex: position, normal, then loss, side and v
// Surface with radius 1 at the peak: { vertices, triangles }.
export function beamMesh(a, peak) {
  const rows = steps(a.beamV * FLOOR, 90),
    size = 2 * (INNER + OUTER) + 1,
    vertices = new Float32Array(rows.length * size * NUMBERS),
    triangles = new Uint16Array((rows.length - 1) * (size - 1) * 6);
  let n = 0;
  rows.forEach((v) => {
    // Towards the axis the same loss covers a wider angle.
    const level = Math.cos(rad(v));
    for (const side of steps((a.beamH * FLOOR) / Math.max(level, 1e-6), 180)) {
      const loss = patternLoss(a, side * level, v),
        r = 10 ** (-loss / 20);
      vertices.set(direction(side, v, peak).map((x) => x * r), n);
      vertices.set([loss, side, v], n + 6);
      n += NUMBERS;
    }
  });
  n = 0;
  for (let i = 0; i < rows.length - 1; i++)
    for (let j = 0; j < size - 1; j++) {
      const p = i * size + j;
      triangles.set([p, p + 1, p + size, p + 1, p + size + 1, p + size], n);
      n += 6;
    }
  addNormals(vertices, triangles);
  return { vertices, triangles };
}
function addNormals(vertices, triangles) {
  const at = (i) => vertices.subarray(i * NUMBERS, i * NUMBERS + 3);
  for (let t = 0; t < triangles.length; t += 3) {
    const corners = triangles.subarray(t, t + 3),
      [a, b, c] = [...corners].map(at),
      [u, w] = [b, c].map((x) => [x[0] - a[0], x[1] - a[1], x[2] - a[2]]),
      cross = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    for (const i of corners) for (let k = 0; k < 3; k++) vertices[i * NUMBERS + 3 + k] -= cross[k];
  }
}

const VERTEX = `#version 300 es
layout(location = 0) in vec3 position;
layout(location = 1) in vec3 normal;
layout(location = 2) in vec3 pattern;
uniform mat4 matrix;
uniform float base;
invariant gl_Position;
out float above;
out vec3 facing;
out vec3 value;
void main() {
  facing = normal;
  value = pattern;
  above = position.z + base;
  gl_Position = matrix * vec4(position, 1.0);
}`,
  FRAGMENT = `#version 300 es
precision highp float;
in vec3 facing;
in vec3 value;
in float above;
uniform float thickness;
uniform float opacity;
out vec4 result;
float line(float x, float width) {
  float pixels = abs(x) / max(fwidth(x), 1e-5);
  return 1.0 - smoothstep(width * 0.5, width * 0.5 + 1.0, pixels);
}
void main() {
  float loss = value.x;
  vec3 color = mix(vec3(1.0, 0.27, 0.2), vec3(1.0, 0.72, 0.15), smoothstep(0.0, 3.0, loss));
  color = mix(color, vec3(0.3, 0.85, 0.45), smoothstep(3.0, 8.0, loss));
  color = mix(color, vec3(0.2, 0.5, 1.0), smoothstep(8.0, 20.0, loss));
  vec3 n = facing / max(length(facing), 1e-9);
  color *= 0.6 + 0.4 * abs(dot(n, normalize(vec3(0.45, -0.35, 0.8))));
  // White outline at half power, thin lines through the middle of the beam in both planes.
  float half_power = line(loss - 3.0, 2.5 * thickness),
    middle = 0.55 * max(line(value.y, thickness), line(value.z, thickness));
  float white = max(half_power, middle);
  float alpha = mix(opacity, min(1.0, 2.0 * opacity), white);
  result = vec4(mix(color, vec3(1.0), white) * alpha, alpha);
  if (above < 0.0) discard;
}`;

// matrix (column-major) after moving to (x, y, z) and scaling, north up.
export function placed(m, [x, y, z], s) {
  const out = new Float32Array(16);
  for (let i = 0; i < 4; i++) {
    out[i] = m[i] * s;
    out[4 + i] = -m[4 + i] * s; // Mercator y grows southwards
    out[8 + i] = m[8 + i] * s;
    out[12 + i] = m[i] * x + m[4 + i] * y + m[8 + i] * z + m[12 + i];
  }
  return out;
}

// CSS pixels of (x, y, z) in a view of the given size, or null behind the camera.
export function toScreen(m, [x, y, z], width, height) {
  const [a, b, , w] = [0, 1, 2, 3].map((i) => m[i] * x + m[4 + i] * y + m[8 + i] * z + m[12 + i]);
  return w > 0 ? [((a / w + 1) / 2) * width, ((1 - b / w) / 2) * height] : null;
}

// The way on the screen, [right, down], from the point `low` on the ground to `high` above it.
// It is mostly sideways where the view is from above. A point near the height of the camera or
// above it would be anywhere, so the way ends at 4/5 of the camera's height.
export function rise(m, low, high, width, height) {
  const depth = ([x, y, z]) => m[3] * x + m[7] * y + m[11] * z + m[15],
    [near, far] = [depth(high), depth(low)];
  if (!(far > 0)) return [0, 0];
  const share = near < far / 5 ? (0.8 * far) / (far - near) : 1,
    end = low.map((x, i) => x + (high[i] - x) * share),
    [from, to] = [low, end].map((p) => toScreen(m, p, width, height));
  return [to[0] - from[0], to[1] - from[1]];
}
// Line from a raised point back to the ground: { length, turn } in pixels and degrees clockwise
// from straight down, inside a disc that lies on the map and is flattened by the pitch.
export function stem([x, y], pitch) {
  const down = -y / Math.cos(rad(pitch));
  return { length: Math.hypot(x, down), turn: deg(Math.atan2(x, down)) };
}

// MapLibre custom layer. update() takes [{ lat, lon, beamH, beamV, peak, size, height }] with
// the distance to the surface at the peak and the antenna height above ground in metres.
// onFrame(lift) runs for each picture: lift({ lat, lon }, height) is the way in pixels, [right,
// down], from the ground there to that height above it.
export class BeamLayer {
  id = "antenna-beams";
  type = "custom";
  renderingMode = "3d"; // depth test against 3D terrain and buildings
  opacity = 0.5; // of the surface, the lines are stronger
  onFrame = null;
  #beams = [];
  #meshes = new Map(); // shape and direction -> buffers
  #program = null;
  #map = null;
  #gl = null;
  update(beams) {
    this.#beams = beams;
    this.#map?.triggerRepaint();
  }
  onAdd(map, gl) {
    this.#map = map;
    this.#gl = gl;
    this.#meshes.clear();
    this.#program = null;
    if (!(globalThis.WebGL2RenderingContext && gl instanceof WebGL2RenderingContext)) return;
    const program = gl.createProgram();
    for (const [type, source] of [
      [gl.VERTEX_SHADER, VERTEX],
      [gl.FRAGMENT_SHADER, FRAGMENT],
    ]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.warn("Antenna beams: " + gl.getProgramInfoLog(program));
      return;
    }
    this.#program = program;
  }
  onRemove(map, gl) {
    for (const mesh of this.#meshes.values()) this.#drop(mesh);
    this.#meshes.clear();
    if (this.#program) gl.deleteProgram(this.#program);
    this.#program = this.#map = null;
  }
  #drop({ array, vertices, triangles }) {
    this.#gl.deleteVertexArray(array);
    this.#gl.deleteBuffer(vertices);
    this.#gl.deleteBuffer(triangles);
  }
  #mesh(beam) {
    const key = [beam.beamH, beam.beamV, beam.peak.azimuth, beam.peak.tilt].join();
    let mesh = this.#meshes.get(key);
    if (mesh) return [key, mesh];
    const gl = this.#gl,
      data = beamMesh(beam, beam.peak);
    mesh = {
      array: gl.createVertexArray(),
      vertices: gl.createBuffer(),
      triangles: gl.createBuffer(),
      count: data.triangles.length,
    };
    gl.bindVertexArray(mesh.array);
    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.vertices);
    gl.bufferData(gl.ARRAY_BUFFER, data.vertices, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.triangles);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, data.triangles, gl.STATIC_DRAW);
    for (let i = 0; i < 3; i++) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, 3, gl.FLOAT, false, NUMBERS * 4, i * 12);
    }
    gl.bindVertexArray(null);
    this.#meshes.set(key, mesh);
    return [key, mesh];
  }
  render(gl, { defaultProjectionData }) {
    const map = this.#map,
      matrix = defaultProjectionData.mainMatrix,
      { clientWidth, clientHeight } = map.getCanvas(),
      used = new Set(),
      // Mercator position at a height above ground, and the length of a metre there. The
      // ground is flat at height 0 without 3D terrain.
      place = ({ lat, lon }, height) => {
        const { u, v } = mercator({ lat, lon }),
          metre = 1 / (2 * Math.PI * R * Math.cos(rad(lat)));
        return { metre, at: [u, v, ((map.queryTerrainElevation([lon, lat]) ?? 0) + height) * metre] };
      };
    this.onFrame?.((point, height) =>
      rise(matrix, place(point, 0).at, place(point, height).at, clientWidth, clientHeight),
    );
    if (!this.#program) return;
    gl.useProgram(this.#program);
    gl.uniform1f(
      gl.getUniformLocation(this.#program, "thickness"),
      globalThis.devicePixelRatio || 1,
    );
    gl.uniform1f(gl.getUniformLocation(this.#program, "opacity"), this.opacity);
    gl.disable(gl.CULL_FACE);
    // 3D terrain has a depth and hides what is below it. The flat map has none, so the part of a
    // beam below the ground is cut off in the shader. 2 is more than the radius and cuts nothing.
    const flat = !map.getTerrain();
    const drawn = this.#beams.map((beam) => {
      const [key, mesh] = this.#mesh(beam),
        { metre, at } = place(beam, beam.height);
      used.add(key);
      return [mesh, placed(matrix, at, beam.size * metre), flat ? beam.height / beam.size : 2];
    });
    // The depth of all beams first, then the color where nothing is nearer. So a far side,
    // another beam or anything behind a hill does not show through.
    for (const visible of [false, true]) {
      gl.colorMask(visible, visible, visible, visible);
      for (const [mesh, moved, base] of drawn) {
        gl.uniform1f(gl.getUniformLocation(this.#program, "base"), base);
        gl.uniformMatrix4fv(gl.getUniformLocation(this.#program, "matrix"), false, moved);
        gl.bindVertexArray(mesh.array);
        gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_SHORT, 0);
      }
    }
    gl.bindVertexArray(null);
    for (const [key, mesh] of this.#meshes)
      if (!used.has(key)) {
        this.#drop(mesh);
        this.#meshes.delete(key);
      }
  }
}
