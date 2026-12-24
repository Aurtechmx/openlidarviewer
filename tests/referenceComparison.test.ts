/**
 * Terrain minus reference: units, holes, support, lattice, and every
 * declaration that blocks the subtraction.
 */
import { describe, expect, it } from 'vitest';
import { spatialContextFrom, type SpatialContext } from '../src/geo/SpatialContext';
import { crsFromWkt, type CrsInfo } from '../src/io/crs';
import { importReferenceGrid, probeReferenceGrid, type ReferenceGrid } from '../src/io/referenceGrid';
import { compareWithReference, comparisonIssues, gridOverlap, type CurrentGrid, type ReferenceDifference } from '../src/terrain/change/referenceComparison';
import { currentTerrainGrid } from '../src/terrain/change/currentTerrainGrid';
import { wktForEpsg } from '../src/io/epsgWkt';
import { noiseScene, LONE_NOISE, ROOF_NOISE } from './helpers/noiseSurfaceScene';
import { asciiGrid, elevationTiff, fileOf, type ElevationTiffSpec } from './helpers/elevationTiff';
import { readAsciiGrid } from '../src/io/asciiGridRead';
import { assembleDemPackage } from '../src/terrain/export/demPackage';
import { NAVD88, UTM_10N, vertical } from './helpers/esriWkt';

const FT = 0.3048;
const US_FT = 1200 / 3937;

/** UTM 10N with NAVD88 heights; `over` changes what the scan states. */
const frame = (over: Partial<CrsInfo> = {}, epsg = 32610): SpatialContext =>
  spatialContextFrom({ ...crsFromWkt(wktForEpsg(epsg)!), epsg, verticalEpsg: 5703, verticalDatum: 'NAVD88 height', verticalLinearUnit: 'metre', verticalUnitToMetres: 1, ...over });

/** The 2 by 2 terrain of the round trip, heights 1 to 4 on a world Z origin of 100. */
const terrain = (over: Partial<CurrentGrid> = {}): CurrentGrid => ({
  z: Float32Array.of(-99, -98, -97, -96), support: Uint8Array.of(2, 1, 2, 2), originZ: 100,
  originX: 10, originY: 20, cellSize: 2, cols: 2, rows: 2, context: frame(), coordinateEpoch: null, surface: 'dtm', ...over,
});

const reference = async (s: Partial<ElevationTiffSpec> = {}, over: Partial<ReferenceGrid> = {}): Promise<ReferenceGrid> =>
  ({ ...(await importReferenceGrid(await probeReferenceGrid([fileOf('dem.tif', elevationTiff({ rows: [[3, 4], [1, 2]], ...s }))]), { surface: 'dtm' })), ...over });

async function difference(a: CurrentGrid, b: ReferenceGrid): Promise<ReferenceDifference> {
  const r = await compareWithReference(a, b);
  if (r.state !== 'ready') throw new Error(r.issues.map((i) => i.detail).join('\n'));
  return r.value;
}

const codes = async (a: CurrentGrid, b: ReferenceGrid): Promise<string[]> => {
  const r = await compareWithReference(a, b);
  expect(r.state === 'refused' ? r.issues : []).toEqual(comparisonIssues(a, b));
  return r.state === 'refused' ? r.issues.map((i) => i.code) : [];
};

describe('the difference', () => {
  it('is terrain minus reference, zero for the same surface', async () => {
    const d = await difference(terrain(), await reference());
    expect([...d.difference]).toEqual([0, 0, 0, 0]);
    expect(d).toMatchObject({ cells: 4, compared: 4, missingInTerrain: 0, missingInReference: 0, missingInBoth: 0, referenceSupport: 'unknown', surface: 'dtm' });
  });

  it('a terrain 1 m higher gives +1 m, a reference 1 m higher gives -1 m', async () => {
    const up = await difference(terrain({ originZ: 101 }), await reference());
    expect(up.all).toEqual({ cells: 4, mean: 1, lowest: 1, highest: 1, meanAbsolute: 1, largestAbsolute: 1 });
    const down = await difference(terrain(), await reference({ rows: [[4, 5], [2, 3]] }));
    expect(down.all).toEqual({ cells: 4, mean: -1, lowest: -1, highest: -1, meanAbsolute: 1, largestAbsolute: 1 });
  });

  it('keeps signed and absolute figures apart, and measured from interpolated terrain', async () => {
    const d = await difference(terrain(), await reference({ rows: [[3, 5], [1, -1]] }));
    expect([...d.difference]).toEqual([0, 3, 0, -1]);
    expect([...d.support]).toEqual([2, 1, 2, 2]);
    expect(d.all).toEqual({ cells: 4, mean: 0.5, lowest: -1, highest: 3, meanAbsolute: 1, largestAbsolute: 3 });
    expect(d.interpolated).toEqual({ cells: 1, mean: 3, lowest: 3, highest: 3, meanAbsolute: 3, largestAbsolute: 3 });
    expect(d.measured).toMatchObject({ cells: 3, mean: -1 / 3, largestAbsolute: 1 });
  });

  it.each([['feet', 8228, 9002, FT], ['US survey feet', 6360, 9003, US_FT]] as const)('converts a reference in %s and a terrain in metres separately', async (_unit, vertical, verticalUnit, factor) => {
    const rows = [[3, 4], [1, 2]].map((r) => r.map((h) => h / factor));
    const b = await reference({ rows, vertical, verticalUnit });
    expect(b.context.verticalUnitToMetres).toBeCloseTo(factor, 12);
    const d = await difference(terrain(), b);
    for (const v of d.difference) expect(Math.abs(v)).toBeLessThan(1e-6);
    // One factor for both sides would be wrong by the size of the height.
    expect(Math.abs(3 - b.heights[2]!)).toBeGreaterThan(1);
  });

  it('counts holes on each side and never reads one as zero', async () => {
    const a = terrain({ support: Uint8Array.of(0, 2, 0, 2) });
    const b = await reference({ rows: [[-9999, 4], [1, -9999]], noData: '-9999' });
    const d = await difference(a, b);
    expect(d).toMatchObject({ cells: 4, compared: 1, missingInTerrain: 1, missingInReference: 1, missingInBoth: 1 });
    expect([...d.support]).toEqual([0, 0, 0, 2]);
    expect(d.difference[0]).toBeNaN();
    expect(d.all).toMatchObject({ cells: 1, mean: 0 });
  });

  it('a valid zero is a height', async () => {
    const d = await difference(terrain({ z: Float32Array.of(-100, -100, -100, -100) }), await reference({ rows: [[0, 0], [0, 0]], noData: '-9999' }));
    expect(d).toMatchObject({ compared: 4, all: { mean: 0 } });
  });

  it('with no shared height the figures are none and not zero', async () => {
    const d = await difference(terrain({ support: new Uint8Array(4) }), await reference());
    expect(d.all).toEqual({ cells: 0, mean: null, lowest: null, highest: null, meanAbsolute: null, largestAbsolute: null });
  });

  it('subtracts only the shared cells of grids that overlap in part', async () => {
    const b = await reference({ place: [12, 22, 2], rows: [[90, 91, 92], [4, 5, 6]] });
    const d = await difference(terrain(), b);
    expect(d.overlap).toEqual({ cols: 1, rows: 1, currentCol: 1, currentRow: 1, referenceCol: 0, referenceRow: 0 });
    expect([d.originX, d.originY, ...d.difference]).toEqual([12, 22, 0]);
    const west = await difference(terrain(), await reference({ place: [6, 16, 2], rows: [[0, 0, 1], [0, 0, 9], [0, 0, 9]] }));
    expect([west.overlap.referenceCol, west.overlap.referenceRow, west.overlap.currentCol, ...west.difference]).toEqual([2, 2, 0, 0]);
  });

  it('stops when cancelled', async () => {
    const stop = new AbortController();
    stop.abort();
    await expect(compareWithReference(terrain(), await reference(), stop.signal)).rejects.toMatchObject({ name: 'AbortError' });
    const n = 1100;
    const big = terrain({ cols: n, rows: n, z: new Float32Array(n * n), support: new Uint8Array(n * n).fill(2) });
    const same = { ...(await reference()), cols: n, rows: n, heights: new Float64Array(n * n), valid: new Uint8Array(n * n).fill(1) };
    const mid = new AbortController();
    const pending = compareWithReference(big, same, mid.signal);
    mid.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect((await difference(big, same)).compared).toBe(n * n);
  });
});

describe('the lattice', () => {
  const at = (x: number, y: number, cell = 2, n = 2) => ({ ...terrain(), originX: x, originY: y, cellSize: cell, cols: n, rows: n });
  it('coincides within a millionth of a cell', () => {
    expect(gridOverlap(terrain(), at(10 + 1.9e-6, 20))).toMatchObject({ cols: 2, rows: 2 });
    expect(gridOverlap(terrain(), at(10 + 2.1e-6, 20))).toMatchObject({ code: 'grid.lattice' });
    expect(gridOverlap(terrain(), at(10, 20 - 2.1e-6))).toMatchObject({ code: 'grid.lattice' });
  });
  it('is tested at both ends of the overlap', () => {
    // Edges meet in the south-west and drift apart by 4e-7 of a cell per cell.
    const drift = 2 * (1 + 4e-7);
    expect(gridOverlap(at(10, 20, 2, 2), at(10, 20, drift, 2))).toMatchObject({ cols: 2 });
    expect(gridOverlap(at(10, 20, 2, 4), at(10, 20, drift, 4))).toMatchObject({ code: 'grid.lattice' });
    // The other way round: the edges meet in the north-east.
    expect(gridOverlap(at(10, 20, 2, 4), at(18 - 4 * drift, 28 - 4 * drift, drift, 4))).toMatchObject({ code: 'grid.lattice' });
  });
  it('refuses half a cell, another cell size and no shared cell', () => {
    expect(gridOverlap(terrain(), at(11, 20))).toMatchObject({ code: 'grid.lattice', detail: expect.stringContaining('0.5 of a cell in X') });
    expect(gridOverlap(terrain(), at(10, 20, 1))).toMatchObject({ code: 'grid.cell' });
    expect(gridOverlap(terrain(), at(14, 20))).toMatchObject({ code: 'grid.apart' });
    expect(gridOverlap(terrain(), at(10, 24))).toMatchObject({ code: 'grid.apart' });
  });
  it('holds at the size of real coordinates', () => {
    const big = { ...terrain(), originX: 500000.3, originY: 4000000.7, cellSize: 0.1, cols: 3000, rows: 3000 };
    expect(gridOverlap(big, { ...big, originX: 500000.3 + 50 * 0.1, originY: 4000000.7 - 20 * 0.1 })).toMatchObject({ cols: 2950, rows: 2980, currentCol: 50, referenceRow: 20 });
  });
});

describe('declarations that block the subtraction', () => {
  it('nothing blocks two grids that state the same', async () => {
    expect(await codes(terrain(), await reference())).toEqual([]);
  });
  it('the surface, unstated or another one', async () => {
    expect(await codes(terrain(), await reference({}, { surface: null }))).toEqual(['surface.undeclared']);
    expect(await codes(terrain(), await reference({}, { surface: 'dsm:all-returns' }))).toEqual(['surface.mismatch']);
    expect(await codes(terrain({ surface: 'dsm:exclude-noise-7-18' }), await reference({}, { surface: 'dsm:all-returns' }))).toEqual(['surface.mismatch']);
    const stated = '<Item name="SURFACE_POLICY">exclude-noise-7-18</Item>';
    expect(await codes(terrain({ surface: 'dsm:all-returns' }), await reference({ items: stated }, { surface: 'dsm:all-returns' }))).toEqual(['surface.mismatch']);
    expect(await codes(terrain({ surface: 'dsm:exclude-noise-7-18' }), await reference({ items: stated }, { surface: 'dsm:exclude-noise-7-18' }))).toEqual([]);
    // Only a top surface states a policy, so bare earth contradicts it.
    for (const policy of ['exclude-noise-7-18', 'all-returns']) {
      expect(await codes(terrain(), await reference({ items: stated.replace('exclude-noise-7-18', policy) }))).toEqual(['surface.mismatch']);
    }
  });
  it('a missing-value policy that is not settled', async () => {
    expect(await codes(terrain(), await reference({}, { missing: { declared: false, value: null, settled: false } }))).toEqual(['missing.undeclared']);
  });
  it('no projection on either side', async () => {
    expect(await codes(terrain(), await reference({ horizontal: null, vertical: null }))).toEqual(['frame.unverified', 'vertical.unverified', 'vertical.unverified']);
    expect(await codes(terrain({ context: spatialContextFrom(null) }), await reference())).toContain('frame.unverified');
  });
  it('degrees, Web Mercator and another system', async () => {
    expect(await codes(terrain({ context: frame({ isGeographic: true }) }), await reference())).toEqual(['frame.unsupported']);
    expect(await codes(terrain(), await reference({ horizontal: 3857 }))).toEqual(['frame.unsupported']);
    expect(await codes(terrain(), await reference({ horizontal: 32611 }))).toEqual(['frame.mismatch']);
  });
  it('another vertical datum, none, and a depth', async () => {
    expect(await codes(terrain(), await reference({ vertical: 5714 }))).toEqual(['vertical.mismatch']);
    const none = await reference({ vertical: null, items: '<Item name="UNITTYPE" sample="0" role="unittype">metre</Item>' });
    expect(await codes(terrain(), none)).toEqual(['vertical.unverified']);
    expect(await codes(terrain(), await reference({ vertical: 6357 }))).toContain('vertical.unsupported');
  });
  it('a height unit the scan does not state is not taken from its horizontal unit', async () => {
    const context = frame({ verticalLinearUnit: undefined, verticalUnitToMetres: undefined });
    expect(await codes(terrain({ context }), await reference())).toEqual(['vertical.unverified']);
  });
  it('another coordinate epoch, or one stated on one side only', async () => {
    expect(await codes(terrain(), await reference({ epoch: 2020 }))).toEqual(['epoch.mismatch']);
    expect(await codes(terrain({ coordinateEpoch: 2010 }), await reference({ epoch: 2020 }))).toEqual(['epoch.mismatch']);
    expect(await codes(terrain({ coordinateEpoch: 2020 }), await reference({ epoch: 2020 }))).toEqual([]);
  });
  it('lists every reason at once, and none about position across two systems', async () => {
    const b = await reference({ horizontal: 32611, vertical: 5714, place: [1000, 20, 2] }, { surface: null });
    expect(await codes(terrain(), b)).toEqual(['surface.undeclared', 'frame.mismatch', 'vertical.mismatch']);
  });
});

describe('an ASCII grid with the .prj Esri software writes', () => {
  const asc = async (prj: string): Promise<ReferenceGrid> =>
    importReferenceGrid(await probeReferenceGrid([fileOf('dem.asc', asciiGrid([[3, 4], [1, 2]])), fileOf('dem.prj', prj)]), { surface: 'dtm', readAscii: readAsciiGrid });
  it('is compared with a terrain that states the same system by its code', async () => {
    const b = await asc(`${UTM_10N},${NAVD88}`);
    expect([b.context.epsg, b.context.verticalEpsg, b.context.verticalUnitToMetres]).toEqual([undefined, 5703, 1]);
    expect([...(await difference(terrain({ originZ: 101 }), b)).difference]).toEqual([1, 1, 1, 1]);
  });
  it('and a terrain that gives no code either', async () => {
    const context = spatialContextFrom({ ...crsFromWkt(UTM_10N), verticalEpsg: 5703, verticalDatum: 'NAVD88 height', verticalLinearUnit: 'metre', verticalUnitToMetres: 1 });
    expect(await codes(terrain({ context, crsWkt: UTM_10N }), await reference())).toEqual([]);
    expect(await codes(terrain({ context }), await reference())).toEqual(['frame.unverified']);
  });
  it('is refused for another zone, and says so for a system it cannot match', async () => {
    expect(await codes(terrain(), await asc(`${UTM_10N.replace('-123.0', '-117.0')},${NAVD88}`))).toEqual(['frame.mismatch']);
    const b = await asc(`${UTM_10N.replace('D_WGS_1984', 'D_Local_1984')},${NAVD88}`);
    const issues = comparisonIssues(terrain(), b);
    expect(issues.map((i) => i.code)).toEqual(['frame.unverified']);
    expect(issues[0]!.detail).toMatch(/gives no EPSG code/);
    expect(issues[0]!.detail).not.toMatch(/different|No conversion/);
  });
  it('is refused without a height system, with another one and with a depth', async () => {
    expect(await codes(terrain(), await asc(UTM_10N))).toEqual(['vertical.unverified', 'vertical.unverified']);
    expect(await codes(terrain(), await asc(`${UTM_10N},${vertical('EGM2008_Geoid').replace('North_American_Vertical_Datum_1988', 'EGM2008_Geoid')}`))).toEqual(['vertical.mismatch']);
    expect(await codes(terrain(), await asc(`${UTM_10N},${vertical('NAVD_1988', { direction: -1 })}`))).toContain('vertical.unsupported');
    await expect(asc(`${UTM_10N},${vertical('NAVD_1988', { shift: 2 })}`)).rejects.toMatchObject({ code: 'schema.unsupported', message: expect.stringContaining('Vertical_Shift') });
  });
});

describe('a grid of another cell size', () => {
  it('is refused with the cell and the edges a file needs, and a file with them is accepted', async () => {
    const issue = comparisonIssues(terrain({ originX: 10.25, cellSize: 0.390625 }), await reference({ place: [10.25, 20, 10] }))[0]!;
    expect(issue.code).toBe('grid.cell');
    expect(issue.detail).toContain('cannot be set');
    expect(issue.detail).not.toMatch(/run the terrain analysis/i);
    const [, cell, x, y] = /to cells of ([\d.]+) with edges on X ([\d.]+) and Y ([\d.]+)/.exec(issue.detail)!;
    expect(await codes(terrain({ originX: 10.25, cellSize: 0.390625 }), await reference({ place: [Number(x), Number(y), Number(cell)] }))).toEqual([]);
  });
});

describe('the surfaces of a terrain result', () => {
  const at = { origin: { x: 500000, y: 4000000, z: 7 }, context: frame(), coordinateEpoch: null };
  it('gives the terrain with its support, and a top surface as measured where a return is', () => {
    const r = noiseScene([ROOF_NOISE, LONE_NOISE]);
    const i = 10 * r.dtm.cols + 10;
    const dtm = currentTerrainGrid(r, 'dtm', at) as CurrentGrid;
    expect([dtm.originX, dtm.originY, dtm.originZ, dtm.surface]).toEqual([500000 + r.dtm.originH1, 4000000 + r.dtm.originH2, 7, 'dtm']);
    expect(dtm.support).toBe(r.dtm.coverage);
    const all = currentTerrainGrid(r, 'dsm:all-returns', at) as CurrentGrid;
    const free = currentTerrainGrid(r, 'dsm:exclude-noise-7-18', at) as CurrentGrid;
    expect([all.z[i], free.z[i]]).toEqual([140, 103]);
    expect([Math.max(...free.support as Uint8Array), Math.min(...free.support as Uint8Array)]).toEqual([2, 0]);
  });
  it('a top surface from a DEM package is not taken as bare earth', async () => {
    const scene = noiseScene([ROOF_NOISE]);
    const r = { ...scene, dtm: { ...scene.dtm, verticalEpsg: 5703, verticalDatum: 'NAVD88 height', horizontalEpsg: 32610 } } as typeof scene;
    const { entries } = assembleDemPackage(r, { basename: 't', worldOrigin: at.origin, linearUnit: 'metre', verticalUnitToMetres: 1, surfacePolicy: 'exclude-noise-7-18', generationDateIso: '2026-01-01T00:00:00.000Z' });
    const compare = async (name: string, surface: 'dtm' | 'dsm:exclude-noise-7-18') => {
      const grid = await importReferenceGrid(await probeReferenceGrid([fileOf(name, entries.find((e) => e.name === name)!.bytes)]), { surface });
      return compareWithReference(currentTerrainGrid(r, surface, at) as CurrentGrid, grid);
    };
    expect(await compare('t-dsm.tif', 'dtm')).toMatchObject({ state: 'refused', issues: [{ code: 'surface.mismatch' }] });
    expect(await compare('t-dsm.tif', 'dsm:exclude-noise-7-18')).toMatchObject({ state: 'ready', value: { all: { largestAbsolute: 0 } } });
    expect(await compare('t-dtm.tif', 'dtm')).toMatchObject({ state: 'ready', value: { all: { largestAbsolute: 0 } } });
  });
  it('says why a surface is not there', () => {
    expect(currentTerrainGrid(noiseScene([], { classes: false }), 'dsm:exclude-noise-7-18', at)).toMatchObject({ refusal: expect.stringContaining('no classes') });
    const saved = noiseScene([]);
    expect(currentTerrainGrid({ ...saved, surface: { ...saved.surface!, dsmGrid: null } }, 'dsm:all-returns', at)).toMatchObject({ refusal: expect.stringContaining('without its top surface') });
  });
});

describe('the cell sizes a refusal names', () => {
  const grid = (cellSize: number): CurrentGrid => ({ ...terrain(), originX: 0, originY: 0, cellSize, cols: 4, rows: 4 });
  const detail = (a: number, b: number): string => { const r = gridOverlap(grid(a), grid(b)); return 'detail' in r ? r.detail : ''; };
  it('are short where six digits tell them apart, and the size to resample to keeps every digit', () => {
    const text = detail(1.7764820903539658, 0.09999999999999705);
    expect(text).toContain('The terrain has cells of 1.77648 and the reference file cells of 0.1. Only');
    expect(text).toContain('to cells of 1.7764820903539658 with edges');
  });
  it('keep every digit where they are close', () => {
    expect(detail(1.0000002, 1)).toBe('');
    expect(detail(1.000002, 1)).toContain('cells of 1.000002 and the reference file cells of 1.');
  });
});
