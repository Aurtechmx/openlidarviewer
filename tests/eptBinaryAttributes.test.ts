/**
 * Binary EPT attributes: classification flags given as one packed byte or as
 * PDAL's separate dimensions, and scale and offset on attributes other than
 * the coordinates. The fixture datasets are in
 * tests/fixtures/ept-binary-attributes (see its README).
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseEptMetadata } from '../src/io/ept/eptDetect';
import { decodeEptBinaryTile, eptFlagLayoutNotes } from '../src/io/ept/eptBinaryDecode';
import type { EptSchemaField } from '../src/io/ept/eptTypes';
import { sampleStridedTerrain } from '../src/render/terrainStreamSample';
import { rasterizeDtm } from '../src/terrain/ground/rasterizeDtm';
import { decodeEptLaszipTile } from '../src/io/ept/eptLaszipDecode';
import { EptBinaryWorkerClient } from '../src/io/ept/worker/eptBinaryWorkerClient';
import { eptBinaryFakeWorker } from './helpers/eptBinaryFakeWorker';

const DIR = join(__dirname, 'fixtures', 'ept-binary-attributes');

function openFixture(name: string): { schema: readonly EptSchemaField[]; tile: ArrayBuffer; count: number } {
  const parsed = parseEptMetadata(readFileSync(join(DIR, name, 'ept.json'), 'utf8'));
  if (!parsed.isEpt) throw new Error(`fixture ${name} is not EPT`);
  const hierarchy = JSON.parse(readFileSync(join(DIR, name, 'ept-hierarchy', '0-0-0-0.json'), 'utf8')) as Record<string, number>;
  const bytes = readFileSync(join(DIR, name, 'ept-data', '0-0-0-0.bin'));
  const tile = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return { schema: parsed.metadata.schema, tile, count: hierarchy['0-0-0-0'] };
}

/** Decode a fixture and run it through the terrain sample and a 1-cell median DTM. */
function readFixture(name: string) {
  const { schema, tile, count } = openFixture(name);
  const decoded = decodeEptBinaryTile(tile, count, schema, [0, 0, 0]);
  const sampled = sampleStridedTerrain(
    [],
    [{ key: '0-0-0-0', pos: decoded.positions, cls: decoded.classification, flags: decoded.classificationFlags }],
    3, 100, true,
  );
  if (!sampled) throw new Error('no terrain sample');
  const points: { x: number; y: number; z: number }[] = [];
  for (let j = 0; j < sampled.positions.length; j += 3) {
    points.push({ x: sampled.positions[j], y: sampled.positions[j + 1], z: sampled.positions[j + 2] });
  }
  const grid = rasterizeDtm(points, new Uint8Array(points.length).fill(1), {
    grid: { originH1: 0, originH2: 0, cols: 1, rows: 1, cellSizeM: 1 },
    aggregation: 'median',
  });
  return {
    decoded,
    flags: decoded.classificationFlags ? Array.from(decoded.classificationFlags) : null,
    excluded: sampled.withheldExcludedCount,
    status: sampled.withheldExcluded,
    retained: points.length,
    positions: Array.from(sampled.positions),
    median: grid.z[0],
    intensity: decoded.intensity ? Array.from(decoded.intensity) : null,
    gpsTime: decoded.gpsTime ? Array.from(decoded.gpsTime) : null,
  };
}

describe('binary EPT fixtures', () => {
  const packed = readFixture('packed');
  const separate = readFixture('separate');
  const scaled = readFixture('scaled');

  it('reads the packed flags and leaves the two withheld returns out of terrain', () => {
    expect(packed.flags).toEqual([0, 4, 4]);
    expect(packed.excluded).toBe(2);
    expect(packed.status).toBe(true);
    expect(packed.retained).toBe(1);
    expect(packed.median).toBe(10);
    expect(packed.intensity).toEqual([20, 21, 22]);
    expect(packed.gpsTime).toEqual([100, 102, 104]);
  });

  it('gives separate flag fields the same mask, exclusions and retained coordinates', () => {
    expect(separate.flags).toEqual(packed.flags);
    expect(separate.excluded).toBe(packed.excluded);
    expect(separate.status).toBe(packed.status);
    expect(separate.positions).toEqual(packed.positions);
    expect(separate.median).toBe(packed.median);
  });

  it('applies the declared scale and offset to intensity and GPS time', () => {
    expect(scaled.intensity).toEqual([50, 52, 54]);
    expect(scaled.gpsTime).toEqual([1050, 1051, 1052]);
  });
});

// ── Unit tests on generated tiles ───────────────────────────────────────────

type Field = EptSchemaField & { value: (i: number) => number };

const axes: Field[] = (['X', 'Y', 'Z'] as const).map((name, k) => ({
  name, type: 'signed', size: 4, scale: 0.01, value: (i: number) => (k === 2 ? [1000, 9000, 10000][i] : (i + 1) * 10),
}));
const u8 = (name: string, value: (i: number) => number, extra: Partial<EptSchemaField> = {}): Field =>
  ({ name, type: 'unsigned', size: 1, ...extra, value });

function build(fields: Field[], n = 3): { schema: EptSchemaField[]; tile: ArrayBuffer } {
  const stride = fields.reduce((s, f) => s + f.size, 0);
  const buf = new ArrayBuffer(n * stride);
  const v = new DataView(buf);
  for (let i = 0; i < n; i++) {
    let off = i * stride;
    for (const f of fields) {
      const x = f.value(i);
      if (f.type === 'float') { if (f.size === 8) v.setFloat64(off, x, true); else v.setFloat32(off, x, true); }
      else if (f.size === 4) { if (f.type === 'signed') v.setInt32(off, x, true); else v.setUint32(off, x, true); }
      else if (f.size === 2) v.setUint16(off, x, true);
      else v.setUint8(off, x);
      off += f.size;
    }
  }
  const schema = fields.map(({ value: _v, ...f }) => f);
  return { schema, tile: buf };
}

const decode = (fields: Field[]) => {
  const { schema, tile } = build(fields);
  return decodeEptBinaryTile(tile, 3, schema, [0, 0, 0]);
};

const separateFlags = (withheld: (i: number) => number): Field[] => [
  u8('Synthetic', () => 0), u8('KeyPoint', (i) => (i === 0 ? 1 : 0)), u8('Withheld', withheld), u8('Overlap', () => 0),
];

describe('classification flags in binary EPT', () => {
  it('packed and separate fields give the same mask', () => {
    const packed = decode([...axes, u8('ClassFlags', (i) => (i === 0 ? 2 : 4))]);
    const split = decode([...axes, ...separateFlags((i) => (i === 0 ? 0 : 1))]);
    expect(Array.from(split.classificationFlags!)).toEqual(Array.from(packed.classificationFlags!));
    expect(Array.from(split.positions)).toEqual(Array.from(packed.positions));
  });

  it('uses the flags when both layouts are declared and agree', () => {
    const d = decode([...axes, u8('ClassFlags', (i) => (i === 0 ? 2 : 4)), ...separateFlags((i) => (i === 0 ? 0 : 1))]);
    expect(Array.from(d.classificationFlags!)).toEqual([2, 4, 4]);
    expect(d.classificationFlagConflicts).toBeUndefined();
  });

  it('counts points where the two layouts disagree and marks them withheld', () => {
    // Point 2 says Withheld in the packed byte only; point 0 says KeyPoint in the separate field only.
    const d = decode([...axes, u8('ClassFlags', (i) => (i === 2 ? 4 : 0)), ...separateFlags(() => 0)]);
    expect(d.classificationFlagConflicts).toBe(2);
    expect(Array.from(d.classificationFlags!)).toEqual([4, 0, 4]);
  });

  it('leaves the flags channel absent when Withheld is not declared, and says so', () => {
    const fields = [...axes, u8('Synthetic', () => 0), u8('Overlap', () => 1)];
    expect(decode(fields).classificationFlags).toBeUndefined();
    const notes = eptFlagLayoutNotes(build(fields).schema);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain('no Withheld field');
  });

  it('notes a flag layout the decoder cannot read before any return is used', () => {
    const notes = eptFlagLayoutNotes(build([...axes, u8('ClassificationFlags', () => 4)]).schema);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain('"ClassificationFlags"');
    expect(eptFlagLayoutNotes(build([...axes, u8('ClassFlags', () => 4)]).schema)).toEqual([]);
  });

  it('refuses a separate flag field wider than one byte', () => {
    const { schema, tile } = build([...axes, { name: 'Withheld', type: 'unsigned', size: 2, value: () => 1 }]);
    expect(() => decodeEptBinaryTile(tile, 3, schema, [0, 0, 0])).toThrow(/Withheld/);
  });
});

describe('scale and offset on non-coordinate attributes', () => {
  const intensity = (extra: Partial<EptSchemaField>): Field =>
    ({ name: 'Intensity', type: 'unsigned', size: 2, ...extra, value: (i) => 20 + i });
  const gps = (extra: Partial<EptSchemaField>): Field =>
    ({ name: 'GpsTime', type: 'float', size: 8, ...extra, value: (i) => 100 + 2 * i });

  it('identity leaves the stored values', () => {
    const d = decode([...axes, intensity({ scale: 1, offset: 0 }), gps({})]);
    expect(Array.from(d.intensity!)).toEqual([20, 21, 22]);
    expect(Array.from(d.gpsTime!)).toEqual([100, 102, 104]);
    expect(d.attributeNotes).toBeUndefined();
  });

  it('offset only', () => {
    const d = decode([...axes, intensity({ offset: 5 }), gps({ offset: 1000 })]);
    expect(Array.from(d.intensity!)).toEqual([25, 26, 27]);
    expect(Array.from(d.gpsTime!)).toEqual([1100, 1102, 1104]);
  });

  it('scale only', () => {
    const d = decode([...axes, intensity({ scale: 3 }), gps({ scale: 0.25 })]);
    expect(Array.from(d.intensity!)).toEqual([60, 63, 66]);
    expect(Array.from(d.gpsTime!)).toEqual([25, 25.5, 26]);
  });

  it('applies the transform once', () => {
    const d = decode([...axes, intensity({ scale: 2, offset: 10 })]);
    expect(Array.from(d.intensity!)).toEqual([50, 52, 54]);
  });

  it('leaves out an attribute whose values do not fit its channel, with a note, instead of clamping', () => {
    const d = decode([...axes, intensity({ scale: 4000 }), u8('Classification', () => 2)]);
    expect(d.intensity).toBeUndefined();
    expect(d.attributeNotes?.[0]).toContain('"Intensity"');
    expect(Array.from(d.classification!)).toEqual([2, 2, 2]);
  });

  it('leaves out a scaled integer attribute that lands between integers', () => {
    const d = decode([...axes, intensity({ scale: 0.5 })]);
    expect(d.intensity).toBeUndefined();
    expect(d.attributeNotes).toHaveLength(1);
  });

  it('keeps a scaled GPS time exactly in its Float64 channel', () => {
    const d = decode([...axes, gps({ scale: 1e-6, offset: 1.5e9 })]);
    expect(Array.from(d.gpsTime!)).toEqual([100, 102, 104].map((t) => t * 1e-6 + 1.5e9));
  });
});

describe('LASzip EPT tiles', () => {
  it('take the classification flags from each LAS record', async () => {
    // A laszip tile is a complete LAS file: its flags sit in the record and
    // its intensity and GPS time have no scale, so the EPT schema adds nothing.
    const bytes = readFileSync(join(__dirname, 'fixtures', 'withheld-flags.laz'));
    const tile = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const d = await decodeEptLaszipTile(tile, [0, 0, 0]);
    const flags = Array.from(d.classificationFlags!);
    expect(flags.filter((f) => f & 4)).toHaveLength(3);
    expect(flags.filter((f) => f & 8)).toHaveLength(2);
    expect(flags.filter((f) => f & 1)).toHaveLength(1);
    expect(flags.filter((f) => f & 2)).toHaveLength(1);
  });
});

describe('the decode worker on the fixture datasets', () => {
  const names = readdirSync(DIR, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);

  it.each(names)('%s gives the page decoder’s channels, notes and flags', async (name) => {
    const { schema, tile, count } = openFixture(name);
    const worker = await eptBinaryFakeWorker();
    const client = new EptBinaryWorkerClient(() => worker);
    for (const pointSemantics of [false, true]) {
      const page = decodeEptBinaryTile(tile, count, schema, [0, 0, 0], undefined, undefined, pointSemantics);
      const own = await client.decodeTile({
        generation: 1, buffer: tile.slice(0), pointCount: count, schema, renderOrigin: [0, 0, 0], pointSemantics,
      });
      expect(own).toEqual(page);
    }
    expect(tile.byteLength).toBeGreaterThan(0);
  });
});
