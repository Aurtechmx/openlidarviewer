/**
 * Builds Draco-compressed GLB files in memory for tests, with the encoder in
 * the installed draco3d package. Nothing here ships in the app.
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

interface EncoderModule {
  POSITION: number;
  NORMAL: number;
  COLOR: number;
  Mesh: new () => object;
  PointCloud: new () => object;
  MeshBuilder: new () => {
    AddFacesToMesh(mesh: object, faces: number, indices: Uint32Array): void;
    AddFloatAttributeToMesh(mesh: object, type: number, count: number, components: number, data: Float32Array): number;
    AddUInt8Attribute(mesh: object, type: number, count: number, components: number, data: Uint8Array): number;
  };
  PointCloudBuilder: new () => {
    AddFloatAttribute(cloud: object, type: number, count: number, components: number, data: Float32Array): number;
  };
  Encoder: new () => {
    SetAttributeQuantization(type: number, bits: number): void;
    EncodeMeshToDracoBuffer(mesh: object, out: object): number;
    EncodePointCloudToDracoBuffer(cloud: object, deduplicate: boolean, out: object): number;
  };
  DracoInt8Array: new () => { GetValue(i: number): number };
}

let encoderModule: Promise<EncoderModule> | undefined;
function encoder(): Promise<EncoderModule> {
  encoderModule ??= (require('draco3d') as { createEncoderModule(o: object): Promise<EncoderModule> }).createEncoderModule({});
  return encoderModule;
}

export interface DracoSource {
  positions: Float32Array;
  /** Triangle indices; omitted, the data is encoded as a Draco point cloud. */
  indices?: Uint32Array;
  normals?: Float32Array;
  /** RGB bytes, three per vertex. */
  colors?: Uint8Array;
  positionBits?: number;
  normalBits?: number;
}

export interface DracoEncoded {
  bytes: Uint8Array;
  ids: { POSITION: number; NORMAL?: number; COLOR_0?: number };
}

/** Encode one primitive's data as a Draco stream. */
export async function encodeDraco(src: DracoSource): Promise<DracoEncoded> {
  const enc = await encoder();
  const count = src.positions.length / 3;
  const e = new enc.Encoder();
  e.SetAttributeQuantization(enc.POSITION, src.positionBits ?? 14);
  e.SetAttributeQuantization(enc.NORMAL, src.normalBits ?? 10);
  const out = new enc.DracoInt8Array();
  const ids: DracoEncoded['ids'] = { POSITION: 0 };
  let size: number;
  if (src.indices) {
    const builder = new enc.MeshBuilder();
    const mesh = new enc.Mesh();
    builder.AddFacesToMesh(mesh, src.indices.length / 3, src.indices);
    ids.POSITION = builder.AddFloatAttributeToMesh(mesh, enc.POSITION, count, 3, src.positions);
    if (src.normals) ids.NORMAL = builder.AddFloatAttributeToMesh(mesh, enc.NORMAL, count, 3, src.normals);
    if (src.colors) ids.COLOR_0 = builder.AddUInt8Attribute(mesh, enc.COLOR, count, 3, src.colors);
    size = e.EncodeMeshToDracoBuffer(mesh, out);
  } else {
    const builder = new enc.PointCloudBuilder();
    const cloud = new enc.PointCloud();
    ids.POSITION = builder.AddFloatAttribute(cloud, enc.POSITION, count, 3, src.positions);
    size = e.EncodePointCloudToDracoBuffer(cloud, false, out);
  }
  if (size <= 0) throw new Error('Draco encoding failed');
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = out.GetValue(i) & 0xff;
  return { bytes, ids };
}

/** Assemble a GLB from a JSON document and a binary chunk. */
export function assembleGlb(doc: object, bin: Uint8Array): ArrayBuffer {
  const pad4 = (n: number): number => Math.ceil(n / 4) * 4;
  const json = new TextEncoder().encode(JSON.stringify(doc));
  const jsonLength = pad4(json.length);
  const binLength = pad4(bin.length);
  const out = new ArrayBuffer(12 + 8 + jsonLength + (bin.length ? 8 + binLength : 0));
  const v = new DataView(out);
  const u8 = new Uint8Array(out);
  v.setUint32(0, 0x46546c67, true);
  v.setUint32(4, 2, true);
  v.setUint32(8, out.byteLength, true);
  v.setUint32(12, jsonLength, true);
  v.setUint32(16, 0x4e4f534a, true);
  u8.fill(0x20, 20, 20 + jsonLength);
  u8.set(json, 20);
  if (bin.length) {
    v.setUint32(20 + jsonLength, binLength, true);
    v.setUint32(24 + jsonLength, 0x004e4942, true);
    u8.set(bin, 28 + jsonLength);
  }
  return out;
}

export const DRACO = 'KHR_draco_mesh_compression';

/**
 * The glTF document for one Draco primitive whose stream is the whole binary
 * chunk. `vertexCount` is what the POSITION accessor declares.
 */
export function dracoDoc(encoded: DracoEncoded, vertexCount: number, more: Record<string, unknown> = {}): Record<string, unknown> {
  const attributes: Record<string, number> = { POSITION: 0 };
  const accessors: object[] = [{ componentType: 5126, type: 'VEC3', count: vertexCount }];
  if (encoded.ids.NORMAL !== undefined) {
    attributes.NORMAL = accessors.length;
    accessors.push({ componentType: 5126, type: 'VEC3', count: vertexCount });
  }
  if (encoded.ids.COLOR_0 !== undefined) {
    attributes.COLOR_0 = accessors.length;
    accessors.push({ componentType: 5121, normalized: true, type: 'VEC3', count: vertexCount });
  }
  return {
    asset: { version: '2.0' },
    extensionsUsed: [DRACO],
    extensionsRequired: [DRACO],
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes, mode: 4, extensions: { [DRACO]: { bufferView: 0, attributes: encoded.ids } } }] }],
    accessors,
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: encoded.bytes.length }],
    buffers: [{ byteLength: encoded.bytes.length }],
    ...more,
  };
}
