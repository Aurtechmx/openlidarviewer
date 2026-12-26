/**
 * editableCopyScene.ts: a streamed COPC scan in which every record holds a
 * different value in every channel, for the tests that follow records from a
 * stream into an editable copy.
 *
 * PDRF 8 with one Extra Bytes field, a WKT coordinate system and the adjusted
 * GPS time bit: a 26 x 26 grid every 4 m, heights 10 to 70 m, split over the
 * root and the depth-1 nodes. Chunks are raw records read with
 * `rawChunkDecoder`.
 */
import { StreamingPointCloud } from '../../../src/render/streaming/StreamingPointCloud';
import { ArrayBufferRangeSource } from '../../../src/io/range/ArrayBufferRangeSource';
import { CopcSource } from '../../../src/io/copc/CopcSource';
import { wktForEpsg } from '../../../src/io/epsgWkt';
import { buildSyntheticCopc } from './synthCopc';

export const SCALE = 0.01;
export const OFFSET: [number, number, number] = [500_000, 4_649_000, 0];
const CENTER: [number, number, number] = [500_050, 4_649_050, 50];
const HALF = 64;
export const RECORD_LENGTH = 40; // PDRF 8 (38 bytes) and one uint16 Extra Bytes field
export const SCENE_POINTS = 26 * 26;
export const SCENE_NAME = 'survey.copc.laz';

export interface SceneRecord { readonly x: number; readonly y: number; readonly z: number; readonly i: number }

export function sceneRecords(): SceneRecord[] {
  const out: SceneRecord[] = [];
  for (let gx = 0; gx <= 25; gx++) {
    for (let gy = 0; gy <= 25; gy++) out.push({ x: gx * 400, y: gy * 400, z: 1000 + ((gx * 37 + gy * 11) % 61) * 100, i: out.length });
  }
  return out;
}

/** The stored values of record `i`. */
export const sceneAttributes = (i: number) => ({
  intensity: (i * 97) % 65536,
  returnNumber: 1 + (i % 2),
  returnCount: 2,
  flags: i % 11 === 0 ? 0x04 : i % 7 === 0 ? 0x01 : i % 5 === 0 ? 0x08 : 0, // Withheld, Synthetic, Overlap
  channel: i % 4,
  direction: i % 2,
  edge: (i >> 1) % 2,
  cls: [1, 2, 6, 64][i % 4]!,
  user: i % 251,
  angle: ((i % 200) - 100) * 10, // 0.006 degree units
  psid: 1000 + (i % 7),
  gps: 1e5 + i * 0.25,
  rgb: [(i * 101) % 65536, (i * 211) % 65536, (i * 307) % 65536] as const,
  nir: (i * 59) % 65536,
  extra: (i * 3) % 1000,
});

const nodeKey = (r: SceneRecord): string => {
  if (r.i % 3 === 0) return '0-0-0-0';
  const k = (v: number, axis: number): number => Math.floor((v * SCALE + OFFSET[axis]! - (CENTER[axis]! - HALF)) / HALF);
  return `1-${k(r.x, 0)}-${k(r.y, 1)}-${k(r.z, 2)}`;
};

/** One Extra Bytes descriptor: uint16 "height_above". */
function extraBytesVlr(): Uint8Array {
  const d = new Uint8Array(192);
  d[2] = 3;
  'height_above'.split('').forEach((c, k) => { d[4 + k] = c.charCodeAt(0); });
  return d;
}

export async function sceneCopc(): Promise<ArrayBuffer> {
  const nodes = new Map<string, SceneRecord[]>();
  for (const r of sceneRecords()) {
    const id = nodeKey(r);
    nodes.set(id, [...(nodes.get(id) ?? []), r]);
  }
  const { buffer } = buildSyntheticCopc({
    pointFormat: 8, pointRecordLength: RECORD_LENGTH, scale: [SCALE, SCALE, SCALE], offset: OFFSET, center: CENTER, halfsize: HALF,
    headerMin: [500_000, 4_649_000, 10], headerMax: [500_100, 4_649_100, 70],
    extraBytesVlr: extraBytesVlr(), globalEncoding: 0b10001, wkt: wktForEpsg(32610)!,
    nodes: [...nodes].map(([id, rs]) => ({ key: id.split('-').map(Number) as [number, number, number, number], pointCount: rs.length, byteSize: rs.length * RECORD_LENGTH })),
  });
  const source = await CopcSource.open(new ArrayBufferRangeSource(buffer));
  const view = new DataView(buffer);
  for (const node of source.rootPage.nodes) {
    nodes.get(node.id)!.forEach((r, k) => {
      const p = node.byteOffset + k * RECORD_LENGTH;
      const a = sceneAttributes(r.i);
      view.setInt32(p, r.x, true);
      view.setInt32(p + 4, r.y, true);
      view.setInt32(p + 8, r.z, true);
      view.setUint16(p + 12, a.intensity, true);
      view.setUint8(p + 14, a.returnNumber | (a.returnCount << 4));
      view.setUint8(p + 15, a.flags | (a.channel << 4) | (a.direction << 6) | (a.edge << 7));
      view.setUint8(p + 16, a.cls);
      view.setUint8(p + 17, a.user);
      view.setInt16(p + 18, a.angle, true);
      view.setUint16(p + 20, a.psid, true);
      view.setFloat64(p + 22, a.gps, true);
      a.rgb.forEach((v, c) => view.setUint16(p + 30 + c * 2, v, true));
      view.setUint16(p + 36, a.nir, true);
      view.setUint16(p + 38, a.extra, true);
    });
  }
  return buffer;
}

export async function openScene(buffer: ArrayBuffer): Promise<StreamingPointCloud> {
  return StreamingPointCloud.open(new ArrayBufferRangeSource(buffer.slice(0)), SCENE_NAME);
}

/** A box in metres from the scene's south-west corner, as the render-local box a clip uses. */
export function sceneBox(cloud: StreamingPointCloud, min: readonly number[], max: readonly number[]) {
  const at = (m: number, axis: number): number => Math.fround(m + OFFSET[axis]! - cloud.renderOrigin[axis]!);
  const corner = (v: readonly number[]): [number, number, number] => [at(v[0]!, 0), at(v[1]!, 1), at(v[2]!, 2)];
  return { min: corner(min), max: corner(max) };
}
