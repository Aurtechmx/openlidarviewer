/**
 * A file OpenLiDARViewer wrote from 32-bit coordinates states the step of its
 * source in its header. Opened again, it is measured, analysed and reported no
 * more finely than that step. Other files, and statements that do not read
 * exactly, change nothing.
 */
import { describe, expect, it } from 'vitest';
import { loadLas } from '../src/io/loadLas';
import { loadObj } from '../src/io/loadObj';
import { loadPly } from '../src/io/loadPly';
import { loadXyz } from '../src/io/loadXyz';
import { convertCloud } from '../src/convert/convertCloud';
import type { ConvertOptions } from '../src/convert/types';
import { lasToLaz } from '../src/convert/lazWrite';
import { exportCloudBytesWithDigests } from '../src/io/exporters';
import { float32SourceOf, positionStepsResolver } from '../src/app/measurementPositionSteps';
import { sourceCoordinateStep, sourceStepCap, sourceStepValue } from '../src/io/sourceCoordinateStep';
import { storedStepRow } from '../src/io/storedPositionStepText';
import { coarserFloat32Step } from '../src/io/sourceFloat32';
import { largestInBox, statedFloat32Step, statedSteps } from '../src/io/statedSourceStep';
import { readStreamedStatedSteps } from '../src/io/streamedClassOrigin';
import { PreviewCloudSource } from '../src/io/heavy/OlvTileSource';
import { buildPreviewSample } from '../src/io/heavy/previewSampler';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { float32Spacing } from '../src/geo/inMemoryPrecision';
import { aggregate, CHAIN_UNRESOLVED_STATED } from '../src/render/measure/measurementChains';
import { unresolvedHeadlineFor, unresolvedReason } from '../src/render/measure/geometry';
import { scanReport } from '../src/analysis/modules/scanReport';
import { spatialContextFrom } from '../src/geo/SpatialContext';
import { buildTerrainReportContent } from '../src/terrain/export/terrainReportContent';
import { localizeTerrainReport } from '../src/terrain/export/localizeTerrainReport';
import { mapSheetWords } from '../src/export/localizeMapSheet';
import { REPORT_OPTS, terrainState } from './helpers/terrainReportStates';
import type { PointCloud } from '../src/model/PointCloud';
import type { CrsInfo } from '../src/io/crs';
import type { Measurement, Vec3 } from '../src/render/measure/types';
import { plyBinaryBytes, type Pt } from './helpers/meshFileBytes';

const UTM13: CrsInfo = { source: 'epsg', epsg: 32613, name: 'WGS 84 / UTM zone 13N', isGeographic: false, linearUnit: 'metre', linearUnitToMetres: 1 };
const UTM: Pt[] = [[400000, 3200000, 500], [400010, 3200020, 503], [400020, 3200000, 501]];
const LOCAL: Pt[] = [[0, 0, 0], [100, 150, 5], [200, 200, 20]];
const Z500 = float32Spacing(503);

const ply = (points: Pt[], type: 'float' | 'double' = 'float'): Promise<PointCloud> => loadPly(plyBinaryBytes(points, [type, type, type], true), 'scan.ply');
const buf = (b: Uint8Array | string): ArrayBuffer => {
  const bytes = typeof b === 'string' ? new TextEncoder().encode(b) : b;
  return bytes.slice().buffer as ArrayBuffer;
};
const converted = (cloud: PointCloud, o: Partial<ConvertOptions> = {}): Uint8Array =>
  convertCloud(cloud, { format: 'las14', resolvedSourceCrs: UTM13, ...o } as ConvertOptions).file!.bytes;

const ROUTES: [string, (c: PointCloud) => Promise<PointCloud>][] = [
  ['LAS 1.4', (c) => loadLas(buf(converted(c)), 'las')],
  ['LAS 1.2', (c) => loadLas(buf(converted(c, { format: 'las' })), 'las')],
  ['LAZ', (c) => loadLas(buf(lasToLaz(converted(c))), 'laz')],
  ['XYZ', (c) => loadXyz(buf(converted(c, { format: 'xyz' })), 'out.xyz')],
  ['ASC', (c) => loadXyz(buf(converted(c, { format: 'asc' })), 'out.asc')],
  ['XYZ of the export menu', async (c) => loadXyz(buf((await exportCloudBytesWithDigests(c, 'xyz', false, { crs: UTM13 } as never))), 'out.xyz')],
  ['PLY', async (c) => loadPly(buf((await exportCloudBytesWithDigests(c, 'ply', false, { crs: UTM13 } as never))), 'out.ply')],
  ['OBJ', async (c) => loadObj(buf((await exportCloudBytesWithDigests(c, 'obj', false, { crs: UTM13 } as never))), 'out.obj')],
];

/** The panel's refusal for a pair 22.6 mm apart on `cloud`, or null when it is measured. */
function refusal(cloud: PointCloud): string | null {
  const m = { id: 'd', kind: 'distance', name: 'd', closed: false, points: [[1, 1, 1], [1.01, 1.02, 1.003]] as Vec3[], owner: { layerId: 'a' } } as unknown as Measurement;
  const steps = positionStepsResolver([{ stableId: 'a', projectOffset: null, float32: float32SourceOf(cloud) }])(m);
  return unresolvedHeadlineFor(m, steps, [0, 0, 1], { unitToMetres: 1, verticalUnitToMetres: 1 });
}
const reportRow = (cloud: PointCloud, crs: CrsInfo | null = UTM13) =>
  scanReport.run(cloud, undefined, { spatialContext: spatialContextFrom(crs) } as never).rows.find((r) => r.label === 'Stored position step');

describe.each(ROUTES)('an exported %s opened again', (_name, route) => {
  it('is limited by the step it states, and says where the step comes from', async () => {
    const cloud = await route(await ply(UTM));
    const s = cloud.metadata!.sourceFloat32!;
    expect(s.stated).toBe('Y');
    expect(s.step.slice(0, 2)).toEqual([0.25, 0.25]);
    expect(s.step[2]).toBeCloseTo(Z500, 12);
    expect(refusal(cloud)).toBe('not resolved: this file states that its source stored 32-bit coordinates about 250.00 mm apart, too coarse for this figure; open a file made from finer source coordinates to measure it');
    expect(reportRow(cloud)).toMatchObject({ value: '0.250 m (largest, as the file states)' });
  });

  it('is measured as before when the source was finer', async () => {
    for (const source of [await ply(UTM, 'double'), await ply(LOCAL)]) {
      const cloud = await route(source);
      expect(cloud.metadata?.sourceFloat32).toBeUndefined();
      expect(refusal(cloud)).toBeNull();
    }
  });

  it('states the same step when it is exported again', async () => {
    const again = await route(await route(await ply(UTM)));
    expect(again.metadata!.sourceFloat32!.step.slice(0, 2)).toEqual([0.25, 0.25]);
    expect(again.metadata!.sourceFloat32!.stated).toBe('Y');
  });
});

describe('the units and axes of the reopened file', () => {
  it('a file reprojected to degrees takes the step in degrees', async () => {
    const cloud = await loadXyz(buf(converted(await ply(UTM), { format: 'xyz', crsMode: 'reproject', targetEpsg: 4326 })), 'deg.xyz');
    const s = cloud.metadata!.sourceFloat32!;
    expect(cloud.metadata!.crs!.isGeographic).toBe(true);
    expect(s.step[0]).toBeCloseTo(0.25 / 111_000, 12);
    expect(s.step[1]).toBeCloseTo(0.25 / 111_000, 12);
    expect(s.step[2]).toBeLessThan(0.0001);
  });

  it('a Y-up scan written Z-up is limited in height, again after a second export', async () => {
    const points: Pt[] = [[10, 300000, 20], [30, 300010, 40], [50, 300020, 20]];
    const once = await loadXyz(buf(converted(await ply(points), { format: 'xyz', resolvedSourceCrs: null, axisHandling: 'y-up-to-z-up' })), 'up.xyz');
    const twice = await loadXyz(buf(converted(once, { format: 'xyz', resolvedSourceCrs: null })), 'up2.xyz');
    for (const cloud of [once, twice]) {
      const s = cloud.metadata!.sourceFloat32!;
      expect(s.stated).toBe('Z');
      expect(s.step[2]).toBe(0.0313);
      expect(s.step[0]).toBeLessThan(0.0001);
    }
  });

  it('a file given another CRS at export, its coordinates not moved, keeps the number of the step', async () => {
    const feet: CrsInfo = { ...UTM13, epsg: 2229, name: 'NAD83 / California zone 5 (ftUS)', linearUnit: 'us-survey-foot', linearUnitToMetres: 0.304800609601219 };
    for (const [format, load] of [['las', (b: ArrayBuffer) => loadLas(b, 'las')], ['xyz', (b: ArrayBuffer) => loadXyz(b, 'out.xyz')]] as const) {
      const cloud = await load(buf(converted(await ply(UTM), { format, resolvedSourceCrs: feet, crsMode: 'assign', targetEpsg: 32613 })));
      expect(cloud.metadata!.crs!.linearUnitToMetres).toBe(1);
      expect(cloud.metadata!.sourceFloat32!.step.slice(0, 2)).toEqual([0.25, 0.25]);
      expect(cloud.metadata!.sourceFloat32!.step[2]).toBeCloseTo(Z500, 12);
    }
  });

  it('a step in degrees read under an assigned CRS leaves the heights at their own step', () => {
    const lines = ['Source coordinate step: up to 0.00000763 degrees (at most about 0.847 m) on the source X axis (32-bit source coordinates). The points are no more precise than this step.', 'Conversion event crs-assigned: EPSG:32613 assigned at export; coordinates not moved.'];
    const s = statedFloat32Step(statedSteps(lines), UTM13, [100, 40, 503])!;
    expect(s.step.slice(0, 2)).toEqual([0.00000763, 0.00000763]);
    expect(s.step[2]).toBeCloseTo(Z500, 12);
  });

  it('two exports joined in one file take the coarser statement', async () => {
    const fine = converted(await ply([[4000, 32000, 5], [4001, 32001, 6]]), { format: 'xyz' });
    const coarse = converted(await ply(UTM), { format: 'xyz' });
    const cloud = await loadXyz(buf(new Uint8Array([...fine, ...coarse])), 'both.xyz');
    expect(cloud.metadata!.sourceFloat32!.step[1]).toBe(0.25);
  });

  const at = (text: string, crs: CrsInfo | null, largest: [number, number, number] = [400000, 3200000, 500]) =>
    statedFloat32Step(statedSteps([`Source coordinate step: ${text} The points are no more precise than this step.`]), crs, largest);
  const FEET: CrsInfo = { ...UTM13, linearUnit: 'foot', linearUnitToMetres: 0.3048 };

  it('converts between metres, feet and degrees', () => {
    const feet = 'up to 0.250 ft (0.0762 m) on the source X axis (32-bit source coordinates).';
    expect(at(feet, FEET)!.step[0]).toBe(0.25);
    expect(at(feet, UTM13)!.step[0]).toBeCloseTo(0.0762, 12);
    const degrees = 'up to 0.00000763 degrees (at most about 0.847 m) on the source X axis (32-bit source coordinates).';
    expect(at(degrees, UTM13)!.step[0]).toBeCloseTo(0.847, 12);
    expect(at(degrees, { ...UTM13, isGeographic: true, linearUnit: 'unknown' })!.step[0]).toBe(0.00000763);
  });

  it('keeps the number where the size of a unit is not known', () => {
    expect(at('up to 0.250 units on the source Y axis, size of the unit in metres not known (32-bit source coordinates).', null)!.step[1]).toBe(0.25);
    const mercator = 'up to 0.250 units on the source Y axis, ground size of the unit varies with latitude (32-bit source coordinates).';
    expect(at(mercator, UTM13)!.step[1]).toBe(0.25);
    expect(at(mercator, { ...UTM13, isGeographic: true })!.step[1]).toBeCloseTo(0.25 / 111_000, 12);
  });
});

describe('a statement that is not read', () => {
  const GOOD = 'Source coordinate step: up to 0.250 m on the source Y axis (32-bit source coordinates). The points are no more precise than this step.';
  it('is read when exact', () => {
    expect(statedSteps([GOOD])).toEqual([{ step: 0.25, metres: 0.25, degrees: false, axis: 1 }]);
  });

  it.each([
    ['a missing tail', GOOD.slice(0, -10)],
    ['text before it', `note: ${GOOD}`],
    ['text after it', `${GOOD} See the log.`],
    ['no number', GOOD.replace('0.250', 'x')],
    ['zero', GOOD.replace('0.250', '0.000')],
    ['a negative number', GOOD.replace('0.250', '-0.250')],
    ['a step past the limit', GOOD.replace('0.250', '1025')],
    ['an unbounded number', GOOD.replace('0.250', '9'.repeat(400))],
    ['an unknown unit', GOOD.replace(' m ', ' km ')],
    ['an unknown axis', GOOD.replace('Y axis', 'W axis')],
    ['feet with no metres', GOOD.replace('0.250 m', '0.250 ft')],
    ['feet whose metres differ', GOOD.replace('0.250 m', '0.250 ft (0.250 m)')],
    ['units with no reason', GOOD.replace('0.250 m', '0.250 units')],
  ])('%s', (_name, line) => {
    expect(statedSteps([line])).toEqual([]);
  });

  it('in a file another program wrote', async () => {
    const rows = UTM.map((p) => p.join(' ')).join('\n');
    const files = [
      await loadXyz(buf(`# ${GOOD}\n${rows}\n`), 'other.xyz'),
      await loadPly(buf(`ply\nformat ascii 1.0\ncomment made elsewhere\ncomment ${GOOD}\nelement vertex 3\nproperty double x\nproperty double y\nproperty double z\nend_header\n${rows}\n`), 'other.ply'),
      await loadObj(buf(`# made elsewhere\n# ${GOOD}\n${UTM.map((p) => `v ${p.join(' ')}`).join('\n')}\n`), 'other.obj'),
    ];
    const las = converted(await ply(UTM));
    las.set(new TextEncoder().encode('SOMETHING ELSE'.padEnd(32, '\0')), 26);
    files.push(await loadLas(buf(las), 'las'));
    for (const cloud of files) expect(cloud.metadata?.sourceFloat32).toBeUndefined();
  });
});

describe('a stated step only makes a limit stricter', () => {
  it('against the step the file itself stores', () => {
    const own = { step: [0.5, 0.01, 0.02], zero: [0, 0, 0] } as const;
    const stated = { step: [0.25, 0.25, 0.001], stated: 'Y' } as const;
    expect(coarserFloat32Step(own, stated)).toEqual({ step: [0.5, 0.25, 0.02] });
    expect(coarserFloat32Step({ step: [0.01, 0.01, 0.01] }, stated)).toEqual({ step: [0.25, 0.25, 0.01], stated: 'Y' });
    expect(coarserFloat32Step(own, undefined)).toEqual(own);
  });
});

describe('the texts of a stated step', () => {
  it('terrain cap, provenance value, report row and chain total name the file as the source', async () => {
    const cloud = await loadLas(buf(converted(await ply(UTM))), 'las');
    const s = sourceCoordinateStep(cloud.metadata!.sourceFloat32!, { geographic: false, horizontalToMetres: 1, verticalToMetres: 1, upAxis: 'z' });
    expect(s).toMatchObject({ axis: 'Y', step: 0.25, stated: true });
    expect(sourceStepCap(s)).toBe('the file states its source coordinates as 32-bit floats in steps of up to 0.250 m, coarser than the 10 mm limit for terrain products');
    expect(sourceStepValue(s)).toBe('up to 0.250 m on the source Y axis (32-bit source coordinates, as the file states)');
    expect(storedStepRow(cloud.metadata, spatialContextFrom(UTM13))!.text).toBe('0.250 m (largest, as the file states)');
    const steps = positionStepsResolver([{ stableId: 'a', projectOffset: null, float32: float32SourceOf(cloud) }]);
    const pair = { id: 'd', kind: 'distance', name: 'd', closed: false, points: [[1, 1, 1], [1.01, 1, 1]], owner: { layerId: 'a' } } as unknown as Measurement;
    expect(unresolvedReason(steps(pair)!, [0, 0, 1], 1)).toBe('not resolved: this file states that its source stored 32-bit coordinates about 250.00 mm apart, too coarse to give this figure within 10.00 mm. Open a file made from finer source coordinates to measure it.');
    expect(aggregate([pair], 'sum', 'length', [0, 0, 1], 1, 1, { positionSteps: steps }).refusal).toBe(CHAIN_UNRESOLVED_STATED);
  });
});

describe.each([['es', 'el archivo indica que', 'este archivo indica que'], ['pt', 'o arquivo indica que', 'este arquivo indica que'], ['fr', 'le fichier indique que', 'ce fichier indique que'], ['de', 'laut Datei', 'Laut dieser Datei']] as const)('in %s', (lang, cap, sheet) => {
  it.each([
    ['m', { axis: 'Y', step: 0.25, unit: 'm', metres: 0.25, stated: true }],
    ['ft', { axis: 'Y', step: 0.25, unit: 'ft', metres: 0.0762, stated: true }],
    ['degrees', { axis: 'X', step: 0.00000763, unit: 'degrees', metres: 0.847, stated: true }],
    ['units', { axis: 'Y', step: 0.25, unit: 'units', metres: null, stated: true }],
  ] as const)('the terrain report names the file as the source of a step in %s', (_unit, sourceStep) => {
    const out = localizeTerrainReport(buildTerrainReportContent(terrainState({ sourceStep }), REPORT_OPTS), { lang, numberStyle: 'comma' });
    expect(out.missed).toBeNull();
    const text = JSON.stringify(out.content);
    expect(text).not.toContain('as the file states');
    expect(text).not.toContain('the file states its source');
    expect(text.toLowerCase()).toContain(cap.toLowerCase());
  });

  it('the map sheet does too', () => {
    const steps = { x: 0.25, y: 0.25, z: 0.001, source: { x: 0.25, y: 0.25, z: 0.001, stated: true as const } };
    const m = { kind: 'distance', points: [[1, 1, 1], [1.01, 1, 1]] as Vec3[] } as Measurement;
    const headline = unresolvedHeadlineFor(m, steps, [0, 0, 1], { unitToMetres: 1, verticalUnitToMetres: 1 })!;
    expect(mapSheetWords({ lang, numberStyle: 'comma' }).value(headline)).toContain(sheet);
  });
});

describe('a large LAS that is streamed', () => {
  const read = (b: Uint8Array) => async (offset: number, length: number): Promise<ArrayBuffer> => buf(b.subarray(offset, offset + length));

  it('reads the statement from the head of the file and limits the stream', async () => {
    const many: Pt[] = Array.from({ length: 60_000 }, (_, i) => [400000 + (i % 300), 3200000 + Math.floor(i / 300), 500]);
    const las = converted(await ply(many));
    const stated = await readStreamedStatedSteps(read(las), las.byteLength);
    const offset = new DataView(buf(las)).getUint32(96, true);
    const sample = (await buildPreviewSample(new ArrayBufferRangeSource(buf(las)), { format: 'las', offsetToPointData: offset }, { targetPoints: 1000, strata: 4 }))!;
    const src = new PreviewCloudSource({ id: 'p', name: 'big.las', sample, crs: UTM13, statedSteps: stated });
    expect(src.sourceFloat32).toMatchObject({ stated: 'Y' });
    expect(src.sourceFloat32!.step.slice(0, 2)).toEqual([0.25, 0.25]);
    expect(new PreviewCloudSource({ id: 'p', name: 'big.las', sample, crs: UTM13 }).sourceFloat32).toBeUndefined();
  });

  it('reads nothing from a file without one, or a head that cannot be read', async () => {
    const las = converted(await ply(UTM, 'double'));
    expect(await readStreamedStatedSteps(read(las), las.byteLength)).toEqual([]);
    expect(await readStreamedStatedSteps(async () => { throw new Error('gone'); }, 1000)).toEqual([]);
  });

  it('takes the largest coordinate of the box', () => {
    expect(largestInBox([-5, 1, 2], [3, 4, 5], [0, 10, 0])).toEqual([5, 14, 5]);
  });
});
