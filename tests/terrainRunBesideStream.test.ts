/**
 * A terrain run while a large LAS is streamed from disk beside a loaded scan.
 *
 * The run reads the loaded scans that are shown and unlocked, and the stream
 * only when it is open alone. Its cell, its figures and the units it states are
 * in the coordinate system of what it read. So are the exports of its surface,
 * and the terrain section of the report on the scan.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
vi.mock('../src/ui/ResultFocus', () => ({ openResultFocus: () => {} }));
vi.mock('../src/ui/DerivedLayersList', () => ({ createDerivedLayersList: () => ({ element: {} }) }));
import { verticalMetresPerUnit } from '../src/geo/SpatialContext';
import type { CrsInfo } from '../src/io/crs';
import { COLORADO_FEET, gridTile, installPage, openMixedScene, US_FOOT, UTM31, UTM33, type MixedScene } from './support/mixedScene';

const STREAMS: readonly (readonly [string, CrsInfo | undefined])[] = [
  ['US survey feet', COLORADO_FEET],
  ['another UTM zone', UTM31],
  ['WGS 84 degrees', { source: 'wkt', epsg: 4326, name: 'WGS 84', linearUnit: 'unknown', linearUnitToMetres: 1, isGeographic: true }],
  ['no coordinate system', undefined],
];

beforeAll(installPage);

const tile = (name: string, crs: CrsInfo | undefined) => gridTile(name, [500_000, 4_500_000, 100], crs);

/** a.las, with what is done to it before a stream opens. */
const scan = (crs: CrsInfo | undefined, before: (s: MixedScene) => void = () => {}): { s: MixedScene; a: string } => {
  const s = openMixedScene();
  const a = s.open(tile('a.las', crs));
  before(s);
  return { s, a };
};

/** The points the stream has loaded: a slope of 5 units over 20. */
const resident = (): Float32Array => {
  const p: number[] = [];
  for (let i = 0; i <= 40; i++) for (let j = 0; j <= 40; j++) p.push(i / 2, j / 2, i / 8);
  return Float32Array.from(p);
};

/** The system, the unit and the metres per unit of height that `getMapContext` of `src/main.ts` gives the exports of the surface. */
const exportFrame = ({ crs }: MixedScene) => {
  const cur = crs.current();
  return { epsg: cur?.epsg ?? null, unit: cur?.linearUnit ?? null, up: verticalMetresPerUnit(crs.context(), 'horizontal-when-known') ?? null };
};

/** One run: its grid, its figures, how the contour launcher is told of its frame, and the report's section on it. */
async function run(s: MixedScene, during?: () => void) {
  const { result, frame, said } = await s.analyse(during);
  if (!result) return { said };
  const d = result.dtm;
  return {
    said, frame,
    grid: { cols: d.cols, rows: d.rows, cell: d.cellSizeM, crs: d.crs, epsg: d.horizontalEpsg, datum: d.verticalDatum, up: d.verticalUnitToMetres },
    figures: { accuracy: result.accuracyStandards, cells: result.cellStatusTally, relief: result.elevationRangeM },
    exports: exportFrame(s),
    report: (await s.report()).terrainSummaryFacts,
  };
}

describe('a terrain run on a loaded scan beside a stream', { timeout: 60_000 }, () => {
  it.each(STREAMS)('is the run on the scan alone: the stream declares %s', async (_, crs) => {
    const alone = await run(scan(UTM33).s);
    const { s } = scan(UTM33);
    s.stream(crs);
    expect(await run(s)).toEqual(alone);
    expect(alone.grid).toMatchObject({ cell: 0.25, crs: 'WGS 84 / UTM zone 33N', epsg: 32633, datum: 'EGM2008', up: 1 });
    expect(alone.report).toMatchObject({ reliefM: 2 });
    expect(alone.exports).toMatchObject({ epsg: 32633, unit: 'metre', up: 1 });
  });

  it.each(STREAMS)('states no units for a scan that has no system: the stream declares %s', async (_, crs) => {
    const alone = await run(scan(undefined).s);
    const { s } = scan(undefined);
    s.stream(crs);
    expect(await run(s)).toEqual(alone);
    expect(alone.grid?.crs).toBeNull();
    expect(alone.frame).toMatchObject({ verticalUnitsKnown: false });
  });

  it('is in a system set on the scan by hand', async () => {
    const byHand = (s: MixedScene): void => s.setCrs(32632);
    const { s } = scan(undefined, byHand);
    s.stream(COLORADO_FEET);
    const seen = await run(s);
    expect(seen).toEqual(await run(scan(undefined, byHand).s));
    expect(seen.grid).toMatchObject({ epsg: 32632 });
  });

  it('keeps the system of what it read when the scan is hidden while it computes', async () => {
    const alone = await run(scan(UTM33).s);
    const { s, a } = scan(UTM33);
    s.stream(COLORADO_FEET, undefined, { node: resident() });
    expect(await run(s, () => s.hide(a))).toEqual(alone);
  });
});

describe('a terrain run and the stream', { timeout: 60_000 }, () => {
  it('does not read it with the loaded scan hidden: the run is refused with the reason', async () => {
    const { s, a } = scan(UTM33);
    s.stream(COLORADO_FEET, undefined, { node: resident() });
    s.hide(a);
    expect(await run(s)).toEqual({ said: 'The open scan is hidden. Show it in Data, then run terrain analysis.' });
    s.show(a);
    expect(await run(s)).toEqual(await run(scan(UTM33).s));
  });

  it('is in the units of the stream once no loaded scan is open', async () => {
    const only = openMixedScene();
    only.stream(COLORADO_FEET, undefined, { node: resident() });
    const alone = await run(only);
    expect(alone.exports).toMatchObject({ epsg: 6430, up: US_FOOT });
    expect(alone.frame).toMatchObject({ verticalUnitToMetres: US_FOOT, verticalUnitLabel: 'ft' });
    const { s, a } = scan(UTM33);
    s.stream(COLORADO_FEET, undefined, { node: resident() });
    s.remove(a);
    expect(await run(s)).toEqual(alone);
  });
});

describe('a terrain run on the other loaded scan, with the active one hidden', { timeout: 60_000 }, () => {
  const two = (b: CrsInfo, stream: CrsInfo): MixedScene => {
    const { s, a } = scan(UTM33);
    s.open(tile('b.las', b));
    s.activate(a);
    s.stream(stream);
    s.hide(a);
    return s;
  };

  it('goes ahead in the system the two share, whatever the stream declares', async () => {
    const seen = await run(two(UTM33, COLORADO_FEET));
    expect(seen.grid).toMatchObject({ cell: 0.25, epsg: 32633, up: 1 });
  });

  it('is refused when the two differ, also when the stream declares the one read', async () => {
    const seen = await run(two(UTM31, UTM31));
    expect(seen.grid).toBeUndefined();
    expect(seen.said).toMatch(/^The active scan is hidden, locked or isolated away, and the scan the run would read has a different CRS/);
  });
});
