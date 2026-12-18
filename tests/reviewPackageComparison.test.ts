/**
 * reviewPackageComparison.test.ts: a two-epoch comparison frozen into a review
 * package keeps epoch order, sign, threshold, coverage, and its withheld and
 * unquantified states, and reopens the same.
 */
import { describe, it, expect } from 'vitest';
import { compareDtms } from '../src/terrain/change/compareDtms';
import type { DtmGrid } from '../src/terrain/ground/cellConfidence';
import { buildComparisonSection, changeMapRgba, parseComparisonSummary, withheldReason, type ComparisonSummary } from '../src/review/packageComparison';
import { buildReviewPackage } from '../src/review/buildPackage';
import { openReviewPackage } from '../src/review/openPackage';

const COLS = 4;
const ROWS = 3;

/** A grid whose heights are `base + f(col,row)`, south row first. */
function grid(f: (c: number, r: number) => number, over: Partial<DtmGrid> = {}): DtmGrid {
  const n = COLS * ROWS;
  return {
    z: Float32Array.from({ length: n }, (_, i) => f(i % COLS, Math.floor(i / COLS))),
    confidence: new Float32Array(n).fill(100),
    coverage: new Uint8Array(n).fill(2),
    counts: new Uint32Array(n).fill(1),
    interpDistanceCells: new Float32Array(n),
    cols: COLS,
    rows: ROWS,
    cellSizeM: 2,
    originH1: 500000,
    originH2: 4100000,
    crs: 'EPSG:32612',
    verticalDatum: 'EPSG:5703',
    ...over,
  } as unknown as DtmGrid;
}

const before = { sourceId: 's1', name: 'march.laz', acquired: '2026-03-02' };
const after = { sourceId: 's2', name: 'june.laz', acquired: null };

describe('buildComparisonSection', () => {
  it('records quantities in epoch order with the after-minus-before sign', async () => {
    // Gain of 1 m in the north-east cell, loss of 0.5 m in the south-west cell.
    const a = grid(() => 100);
    const b = grid((c, r) => 100 + (c === 3 && r === 2 ? 1 : 0) - (c === 0 && r === 0 ? 0.5 : 0));
    const cmp = compareDtms(a, b, { levelOfDetectionM: 0.1 });
    expect(withheldReason(cmp)).toBeNull();
    const sec = await buildComparisonSection({ before, after, comparison: cmp, horizontalUnitToMetres: 1, resultLines: ['line 1'] });
    const s = sec.summary;
    expect(s.before.name).toBe('march.laz');
    expect(s.after.acquired).toBeNull();
    expect(s.quantities!.gainM3).toBeCloseTo(4, 6);
    expect(s.quantities!.lossM3).toBeCloseTo(2, 6);
    expect(s.quantities!.maxGainM).toBeCloseTo(1, 6);
    expect(s.quantities!.maxLossM).toBeCloseTo(-0.5, 6);
    expect(s.coverage).toMatchObject({ cells: 12, comparable: 12, comparableFraction: 1, comparableAreaM2: 48, cellSizeM: 2 });
    expect(s.levelOfDetection.valueM).toBeCloseTo(0.1, 9);
    expect(s.signConvention).toMatch(/After minus before/);
    expect(sec.files.map((f) => f.path)).toEqual(['comparison/summary.json', 'comparison/change-map.png']);
  });

  it('withholds quantities when the frames are not confirmed, and says why', async () => {
    const cmp = compareDtms(grid(() => 100, { crs: null } as Partial<DtmGrid>), grid(() => 101, { crs: null } as Partial<DtmGrid>));
    const sec = await buildComparisonSection({
      before,
      after,
      comparison: cmp,
      horizontalUnitToMetres: 1,
      resultLines: [],
      raster: { stem: 'march-to-june-difference', asc: 'ncols 4', sidecars: [] },
    });
    expect(sec.summary.quantities).toBeNull();
    expect(sec.summary.quantitiesWithheld).toMatch(/could not be confirmed/);
    expect(sec.summary.coverage.comparableAreaM2).toBeNull();
    expect(sec.summary.differenceRaster).toBeNull();
  });

  it('accepts a summary it wrote and refuses one with a missing or malformed field', async () => {
    const cmp = compareDtms(grid(() => 10), grid((c) => 10 + c * 0.5));
    const sec = await buildComparisonSection({ before, after, comparison: cmp, horizontalUnitToMetres: 1, resultLines: ['line 1'] });
    const round = JSON.parse(JSON.stringify(sec.summary)) as Record<string, unknown>;
    expect(parseComparisonSummary(round)).toEqual(sec.summary);
    expect(parseComparisonSummary({ ...round, coverage: undefined })).toBeNull();
    expect(parseComparisonSummary({ ...round, notes: 'one note' })).toBeNull();
    expect(parseComparisonSummary({ ...round, changeMap: { path: 'x.png', legend: [{ label: 'Gain', rgba: [0, 0, 999] }] } })).toBeNull();
  });

  it('marks uncertainty unquantified unless every term is known', async () => {
    const cmp = compareDtms(grid(() => 100), grid(() => 100.5));
    const sec = await buildComparisonSection({ before, after, comparison: cmp, horizontalUnitToMetres: 1, resultLines: [] });
    expect(cmp.levelOfDetection.basis).not.toBe('propagated');
    expect(sec.summary.uncertainty.status).toBe('unquantified');
  });

  it('draws the map north row first, grey within the threshold, blue for gain and orange for loss', () => {
    // 2 x 2, south row first: [gain, loss, within, no data].
    const px = changeMapRgba(Float32Array.from([1, -1, 0.05, NaN]), 2, 2, 0.1);
    const at = (i: number) => Array.from(px.subarray(i * 4, i * 4 + 4));
    expect(at(0)).toEqual([190, 190, 190, 255]);
    expect(at(1)).toEqual([0, 0, 0, 0]);
    expect(at(2)).toEqual([8, 69, 148, 255]);
    expect(at(3)).toEqual([140, 45, 4, 255]);
  });

  it('reopens from a package with the same summary and a checked manifest reference', async () => {
    const cmp = compareDtms(grid(() => 100), grid((c) => 100 + c * 0.3), { levelOfDetectionM: 0.1 });
    const sec = await buildComparisonSection({ before, after, comparison: cmp, horizontalUnitToMetres: 1, resultLines: ['a', 'b'] });
    const { blob } = await buildReviewPackage({
      title: 'Pit change',
      createdAt: '2026-12-14T10:00:00.000Z',
      generator: { app: 'OpenLiDARViewer', version: '0.7.3', commit: 'abc1234' },
      project: {},
      files: sec.files,
      scans: [],
      sources: [
        { id: 's1', name: 'march.laz', sha256: 'a'.repeat(64) },
        { id: 's2', name: 'june.laz', sha256: 'b'.repeat(64) },
      ],
      views: [],
      findings: [],
      comparison: { summary: sec.summaryPath, beforeSourceId: 's1', afterSourceId: 's2' },
    });
    const pkg = await openReviewPackage(blob);
    expect(pkg.manifest.comparison).toEqual({ summary: 'comparison/summary.json', beforeSourceId: 's1', afterSourceId: 's2' });
    const read = await pkg.readArtifact('comparison/summary.json');
    expect(read.ok).toBe(true);
    const back = JSON.parse(new TextDecoder().decode(read.ok ? read.bytes : new Uint8Array())) as ComparisonSummary;
    expect(back).toEqual(JSON.parse(JSON.stringify(sec.summary)));
    expect(back.before.sourceId).toBe('s1');
    expect(back.quantities!.maxGainM).toBeGreaterThan(0);
  });
});

describe('review comparison map and spacing', () => {
  const section = (comparison: ReturnType<typeof compareDtms>) =>
    buildComparisonSection({ before, after, comparison, horizontalUnitToMetres: 1, resultLines: [] });

  it('paints a cell the comparison holds within the threshold grey when its Float32 difference rounds above it', async () => {
    // 0.125 - 0.025 is 0.1 in double precision (within a 0.1 m threshold) and 0.1000000015 in Float32.
    const a = grid(() => 0.025);
    const cmp = compareDtms(a, grid(() => 0.125), { levelOfDetectionM: 0.1 });
    expect(cmp.result.classes[0]).toBe(0);
    expect(cmp.result.diff[0]).toBeGreaterThan(0.1);
    const neutral = await section(compareDtms(a, a, { levelOfDetectionM: 0.1 }));
    const png = (x: Awaited<ReturnType<typeof section>>) => x.files.find((f) => f.mediaType === 'image/png')!.bytes;
    expect(png(await section(cmp))).toEqual(png(neutral));
    expect(png(await section(compareDtms(grid(() => 0.125), a, { levelOfDetectionM: 0.1 })))).toEqual(png(neutral));
  });

  it('paints gain and loss from the comparison classes', () => {
    const rgba = changeMapRgba(new Float32Array([0.5, -0.5]), 2, 1, 0.1, new Int8Array([1, -1]));
    expect([...rgba.slice(0, 4)]).not.toEqual([...rgba.slice(4, 8)]);
    expect([...changeMapRgba(new Float32Array([0.5, -0.5]), 2, 1, 0.1)]).toEqual([...rgba]);
  });

  it('writes no cell size in metres for a grid in degrees, and the summary still reads back', async () => {
    const g = grid(() => 100, { crs: 'EPSG:4326', originH1: -75, originH2: 45, cellSizeM: 0.00001 });
    const s = (await section(compareDtms(g, g, { isGeographic: true }))).summary;
    expect(s.coverage.cellSizeM).toBeNull();
    expect(s.coverage.comparableAreaM2).toBeNull();
    expect(s.quantities).toBeNull();
    expect(parseComparisonSummary(s)).toEqual(s);
  });

  it('keeps the cell size in metres on a metric grid', async () => {
    const s = (await section(compareDtms(grid(() => 1), grid(() => 1)))).summary;
    expect(s.coverage.cellSizeM).toBeGreaterThan(0);
    expect(parseComparisonSummary(s)).toEqual(s);
  });
});
