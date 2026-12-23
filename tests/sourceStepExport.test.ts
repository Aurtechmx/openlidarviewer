/**
 * A converted file and the export summary state the step of a source whose
 * coordinates are 32-bit floats. A source stored to 1 mm or finer, or in
 * integers or 64-bit floats, adds no line.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadPly } from '../src/io/loadPly';
import { convertCloud } from '../src/convert/convertCloud';
import { lasToLaz } from '../src/convert/lazWrite';
import { buildExportSummary, type ExportSummaryInput } from '../src/export/exportSummary';
import { exportCloudBytesWithDigests, pointCsvProvenanceWithDigests, toObj, toPly, toXyz } from '../src/io/exporters';
import { buildResidentSnapshot, streamedMetadata } from '../src/render/streaming/residentSnapshot';
import { exportClassFacts, streamedExportFacts } from '../src/ui/ExportPanel';
import { spatialContextFrom } from '../src/geo/SpatialContext';
import type { PointCloud } from '../src/model/PointCloud';
import type { CrsInfo } from '../src/io/crs';
import { plyBinaryBytes, type Pt } from './helpers/meshFileBytes';
import { installFakeDom } from './support/measurePanelDom';

beforeAll(() => installFakeDom({ ns: true }));

const UTM: Pt[] = [[400000, 3200000, 500], [400010, 3200020, 503], [400020, 3200000, 501]];
const LOCAL: Pt[] = [[0, 0, 0], [100, 150, 5], [200, 200, 20]];
const UTM13: CrsInfo = { source: 'epsg', epsg: 32613, name: 'WGS 84 / UTM zone 13N', isGeographic: false, linearUnit: 'metre', linearUnitToMetres: 1 };
const FEET: CrsInfo = { source: 'epsg', epsg: 2229, name: 'NAD83 / California zone 5 (ftUS)', isGeographic: false, linearUnit: 'us-survey-foot', linearUnitToMetres: 1200 / 3937 };
const MERCATOR: CrsInfo = { source: 'epsg', epsg: 3857, name: 'WGS 84 / Pseudo-Mercator', isGeographic: false, linearUnit: 'metre', linearUnitToMetres: 1 };
const DEGREES: CrsInfo = { source: 'epsg', epsg: 4326, name: 'WGS 84', isGeographic: true, linearUnit: 'unknown', linearUnitToMetres: 1 };

const TAIL = 'The points are no more precise than this step.';
const METRES = `Source coordinate step: up to 0.250 m on the source Y axis (32-bit source coordinates). ${TAIL}`;

const ply = (points: Pt[], type: 'float' | 'double' = 'float'): Promise<PointCloud> => loadPly(plyBinaryBytes(points, [type, type, type], true), 'scan.ply');
const latin = (b: Uint8Array): string => new TextDecoder('latin1').decode(b);
const stepLines = (text: string): string[] => text.match(/Source coordinate step:[^\n\0]*/g) ?? [];

describe('converted files', () => {
  it.each(['las', 'las14', 'xyz', 'asc'] as const)('%s states the step, and the report warns', async (format) => {
    const { file, report } = convertCloud(await ply(UTM), { format, resolvedSourceCrs: UTM13 });
    expect(stepLines(latin(file!.bytes))).toEqual([METRES]);
    expect(report.log).toContainEqual({ level: 'warn', message: METRES });
  });

  it('a LAZ keeps the statement of its LAS', async () => {
    const { file } = convertCloud(await ply(UTM), { format: 'las14', resolvedSourceCrs: UTM13 });
    expect(stepLines(latin(lasToLaz(file!.bytes)))).toEqual([METRES]);
  });

  it('a reprojected file states the step of the source', async () => {
    const { file } = convertCloud(await ply(UTM), { format: 'xyz', resolvedSourceCrs: UTM13, crsMode: 'reproject', targetEpsg: 4326 });
    expect(stepLines(latin(file!.bytes))).toEqual([METRES]);
  });

  it.each([
    ['feet', FEET, 'up to 0.250 ft (0.0762 m) on the source Y axis (32-bit source coordinates).'],
    ['no CRS', null, 'up to 0.250 units on the source Y axis, size of the unit in metres not known (32-bit source coordinates).'],
    ['Web Mercator', MERCATOR, 'up to 0.250 units on the source Y axis, ground size of the unit varies with latitude (32-bit source coordinates).'],
  ] as const)('states the unit: %s', async (_name, crs, text) => {
    const { file } = convertCloud(await ply(UTM), { format: 'xyz', resolvedSourceCrs: crs });
    expect(stepLines(latin(file!.bytes))).toEqual([`Source coordinate step: ${text} ${TAIL}`]);
  });

  it('a Web Mercator height step is in metres, with no latitude note', async () => {
    const { file } = convertCloud(await ply([[10, 20, 300000], [30, 40, 300010], [50, 20, 300020]]), { format: 'xyz', resolvedSourceCrs: MERCATOR });
    expect(stepLines(latin(file!.bytes))).toEqual([`Source coordinate step: up to 0.0313 m on the source Z axis (32-bit source coordinates). ${TAIL}`]);
  });

  it('names the source axis when a Y-up scan is written Z-up', async () => {
    const { file } = convertCloud(await ply([[10, 300000, 20], [30, 300010, 40], [50, 300020, 20]]), { format: 'xyz', resolvedSourceCrs: null, axisHandling: 'y-up-to-z-up' });
    expect(stepLines(latin(file!.bytes))[0]).toContain('up to 0.0313 units on the source Y axis, size of the unit in metres not known (32-bit source coordinates)');
  });

  it('states degrees with their largest size on the ground', async () => {
    const { file } = convertCloud(await ply([[-105.2, 40.1, 1600], [-105.1, 40.2, 1610], [-105.15, 40.15, 1605]]), { format: 'las', resolvedSourceCrs: DEGREES });
    expect(stepLines(latin(file!.bytes))).toEqual([`Source coordinate step: up to 0.00000763 degrees (at most about 0.847 m) on the source X axis (32-bit source coordinates). ${TAIL}`]);
  });

  it('a step between 1 mm and 10 mm is stated without a warning', async () => {
    const { file, report } = convertCloud(await ply([[60000, 50, 1], [60010, 70, 2], [60020, 50, 3]]), { format: 'xyz', resolvedSourceCrs: UTM13 });
    expect(stepLines(latin(file!.bytes))[0]).toContain('up to 0.00391 m on the source X axis');
    expect(report.log.filter((l) => l.message.includes('Source coordinate step')).map((l) => l.level)).toEqual(['info']);
  });

  it('local 32-bit and survey 64-bit coordinates add nothing', async () => {
    for (const cloud of [await ply(LOCAL), await ply(UTM, 'double')]) {
      const { file, report } = convertCloud(cloud, { format: 'las', resolvedSourceCrs: UTM13 });
      expect(stepLines(latin(file!.bytes))).toEqual([]);
      expect(report.log.some((l) => l.message.includes('coordinate step'))).toBe(false);
      expect(toPly(cloud)).not.toContain('coordinate step');
    }
  });
});

describe('quick point exports', () => {
  it('XYZ, PLY and OBJ headers and the CSV sidecar state the step', async () => {
    const cloud = await ply(UTM);
    const geo = { crs: { ...UTM13, kind: 'projected' } } as never;
    for (const f of ['xyz', 'ply', 'obj'] as const) {
      expect(stepLines(latin(await exportCloudBytesWithDigests(cloud, f, false, geo))), f).toEqual([METRES]);
    }
    expect(stepLines(await pointCsvProvenanceWithDigests(cloud, geo))).toEqual([METRES]);
  });

  it('with no CRS they give no metres', async () => {
    const cloud = await ply(UTM);
    for (const text of [toXyz(cloud), toPly(cloud), toObj(cloud)]) expect(stepLines(text)[0]).toContain('size of the unit in metres not known');
  });
});

describe('the export summary', () => {
  const input: ExportSummaryInput = { pointCount: 3, format: 'las', hasRgb: false, hasGpsTime: false, crsMode: 'keep', crsLabel: 'UTM', hasWkt: false } as ExportSummaryInput;

  it('lists the step after the point basis, and nothing without one', () => {
    expect(buildExportSummary({ ...input, sourceStep: METRES } as ExportSummaryInput).lines.at(-1)).toBe(METRES);
    expect(buildExportSummary(input).lines.at(-1)).toMatch(/^Point basis/);
  });

  it('the Export panel shows it for the open scan', async () => {
    const { ExportPanel } = await import('../src/ui/ExportPanel');
    const cloud = await ply(UTM);
    const panel = new ExportPanel({
      getCloud: () => cloud, hasFullSource: () => false, isReduced: () => false, getFullCloud: async () => null,
      getResolvedSourceCrs: () => UTM13, exportMeasurements: async () => {}, measurementCount: () => 0,
    } as never);
    const p = panel as unknown as { _renderSummary(): void; _summary: { children: { textContent: string }[] } };
    p._renderSummary();
    expect(p._summary.children.map((c) => c.textContent)).toContain(METRES);
  });

  it('a static scan and a stream both hand it over', async () => {
    const sourceFloat32 = { step: [0.03125, 0.25, 0] as const };
    expect(exportClassFacts(await ply(UTM))).toMatchObject({ sourceFloat32: { step: [0.03125, 0.25, expect.any(Number)] } });
    expect(streamedExportFacts({ kind: 'ept', metadata: {}, sourceFloat32 } as never)).toMatchObject({ sourceFloat32 });
  });
});

describe('a streamed snapshot', () => {
  it('keeps the step of its source, so the file written from it states it', () => {
    const sourceFloat32 = { step: [0.03125, 0.25, 0.00003] as [number, number, number] };
    const cloud = buildResidentSnapshot(
      [{ pointCount: 1, positions: Float32Array.from([0, 0, 0]) } as never],
      { origin: [400000, 3200000, 500], name: 'ept', sourceFormat: 'laz', ...streamedMetadata({ kind: 'ept', metadata: {}, sourceFloat32 } as never, UTM13) },
    )!;
    expect(spatialContextFrom(cloud.metadata?.crs).linearUnitKnown).toBe(true);
    expect(stepLines(latin(convertCloud(cloud, { format: 'las' }).file!.bytes))).toEqual([METRES]);
  });
});
