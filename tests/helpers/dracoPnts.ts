/**
 * Builds Draco-compressed PNTS tiles (3DTILES_draco_point_compression) in
 * memory for tests, with the encoder build in the installed draco3d package
 * (draco_encoder_nodejs.js). Nothing here ships in the app.
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

type Builder = {
  AddFloatAttribute(cloud: object, type: number, count: number, components: number, data: Float32Array): number;
  AddUInt8Attribute(cloud: object, type: number, count: number, components: number, data: Uint8Array): number;
  AddUInt16Attribute(cloud: object, type: number, count: number, components: number, data: Uint16Array): number;
};

interface EncoderModule {
  POSITION: number;
  NORMAL: number;
  COLOR: number;
  GENERIC: number;
  PointCloud: new () => object;
  PointCloudBuilder: new () => Builder;
  Encoder: new () => {
    SetAttributeQuantization(type: number, bits: number): void;
    SetEncodingMethod(method: number): void;
    EncodePointCloudToDracoBuffer(cloud: object, deduplicate: boolean, out: object): number;
  };
  DracoInt8Array: new () => { GetValue(i: number): number };
  destroy(object: object): void;
}

/**
 * Draco's point-cloud encoding methods. The encoder build exports no names
 * for them, so they are the numbers the bitstream stores at byte 8.
 */
const POINT_CLOUD_SEQUENTIAL_ENCODING = 0;
const POINT_CLOUD_KD_TREE_ENCODING = 1;

let encoderModule: Promise<EncoderModule> | undefined;
function encoder(): Promise<EncoderModule> {
  encoderModule ??= (require('draco3d/draco_encoder_nodejs.js') as (o: object) => Promise<EncoderModule>)({});
  return encoderModule;
}

export const DRACO_PNTS = '3DTILES_draco_point_compression';

export interface DracoPntsSource {
  /** Tile-local xyz, three per point. */
  positions: Float32Array;
  rgb?: Uint8Array;
  rgba?: Uint8Array;
  normals?: Float32Array;
  batchIds?: Uint16Array;
  /** Position quantisation bits; 0 leaves positions unquantised. Default 14. */
  positionBits?: number;
  /** Keep point order (sequential); false uses the kd-tree encoding, which reorders points. */
  sequential?: boolean;
  /**
   * One-component uint8 GENERIC attributes added after the others, one array
   * per attribute. They are not in the returned ids, so no semantic names them.
   */
  extra?: Uint8Array[];
}

export interface DracoPntsEncoded {
  bytes: Uint8Array;
  /** The Draco attribute unique id of each semantic, as the extension maps them. */
  ids: Record<string, number>;
}

/** Encode a point cloud's attributes as one Draco stream. */
export async function encodePntsDraco(src: DracoPntsSource): Promise<DracoPntsEncoded> {
  const enc = await encoder();
  const count = src.positions.length / 3;
  const builder = new enc.PointCloudBuilder();
  const cloud = new enc.PointCloud();
  const ids: Record<string, number> = {};
  ids.POSITION = builder.AddFloatAttribute(cloud, enc.POSITION, count, 3, src.positions);
  if (src.rgb) ids.RGB = builder.AddUInt8Attribute(cloud, enc.COLOR, count, 3, src.rgb);
  if (src.rgba) ids.RGBA = builder.AddUInt8Attribute(cloud, enc.COLOR, count, 4, src.rgba);
  if (src.normals) ids.NORMAL = builder.AddFloatAttribute(cloud, enc.NORMAL, count, 3, src.normals);
  if (src.batchIds) ids.BATCH_ID = builder.AddUInt16Attribute(cloud, enc.GENERIC, count, 1, src.batchIds);
  for (const values of src.extra ?? []) builder.AddUInt8Attribute(cloud, enc.GENERIC, count, 1, values);
  const e = new enc.Encoder();
  const bits = src.positionBits ?? 14;
  if (bits > 0) e.SetAttributeQuantization(enc.POSITION, bits);
  e.SetAttributeQuantization(enc.NORMAL, 10);
  e.SetEncodingMethod(src.sequential === false ? POINT_CLOUD_KD_TREE_ENCODING : POINT_CLOUD_SEQUENTIAL_ENCODING);
  const out = new enc.DracoInt8Array();
  const size = e.EncodePointCloudToDracoBuffer(cloud, false, out);
  if (size <= 0) throw new Error('Draco encoding failed');
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = out.GetValue(i) & 0xff;
  enc.destroy(out);
  enc.destroy(e);
  enc.destroy(cloud);
  return { bytes, ids };
}

/** Pad a JSON object's text with spaces to a multiple of 8 bytes. */
function jsonBytes(obj: Record<string, unknown>): Uint8Array {
  let json = JSON.stringify(obj);
  while (json.length % 8 !== 0) json += ' ';
  return new TextEncoder().encode(json);
}

export interface DracoPntsTileOptions {
  /** POINTS_LENGTH; defaults to the encoded point count. */
  pointsLength?: number;
  /** Extra feature-table members (RTC_CENTER, BATCH_LENGTH, uncompressed accessors). */
  featureTable?: Record<string, unknown>;
  /** Replaces the extension's properties map. */
  properties?: Record<string, unknown>;
  /** Overrides the extension's byteLength. */
  byteLength?: number;
  /** Bytes appended to the feature-table binary after the stream. */
  extraBinary?: Uint8Array;
  /** A batch-table JSON section. */
  batchTable?: Record<string, unknown>;
}

/** Assemble a PNTS tile whose feature-table binary starts with the Draco stream. */
export function dracoPntsTile(
  encoded: DracoPntsEncoded,
  points: number,
  opts: DracoPntsTileOptions = {},
): ArrayBuffer {
  const ft = {
    POINTS_LENGTH: opts.pointsLength ?? points,
    ...opts.featureTable,
    extensions: {
      [DRACO_PNTS]: {
        properties: opts.properties ?? encoded.ids,
        byteOffset: 0,
        byteLength: opts.byteLength ?? encoded.bytes.length,
      },
    },
  };
  const ftJson = jsonBytes(ft);
  const extra = opts.extraBinary ?? new Uint8Array(0);
  const ftBinLength = Math.ceil((encoded.bytes.length + extra.length) / 8) * 8;
  const btJson = opts.batchTable ? jsonBytes(opts.batchTable) : new Uint8Array(0);
  const total = 28 + ftJson.length + ftBinLength + btJson.length;
  const buf = new ArrayBuffer(total);
  const view = new DataView(buf);
  view.setUint32(0, 0x73746e70, true);
  view.setUint32(4, 1, true);
  view.setUint32(8, total, true);
  view.setUint32(12, ftJson.length, true);
  view.setUint32(16, ftBinLength, true);
  view.setUint32(20, btJson.length, true);
  view.setUint32(24, 0, true);
  const bytes = new Uint8Array(buf);
  bytes.set(ftJson, 28);
  bytes.set(encoded.bytes, 28 + ftJson.length);
  bytes.set(extra, 28 + ftJson.length + encoded.bytes.length);
  bytes.set(btJson, 28 + ftJson.length + ftBinLength);
  return buf;
}

/** Assemble the same points as an uncompressed float32 POSITION (+ RGB) tile, with a batch-table JSON section when one is given. */
export function plainPntsTile(positions: Float32Array, rgb?: Uint8Array, batchTable?: Record<string, unknown>): ArrayBuffer {
  const points = positions.length / 3;
  const ft: Record<string, unknown> = { POINTS_LENGTH: points, POSITION: { byteOffset: 0 } };
  if (rgb) ft.RGB = { byteOffset: positions.byteLength };
  const ftJson = jsonBytes(ft);
  const binLength = Math.ceil((positions.byteLength + (rgb?.length ?? 0)) / 8) * 8;
  const btJson = batchTable ? jsonBytes(batchTable) : new Uint8Array(0);
  const total = 28 + ftJson.length + binLength + btJson.length;
  const buf = new ArrayBuffer(total);
  const view = new DataView(buf);
  view.setUint32(0, 0x73746e70, true);
  view.setUint32(4, 1, true);
  view.setUint32(8, total, true);
  view.setUint32(12, ftJson.length, true);
  view.setUint32(16, binLength, true);
  view.setUint32(20, btJson.length, true);
  const bytes = new Uint8Array(buf);
  bytes.set(ftJson, 28);
  const binStart = 28 + ftJson.length;
  for (let i = 0; i < positions.length; i++) view.setFloat32(binStart + i * 4, positions[i], true);
  if (rgb) bytes.set(rgb, binStart + positions.byteLength);
  bytes.set(btJson, binStart + binLength);
  return buf;
}

/**
 * Rewrite a sequential, quantised, POSITION-only stream so its symbol table
 * declares 64 unused symbols for each of `runs` bytes. Every point decodes to
 * symbol 0. The table takes the decoder about 12 bytes a symbol.
 */
export function withHugeSymbolTable(bytes: Uint8Array, runs: number): Uint8Array {
  // Header (11), point count (4), decoder count, attribute count, one
  // five-byte descriptor, the attribute's decoder type; then the prediction
  // method, its transform and the entropy-coded flag.
  const symbolsAt = 11 + 4 + 1 + 1 + 5 + 1 + 3;
  // After the symbols: the wrap transform's two int32 bounds, the three
  // minimum values, the range and the quantisation bits.
  const tail = bytes.slice(bytes.length - (8 + 12 + 4 + 1));
  const varint: number[] = [];
  for (let v = 1 + 64 * runs; ; v = Math.floor(v / 128)) {
    if (v < 128) { varint.push(v); break; }
    varint.push((v % 128) | 0x80);
  }
  const head = [
    ...bytes.slice(0, symbolsAt),
    1, // raw symbols, one table
    18, // bits per symbol, which selects a 20-bit table precision
    ...varint,
    0x02, 0x00, 0x40, // symbol 0 takes the whole 2^20 probability
  ];
  const out = new Uint8Array(head.length + runs + 2 + tail.length);
  out.set(head);
  out.fill(0xff, head.length, head.length + runs);
  out.set([1, 0], head.length + runs); // one byte of entropy-coded data
  out.set(tail, head.length + runs + 2);
  return out;
}
