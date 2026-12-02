// A tiny MVT encoder for tests, so fixtures are readable and no binary tile is
// committed. Follows the vector-tile-spec 2.1 field numbers.

class Writer {
  bytes = []
  varint(n) {
    let value = n
    while (value >= 0x80) {
      this.bytes.push((value % 0x80) | 0x80)
      value = Math.floor(value / 0x80)
    }
    this.bytes.push(value)
    return this
  }
  key(field, wire) {
    return this.varint(field * 8 + wire)
  }
  bytesField(field, bytes) {
    this.key(field, 2).varint(bytes.length)
    this.bytes.push(...bytes)
    return this
  }
  string(field, text) {
    return this.bytesField(field, [...new TextEncoder().encode(text)])
  }
  packed(field, values) {
    const inner = new Writer()
    for (const v of values) inner.varint(v)
    return this.bytesField(field, inner.bytes)
  }
  float(field, value) {
    const b = new Uint8Array(4)
    new DataView(b.buffer).setFloat32(0, value, true)
    this.key(field, 5)
    this.bytes.push(...b)
    return this
  }
  double(field, value) {
    const b = new Uint8Array(8)
    new DataView(b.buffer).setFloat64(0, value, true)
    this.key(field, 1)
    this.bytes.push(...b)
    return this
  }
}

const zigzag = (n) => (n < 0 ? -2 * n - 1 : 2 * n)
const command = (id, count) => (id & 7) | (count << 3)

/** Encodes geometry parts ([[x, y], …]) as MoveTo/LineTo(/ClosePath) commands. */
export function encodeGeometry(parts, { close = false } = {}) {
  const out = []
  let cx = 0
  let cy = 0
  for (const part of parts) {
    const [first, ...rest] = part
    out.push(command(1, 1), zigzag(first[0] - cx), zigzag(first[1] - cy))
    ;[cx, cy] = first
    if (rest.length) {
      out.push(command(2, rest.length))
      for (const [x, y] of rest) {
        out.push(zigzag(x - cx), zigzag(y - cy))
        cx = x
        cy = y
      }
    }
    if (close) out.push(command(7, 1))
  }
  return out
}

function encodeValue(value) {
  const w = new Writer()
  if (typeof value === "string") w.string(1, value)
  else if (typeof value === "boolean") w.key(7, 0).varint(value ? 1 : 0)
  else if (value && typeof value === "object" && "float" in value)
    w.float(2, value.float)
  else if (value && typeof value === "object" && "double" in value)
    w.double(3, value.double)
  else if (value && typeof value === "object" && "sint" in value)
    w.key(6, 0).varint(zigzag(value.sint))
  else w.key(5, 0).varint(value)
  return w.bytes
}

/**
 * layers: [{ name, extent?, features: [{ id?, type, geometry: number[], properties }] }]
 * Each layer also gets an unknown length-delimited field, to test skipping.
 */
export function encodeTile(layers) {
  const tile = new Writer()
  for (const layer of layers) {
    const w = new Writer()
    w.key(15, 0).varint(2)
    w.string(1, layer.name)
    // Unknown field 9 (length-delimited): readers must skip it whole.
    w.bytesField(9, [1, 2, 3, 4, 5])
    const keys = []
    const values = []
    for (const feature of layer.features) {
      const f = new Writer()
      if (feature.id !== undefined) f.key(1, 0).varint(feature.id)
      const tags = []
      for (const [k, v] of Object.entries(feature.properties ?? {})) {
        let ki = keys.indexOf(k)
        if (ki < 0) ki = keys.push(k) - 1
        const encoded = JSON.stringify(encodeValue(v))
        let vi = values.findIndex((x) => JSON.stringify(x) === encoded)
        if (vi < 0) vi = values.push(encodeValue(v)) - 1
        tags.push(ki, vi)
      }
      if (tags.length) f.packed(2, tags)
      f.key(3, 0).varint(feature.type)
      f.packed(4, feature.geometry)
      w.bytesField(2, f.bytes)
    }
    for (const k of keys) w.string(3, k)
    for (const v of values) w.bytesField(4, v)
    w.key(5, 0).varint(layer.extent ?? 4096)
    tile.bytesField(3, w.bytes)
  }
  return new Uint8Array(tile.bytes).buffer
}
