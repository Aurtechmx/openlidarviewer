#!/usr/bin/env node
/**
 * Writes tests/fixtures/tiny-draco.glb: tests/fixtures/tiny.glb (a cube of 8
 * vertices and 12 triangles) with its one primitive compressed by the Draco
 * encoder in the installed draco3d package, positions quantised to 14 bits.
 * The output lists KHR_draco_mesh_compression as used and required and keeps
 * no uncompressed copy.
 *
 *   node scripts/gen-gltf-draco-fixture.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const draco3d = require('draco3d');

export const POSITION_QUANTIZATION_BITS = 14;

const src = readFileSync(resolve(ROOT, 'tests/fixtures/tiny.glb'));
const jsonLength = src.readUInt32LE(12);
const doc = JSON.parse(src.subarray(20, 20 + jsonLength).toString('utf8'));
const bin = src.subarray(20 + jsonLength + 8);
const slice = (accessor, Ctor, width) => {
  const view = doc.bufferViews[accessor.bufferView];
  const at = bin.byteOffset + (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  return new Ctor(bin.buffer.slice(at, at + accessor.count * width * Ctor.BYTES_PER_ELEMENT));
};
const primitive = doc.meshes[0].primitives[0];
const indices = slice(doc.accessors[primitive.indices], Uint32Array, 1);
const positions = slice(doc.accessors[primitive.attributes.POSITION], Float32Array, 3);

const enc = await draco3d.createEncoderModule({});
const builder = new enc.MeshBuilder();
const mesh = new enc.Mesh();
builder.AddFacesToMesh(mesh, indices.length / 3, indices);
const positionId = builder.AddFloatAttributeToMesh(mesh, enc.POSITION, positions.length / 3, 3, positions);
const encoder = new enc.Encoder();
encoder.SetAttributeQuantization(enc.POSITION, POSITION_QUANTIZATION_BITS);
const out = new enc.DracoInt8Array();
const size = encoder.EncodeMeshToDracoBuffer(mesh, out);
if (size <= 0) throw new Error('Draco encoding failed');
const compressed = new Uint8Array(size);
for (let i = 0; i < size; i++) compressed[i] = out.GetValue(i) & 0xff;

const name = 'KHR_draco_mesh_compression';
const outDoc = {
  ...doc,
  asset: { version: '2.0', generator: 'olv-fixture' },
  extensionsUsed: [name],
  extensionsRequired: [name],
  accessors: doc.accessors.map(({ bufferView: _view, byteOffset: _offset, ...rest }) => rest),
  meshes: [{ primitives: [{ ...primitive, extensions: { [name]: { bufferView: 0, attributes: { POSITION: positionId } } } }] }],
  bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: size }],
  buffers: [{ byteLength: size }],
};
const pad4 = (n) => Math.ceil(n / 4) * 4;
const json = Buffer.from(JSON.stringify(outDoc));
const jsonChunk = Buffer.alloc(pad4(json.length), 0x20);
json.copy(jsonChunk);
const binChunk = Buffer.alloc(pad4(size));
binChunk.set(compressed);
const glb = Buffer.alloc(12 + 8 + jsonChunk.length + 8 + binChunk.length);
glb.writeUInt32LE(0x46546c67, 0);
glb.writeUInt32LE(2, 4);
glb.writeUInt32LE(glb.length, 8);
glb.writeUInt32LE(jsonChunk.length, 12);
glb.writeUInt32LE(0x4e4f534a, 16);
jsonChunk.copy(glb, 20);
glb.writeUInt32LE(binChunk.length, 20 + jsonChunk.length);
glb.writeUInt32LE(0x004e4942, 24 + jsonChunk.length);
binChunk.copy(glb, 28 + jsonChunk.length);
writeFileSync(resolve(ROOT, 'tests/fixtures/tiny-draco.glb'), glb);
console.log(`wrote tests/fixtures/tiny-draco.glb (${glb.length} bytes, ${size} Draco bytes)`);
