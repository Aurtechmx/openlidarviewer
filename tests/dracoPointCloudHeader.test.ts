/**
 * The Draco point-cloud header and attribute descriptor reader, checked
 * against what the draco3d decoder itself reports for streams the draco3d
 * encoder writes, and against hand-built streams it must refuse.
 */
import { describe, expect, it } from 'vitest';
import { DRACO_MAX_ATTRIBUTES, readDracoPointCloudHeader } from '../src/io/draco/dracoPointCloudHeader';
import { getDracoDecoder, type DracoAttribute, type DracoGeometry } from '../src/io/draco/dracoDecoderModule';
import { encodePntsDraco } from './helpers/dracoPnts';

const positions = new Float32Array([0, 0, 0, 3, 0.25, 0.5, 1.25, 1.5, 0.75, 2.5, 0.75, 0.125]);
const POINTS = positions.length / 3;

type OracleAttribute = DracoAttribute & { unique_id(): number };
type OracleDecoder = { GetAttribute(geometry: DracoGeometry, index: number): OracleAttribute };
type OracleGeometry = DracoGeometry & { num_attributes(): number };

/** What the decoder reports for every attribute of a stream, in order. */
async function decoderView(bytes: Uint8Array) {
  const draco = await getDracoDecoder();
  const decoder = new draco.Decoder();
  const cloud = new draco.PointCloud() as OracleGeometry;
  try {
    const data = new Int8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(decoder.DecodeArrayToPointCloud(data, data.byteLength, cloud).ok()).toBe(true);
    const out: { uniqueId: number; components: number; dataType: number; attributeType: number }[] = [];
    for (let i = 0; i < cloud.num_attributes(); i++) {
      const att = (decoder as unknown as OracleDecoder).GetAttribute(cloud, i);
      out.push({
        uniqueId: att.unique_id(),
        components: att.num_components(),
        dataType: att.data_type(),
        attributeType: att.attribute_type(),
      });
    }
    return out;
  } finally {
    draco.destroy(cloud);
    draco.destroy(decoder);
  }
}

/** A version 2.3 sequential point-cloud header for `points`, followed by `rest`. */
function stream(points: number, rest: number[]): Uint8Array {
  const bytes = new Uint8Array(15 + rest.length);
  bytes.set([0x44, 0x52, 0x41, 0x43, 0x4f, 2, 3, 0, 0, 0, 0]);
  new DataView(bytes.buffer).setInt32(11, points, true);
  bytes.set(rest, 15);
  return bytes;
}

describe('readDracoPointCloudHeader: attribute descriptors', () => {
  it.each([
    ['sequential', true],
    ['kd-tree', false],
  ])('reads the descriptors the decoder reads, for a %s stream of 133 attributes', async (_name, sequential) => {
    // 133 attributes put the attribute count and the ids from 128 up in two-byte varints.
    const extra = Array.from({ length: 130 }, (_, k) => new Uint8Array(POINTS).fill(k));
    const rgba = new Uint8Array(POINTS * 4).fill(5);
    const batchIds = new Uint16Array([0, 1, 2, 3]);
    const encoded = await encodePntsDraco({ positions, rgba, batchIds, sequential, extra });
    expect(encoded.bytes.subarray(16, 18)).toEqual(new Uint8Array([0x85, 0x01]));
    const header = readDracoPointCloudHeader(encoded.bytes, POINTS);
    expect(header.method).toBe(sequential ? 0 : 1);
    expect(header.attributes).toHaveLength(133);
    const oracle = await decoderView(encoded.bytes);
    expect(header.attributes.map(({ uniqueId, components, dataType, attributeType }) => ({
      uniqueId, components, dataType, attributeType,
    }))).toEqual(oracle);
    expect(header.attributes.at(-1)?.uniqueId).toBe(132);
    // POSITION float32 x3, RGBA uint8 x4, BATCH_ID uint16 x1, then 130 uint8 x1.
    expect(header.attributes.reduce((sum, a) => sum + a.bytesPerPoint, 0)).toBe(12 + 4 + 2 + 130);
  });

  it('reads a five-byte unique id up to 2^32 - 1', () => {
    const header = readDracoPointCloudHeader(stream(1, [1, 1, 0, 9, 3, 0, 0xff, 0xff, 0xff, 0xff, 0x0f]), 1);
    expect(header.attributes).toEqual([
      { attributeType: 0, dataType: 9, components: 3, uniqueId: 2 ** 32 - 1, bytesPerPoint: 12 },
    ]);
  });

  it.each([
    ['a varint past 32 bits', [1, 1, 0, 9, 3, 0, 0xff, 0xff, 0xff, 0xff, 0x10], /varint past 32 bits/],
    ['a varint that runs on past five bytes', [1, 1, 0, 9, 3, 0, 0x80, 0x80, 0x80, 0x80, 0x80, 0x00], /varint past 32 bits/],
    ['a stream that ends at the decoder count', [], /ends inside its attribute descriptors/],
    ['a stream that ends inside an id varint', [1, 1, 0, 9, 3, 0, 0x80], /ends inside its attribute descriptors/],
    ['a stream that ends inside a descriptor', [1, 2, 0, 9, 3, 0, 0, 2, 2, 3], /ends inside its attribute descriptors/],
    [`more than ${DRACO_MAX_ATTRIBUTES} attributes`, [1, 0x81, 0x02], /declares 257 attributes; at most 256 are read/],
    ['no attribute decoder', [0], /has 0 attribute decoders/],
  ])('refuses %s', (_name, rest, message) => {
    expect(() => readDracoPointCloudHeader(stream(1, rest), 1)).toThrow(message);
  });
});
