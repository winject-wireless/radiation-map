// Minimal Mapbox Vector Tile reader for polygons with one attribute.
// Spec: https://github.com/mapbox/vector-tile-spec/tree/master/2.1
class Reader {
  constructor(bytes) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.at = 0;
  }
  varint() {
    let value = 0,
      scale = 1,
      byte;
    do {
      if (this.at >= this.bytes.length) throw Error("Truncated vector tile");
      byte = this.bytes[this.at++];
      value += (byte & 127) * scale;
      scale *= 128;
    } while (byte > 127);
    return value;
  }
  // Calls visit(field, value). Length-delimited values are byte views.
  each(visit) {
    while (this.at < this.bytes.length) {
      const tag = this.varint(),
        type = tag % 8;
      let value;
      if (type === 0) value = this.varint();
      else if (type === 1) {
        value = this.view.getFloat64(this.at, true);
        this.at += 8;
      } else if (type === 5) {
        value = this.view.getFloat32(this.at, true);
        this.at += 4;
      } else if (type === 2) {
        const length = this.varint();
        value = this.bytes.subarray(this.at, (this.at += length));
        if (value.length !== length) throw Error("Truncated vector tile");
      } else throw Error("Unsupported vector tile");
      visit(Math.floor(tag / 8), value);
    }
  }
}
const each = (bytes, visit) => new Reader(bytes).each(visit);
function packed(bytes) {
  const reader = new Reader(bytes),
    out = [];
  while (reader.at < bytes.length) out.push(reader.varint());
  return out;
}
const text = (bytes) => new TextDecoder().decode(bytes);
const zigzag = (n) => (n % 2 ? -(n + 1) / 2 : n / 2);

function area(ring) {
  let sum = 0;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2)
    sum += ring[j] * ring[i + 1] - ring[i] * ring[j + 1];
  return sum / 2;
}
// One feature can hold many polygons. An outer ring has positive area in tile
// units and is followed by its holes, which have negative area.
function polygons(commands) {
  const rings = [];
  let ring,
    x = 0,
    y = 0;
  for (let i = 0; i < commands.length; ) {
    const id = commands[i] & 7;
    let count = commands[i++] >> 3;
    if (id === 7) continue; // ClosePath
    if (id === 1) rings.push((ring = []));
    for (; count > 0; count--) {
      x += zigzag(commands[i++]);
      y += zigzag(commands[i++]);
      ring.push(x, y);
    }
  }
  const out = [];
  for (const r of rings) {
    const signed = area(r);
    if (signed > 0) out.push([r]);
    else if (signed < 0) out.at(-1)?.push(r);
  }
  return out;
}
// Calls visit(type, commands, attribute, extent) for each feature of a layer. type is 1 for
// points, 2 for lines and 3 for polygons; attribute(key) is that tag of the feature.
function features(buffer, layerName, visit) {
  each(new Uint8Array(buffer), (field, layer) => {
    if (field !== 3) return;
    let name = "",
      extent = 4096;
    const list = [],
      keys = [],
      values = [];
    each(layer, (f, v) => {
      if (f === 1) name = text(v);
      else if (f === 2) list.push(v);
      else if (f === 3) keys.push(text(v));
      else if (f === 4) values.push(v);
      else if (f === 5) extent = v;
    });
    if (name !== layerName) return;
    const scalar = (bytes) => {
      let n;
      each(bytes, (f, v) => {
        if (f === 1) n = text(v);
        else if (f >= 2 && f <= 5) n = v;
        else if (f === 6) n = zigzag(v);
      });
      return n;
    };
    for (const feature of list) {
      let tags = [],
        type = 0,
        commands = [];
      each(feature, (f, v) => {
        if (f === 2) tags = packed(v);
        else if (f === 3) type = v;
        else if (f === 4) commands = packed(v);
      });
      const attribute = (key) => {
        for (let i = 0; i + 1 < tags.length; i += 2)
          if (keys[tags[i]] === key) return scalar(values[tags[i + 1]]);
      };
      visit(type, commands, attribute, extent);
    }
  });
}
// Returns one { value, rings } per polygon of a layer. value is the attribute named key,
// undefined without one. Rings are flat x, y lists in tile units of 4096.
export function decodePolygons(buffer, layerName, key) {
  const out = [];
  features(buffer, layerName, (type, commands, attribute, extent) => {
    if (type !== 3) return;
    const value = attribute(key);
    for (const rings of polygons(commands)) {
      if (extent !== 4096)
        for (const r of rings)
          for (let i = 0; i < r.length; i++) r[i] = (r[i] * 4096) / extent;
      out.push({ value, rings });
    }
  });
  return out;
}
// Returns { x, y, ...attributes } per point of a layer, x and y in tile units of 4096.
// keys names the attributes to read; missing ones are undefined.
export function decodePoints(buffer, layerName, keys) {
  const out = [];
  features(buffer, layerName, (type, commands, attribute, extent) => {
    if (type !== 1) return;
    let x = 0,
      y = 0;
    for (let i = 1; i + 1 < commands.length; i += 2) {
      x += zigzag(commands[i]);
      y += zigzag(commands[i + 1]);
      out.push({
        ...Object.fromEntries(keys.map((k) => [k, attribute(k)])),
        x: (x * 4096) / extent,
        y: (y * 4096) / extent,
      });
    }
  });
  return out;
}
// Returns { value, lines } per line feature of a layer. value is the attribute named key,
// undefined without one. Lines are flat x, y lists in tile units of 4096.
export function decodeLines(buffer, layerName, key) {
  const out = [];
  features(buffer, layerName, (type, commands, attribute, extent) => {
    if (type !== 2) return;
    const lines = [];
    let x = 0,
      y = 0;
    for (let i = 0; i < commands.length; ) {
      const id = commands[i] & 7;
      let count = commands[i++] >> 3;
      if (id === 1) lines.push([]);
      for (; count > 0; count--) {
        x += zigzag(commands[i++]);
        y += zigzag(commands[i++]);
        lines.at(-1).push((x * 4096) / extent, (y * 4096) / extent);
      }
    }
    out.push({ value: attribute(key), lines });
  });
  return out;
}
export function decodeBuildings(buffer) {
  return decodePolygons(buffer, "building", "render_height").map(({ value, rings }) => ({
    height: typeof value === "number" ? value : NaN,
    rings,
  }));
}
