/**
 * E57 `returnIndex` / `returnCount` reach the cloud as measured LAS return
 * numbers, for an organized (gridded) scan and an unstructured point list, and
 * survive LAS 1.2 and LAS 1.4 export.
 */
import { describe, it, expect } from 'vitest';
import { loadE57 } from '../src/io/loadE57';
import { loadLas } from '../src/io/loadLas';
import { convertCloud } from '../src/convert/convertCloud';
import type { PointCloud } from '../src/model/PointCloud';
import { buildE57 } from './helpers/e57Writer';
import type { E57FieldSpec, E57ScanSpec } from './helpers/e57Writer';

const UTM_12N =
  'PROJCS["WGS 84 / UTM zone 12N",GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],' +
  'PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],' +
  'PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",-111],PARAMETER["scale_factor",0.9996],' +
  'PARAMETER["false_easting",500000],PARAMETER["false_northing",0],UNIT["metre",1],AUTHORITY["EPSG","32612"]]';

/** `pulses` pulses of `returns` records each, every pulse's returns along one ray. */
function pulseScan(returns: number, gridded: boolean, pulses = 8): E57ScanSpec {
  const rows = Math.ceil(pulses / 4);
  const x: number[] = [];
  const y: number[] = [];
  const z: number[] = [];
  const index: number[] = [];
  const count: number[] = [];
  const row: number[] = [];
  const column: number[] = [];
  for (let p = 0; p < pulses; p++) {
    for (let r = 0; r < returns; r++) {
      x.push(500000 + p);
      y.push(4000000 + p);
      z.push(100 - r * 2);
      index.push(r);
      count.push(returns);
      row.push(Math.floor(p / 4));
      column.push(p % 4);
    }
  }
  const fields: E57FieldSpec[] = [
    { name: 'cartesianX', type: 'float', values: x },
    { name: 'cartesianY', type: 'float', values: y },
    { name: 'cartesianZ', type: 'float', values: z },
    { name: 'returnIndex', type: 'integer', minimum: 0, maximum: 3, values: index },
    { name: 'returnCount', type: 'integer', minimum: 0, maximum: 3, values: count },
  ];
  if (gridded) {
    fields.push(
      { name: 'rowIndex', type: 'integer', minimum: 0, maximum: rows - 1, values: row },
      { name: 'columnIndex', type: 'integer', minimum: 0, maximum: 3, values: column },
    );
  }
  return {
    name: gridded ? 'grid' : 'list',
    fields,
    ...(gridded ? { indexBounds: { row: [0, rows - 1], column: [0, 3], return: [0, returns - 1] } } : {}),
  };
}

function file(returns: number, gridded: boolean, pulses = 8): ArrayBuffer {
  return buildE57({ scans: [pulseScan(returns, gridded, pulses)], coordinateMetadata: UTM_12N });
}

/** "returnNumber/returnCount" → occurrences. */
function histogram(c: PointCloud): Record<string, number> {
  const out: Record<string, number> = {};
  for (let i = 0; i < c.pointCount; i++) {
    const key = `${c.returnNumber![i]}/${c.returnCount![i]}`;
    out[key] = (out[key] ?? 0) + 1;
  }
  return out;
}

async function exportAndReopen(cloud: PointCloud, format: 'las' | 'las14'): Promise<PointCloud> {
  const { file: out, report } = convertCloud(cloud, { format });
  expect(report.ok).toBe(true);
  const bytes = out!.bytes as Uint8Array;
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  return loadLas(ab, 'las', `pulses.${format}.las`);
}

describe('E57 measured returns', () => {
  for (const gridded of [true, false]) {
    const form = gridded ? 'organized scan' : 'point list';

    it(`${form}: maps zero-based returnIndex to LAS return numbers 1..3`, async () => {
      const cloud = await loadE57(file(3, gridded), `pulse-three-${form}.e57`);
      expect(cloud.pointCount).toBe(24);
      expect(histogram(cloud)).toEqual({ '1/3': 8, '2/3': 8, '3/3': 8 });
      expect(cloud.metadata?.syntheticReturnNumbers).toBeUndefined();
      expect(cloud.organizedRange !== undefined).toBe(gridded);
    });

    for (const format of ['las', 'las14'] as const) {
      it(`${form}: ${format === 'las' ? 'LAS 1.2' : 'LAS 1.4'} export keeps eight each of 1/3, 2/3 and 3/3, measured`, async () => {
        const cloud = await loadE57(file(3, gridded), `pulse-three-${form}.e57`);
        const back = await exportAndReopen(cloud, format);
        expect(back.pointCount).toBe(24);
        expect(histogram(back)).toEqual({ '1/3': 8, '2/3': 8, '3/3': 8 });
        let last = 0;
        for (let i = 0; i < back.pointCount; i++) if (back.returnNumber![i] === back.returnCount![i]) last++;
        expect(last).toBe(8);
        expect(back.metadata?.syntheticReturnNumbers).toBeUndefined();
      });
    }

    it(`${form}: a single-return control gives 24 single returns`, async () => {
      const control = await loadE57(file(1, gridded, 24), `pulse-single-${form}.e57`);
      expect(control.pointCount).toBe(24);
      expect(histogram(control)).toEqual({ '1/1': 24 });
      for (const format of ['las', 'las14'] as const) {
        const back = await exportAndReopen(control, format);
        expect(histogram(back)).toEqual({ '1/1': 24 });
        expect(back.metadata?.syntheticReturnNumbers).toBeUndefined();
      }
    });
  }

  it('leaves the return channel out, says so, and records the loss, when one merged scan lacks it', async () => {
    const without: E57ScanSpec = {
      name: 'plain',
      fields: pulseScan(3, false).fields.filter((f) => f.name.startsWith('cartesian')),
    };
    const cloud = await loadE57(buildE57({ scans: [pulseScan(3, false), without] }), 'mixed.e57');
    expect(cloud.pointCount).toBe(48);
    expect(cloud.returnNumber).toBeUndefined();
    expect(cloud.metadata?.loadWarnings?.some((w) => /return number channel is left out of the merged cloud/.test(w) && /"plain"/.test(w))).toBe(true);
    expect(cloud.metadata?.spectral?.channelGaps).toEqual([{ channel: 'return numbers', measured: 24, without: 24 }]);
  });
});

describe('E57 class and return values that are not a class or a return', () => {
  const fields = pulseScan(1, false, 3).fields.slice(0, 3);
  const open = (...extra: E57FieldSpec[]): Promise<PointCloud> =>
    loadE57(buildE57({ scans: [{ name: 'pier', fields: [...fields, ...extra] }], coordinateMetadata: UTM_12N }), 'pier.e57');
  const classes = (values: number[]): E57FieldSpec => ({ name: 'classification', type: 'float', values });

  it.each([1.5, 2.25, NaN, -1, 300])('leaves the classification out for the value %s and keeps the points', async (bad) => {
    const cloud = await open(classes([1, bad, 9]));
    expect(cloud.pointCount).toBe(3);
    expect(cloud.classification).toBeUndefined();
    expect(cloud.metadata?.loadWarnings?.join(' ')).toContain('classification');
    expect(cloud.metadata?.spectral?.fieldsNotKept).toEqual(['classification']);
    expect(convertCloud(cloud, { format: 'las14' }).report.ok).toBe(false);
    expect(convertCloud(cloud, { format: 'las14', allowSpectralLoss: true }).report.ok).toBe(true);
  });

  it('reads whole classes stored as floats', async () => {
    const cloud = await open(classes([0, 2, 255]));
    expect(Array.from(cloud.classification!)).toEqual([0, 2, 255]);
  });

  it('leaves the return numbers out for the second and third return of a one-return pulse', async () => {
    const cloud = await open(
      { name: 'returnIndex', type: 'integer', minimum: 0, maximum: 3, values: [0, 1, 2] },
      { name: 'returnCount', type: 'integer', minimum: 0, maximum: 3, values: [1, 1, 1] },
      classes([2, 2, 2]),
    );
    expect(cloud.pointCount).toBe(3);
    expect(Array.from(cloud.classification!)).toEqual([2, 2, 2]);
    expect(cloud.returnNumber).toBeUndefined();
    expect(cloud.returnCount).toBeUndefined();
    expect(cloud.metadata?.spectral?.fieldsNotKept).toEqual(['returnIndex', 'returnCount']);
    for (const format of ['las', 'las14'] as const) {
      expect(convertCloud(cloud, { format }).report.ok).toBe(false);
      const { file, report } = convertCloud(cloud, { format, allowSpectralLoss: true });
      expect(report.ok).toBe(true);
      const bytes = file!.bytes as Uint8Array;
      const back = await loadLas(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, 'las', 'pier.las');
      expect(histogram(back)).toEqual({ '1/1': 3 });
      if (format === 'las14') expect(back.metadata?.syntheticReturnNumbers).toBe(true);
    }
  });
});
