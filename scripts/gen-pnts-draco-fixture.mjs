#!/usr/bin/env node
/**
 * Writes tests/fixtures/tiny-draco.pnts: a 3D Tiles PNTS tile of 64 points
 * (an 8 x 8 grid at 0.5 m spacing, z from 0 to 0.315 m) with RGB, whose
 * feature table holds only a 3DTILES_draco_point_compression stream. The
 * stream is encoded by the Draco encoder in the installed draco3d package
 * with the sequential method and positions quantised to 14 bits.
 *
 *   node scripts/gen-pnts-draco-fixture.mjs
 */
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const draco3d = require('draco3d');

export const POSITION_QUANTIZATION_BITS = 14;
/** Draco's sequential point-cloud method; the encoder build exports no name for it. */
const POINT_CLOUD_SEQUENTIAL_ENCODING = 0;
const SIDE = 8;
const POINTS = SIDE * SIDE;

const positions = new Float32Array(POINTS * 3);
const rgb = new Uint8Array(POINTS * 3);
for (let j = 0; j < SIDE; j++) {
  for (let i = 0; i < SIDE; i++) {
    const p = j * SIDE + i;
    positions.set([i * 0.5, j * 0.5, ((i + j) % 8) * 0.045], p * 3);
    rgb.set([i * 32, j * 32, 128], p * 3);
  }
}

const enc = await draco3d.createEncoderModule({});
const builder = new enc.PointCloudBuilder();
const cloud = new enc.PointCloud();
const ids = {
  POSITION: builder.AddFloatAttribute(cloud, enc.POSITION, POINTS, 3, positions),
  RGB: builder.AddUInt8Attribute(cloud, enc.COLOR, POINTS, 3, rgb),
};
const encoder = new enc.Encoder();
encoder.SetAttributeQuantization(enc.POSITION, POSITION_QUANTIZATION_BITS);
encoder.SetEncodingMethod(POINT_CLOUD_SEQUENTIAL_ENCODING);
const out = new enc.DracoInt8Array();
const size = encoder.EncodePointCloudToDracoBuffer(cloud, false, out);
if (size <= 0) throw new Error('Draco encoding failed');
const stream = new Uint8Array(size);
for (let i = 0; i < size; i++) stream[i] = out.GetValue(i) & 0xff;

/** JSON text padded with spaces to a multiple of 8 bytes. */
const jsonBytes = (obj) => {
  let text = JSON.stringify(obj);
  while (text.length % 8 !== 0) text += ' ';
  return Buffer.from(text);
};
const ftJson = jsonBytes({
  POINTS_LENGTH: POINTS,
  extensions: { '3DTILES_draco_point_compression': { properties: ids, byteOffset: 0, byteLength: size } },
});
const ftBinLength = Math.ceil(size / 8) * 8;
const tile = Buffer.alloc(28 + ftJson.length + ftBinLength);
tile.writeUInt32LE(0x73746e70, 0);
tile.writeUInt32LE(1, 4);
tile.writeUInt32LE(tile.length, 8);
tile.writeUInt32LE(ftJson.length, 12);
tile.writeUInt32LE(ftBinLength, 16);
ftJson.copy(tile, 28);
tile.set(stream, 28 + ftJson.length);
writeFileSync(resolve(ROOT, 'tests/fixtures/tiny-draco.pnts'), tile);
console.log(`wrote tests/fixtures/tiny-draco.pnts (${tile.length} bytes, ${size} Draco bytes)`);
