/**
 * Mapbox Vector Tile (MVT) decoding, lazy and allocation-light.
 *
 * Modelled on OpenLayers' `ol/format/MVT`: reading a layer only records where
 * each feature's bytes start and end; properties and geometry are read when a
 * style layer asks for them, and geometry goes into reused flat arrays (no
 * object per vertex). Layers no style uses are skipped without decoding.
 */

const decoder = new TextDecoder()

/**
 * Protobuf reader over one tile's bytes.
 *
 * @internal Exported for tests.
 */
export class TileReader {
  readonly bytes: Uint8Array
  private readonly view: DataView
  pos = 0

  constructor(bytes: Uint8Array) {
    this.bytes = bytes
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  }

  varint(): number {
    const bytes = this.bytes
    let value = 0
    let shift = 0
    let byte: number
    do {
      byte = bytes[this.pos++]
      // Bitwise up to 28 bits stays a positive int32; beyond, multiply.
      if (shift < 28) value |= (byte & 0x7f) << shift
      else value += (byte & 0x7f) * 2 ** shift
      shift += 7
    } while (byte >= 0x80)
    return value
  }

  svarint(): number {
    const n = this.varint()
    return n % 2 === 1 ? (n + 1) / -2 : n / 2
  }

  string(): string {
    const length = this.varint()
    const start = this.pos
    this.pos += length
    return decoder.decode(this.bytes.subarray(start, this.pos))
  }

  float(): number {
    const value = this.view.getFloat32(this.pos, true)
    this.pos += 4
    return value
  }

  double(): number {
    const value = this.view.getFloat64(this.pos, true)
    this.pos += 8
    return value
  }

  skip(wireType: number): void {
    if (wireType === 0) this.varint()
    else if (wireType === 1) this.pos += 8
    else if (wireType === 2) {
      // Read the length before moving: `pos += varint()` would read `pos`
      // first and lose the length prefix's own bytes.
      const length = this.varint()
      this.pos += length
    } else if (wireType === 5) this.pos += 4
    else throw new Error(`Unsupported protobuf wire type ${wireType}`)
  }
}

export type PropertyValue = string | number | boolean | null

export interface TileLayer {
  name: string
  extent: number
  keys: string[]
  values: PropertyValue[]
  /** Feature byte ranges: start, end, start, end, … */
  features: number[]
}

export interface DecodedTile {
  reader: TileReader
  layers: Map<string, TileLayer>
}

/** Geometry types as MVT numbers them (also what style filters compare). */
export const GeometryType = {
  point: 1,
  line: 2,
  polygon: 3,
} as const

export interface RawFeature {
  /** 1 point, 2 line, 3 polygon. */
  type: number
  id?: number
  properties: Record<string, PropertyValue>
  geometryStart: number
  geometryEnd: number
}

function readValue(reader: TileReader, end: number): PropertyValue {
  let value: PropertyValue = null
  while (reader.pos < end) {
    const tag = reader.varint()
    switch (tag >> 3) {
      case 1:
        value = reader.string()
        break
      case 2:
        value = reader.float()
        break
      case 3:
        value = reader.double()
        break
      case 4:
      case 5:
        value = reader.varint()
        break
      case 6:
        value = reader.svarint()
        break
      case 7:
        value = reader.varint() !== 0
        break
      default:
        reader.skip(tag & 7)
    }
  }
  return value
}

function readLayerName(reader: TileReader, end: number): string {
  while (reader.pos < end) {
    const tag = reader.varint()
    if (tag >> 3 === 1) return reader.string()
    reader.skip(tag & 7)
  }
  return ""
}

function readLayer(reader: TileReader, name: string, end: number): TileLayer {
  const layer: TileLayer = {
    name,
    extent: 4096,
    keys: [],
    values: [],
    features: [],
  }
  while (reader.pos < end) {
    const tag = reader.varint()
    switch (tag >> 3) {
      case 2: {
        const length = reader.varint()
        layer.features.push(reader.pos, reader.pos + length)
        reader.pos += length
        break
      }
      case 3:
        layer.keys.push(reader.string())
        break
      case 4: {
        const length = reader.varint()
        layer.values.push(readValue(reader, reader.pos + length))
        break
      }
      case 5:
        layer.extent = reader.varint()
        break
      default:
        reader.skip(tag & 7)
    }
  }
  return layer
}

/**
 * Indexes a tile. Only layers named in `wanted` are kept (all when omitted);
 * features are not decoded until `readFeature`.
 */
export function decodeTile(
  data: ArrayBuffer | Uint8Array,
  wanted?: ReadonlySet<string>,
): DecodedTile {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data)
  const reader = new TileReader(bytes)
  const layers = new Map<string, TileLayer>()
  while (reader.pos < bytes.length) {
    const tag = reader.varint()
    if (tag >> 3 !== 3 || (tag & 7) !== 2) {
      reader.skip(tag & 7)
      continue
    }
    const length = reader.varint()
    const start = reader.pos
    const end = start + length
    const name = readLayerName(reader, end)
    if (!wanted || wanted.has(name)) {
      reader.pos = start
      layers.set(name, readLayer(reader, name, end))
    }
    reader.pos = end
  }
  return { reader, layers }
}

/** Reads one feature's id, type and properties (not its geometry). */
export function readFeature(
  tile: DecodedTile,
  layer: TileLayer,
  index: number,
): RawFeature {
  const reader = tile.reader
  reader.pos = layer.features[index * 2]
  const end = layer.features[index * 2 + 1]
  const feature: RawFeature = {
    type: 0,
    properties: {},
    geometryStart: 0,
    geometryEnd: 0,
  }
  while (reader.pos < end) {
    const tag = reader.varint()
    switch (tag >> 3) {
      case 1:
        feature.id = reader.varint()
        break
      case 2: {
        const tagsEnd = reader.varint() + reader.pos
        while (reader.pos < tagsEnd) {
          const key = layer.keys[reader.varint()]
          const value = layer.values[reader.varint()]
          if (key !== undefined) feature.properties[key] = value ?? null
        }
        break
      }
      case 3:
        feature.type = reader.varint()
        break
      case 4: {
        const length = reader.varint()
        feature.geometryStart = reader.pos
        feature.geometryEnd = reader.pos + length
        reader.pos += length
        break
      }
      default:
        reader.skip(tag & 7)
    }
  }
  return feature
}

/**
 * Flat geometry buffer reused across features: tile-unit coordinates as
 * x, y pairs, the end offset of each ring or line part, and the bounds.
 */
export class FlatGeometry {
  coords = new Float64Array(4096)
  ends = new Int32Array(256)
  parts = 0
  minX = 0
  minY = 0
  maxX = 0
  maxY = 0

  private growCoords(needed: number): void {
    if (needed <= this.coords.length) return
    let size = this.coords.length * 2
    while (size < needed) size *= 2
    const next = new Float64Array(size)
    next.set(this.coords)
    this.coords = next
  }

  private pushEnd(end: number): void {
    if (this.parts >= this.ends.length) {
      const next = new Int32Array(this.ends.length * 2)
      next.set(this.ends)
      this.ends = next
    }
    this.ends[this.parts++] = end
  }

  /** Decodes `feature`'s geometry, replacing the previous contents. */
  read(tile: DecodedTile, feature: RawFeature): this {
    const reader = tile.reader
    reader.pos = feature.geometryStart
    let command = 1
    let count = 0
    let x = 0
    let y = 0
    let n = 0
    let partStart = 0
    let minX = Number.POSITIVE_INFINITY
    let minY = Number.POSITIVE_INFINITY
    let maxX = Number.NEGATIVE_INFINITY
    let maxY = Number.NEGATIVE_INFINITY
    this.parts = 0
    while (reader.pos < feature.geometryEnd) {
      if (count === 0) {
        const commandInteger = reader.varint()
        command = commandInteger & 7
        count = commandInteger >> 3
        // ClosePath carries no coordinates.
        if (command === 7) {
          count = 0
          continue
        }
      }
      count--
      if (command !== 1 && command !== 2)
        throw new Error(`Invalid MVT geometry command ${command}`)
      x += reader.svarint()
      y += reader.svarint()
      if (command === 1 && n > partStart) {
        this.pushEnd(n)
        partStart = n
      }
      this.growCoords(n + 2)
      this.coords[n++] = x
      this.coords[n++] = y
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
    }
    if (n > partStart) this.pushEnd(n)
    this.minX = minX
    this.minY = minY
    this.maxX = maxX
    this.maxY = maxY
    return this
  }
}
