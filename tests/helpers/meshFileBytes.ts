/**
 * Small synthetic PCD, PLY, OBJ and glTF/GLB files for the loader precision
 * and membership tests. Each builder writes the bytes a real exporter would,
 * so the loaders read them through their ordinary paths.
 */
import { expect } from 'vitest';
import type { PointCloud } from '../../src/model/PointCloud';
import { toXyz } from '../../src/io/exporters';

export type Pt = readonly [number, number, number];

const enc = new TextEncoder();

function concat(parts: Uint8Array[]): ArrayBuffer {
  const total = parts.reduce((n, p) => n + p.byteLength, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out.buffer;
}

// ─── PCD ────────────────────────────────────────────────────────────────────

/** A valid LZF stream made only of literal runs (at most 32 bytes each). */
export function lzfLiteral(data: Uint8Array): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < data.length; i += 32) {
    const len = Math.min(32, data.length - i);
    out.push(len - 1);
    for (let k = 0; k < len; k++) out.push(data[i + k]);
  }
  return Uint8Array.from(out);
}

/**
 * A binary or binary_compressed PCD with float x, y, z of the given byte
 * widths (4 or 8), unorganized unless a WIDTH × HEIGHT grid is given. Little-endian, as PCL writes it. A compressed body is
 * field-major: every x, then every y, then every z.
 */
export function pcdBytes(
  points: readonly Pt[],
  sizes: readonly [number, number, number],
  data: 'binary' | 'binary_compressed',
  grid: readonly [number, number] = [points.length, 1],
): ArrayBuffer {
  const header =
    '# .PCD v0.7 - Point Cloud Data file format\nVERSION 0.7\nFIELDS x y z\n' +
    `SIZE ${sizes.join(' ')}\nTYPE F F F\nCOUNT 1 1 1\nWIDTH ${grid[0]}\nHEIGHT ${grid[1]}\n` +
    `VIEWPOINT 0 0 0 1 0 0 0\nPOINTS ${points.length}\nDATA ${data}\n`;
  const rowSize = sizes[0] + sizes[1] + sizes[2];
  const body = new Uint8Array(points.length * rowSize);
  const view = new DataView(body.buffer);
  const put = (at: number, size: number, v: number): void => {
    if (size === 8) view.setFloat64(at, v, true);
    else view.setFloat32(at, v, true);
  };
  if (data === 'binary') {
    points.forEach((p, i) => {
      let at = i * rowSize;
      for (let a = 0; a < 3; a++) {
        put(at, sizes[a], p[a]);
        at += sizes[a];
      }
    });
    return concat([enc.encode(header), body]);
  }
  let fieldStart = 0;
  for (let a = 0; a < 3; a++) {
    points.forEach((p, i) => put(fieldStart + i * sizes[a], sizes[a], p[a]));
    fieldStart += points.length * sizes[a];
  }
  const packed = lzfLiteral(body);
  const lengths = new Uint8Array(8);
  new DataView(lengths.buffer).setUint32(0, packed.byteLength, true);
  new DataView(lengths.buffer).setUint32(4, body.byteLength, true);
  return concat([enc.encode(header), lengths, packed]);
}

// ─── PLY ────────────────────────────────────────────────────────────────────

/** A binary PLY whose x, y, z are declared with the given types (`float` or `double`). */
export function plyBinaryBytes(points: readonly Pt[], types: readonly [string, string, string], littleEndian: boolean): ArrayBuffer {
  const header =
    `ply\nformat ${littleEndian ? 'binary_little_endian' : 'binary_big_endian'} 1.0\n` +
    `element vertex ${points.length}\nproperty ${types[0]} x\nproperty ${types[1]} y\nproperty ${types[2]} z\nend_header\n`;
  const widths = types.map((t) => (t === 'double' ? 8 : 4));
  const rowSize = widths[0] + widths[1] + widths[2];
  const body = new Uint8Array(points.length * rowSize);
  const view = new DataView(body.buffer);
  points.forEach((p, i) => {
    let at = i * rowSize;
    for (let a = 0; a < 3; a++) {
      if (widths[a] === 8) view.setFloat64(at, p[a], littleEndian);
      else view.setFloat32(at, p[a], littleEndian);
      at += widths[a];
    }
  });
  return concat([enc.encode(header), body]);
}

// ─── OBJ ────────────────────────────────────────────────────────────────────

/** An OBJ from `v` records and raw statement lines (`f 1 2 3`, `l 1 2`, `p 1`). */
export function objBytes(vertices: readonly Pt[], statements: readonly string[] = []): ArrayBuffer {
  const lines = [...vertices.map((v) => `v ${v[0]} ${v[1]} ${v[2]}`), ...statements];
  const bytes = enc.encode(lines.join('\n') + '\n');
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

// ─── glTF / GLB ─────────────────────────────────────────────────────────────

export interface GltfSpec {
  /** Float32 VEC3 positions of the one mesh primitive. */
  positions: readonly number[];
  /** Optional unsigned-int indices. */
  indices?: readonly number[];
  /** Optional float VEC3 linear colours, one per position. */
  colors?: readonly number[];
  /** Primitive mode; 4 (triangles) by default. */
  mode?: number;
  /** Nodes; `[{ mesh: 0 }]` by default. */
  nodes?: Record<string, unknown>[];
  /** Scenes; `[{ nodes: [0] }]` by default, `null` to leave them out. */
  scenes?: unknown[] | null;
  /** Selected scene; 0 by default, `null` to leave it out. */
  scene?: number | null;
  extensionsUsed?: string[];
  extensionsRequired?: string[];
  /** Further float accessors (after POSITION, indices and colours), e.g. instance translations. */
  extraAccessors?: { values: readonly number[]; type: 'VEC3' | 'VEC4' }[];
}

function pad4(bytes: Uint8Array, fill = 0): Uint8Array {
  const out = new Uint8Array(Math.ceil(bytes.byteLength / 4) * 4).fill(fill);
  out.set(bytes);
  return out;
}

function gltfParts(spec: GltfSpec): { json: Record<string, unknown>; bin: Uint8Array } {
  const chunks: Uint8Array[] = [];
  const bufferViews: Record<string, unknown>[] = [];
  const accessors: Record<string, unknown>[] = [];
  let offset = 0;
  const add = (bytes: Uint8Array, accessor: Record<string, unknown>): number => {
    const padded = pad4(bytes);
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.byteLength });
    accessors.push({ bufferView: bufferViews.length - 1, ...accessor });
    chunks.push(padded);
    offset += padded.byteLength;
    return accessors.length - 1;
  };
  const pos = Float32Array.from(spec.positions);
  const min = [0, 1, 2].map((a) => Math.min(...[...pos].filter((_, i) => i % 3 === a)));
  const max = [0, 1, 2].map((a) => Math.max(...[...pos].filter((_, i) => i % 3 === a)));
  const attributes: Record<string, number> = {
    POSITION: add(new Uint8Array(pos.buffer), { componentType: 5126, count: pos.length / 3, type: 'VEC3', min, max }),
  };
  const primitive: Record<string, unknown> = { attributes, mode: spec.mode ?? 4 };
  if (spec.indices) {
    const idx = Uint32Array.from(spec.indices);
    primitive.indices = add(new Uint8Array(idx.buffer), { componentType: 5125, count: idx.length, type: 'SCALAR' });
  }
  if (spec.colors) {
    const col = Float32Array.from(spec.colors);
    attributes.COLOR_0 = add(new Uint8Array(col.buffer), { componentType: 5126, count: col.length / 3, type: 'VEC3' });
  }
  for (const extra of spec.extraAccessors ?? []) {
    const v = Float32Array.from(extra.values);
    add(new Uint8Array(v.buffer), { componentType: 5126, count: v.length / (extra.type === 'VEC3' ? 3 : 4), type: extra.type });
  }
  const bin = new Uint8Array(offset);
  let at = 0;
  for (const c of chunks) {
    bin.set(c, at);
    at += c.byteLength;
  }
  const json: Record<string, unknown> = {
    asset: { version: '2.0' },
    nodes: spec.nodes ?? [{ mesh: 0 }],
    meshes: [{ primitives: [primitive] }],
    accessors,
    bufferViews,
    buffers: [{ byteLength: bin.byteLength }],
  };
  if (spec.scenes !== null) json.scenes = spec.scenes ?? [{ nodes: [0] }];
  if (spec.scene !== null) json.scene = spec.scene ?? 0;
  if (spec.extensionsUsed) json.extensionsUsed = spec.extensionsUsed;
  if (spec.extensionsRequired) json.extensionsRequired = spec.extensionsRequired;
  return { json, bin };
}

/** The spec as a self-contained .gltf (buffer in a data: URI) or as a GLB with a BIN chunk. */
export function gltfFile(spec: GltfSpec, container: 'gltf' | 'glb'): ArrayBuffer {
  const { json, bin } = gltfParts(spec);
  if (container === 'gltf') {
    (json.buffers as Record<string, unknown>[])[0].uri =
      `data:application/octet-stream;base64,${Buffer.from(bin).toString('base64')}`;
    const bytes = enc.encode(JSON.stringify(json));
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  }
  const jsonChunk = pad4(enc.encode(JSON.stringify(json)), 0x20);
  const total = 12 + 8 + jsonChunk.byteLength + 8 + bin.byteLength;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonChunk.byteLength, true);
  view.setUint32(16, 0x4e4f534a, true);
  out.set(jsonChunk, 20);
  const binAt = 20 + jsonChunk.byteLength;
  view.setUint32(binAt, bin.byteLength, true);
  view.setUint32(binAt + 4, 0x004e4942, true);
  out.set(bin, binAt + 8);
  return out.buffer;
}

// ─── Reading a loaded cloud back ────────────────────────────────────────────

/** Every point of a loaded cloud in global (file) coordinates. */
export function globalPoints(cloud: PointCloud): Pt[] {
  const out: Pt[] = [];
  const p = cloud.positions;
  const o = cloud.origin;
  for (let i = 0; i < p.length; i += 3) out.push([p[i] + o[0], p[i + 1] + o[1], p[i + 2] + o[2]]);
  return out;
}

/** The x y z of every row the app's XYZ export writes for the cloud. */
export function xyzExportPoints(cloud: PointCloud): Pt[] {
  return toXyz(cloud)
    .split('\n')
    .filter((line) => line.trim() !== '' && !line.startsWith('#'))
    .map((line) => {
      const [x, y, z] = line.trim().split(/\s+/).map(Number);
      return [x, y, z] as const;
    });
}

/** Separation of the first two points. */
export function firstEdge(points: readonly Pt[]): number {
  const [a, b] = points;
  return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
}

/**
 * The loaded cloud and its XYZ export both hold `expected` (same order) within
 * 0.001 m, and the first edge keeps its length within 0.001 m.
 */
export function expectSurveyPoints(cloud: PointCloud, expected: readonly Pt[], edge: number): void {
  for (const [label, got] of [['loaded', globalPoints(cloud)], ['xyz export', xyzExportPoints(cloud)]] as const) {
    expect(got.length, label).toBe(expected.length);
    got.forEach((p, i) => {
      for (let a = 0; a < 3; a++) {
        expect(Math.abs(p[a] - expected[i][a]), `${label} point ${i} axis ${a}: ${p[a]} vs ${expected[i][a]}`).toBeLessThanOrEqual(0.001);
      }
    });
    expect(Math.abs(firstEdge(got) - edge), `${label} first edge ${firstEdge(got)}`).toBeLessThanOrEqual(0.001);
  }
}
