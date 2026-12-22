/**
 * Draco-compressed PNTS tiles (3DTILES_draco_point_compression).
 *
 * Every fixture is encoded in the test with the reference encoder build in
 * node_modules/draco3d, and compared with the same points written
 * uncompressed. Decoded positions are the decoder's reconstruction, so they
 * are held to the quantisation step the encoder was given, never to equality.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodePnts, parsePnts } from '../src/io/tiles3d/pnts';
import { loadPnts } from '../src/io/loadPnts';
import { PntsChunkDecoder, type PntsDecodeMetadata } from '../src/io/tiles3d/pntsDecode';
import { getDracoDecoder } from '../src/io/draco/dracoDecoderModule';
import { globalPoints } from './helpers/meshFileBytes';
import { DRACO_PNTS, dracoPntsTile, encodePntsDraco, plainPntsTile, withHugeSymbolTable } from './helpers/dracoPnts';

/** Six points spanning 3 x 1.5 x 0.75: Draco quantises over the largest extent, 3. */
const positions = new Float32Array([
  0, 0, 0,
  3, 0.25, 0.5,
  1.25, 1.5, 0.75,
  2.5, 0.75, 0.125,
  0.5, 1.125, 0.375,
  1.75, 0.5, 0.625,
]);
const POINTS = positions.length / 3;
const rgb = new Uint8Array([255, 0, 0, 0, 255, 0, 0, 0, 255, 10, 20, 30, 200, 100, 50, 1, 2, 3]);
const step14 = 3 / (2 ** 14 - 1);

function worstAxisError(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let worst = 0;
  for (let i = 0; i < a.length; i++) worst = Math.max(worst, Math.abs(a[i] - b[i]));
  return worst;
}

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const meta = (tileTransform: number[] = IDENTITY): PntsDecodeMetadata => ({
  format: 'pnts',
  tileTransform,
  renderOrigin: [0, 0, 0],
});

describe('decodePnts: Draco point compression', () => {
  it('decodes POSITION and RGB to the uncompressed tile within the 14-bit step', async () => {
    const plain = parsePnts(plainPntsTile(positions, rgb));
    const encoded = await encodePntsDraco({ positions, rgb });
    const tile = await decodePnts(dracoPntsTile(encoded, POINTS));
    expect(tile.pointsLength).toBe(POINTS);
    expect(tile.positions.length).toBe(plain.positions.length);
    expect(worstAxisError(tile.positions, plain.positions)).toBeLessThanOrEqual(step14);
    expect([...(tile.colors as Uint8Array)]).toEqual([...(plain.colors as Uint8Array)]);
    expect(tile.quantizedVolumeOffset).toBeNull();
    expect(tile.dracoPositionStep).toBeCloseTo(step14, 12);
  });

  it('decodes NORMAL by its attribute id', async () => {
    const s = Math.SQRT1_2;
    const normals = new Float32Array([0, 0, 1, 1, 0, 0, 0, 1, 0, s, s, 0, 0, -s, s, -1, 0, 0]);
    const encoded = await encodePntsDraco({ positions, normals });
    const tile = await decodePnts(dracoPntsTile(encoded, POINTS));
    expect(tile.colors).toBeNull();
    // 10-bit octahedral normals land within about 0.003 of the source per component.
    expect(worstAxisError(tile.normals as Float32Array, normals)).toBeLessThan(0.01);
  });

  it('decodes RGBA as rgb and drops the alpha byte', async () => {
    const rgba = new Uint8Array(POINTS * 4);
    for (let i = 0; i < POINTS; i++) rgba.set([rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2], 7], i * 4);
    const encoded = await encodePntsDraco({ positions, rgba });
    const tile = await decodePnts(dracoPntsTile(encoded, POINTS));
    expect([...(tile.colors as Uint8Array)]).toEqual([...rgb]);
  });

  it('decodes BATCH_ID and checks it against BATCH_LENGTH', async () => {
    const batchIds = new Uint16Array([0, 1, 2, 1, 0, 2]);
    const encoded = await encodePntsDraco({ positions, batchIds });
    const tile = await decodePnts(dracoPntsTile(encoded, POINTS, { featureTable: { BATCH_LENGTH: 3 } }));
    expect([...(tile.batchIds as Uint32Array)]).toEqual([...batchIds]);
    // Not decoded at all when the caller keeps no batch metadata.
    const streamed = await decodePnts(dracoPntsTile(encoded, POINTS, { featureTable: { BATCH_LENGTH: 3 } }), {
      keepBatchMetadata: false,
    });
    expect(streamed.batchIds).toBeNull();
    await expect(
      decodePnts(dracoPntsTile(encoded, POINTS, { featureTable: { BATCH_LENGTH: 2 } })),
    ).rejects.toThrow(/BATCH_ID 2 at point 2 is not below BATCH_LENGTH 2/);
  });

  it('keeps each point paired with its colour when the encoder reorders points', async () => {
    const encoded = await encodePntsDraco({ positions, rgb, sequential: false });
    const tile = await decodePnts(dracoPntsTile(encoded, POINTS));
    const colors = tile.colors as Uint8Array;
    const matched = new Set<number>();
    for (let i = 0; i < POINTS; i++) {
      // The source point nearest the decoded one, and its colour.
      let best = -1;
      let bestD = Infinity;
      for (let j = 0; j < POINTS; j++) {
        const d = Math.max(...[0, 1, 2].map((a) => Math.abs(tile.positions[i * 3 + a] - positions[j * 3 + a])));
        if (d < bestD) [best, bestD] = [j, d];
      }
      expect(bestD).toBeLessThanOrEqual(step14);
      expect([...colors.subarray(i * 3, i * 3 + 3)]).toEqual([...rgb.subarray(best * 3, best * 3 + 3)]);
      matched.add(best);
    }
    expect(matched.size).toBe(POINTS);
  });

  it('reads unquantised Draco positions exactly and states no step', async () => {
    const encoded = await encodePntsDraco({ positions, positionBits: 0 });
    const tile = await decodePnts(dracoPntsTile(encoded, POINTS));
    expect([...tile.positions]).toEqual([...positions]);
    expect(tile.dracoPositionStep).toBeUndefined();
  });
});

describe('decodePnts: Draco refusals', () => {
  it('refuses a stream whose point count differs from POINTS_LENGTH', async () => {
    const encoded = await encodePntsDraco({ positions });
    await expect(decodePnts(dracoPntsTile(encoded, POINTS, { pointsLength: POINTS + 1 }))).rejects.toThrow(
      /holds 6 points where POINTS_LENGTH is 7/,
    );
  });

  it('refuses a property id the stream does not have', async () => {
    const encoded = await encodePntsDraco({ positions });
    await expect(
      decodePnts(dracoPntsTile(encoded, POINTS, { properties: { POSITION: 0, NORMAL: 7 } })),
    ).rejects.toThrow(/no attribute 7 for NORMAL/);
  });

  it('refuses an id that names an attribute of another kind', async () => {
    const encoded = await encodePntsDraco({ positions, rgb });
    await expect(
      decodePnts(dracoPntsTile(encoded, POINTS, { properties: { POSITION: 0, NORMAL: encoded.ids.RGB } })),
    ).rejects.toThrow(/does not hold NORMAL data/);
  });

  it('refuses a truncated stream rather than reading it as positions', async () => {
    const encoded = await encodePntsDraco({ positions });
    // Past the 15 header bytes and the 8 bytes of attribute descriptors, so
    // the decoder itself meets the cut.
    expect(encoded.bytes.length).toBeGreaterThan(26);
    const truncated = { ...encoded, bytes: encoded.bytes.slice(0, 26) };
    await expect(decodePnts(dracoPntsTile(truncated, POINTS))).rejects.toThrow(/does not decode as a point cloud/);
  });

  it('refuses a stream range past the feature-table binary', async () => {
    const encoded = await encodePntsDraco({ positions });
    await expect(decodePnts(dracoPntsTile(encoded, POINTS, { byteLength: 4096 }))).rejects.toThrow(
      /3DTILES_draco_point_compression extends past the feature-table binary section/,
    );
  });

  it('refuses a semantic the extension cannot compress, and an id named twice', async () => {
    const encoded = await encodePntsDraco({ positions, rgb });
    await expect(
      decodePnts(dracoPntsTile(encoded, POINTS, { properties: { POSITION: 0, POSITION_QUANTIZED: 1 } })),
    ).rejects.toThrow(/names POSITION_QUANTIZED, which it cannot compress/);
    await expect(
      decodePnts(dracoPntsTile(encoded, POINTS, { properties: { POSITION: 0, RGB: 0 } })),
    ).rejects.toThrow(/names attribute 0 twice/);
  });

  it('applies the point and decoded-byte ceilings before decoding', async () => {
    const encoded = await encodePntsDraco({ positions, rgb });
    const tile = dracoPntsTile(encoded, POINTS);
    await expect(decodePnts(tile, { maxPoints: POINTS - 1 })).rejects.toThrow(/exceeds the 5 point ceiling/);
    // Body, plus the stream copied into the decoder, plus the decoder's copy of
    // the attributes (POSITION 12 + 3 x 4 and RGB 3 + 3 x 4 bytes a point:
    // stored bytes plus an int32 a component), plus three live copies of the
    // decoded 15 bytes a point.
    const peak = tile.byteLength + encoded.bytes.length + POINTS * (24 + 15) + POINTS * 15 * 3;
    await expect(decodePnts(tile, { maxDecodedBytes: peak - 1 })).rejects.toThrow(/decoded byte ceiling/);
    await expect(decodePnts(tile, { maxDecodedBytes: peak })).resolves.toBeTruthy();
  });

  it.each([
    ['an id the stream does not hold', { height: 5 }, 'PNTS: the Draco stream has no attribute 5 for height.'],
    ['an id a semantic has', { height: 0 }, 'PNTS: 3DTILES_draco_point_compression names attribute 0 twice.'],
    ['one id for two properties', { height: 1, name: 1 }, 'PNTS: 3DTILES_draco_point_compression names attribute 1 twice.'],
    ['an id that is not a uint32', { height: -1 }, 'PNTS: 3DTILES_draco_point_compression id for height is not a uint32.'],
    ['properties that are not an object', [1], 'PNTS: 3DTILES_draco_point_compression.properties is not an object.'],
  ])('refuses a kept Draco batch table with %s, and ignores it when it is not kept', async (_, properties, message) => {
    const encoded = await encodePntsDraco({ positions, extra: [new Uint8Array(POINTS).fill(3)] });
    const tile = dracoPntsTile(encoded, POINTS, { batchTable: { extensions: { [DRACO_PNTS]: { properties } } } });
    await expect(decodePnts(tile)).rejects.toThrow(message);
    const streamed = await decodePnts(tile, { keepBatchMetadata: false });
    expect(streamed.pointsLength).toBe(POINTS);
  });

  it('refuses batch-table properties in a Draco stream the tile does not have', () => {
    const tile = plainPntsTile(positions, undefined, { extensions: { [DRACO_PNTS]: { properties: { height: 1 } } } });
    expect(() => parsePnts(tile)).toThrow('names properties, but the tile has no Draco stream');
    expect(parsePnts(tile, { keepBatchMetadata: false }).pointsLength).toBe(POINTS);
  });

  it('opens a tile with no Draco stream whose batch table names no property in one', () => {
    const tile = parsePnts(plainPntsTile(positions, undefined, { extensions: { [DRACO_PNTS]: { properties: {} } } }));
    expect(tile.pointsLength).toBe(POINTS);
    expect(tile.batchTable?.dracoProperties).toEqual([]);
  });

  it('refuses a POSITION id that names an attribute of another type', async () => {
    // Normals come out dequantised as three float32s, so only the attribute
    // type tells them from unquantised positions.
    const s = Math.SQRT1_2;
    const normals = new Float32Array([0, 0, 1, 1, 0, 0, 0, 1, 0, s, s, 0, 0, -s, s, -1, 0, 0]);
    const encoded = await encodePntsDraco({ positions, normals });
    await expect(
      decodePnts(dracoPntsTile(encoded, POINTS, { properties: { POSITION: encoded.ids.NORMAL } })),
    ).rejects.toThrow(`the Draco attribute ${encoded.ids.NORMAL} is not a POSITION attribute`);
  });

  it('refuses a Draco RGB beside an uncompressed RGBA', async () => {
    const encoded = await encodePntsDraco({ positions, rgb });
    const rgba = new Uint8Array(POINTS * 4).fill(200);
    await expect(
      decodePnts(
        dracoPntsTile(encoded, POINTS, {
          featureTable: { RGBA: { byteOffset: encoded.bytes.length } },
          extraBinary: rgba,
        }),
      ),
    ).rejects.toThrow(
      'PNTS: colour is declared as RGB in the 3DTILES_draco_point_compression stream and as uncompressed RGBA.',
    );
    // A Draco RGBA beside an uncompressed RGB keeps the rank: RGBA is read.
    const rgbaSource = new Uint8Array(POINTS * 4);
    for (let i = 0; i < POINTS; i++) rgbaSource.set([rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2], 255], i * 4);
    const withRgba = await encodePntsDraco({ positions, rgba: rgbaSource });
    const tile = await decodePnts(
      dracoPntsTile(withRgba, POINTS, {
        featureTable: { RGB: { byteOffset: withRgba.bytes.length } },
        extraBinary: new Uint8Array(POINTS * 3).fill(9),
      }),
    );
    expect([...(tile.colors as Uint8Array)]).toEqual([...rgb]);
  });

  it('refuses an uncompressed accessor whose bytes fall inside the stream', async () => {
    const encoded = await encodePntsDraco({ positions });
    await expect(
      decodePnts(dracoPntsTile(encoded, POINTS, { featureTable: { RGB: { byteOffset: 0 } } })),
    ).rejects.toThrow(/RGB overlaps the 3DTILES_draco_point_compression stream/);
  });

  it('reads an uncompressed channel placed after the stream', async () => {
    const encoded = await encodePntsDraco({ positions });
    const offset = encoded.bytes.length;
    const tile = await decodePnts(
      dracoPntsTile(encoded, POINTS, { featureTable: { RGB: { byteOffset: offset } }, extraBinary: rgb }),
    );
    expect([...(tile.colors as Uint8Array)]).toEqual([...rgb]);
  });

  it('is refused by the synchronous parsePnts, which never reads the stream as float32', async () => {
    const encoded = await encodePntsDraco({ positions });
    expect(() => parsePnts(dracoPntsTile(encoded, POINTS, { featureTable: { POSITION: { byteOffset: 0 } } }))).toThrow(
      /decodes through decodePnts/,
    );
  });
});

describe('loadPnts and the streaming decoder: Draco tiles', () => {
  it('loadPnts adds RTC_CENTER and states the position step', async () => {
    const rtc: [number, number, number] = [4194304, -1048576, 2097152];
    const encoded = await encodePntsDraco({ positions, rgb });
    const cloud = await loadPnts(dracoPntsTile(encoded, POINTS, { featureTable: { RTC_CENTER: rtc } }), 'd.pnts');
    expect(cloud.pointCount).toBe(POINTS);
    for (let i = 0; i < POINTS; i++) {
      for (let a = 0; a < 3; a++) {
        const real = cloud.positions[i * 3 + a] + cloud.origin[a];
        expect(Math.abs(real - (rtc[a] + positions[i * 3 + a]))).toBeLessThanOrEqual(step14 + 1e-6);
      }
    }
    expect(cloud.metadata?.dracoPositionStep?.step).toBeCloseTo(step14, 12);
    expect(cloud.metadata?.dracoPositionStep?.largestAxis).toBe(false);
  });

  it('loadPnts opens the committed tiny-draco.pnts fixture with the values FIXTURES.md records', async () => {
    const bytes = readFileSync(new URL('./fixtures/tiny-draco.pnts', import.meta.url));
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const tile = await decodePnts(buffer);
    expect(tile.pointsLength).toBe(64);
    const step = 3.5 / 16383;
    expect(tile.dracoPositionStep).toBeCloseTo(step, 12);
    const colors = tile.colors as Uint8Array;
    for (let j = 0; j < 8; j++) {
      for (let i = 0; i < 8; i++) {
        const p = j * 8 + i;
        const expected = [i * 0.5, j * 0.5, ((i + j) % 8) * 0.045];
        for (let a = 0; a < 3; a++) expect(Math.abs(tile.positions[p * 3 + a] - expected[a])).toBeLessThanOrEqual(step);
        expect([...colors.subarray(p * 3, p * 3 + 3)]).toEqual([i * 32, j * 32, 128]);
      }
    }
  });

  it('loadPnts states no step for an uncompressed tile', async () => {
    const cloud = await loadPnts(plainPntsTile(positions, rgb));
    expect(cloud.metadata?.dracoPositionStep).toBeUndefined();
  });

  it.each([true, false])(
    'loadPnts opens a tile whose stream also holds batch-table properties and names what it does not keep (sequential %s)',
    async (sequential) => {
      const encoded = await encodePntsDraco({ positions, rgb, sequential, extra: [new Uint8Array(POINTS).fill(3), new Uint8Array(POINTS).fill(4)] });
      const tile = dracoPntsTile(encoded, POINTS, {
        batchTable: {
          Name: ['a'],
          Intensity: { byteOffset: 0, componentType: 'UNSIGNED_BYTE', type: 'SCALAR' },
          Height: { byteOffset: 0, componentType: 'UNSIGNED_BYTE', type: 'SCALAR' },
          extensions: { [DRACO_PNTS]: { properties: { Intensity: 2, Height: 3 } } },
        },
      });
      const cloud = await loadPnts(tile);
      expect(cloud.pointCount).toBe(POINTS);
      const points = globalPoints(cloud);
      for (let i = 0; i < POINTS; i++) {
        // The kd-tree method reorders points, so each source point is looked for.
        const nearest = Math.min(...points.map((p) => Math.max(...p.map((v, a) => Math.abs(v - positions[i * 3 + a])))));
        expect(nearest).toBeLessThanOrEqual(step14);
      }
      expect(cloud.metadata?.dracoPositionStep?.step).toBeCloseTo(step14, 9);
      expect(cloud.metadata?.loadWarnings).toEqual(['The PNTS batch-table properties Intensity, Height, Name are not kept.']);
      // The table names the properties whose values its binary section does not hold.
      expect((await decodePnts(tile)).batchTable?.dracoProperties).toEqual(['Intensity', 'Height']);
    },
  );

  it('charges the batch-table properties of a kept batch table against the byte ceiling', async () => {
    const encoded = await encodePntsDraco({ positions, rgb, extra: [new Uint8Array(POINTS).fill(3)] });
    const tile = dracoPntsTile(encoded, POINTS, { batchTable: { extensions: { [DRACO_PNTS]: { properties: { Intensity: 2 } } } } });
    // Stored POSITION 12, RGB 3, Intensity 1 bytes a point, an int32 for each of
    // the 7 components, and three copies of the decoded 15 bytes a point.
    const peak = tile.byteLength + encoded.bytes.length + POINTS * (16 + 28) + POINTS * 15 * 3;
    await expect(decodePnts(tile, { maxDecodedBytes: peak - 1 })).rejects.toThrow(/decoded byte ceiling/);
    await expect(decodePnts(tile, { maxDecodedBytes: peak })).resolves.toBeTruthy();
  });

  it('refuses an attribute that neither the feature table nor the batch table names', async () => {
    const encoded = await encodePntsDraco({ positions, extra: [new Uint8Array(POINTS), new Uint8Array(POINTS)] });
    const tile = dracoPntsTile(encoded, POINTS, { batchTable: { extensions: { [DRACO_PNTS]: { properties: { Intensity: 1 } } } } });
    await expect(loadPnts(tile)).rejects.toThrow('the Draco stream holds attribute 2, which 3DTILES_draco_point_compression does not name');
  });

  it('loadPnts names an uncompressed batch table the same way', async () => {
    const named = async (table: Record<string, unknown>) => (await loadPnts(plainPntsTile(positions, rgb, table))).metadata?.loadWarnings;
    expect(await named({ Height: [1] })).toEqual(['The PNTS batch-table property Height is not kept.']);
    expect(await named({ Height: [1], extensions: { '3DTILES_batch_table_hierarchy': {} }, extras: {} }))
      .toEqual(['The PNTS batch-table properties Height, 3DTILES_batch_table_hierarchy are not kept.']);
    const many = Object.fromEntries(Array.from({ length: 23 }, (_, i) => [i === 0 ? 'x'.repeat(90) : `p${i}`, [0]]));
    expect((await named(many))?.[0]).toMatch(/ x{60}\.\.\., p1, .*, p19 and 3 more are not kept\.$/);
    expect(await named({})).toBeUndefined();
  });

  it('loadPnts names batch-table extras, an empty property name and extensions that are not an object', async () => {
    const named = async (table: Record<string, unknown>) => (await loadPnts(plainPntsTile(positions, rgb, table))).metadata?.loadWarnings;
    expect(await named({ extras: { site: 'A' } })).toEqual(['The PNTS batch-table extras are not kept.']);
    expect(await named({ Height: [1], extras: 0 })).toEqual(['The PNTS batch-table property Height is not kept, and neither are the batch-table extras.']);
    expect(await named({ '': [1], ' ': [2] })).toEqual(['The PNTS batch-table properties "", " " are not kept.']);
    expect(await named({ extensions: ['a'] })).toEqual(['The PNTS batch-table property extensions is not kept.']);
    expect(await named({ extras: null, extensions: null })).toBeUndefined();
  });

  it('loadPnts says that batch ids are not kept', async () => {
    const encoded = await encodePntsDraco({ positions, batchIds: new Uint16Array([0, 1, 0, 1, 0, 1]) });
    const load = async (batchTable?: Record<string, unknown>) =>
      (await loadPnts(dracoPntsTile(encoded, POINTS, { featureTable: { BATCH_LENGTH: 2 }, batchTable }))).metadata?.loadWarnings;
    expect(await load()).toEqual(['The PNTS batch ids are not kept.']);
    expect(await load({ Name: ['a', 'b'] })).toEqual(['The PNTS batch-table property Name is not kept, and neither are the batch ids.']);
    expect(await load({ extras: { site: 'A' } })).toEqual(['The PNTS batch-table extras and batch ids are not kept.']);
    expect(await load({ Name: ['a', 'b'], extras: { site: 'A' } }))
      .toEqual(['The PNTS batch-table property Name is not kept, and neither are the batch-table extras or the batch ids.']);
  });

  it('PntsChunkDecoder decodes a Draco tile and keeps the largest placed step', async () => {
    const encoded = await encodePntsDraco({ positions, rgb });
    const decoder = new PntsChunkDecoder();
    expect(decoder.dracoPositionStep).toBeUndefined();
    const scale2 = [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1];
    const out = await decoder.decode(dracoPntsTile(encoded, POINTS), meta(scale2));
    expect(out.pointCount).toBe(POINTS);
    const doubled = positions.map((v) => v * 2);
    expect(worstAxisError(out.positions, doubled)).toBeLessThanOrEqual(2 * step14 + 1e-6);
    expect([...(out.rgb as Uint8Array)]).toEqual([...rgb]);
    expect(decoder.dracoPositionStep?.step).toBeCloseTo(2 * step14, 12);
    expect(decoder.dracoPositionStep?.largestAxis).toBe(false);
    // A second tile placed at a different scale on one axis: the step is the
    // largest, flagged as such.
    const stretched = [1, 0, 0, 0, 0, 3, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    await decoder.decode(dracoPntsTile(encoded, POINTS), meta(stretched));
    expect(decoder.dracoPositionStep?.step).toBeCloseTo(3 * step14, 12);
    expect(decoder.dracoPositionStep?.largestAxis).toBe(true);
  });
});

describe('decodePnts: the Draco header is read before the decoder runs', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** A copy of the stream with one header byte, or the int32 at `offset`, replaced. */
  function patched(bytes: Uint8Array, offset: number, value: number, int32 = false): Uint8Array {
    const copy = bytes.slice();
    const view = new DataView(copy.buffer);
    if (int32) view.setInt32(offset, value, true);
    else view.setUint8(offset, value);
    return copy;
  }

  it.each([
    ['sequential', true, 0],
    ['kd-tree', false, 1],
  ])('decodes a %s stream, whose header names that method', async (_name, sequential, method) => {
    const encoded = await encodePntsDraco({ positions, rgb, sequential });
    expect(String.fromCharCode(...encoded.bytes.subarray(0, 5))).toBe('DRACO');
    expect(encoded.bytes[8]).toBe(method);
    expect(new DataView(encoded.bytes.buffer).getInt32(11, true)).toBe(POINTS);
    const tile = await decodePnts(dracoPntsTile(encoded, POINTS));
    expect(tile.pointsLength).toBe(POINTS);
    expect(tile.dracoPositionStep).toBeCloseTo(step14, 12);
  });

  it.each([true, false])(
    'refuses a stream whose header point count differs from POINTS_LENGTH without calling the decoder (sequential %s)',
    async (sequential) => {
      const draco = await getDracoDecoder();
      const encoded = await encodePntsDraco({ positions, rgb, sequential });
      const bytes = patched(encoded.bytes, 11, 0x01000000, true);
      const heapBefore = draco.HEAPU8.length;
      const spy = vi.spyOn(draco.Decoder.prototype, 'DecodeArrayToPointCloud');
      await expect(decodePnts(dracoPntsTile({ bytes, ids: encoded.ids }, POINTS))).rejects.toThrow(
        /holds 16777216 points where POINTS_LENGTH is 6/,
      );
      expect(spy).not.toHaveBeenCalled();
      expect(draco.HEAPU8.length).toBe(heapBefore);
    },
  );

  it.each([
    ['an unknown major version', 5, 3, /bitstream version 3\.3/],
    ['an unknown minor version', 6, 9, /bitstream version 2\.9/],
    ['a mesh encoder type', 7, 1, /not a point cloud/],
    ['an unknown method', 8, 2, /encoding method 2/],
    ['the metadata flag', 10, 0x80, /carries metadata/],
    ['a wrong magic', 0, 0x45, /DRACO header/],
  ])('refuses %s before calling the decoder', async (_name, offset, value, message) => {
    const draco = await getDracoDecoder();
    const encoded = await encodePntsDraco({ positions });
    const spy = vi.spyOn(draco.Decoder.prototype, 'DecodeArrayToPointCloud');
    const bytes = patched(encoded.bytes, offset, value);
    await expect(decodePnts(dracoPntsTile({ bytes, ids: encoded.ids }, POINTS))).rejects.toThrow(message);
    expect(spy).not.toHaveBeenCalled();
  });

  it('refuses a stream shorter than its header', async () => {
    const encoded = await encodePntsDraco({ positions });
    const bytes = encoded.bytes.slice(0, 12);
    await expect(
      decodePnts(dracoPntsTile({ bytes, ids: encoded.ids }, POINTS, { byteLength: 12 })),
    ).rejects.toThrow(/shorter than its header/);
  });
});

describe('decodePnts: a cancelled Draco decode', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('skips the decode when the signal is already aborted', async () => {
    const draco = await getDracoDecoder();
    const encoded = await encodePntsDraco({ positions, rgb });
    const spy = vi.spyOn(draco.Decoder.prototype, 'DecodeArrayToPointCloud');
    const controller = new AbortController();
    controller.abort();
    await expect(decodePnts(dracoPntsTile(encoded, POINTS), { signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
    const decoder = new PntsChunkDecoder();
    await expect(decoder.decode(dracoPntsTile(encoded, POINTS), meta(), controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(spy).not.toHaveBeenCalled();
    expect(decoder.dracoPositionStep).toBeUndefined();
  });

  it('drops the result when the signal aborts during the decode', async () => {
    const draco = await getDracoDecoder();
    const encoded = await encodePntsDraco({ positions, rgb });
    const controller = new AbortController();
    const original = draco.Decoder.prototype.DecodeArrayToPointCloud;
    vi.spyOn(draco.Decoder.prototype, 'DecodeArrayToPointCloud').mockImplementation(function (this: unknown, ...args) {
      controller.abort();
      return original.apply(this, args);
    });
    await expect(decodePnts(dracoPntsTile(encoded, POINTS), { signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
  });

  it('decodes as before with a signal that is not aborted', async () => {
    const encoded = await encodePntsDraco({ positions, rgb });
    const tile = await decodePnts(dracoPntsTile(encoded, POINTS), { signal: new AbortController().signal });
    expect(tile.pointsLength).toBe(POINTS);
  });
});

describe('decodePnts: the Draco attribute descriptors are read before the decoder runs', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** A decode function that records its calls and hands the job to the in-thread decode. */
  async function spiedDecode() {
    const { decodePntsDracoInThread } = await import('../src/io/tiles3d/pnts');
    return vi.fn(decodePntsDracoInThread);
  }

  it.each([true, false])(
    'refuses a stream with an attribute the extension does not name, before the decode starts (sequential %s)',
    async (sequential) => {
      const draco = await getDracoDecoder();
      const encoded = await encodePntsDraco({ positions, rgb, sequential, extra: [new Uint8Array(POINTS).fill(3)] });
      const decodeSpy = vi.spyOn(draco.Decoder.prototype, 'DecodeArrayToPointCloud');
      const dracoDecode = await spiedDecode();
      const heapBefore = draco.HEAPU8.length;
      await expect(decodePnts(dracoPntsTile(encoded, POINTS), { dracoDecode })).rejects.toThrow(
        'PNTS: the Draco stream holds attribute 2, which 3DTILES_draco_point_compression does not name.',
      );
      expect(dracoDecode).not.toHaveBeenCalled();
      expect(decodeSpy).not.toHaveBeenCalled();
      expect(draco.HEAPU8.length).toBe(heapBefore);
    },
  );

  it.each([true, false])(
    'opens a streamed tile whose stream also holds Draco batch-table properties, and charges them (sequential %s)',
    async (sequential) => {
      const encoded = await encodePntsDraco({ positions, rgb, sequential, extra: [new Uint8Array(POINTS).fill(3)] });
      const tile = dracoPntsTile(encoded, POINTS, {
        batchTable: { Intensity: { byteOffset: 0, componentType: 'UNSIGNED_BYTE', type: 'SCALAR' }, extensions: { [DRACO_PNTS]: { properties: { Intensity: 2 } } } },
      });
      const opts = { keepBatchMetadata: false };
      // Stored POSITION 12, RGB 3, Intensity 1 bytes a point, an int32 for each
      // of the 7 components, and three copies of the decoded 15 bytes a point.
      const peak = tile.byteLength + encoded.bytes.length + POINTS * (16 + 28) + POINTS * 15 * 3;
      await expect(decodePnts(tile, { ...opts, maxDecodedBytes: peak - 1 })).rejects.toThrow(/decoded byte ceiling/);
      const out = await decodePnts(tile, { ...opts, maxDecodedBytes: peak });
      expect(out.pointsLength).toBe(POINTS);
      expect([...(out.colors as Uint8Array)].sort()).toEqual([...rgb].sort());
    },
  );

  it('charges every attribute in the stream, including the ones the decode does not read', async () => {
    const rgba = new Uint8Array(POINTS * 4).fill(9);
    const batchIds = new Uint16Array([0, 1, 2, 1, 0, 2]);
    const encoded = await encodePntsDraco({ positions, rgb, rgba, batchIds });
    const tile = dracoPntsTile(encoded, POINTS, { featureTable: { BATCH_LENGTH: 3 } });
    // RGB is named but not read (RGBA outranks it) and BATCH_ID is not read
    // when batch metadata is dropped; the decoder still decodes both. Stored
    // sizes: POSITION 12, RGB 3, RGBA 4, BATCH_ID 2 bytes a point, each plus
    // an int32 a component (3, 3, 4 and 1 components).
    const attributeBytes = POINTS * (12 + 3 + 4 + 2 + 4 * (3 + 3 + 4 + 1));
    // Decoded: position 12, colour 3 and batch id 4 bytes a point.
    const decoded = POINTS * (12 + 3 + 4);
    const peak = tile.byteLength + encoded.bytes.length + attributeBytes + decoded * 3;
    const opts = { keepBatchMetadata: false };
    await expect(decodePnts(tile, { ...opts, maxDecodedBytes: peak - 1 })).rejects.toThrow(
      `+ ${attributeBytes} bytes of Draco attributes`,
    );
    const out = await decodePnts(tile, { ...opts, maxDecodedBytes: peak });
    expect([...(out.colors as Uint8Array)]).toEqual(new Array(POINTS * 3).fill(9));
    expect(out.batchIds).toBeNull();
  });

  /** A copy of the stream with the bytes at `offset` replaced. */
  function patchedAt(bytes: Uint8Array, offset: number, ...values: number[]): Uint8Array {
    const copy = bytes.slice();
    copy.set(values, offset);
    return copy;
  }

  // Sequential, POSITION then RGB: byte 15 is the attribute decoder count, 16
  // the attribute count, 17 to 21 the POSITION descriptor (type, data type,
  // components, normalized, id) and 22 to 26 the RGB one.
  it.each([
    ['two attribute decoders', 15, [2], /has 2 attribute decoders; a point cloud with one is read/],
    ['no attributes', 16, [0], /declares no attributes/],
    ['more attributes than the stream has bytes for', 16, [0x7f], /ends inside its attribute descriptors/],
    ['an undefined data type', 18, [12], /names data type 12, which Draco does not define/],
    ['an attribute with no components', 19, [0], /declares no components/],
    ['a POSITION with 255 components', 19, [255], /the Draco attribute 0 does not hold POSITION data/],
    ['a POSITION stored as float64', 18, [10], /the Draco attribute 0 does not hold POSITION data/],
    ['a colour stored as float32', 23, [9], /the Draco attribute 1 does not hold RGB data/],
    ['an id held twice', 26, [0], /holds attribute 0 twice/],
  ])('refuses %s before calling the decoder', async (_name, offset, values, message) => {
    const draco = await getDracoDecoder();
    const encoded = await encodePntsDraco({ positions, rgb });
    expect([...encoded.bytes.subarray(15, 27)]).toEqual([1, 2, 0, 9, 3, 0, 0, 2, 2, 3, 0, 1]);
    const spy = vi.spyOn(draco.Decoder.prototype, 'DecodeArrayToPointCloud');
    const bytes = patchedAt(encoded.bytes, offset, ...values);
    await expect(decodePnts(dracoPntsTile({ bytes, ids: encoded.ids }, POINTS))).rejects.toThrow(message);
    expect(spy).not.toHaveBeenCalled();
  });

  // POSITION then the second attribute: its descriptor is bytes 22 to 26, and
  // byte 24 its component count.
  it.each([
    [
      'a 255-component BATCH_ID when batch metadata is dropped',
      { batchIds: new Uint16Array([0, 1, 2, 1, 0, 2]) },
      { keepBatchMetadata: false },
      { featureTable: { BATCH_LENGTH: 3 } },
      'PNTS: the Draco attribute 1 does not hold BATCH_ID data.',
    ],
    [
      'a 255-component RGB beside RGBA',
      { rgb, rgba: new Uint8Array(POINTS * 4).fill(9) },
      {},
      {},
      'PNTS: the Draco attribute 1 does not hold RGB data.',
    ],
  ])('refuses %s, which the decode does not read, before calling the decoder', async (_name, src, opts, tileOpts, message) => {
    const draco = await getDracoDecoder();
    const encoded = await encodePntsDraco({ positions, ...src });
    expect(encoded.ids).toMatchObject({ POSITION: 0 });
    expect(Object.values(encoded.ids)).toContain(1);
    expect(encoded.bytes[24]).toBeLessThan(255);
    const spy = vi.spyOn(draco.Decoder.prototype, 'DecodeArrayToPointCloud');
    const dracoDecode = await spiedDecode();
    const bytes = patchedAt(encoded.bytes, 24, 255);
    const tile = dracoPntsTile({ bytes, ids: encoded.ids }, POINTS, tileOpts);
    await expect(decodePnts(tile, { ...opts, dracoDecode })).rejects.toThrow(message);
    expect(dracoDecode).not.toHaveBeenCalled();
    expect(spy).not.toHaveBeenCalled();
  });

  it('refuses a named id the stream does not hold before calling the decoder', async () => {
    const draco = await getDracoDecoder();
    const encoded = await encodePntsDraco({ positions });
    const spy = vi.spyOn(draco.Decoder.prototype, 'DecodeArrayToPointCloud');
    await expect(
      decodePnts(dracoPntsTile(encoded, POINTS, { properties: { POSITION: 0, NORMAL: 7 } })),
    ).rejects.toThrow(/no attribute 7 for NORMAL/);
    expect(spy).not.toHaveBeenCalled();
  });

  it.each([
    ['sequential', true],
    ['kd-tree', false],
  ])('decodes a %s stream with POSITION, RGB, RGBA, NORMAL and BATCH_ID', async (_name, sequential) => {
    const s = Math.SQRT1_2;
    const normals = new Float32Array([0, 0, 1, 1, 0, 0, 0, 1, 0, s, s, 0, 0, -s, s, -1, 0, 0]);
    const rgba = new Uint8Array(POINTS * 4);
    for (let i = 0; i < POINTS; i++) rgba.set([i * 40, 255 - i * 40, i * 7, 99], i * 4);
    const batchIds = new Uint16Array([0, 1, 2, 3, 4, 5]);
    const encoded = await encodePntsDraco({ positions, rgb, rgba, normals, batchIds, sequential });
    expect(Object.keys(encoded.ids).sort()).toEqual(['BATCH_ID', 'NORMAL', 'POSITION', 'RGB', 'RGBA']);
    const tile = await decodePnts(dracoPntsTile(encoded, POINTS, { featureTable: { BATCH_LENGTH: POINTS } }));
    expect(tile.pointsLength).toBe(POINTS);
    const ids = tile.batchIds as Uint32Array;
    const colors = tile.colors as Uint8Array;
    const decodedNormals = tile.normals as Float32Array;
    // The kd-tree method reorders points; the batch id says which source point each one is.
    expect([...ids].sort()).toEqual([0, 1, 2, 3, 4, 5]);
    for (let i = 0; i < POINTS; i++) {
      const j = ids[i];
      for (let a = 0; a < 3; a++) {
        expect(Math.abs(tile.positions[i * 3 + a] - positions[j * 3 + a])).toBeLessThanOrEqual(step14);
        expect(Math.abs(decodedNormals[i * 3 + a] - normals[j * 3 + a])).toBeLessThan(0.01);
      }
      // RGBA outranks RGB.
      expect([...colors.subarray(i * 3, i * 3 + 3)]).toEqual([...rgba.subarray(j * 4, j * 4 + 3)]);
    }
  });
});

describe('decodePnts: the decoder memory limit', () => {
  const hostile = async (runs: number) => {
    const encoded = await encodePntsDraco({ positions });
    return dracoPntsTile({ bytes: withHugeSymbolTable(encoded.bytes, runs), ids: encoded.ids }, POINTS);
  };

  it('decodes a stream with a small padded symbol table, so the hostile one is refused for its size alone', async () => {
    const tile = await decodePnts(await hostile(16));
    expect(tile.pointsLength).toBe(POINTS);
  });

  it('refuses a small tile whose symbol table needs far more memory than its points, and releases that memory', async () => {
    const before = await getDracoDecoder();
    const tile = await hostile(256 * 1024);
    expect(tile.byteLength).toBeLessThan(300_000);
    await expect(decodePnts(tile)).rejects.toThrow(/needs more than \d+ MiB of decoder memory/);
    expect(before.HEAPU8.length).toBeLessThanOrEqual(64 * 2 ** 20);
    const after = await getDracoDecoder();
    expect(after).not.toBe(before);
    expect(after.HEAPU8.length).toBeLessThan(32 * 2 ** 20);
    const encoded = await encodePntsDraco({ positions, rgb });
    const good = await decodePnts(dracoPntsTile(encoded, POINTS));
    expect([...(good.colors as Uint8Array)]).toEqual([...rgb]);
  });

  it.each([true, false])('leaves room for an ordinary 300,000-point tile with every semantic (sequential %s)', async (sequential) => {
    const n = 300_000;
    const at = (i: number) => (Math.imul(i + 1, 2654435761) >>> 0) / 2 ** 32;
    const big = {
      positions: Float32Array.from({ length: n * 3 }, (_, i) => at(i) * 500),
      rgba: Uint8Array.from({ length: n * 4 }, (_, i) => at(i) * 256),
      normals: Float32Array.from({ length: n * 3 }, (_, i) => at(i) - 0.5),
      positionBits: 22,
      sequential,
    };
    const tile = await decodePnts(dracoPntsTile(await encodePntsDraco(big), n));
    expect(tile.pointsLength).toBe(n);
    expect((await getDracoDecoder()).HEAPU8.length).toBeGreaterThan(2 ** 24);
  });
});
