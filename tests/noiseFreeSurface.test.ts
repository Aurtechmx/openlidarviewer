/**
 * noiseFreeSurface.test.ts: what returns classed as noise (7, 18) do to the
 * DSM and the canopy height, and the DEM package with and without them.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import type { AnalyseContoursResult } from '../src/terrain/contour/analyseContours';
import { analyseContours, computeTerrainCore, contoursFromCore } from '../src/terrain/contour/analyseContours';
import { decodeTerrainCore, encodeTerrainCore } from '../src/terrain/contour/terrainCorePayload';
import { assembleDemPackage, type DemPackageOptions } from '../src/terrain/export/demPackage';
import { demZipName, noiseEffect, noiseFreeSurface, noiseLeaveOutGap, noiseReadmeLines } from '../src/terrain/surface/noiseFreeSurface';
import { surfacePolicyProblem, type SurfacePolicyRecord } from '../src/terrain/export/surfacePolicyRecord';
import { gatherClassOrigin } from '../src/render/integrableClouds';
import { AREA_MARGIN_CELLS } from '../src/terrain/ground/areaReport';
import { encodeExtendedClassificationFlags } from '../src/lasSemantics';
import { ringSelects } from '../src/model/planRing';
import { sampleStridedTerrain } from '../src/render/terrainStreamSample';
import { readGeoTiff } from './helpers/geoTiffReader';
import {
  cellOf, noiseScene, sceneReturns, LONE_NOISE, LOW_NOISE, OPEN_NOISE, ROOF_NOISE, type SceneReturn,
} from './helpers/noiseSurfaceScene';

const FREE = { surfacePolicy: 'exclude-noise-7-18' } as const;
const ALL = [ROOF_NOISE, OPEN_NOISE, LONE_NOISE, LOW_NOISE];

function files(r: AnalyseContoursResult, options: DemPackageOptions = {}): Map<string, Uint8Array> {
  const { entries } = assembleDemPackage(r, {
    basename: 'p', worldOrigin: { x: 500000, y: 4000000, z: 7 }, verticalUnitToMetres: 1, linearUnit: 'metre',
    generationDateIso: '2026-01-01T00:00:00Z', attention: true, ...options,
  });
  return new Map(entries.map((e) => [e.name, e.bytes]));
}
const text = (f: Map<string, Uint8Array>, name: string): string => new TextDecoder().decode(f.get(name)!);
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
/** The GeoTIFF sample at a plan position; row 0 of the file is the north edge. */
function sampleAt(f: Map<string, Uint8Array>, name: string, r: AnalyseContoursResult, x: number, y: number): number {
  const t = readGeoTiff(f.get(name)!);
  const i = cellOf(r, x, y);
  const v = t.samples[(t.height - 1 - Math.floor(i / t.width)) * t.width + (i % t.width)]!;
  return v === t.noData ? Number.NaN : v;
}

describe('the surface without noise', () => {
  it('reads 3 over a roof where one noise return makes the canopy height 40', () => {
    const r = noiseScene([ROOF_NOISE]);
    expect(r.surface.canopy.maxHeightM).toBe(40);
    const s = noiseFreeSurface(r);
    if (!s.available) throw new Error(s.gap);
    expect(s).toMatchObject({ noiseReturns: 1, cellsChanged: 1, noiseOnlyCells: 0 });
    expect(s.canopy.maxHeightM).toBe(3);
    expect(s.canopy.heightM[cellOf(r, 10.5, 10.5)]).toBe(3);
  });

  it('reads 0 over open ground under a high noise return', () => {
    const r = noiseScene([OPEN_NOISE]);
    const s = noiseFreeSurface(r);
    if (!s.available) throw new Error(s.gap);
    expect(r.surface.canopy.heightM[cellOf(r, 2.5, 2.5)]).toBe(30);
    expect(s.canopy.heightM[cellOf(r, 2.5, 2.5)]).toBe(0);
  });

  it('counts a low noise return as read and changes no cell', () => {
    const r = noiseScene([LOW_NOISE]);
    const s = noiseFreeSurface(r);
    expect(s).toMatchObject({ available: true, noiseReturns: 1, cellsChanged: 0, noiseOnlyCells: 0 });
    expect(s.available && s.canopy).toBe(r.surface.canopy);
  });

  it('has no top in a cell that holds only noise', () => {
    const r = noiseScene([LONE_NOISE]);
    const s = noiseFreeSurface(r);
    if (!s.available) throw new Error(s.gap);
    expect(s).toMatchObject({ noiseReturns: 1, cellsChanged: 1, noiseOnlyCells: 1 });
    expect(s.canopy.heightM[cellOf(r, 15.5, 15.5)]).toBeNaN();
  });

  it('gives the same counts and heights on a Y-up scan', () => {
    const z = noiseFreeSurface(noiseScene(ALL));
    const y = noiseFreeSurface(noiseScene(ALL, { yUp: true }));
    expect(z).toMatchObject({ available: true, noiseReturns: 4, cellsChanged: 3, noiseOnlyCells: 1 });
    expect(y).toMatchObject({ available: true, noiseReturns: 4, cellsChanged: 3, noiseOnlyCells: 1 });
    if (z.available && y.available) expect(y.canopy).toEqual(z.canopy);
  });

  it('does not count noise that is also Withheld, on a static or a streamed scan', () => {
    const returns = sceneReturns([ROOF_NOISE]);
    const flags = new Uint8Array(returns.length);
    flags[returns.length - 1] = encodeExtendedClassificationFlags({ withheld: true });
    const buffer = {
      pos: Float32Array.from(returns.flatMap(([x, y, z]) => [x, y, z])), cls: Uint8Array.from(returns, (p) => p[3]),
    };
    const run = (g: ReturnType<typeof sampleStridedTerrain>) =>
      noiseEffect(analyseContours(g!.positions, { cellSizeM: 1, classification: g!.classification }));
    const n = returns.length;
    expect(run(sampleStridedTerrain([{ ...buffer, flags }], [], n, n, true))).toMatchObject({ available: true, noiseReturns: 0, cellsChanged: 0 });
    expect(run(sampleStridedTerrain([], [{ ...buffer, flags, key: '0-0-0-0' }], n, n, true))).toMatchObject({ available: true, noiseReturns: 0, cellsChanged: 0 });
    expect(run(sampleStridedTerrain([], [{ ...buffer, key: '0-0-0-0' }], n, n, true))).toMatchObject({ available: true, noiseReturns: 1, cellsChanged: 1 });
  });

  it('counts only the noise inside a drawn area', () => {
    const ring = Float64Array.from([4, 4, 16, 4, 16, 16, 4, 16]);
    const returns = sceneReturns([ROOF_NOISE, OPEN_NOISE]);
    const r = analyseContours(returns.map(([x, y, z]) => ({ x, y, z })), {
      cellSizeM: 1, classification: Uint8Array.from(returns, (p) => p[3]), gridExtent: { minH1: 4, minH2: 4, maxH1: 16, maxH2: 16 },
      areaReport: { ring, inside: Uint8Array.from(returns, ([x, y]) => (ringSelects(ring, x, y, 1e-6) ? 1 : 0)), marginCells: AREA_MARGIN_CELLS, edgeTolerance: 1e-6 },
    });
    const s = noiseFreeSurface(r);
    expect(s).toMatchObject({ available: true, noiseReturns: 1, cellsChanged: 1 });
    expect(s.available && s.canopy.maxHeightM).toBe(3);
  });
});

describe('height cells that noise changes', () => {
  it('counts none where noise lands over no terrain estimate', () => {
    // An L-shaped ground, and noise at 140 in the empty corner.
    const pts: SceneReturn[] = [];
    for (let x = 0; x < 80; x++) for (let y = 0; y < 80; y++) if (x < 15 || y < 15) pts.push([x + 0.5, y + 0.5, 100, 2]);
    pts.push([10.5, 10.5, 103, 6], [75.5, 75.5, 140, 18]);
    const r = analyseContours(pts.map(([x, y, z]) => ({ x, y, z })), { cellSizeM: 1, classification: Uint8Array.from(pts, (p) => p[3]) });
    expect(r.surface.canopy.heightM[cellOf(r, 75.5, 75.5)]).toBeNaN();
    expect(noiseFreeSurface(r)).toMatchObject({ available: true, cellsChanged: 1, heightCellsChanged: 0 });
  });

  it('counts a noise-only cell and a roof cell', () => {
    expect(noiseFreeSurface(noiseScene(ALL))).toMatchObject({ cellsChanged: 3, heightCellsChanged: 3 });
  });
});

describe('when the surface without noise is not available', () => {
  const classed = (cls: (c: number, i: number) => number) => {
    const returns = sceneReturns([[...OPEN_NOISE.slice(0, 3), 1] as unknown as SceneReturn]);
    return analyseContours(returns.map(([x, y, z]) => ({ x, y, z })), { cellSizeM: 1, classification: Uint8Array.from(returns, (p, i) => cls(p[3], i)) });
  };

  it('a class channel that holds only the no-class code 255 is a scan with no classes', () => {
    const r = classed(() => 255);
    expect(noiseEffect(r)).toEqual({ available: false, gap: 'no-classes', noiseReturns: null });
    expect(() => files(r, FREE)).toThrow('have no classes');
  });

  it('a clip that keeps only a layer with no classes is a scan with no classes', () => {
    const layer = (x0: number, cls?: Uint8Array) => {
      const pos = sceneReturns([OPEN_NOISE]).flatMap(([x, y, z]) => [x + x0, y, z]);
      return { pos: Float32Array.from(pos), cls };
    };
    const n = sceneReturns([OPEN_NOISE]).length;
    const g = sampleStridedTerrain([layer(0), layer(100, new Uint8Array(n).fill(2))], [], 2 * n, 2 * n, true, {
      clip: { enabled: true, mode: 'keep-inside', box: { min: [0, 0, 0], max: [50, 50, 500] } },
    })!;
    expect(new Set(g.classification)).toEqual(new Set([255]));
    expect(noiseEffect(analyseContours(g.positions, { cellSizeM: 1, classification: g.classification }))).toMatchObject({ available: false, gap: 'no-classes' });
  });

  it.each([['0', () => 0], ['1', () => 1], ['0, 1 or none', (_c: number, i: number) => [0, 1, 255][i % 3]!]])('a scan where every class is %s cannot tell noise apart', (_n, cls) => {
    const r = classed(cls);
    expect(noiseEffect(r)).toEqual({ available: false, gap: 'not-classified', noiseReturns: null });
    expect(() => files(r, FREE)).toThrow('has a class other than 0 or 1');
  });

  it('noise is told apart on a scan that is otherwise class 1', () => {
    const r = classed((_c, i) => (i === 0 ? 7 : 1));
    expect(noiseEffect(r)).toMatchObject({ available: true, noiseReturns: 1, highNoiseReturns: 0, noClassReturns: 0 });
  });

  it('counts the returns with no class beside classed ones, and the README says so', () => {
    const returns = sceneReturns(ALL);
    const r = analyseContours(returns.map(([x, y, z]) => ({ x, y, z })), { cellSizeM: 1, classification: Uint8Array.from(returns, (p, i) => (i < 5 ? 255 : p[3])) });
    expect(noiseEffect(r)).toMatchObject({ available: true, noiseReturns: 4, noClassReturns: 5 });
    expect(text(files(r), 'p-README.txt')).toContain('Returns read with no class, which may hold noise: 5');
    expect(noiseLeaveOutGap(noiseEffect(r))).toBe('partly-classified');
    expect(() => files(r, FREE)).toThrow('Some points read have no class');
  });

  it('a result that does not record its returns with no class gives no count of 0', () => {
    const r = noiseScene([]);
    const { noClassReturns: _n, ...basis } = r.surface.obstructionBasis;
    expect(noiseEffect({ ...r, surface: { ...r.surface, obstructionBasis: basis } })).toEqual({ available: false, gap: 'not-recorded', noiseReturns: null });
  });

  it('a scan with no classes is not a scan with no noise', () => {
    expect(noiseEffect(noiseScene([ROOF_NOISE], { classes: false }))).toEqual({ available: false, gap: 'no-classes', noiseReturns: null });
    expect(noiseEffect(noiseScene([]))).toMatchObject({ available: true, noiseReturns: 0, cellsChanged: 0 });
  });

  it('a stored core keeps the grid; a result without it says how much noise was read', () => {
    const returns = sceneReturns(ALL);
    const params = { cellSizeM: 1, classification: Uint8Array.from(returns, (p) => p[3]) };
    const decoded = decodeTerrainCore(encodeTerrainCore(computeTerrainCore(returns.map(([x, y, z]) => ({ x, y, z })), params))!);
    if (!('core' in decoded)) throw new Error(decoded.failure);
    const r = contoursFromCore(decoded.core, {});
    expect(noiseEffect(r)).toMatchObject({ available: true, cellsChanged: 3 });
    const bare = { ...r, surface: { ...r.surface, obstructionGrid: null } };
    expect(noiseEffect(bare)).toEqual({ available: false, gap: 'grid-missing', noiseReturns: 4 });
    expect(noiseReadmeLines(noiseEffect(bare), false).join('\n')).toMatch(/read: 4\n +The DSM and CHM do not leave them out\.\n +DSM cells changed by them: not known\./);
  });

  it('a result with no record of what it read, or a grid of another shape, gives no figure', () => {
    const r = noiseScene([ROOF_NOISE]);
    const { obstructionBasis: _basis, ...surface } = r.surface;
    expect(noiseEffect({ ...r, surface })).toEqual({ available: false, gap: 'not-recorded', noiseReturns: null });
    const moved = { ...r.surface.obstructionGrid!, originH1: r.dtm.originH1 + 1 };
    expect(noiseEffect({ ...r, surface: { ...r.surface, obstructionGrid: moved } })).toEqual({ available: false, gap: 'grid-mismatch', noiseReturns: 1 });
  });

  it('refuses the package that leaves noise out, with the reason', () => {
    expect(() => files(noiseScene([ROOF_NOISE], { classes: false }), FREE)).toThrow('have no classes');
    const r = noiseScene([ROOF_NOISE]);
    expect(() => files({ ...r, surface: { ...r.surface, obstructionGrid: null } }, FREE)).toThrow('no surface without noise');
  });
});

describe('the DEM package by default', () => {
  // SHA-256 of each raster as written before the README stated noise.
  const BEFORE: Readonly<Record<string, string>> = {
    'p-dtm.asc': '60837dcb752c1189ac59b3431ec81fc022895c0ec040d6a1e0f927c750d850ac',
    'p-dtm.tif': '32629e9d849a97b0d0970ab4c942d3eb453806cdeb6cf02571e6df82460261cd',
    'p-dsm.asc': '6bcd2f7cf637dd75bfd17228e9eebcfabef0d9cd5770ae8e162c471ffcdd4346',
    'p-dsm.tif': 'c4f1bfb06ce944b4de962cabd7bdc98292260c88e9fa41124cddcc44f3593615',
    'p-chm.asc': 'b330b4aa0cd03c359742edc51741623ded09832038f0f6597898ebc9514d4e72',
    'p-chm.tif': '6afc2128649b8748660b4ae0198e506b6b0e36129700776ab90d4c5f91aa4a6f',
  };

  it('keeps every return: the raster bytes do not change', () => {
    const f = files(noiseScene(ALL));
    expect(Object.fromEntries(Object.keys(BEFORE).map((k) => [k, sha(f.get(k)!)]))).toEqual(BEFORE);
  });

  it('adds README lines only when noise was read, and changes no other line', () => {
    const r = noiseScene(ALL);
    const readme = text(files(r), 'p-README.txt');
    const added = noiseReadmeLines(noiseEffect(r), false);
    expect(added).toEqual([
      '  Noise          returns classed as noise (7, 18) read: 4',
      '                 The DSM and CHM do not leave them out.',
      '                 DSM cells changed by them: 3',
      '                 DSM cells that hold only noise: 1',
    ]);
    expect(readme).toContain(added.join('\n'));
    const silent = { ...r, surface: { ...r.surface, obstructionGrid: null, obstructionBasis: { ...r.surface.obstructionBasis, noiseExcluded: 0 } } };
    expect(readme.replace(`${added.join('\n')}\n`, '')).toBe(text(files(silent), 'p-README.txt'));
    expect(text(files(noiseScene([])), 'p-README.txt')).not.toMatch(/^ {2}Noise/m);
    expect(text(files(noiseScene(ALL, { classes: false })), 'p-README.txt')).not.toMatch(/^ {2}Noise/m);
  });
});

describe('the DEM package without noise in the DSM and CHM', () => {
  const r = noiseScene(ALL);
  const all = files(r);
  const free = files(r, FREE);

  it('writes the roof height, the open ground and NoData where only noise landed', () => {
    const read = (f: Map<string, Uint8Array>, x: number, y: number) => [sampleAt(f, 'p-dsm.tif', r, x, y), sampleAt(f, 'p-chm.tif', r, x, y)];
    expect(read(all, 10.5, 10.5)).toEqual([147, 40]);
    expect(read(free, 10.5, 10.5)).toEqual([110, 3]);
    expect(read(free, 2.5, 2.5)).toEqual([107, 0]);
    expect(read(all, 15.5, 15.5)[0]).toBe(127);
    expect(read(free, 15.5, 15.5)).toEqual([Number.NaN, Number.NaN]);
  });

  it('leaves the DTM, the evidence rasters and the passport byte for byte the same', () => {
    expect([...free.keys()].filter((k) => k !== 'surface-policy.json')).toEqual([...all.keys()]);
    const changed = [...all.keys()].filter((k) => sha(all.get(k)!) !== sha(free.get(k)!));
    expect(changed.sort()).toEqual(['SHA256SUMS.txt', 'p-README.txt', 'p-chm.asc', 'p-chm.tif', 'p-dsm.asc', 'p-dsm.tif']);
  });

  it('says so in the README, in both GeoTIFFs and in the ZIP name', () => {
    const readme = text(free, 'p-README.txt');
    expect(readme).toContain('returns classed as noise (7, 18) left out of the DSM and CHM: 4');
    expect(readme).toContain('DSM cells changed: 3');
    expect(readme).toContain('Of those, cells that held only noise and are NoData: 1');
    expect(readme).toContain('highest return not classed as noise (7, 18) in each cell');
    expect(readme).toMatch(/registered DSM and CHM studies read every return, so they do\n +not cover these two/);
    const item = '<Item name="SURFACE_RETURNS">returns classed as noise (7, 18) left out: 4;';
    for (const k of ['dsm', 'chm']) {
      expect(text(free, `p-${k}.tif`)).toContain(item);
      expect(text(all, `p-${k}.tif`)).not.toContain('SURFACE_RETURNS');
    }
    expect(text(free, 'p-dtm.tif')).not.toContain('SURFACE_RETURNS');
    expect(demZipName('site', 'all-returns')).toBe('site-dem.zip');
    expect(demZipName('site', 'exclude-noise-7-18')).toBe('site-dem-noise-excluded.zip');
  });

  it('says both rasters equal the usual ones when noise changes no cell, and names no study', () => {
    for (const extra of [[], [LOW_NOISE]]) {
      const same = noiseScene(extra);
      const left = files(same, FREE);
      const readme = text(left, 'p-README.txt');
      expect(readme).toContain('The DSM and CHM values equal those of the package with every');
      expect(readme).not.toContain('registered DSM and CHM studies');
      for (const k of ['p-dsm.asc', 'p-chm.asc']) expect(sha(left.get(k)!)).toBe(sha(files(same).get(k)!));
    }
  });

  it('does not say a noise return outside the grid is in the DSM', () => {
    const readme = text(files(noiseScene([[60.5, 60.5, 140, 18]])), 'p-README.txt');
    expect(readme).toContain('returns classed as noise (7, 18) read: 1');
    expect(readme).not.toContain('kept in');
  });

  it('declares the NoData value of the package with every return', () => {
    const deep: SceneReturn = [15.5, 15.5, -9999, 7];
    const d = noiseScene([deep, ROOF_NOISE]);
    const origin = { worldOrigin: { x: 0, y: 0, z: 0 } };
    const kept = files(d, origin);
    const left = files(d, { ...origin, ...FREE });
    expect(readGeoTiff(kept.get('p-dtm.tif')!).noData).toBe(-99999);
    expect(sha(left.get('p-dtm.tif')!)).toBe(sha(kept.get('p-dtm.tif')!));
  });

  it('keeps heights in the unit of a foot file', () => {
    const FT = 1200 / 3937;
    const ft = noiseScene(ALL, { params: { crs: 'EPSG:2227', verticalUnitToMetres: FT, horizontalUnitToMetres: FT } });
    const f = files(ft, { ...FREE, verticalUnitToMetres: FT, linearUnit: 'us-survey-foot' });
    expect(sampleAt(f, 'p-chm.tif', ft, 10.5, 10.5)).toBe(3);
    expect(text(f, 'p-chm.tif')).toContain('US survey foot');
    expect(text(f, 'p-README.txt')).toContain('Elevation unit feet');
  });

  it('writes the same rasters from a Y-up scan', () => {
    const y = files(noiseScene(ALL, { yUp: true }), FREE);
    for (const k of ['p-dtm.asc', 'p-dsm.asc', 'p-chm.asc']) expect(sha(y.get(k)!)).toBe(sha(free.get(k)!));
  });

  it('changes nothing under a roof that is higher than the noise', () => {
    const under = noiseScene([[10.5, 10.5, 102, 18]]);
    const policy = policyOf(files(under, FREE));
    expect(policy).toMatchObject({ excluded7: 0, excluded18: 1, changedFiniteTops: 0, lostTops: 0 });
  });
});

const policyOf = (f: Map<string, Uint8Array>) => JSON.parse(text(f, 'surface-policy.json')) as SurfacePolicyRecord;

describe('surface-policy.json', () => {
  const r = noiseScene(ALL);
  const SHA = 'ab'.repeat(32);
  const basis = { analysedPointCount: 419, declaredPointCount: 419, coverage: 'full', loadStride: null } as const;

  it('states the choice, both counts, both kinds of changed top and the files it is about', () => {
    const f = files(r, { ...FREE, sourceSha256: SHA, analysedBasis: basis, classOrigin: 'edited' });
    expect(policyOf(f)).toEqual({
      schemaVersion: 1, surfacePolicy: 'exclude-noise-7-18', methodVersion: 1, sourceId: `sha256:${SHA}`,
      basis: { coverage: 'full', scope: 'source', analysed: 419, declared: 419, area: null },
      classProvenance: 'edited', excluded7: 2, excluded18: 2, changedFiniteTops: 2, lostTops: 1, zUnit: 'm', noData: -9999,
      dsm: ['p-dsm.asc', 'p-dsm.tif'], chm: ['p-chm.asc', 'p-chm.tif'],
    });
    expect(text(f, 'p-README.txt')).toContain('The classes were edited in OpenLiDARViewer.');
    expect([...f.keys()].slice(-2)).toEqual(['surface-policy.json', 'SHA256SUMS.txt']);
    expect(text(f, 'SHA256SUMS.txt')).toContain(`${sha(f.get('surface-policy.json')!)}  surface-policy.json`);
    for (const k of ['dsm', 'chm']) expect(text(f, `p-${k}.tif`)).toContain('<Item name="SURFACE_POLICY">exclude-noise-7-18</Item>');
    expect(text(f, 'p-dtm.tif')).not.toContain('SURFACE_POLICY');
  });

  it('is absent from a package that keeps every return', () => {
    expect(files(r).has('surface-policy.json')).toBe(false);
    expect(sha(files(r, { surfacePolicy: 'all-returns' }).get('SHA256SUMS.txt')!)).toBe(sha(files(r).get('SHA256SUMS.txt')!));
  });

  it('says what the run did not record', () => {
    const p = policyOf(files({ ...r, verticalScaleResolved: false }, { ...FREE, verticalUnitToMetres: null }));
    expect(p).toMatchObject({ basis: null, classProvenance: null, zUnit: null });
    expect(p.sourceId).toMatch(/^name:./);
  });

  it('refuses a record that contradicts itself', () => {
    const p = policyOf(files(r, FREE));
    expect(surfacePolicyProblem(p)).toBeNull();
    expect(surfacePolicyProblem({ ...p, excluded7: 0, excluded18: 0 })).toBe('tops changed with no return left out');
    expect(surfacePolicyProblem({ ...p, extra: 1 })).toMatch(/extra/);
  });

  it('is refused for a result that did not count class 18 apart', () => {
    const { highNoiseExcluded: _h, ...old } = r.surface.obstructionBasis;
    expect(() => files({ ...r, surface: { ...r.surface, obstructionBasis: old } }, FREE)).toThrow('does not record');
  });
});

describe('where the classes of a run came from', () => {
  const cloud = (classificationProvenance: string, more: object = {}) => ({ cloud: { classificationProvenance, ...more }, cls: [2] });
  it.each([
    ['source', [cloud('source')], false],
    ['edited', [cloud('source', { classHandEdits: true })], false],
    ['edited', [cloud('derived', { classMark: { edited: true } })], false],
    ['derived', [cloud('derived')], false],
    ['unknown', [cloud('source', { classMark: { originUnknown: true } })], false],
    ['mixed', [cloud('source'), cloud('derived')], false],
    ['unknown', [cloud('source')], true],
    ['source', [cloud('source'), { ...cloud('derived'), cls: null }], false],
    [undefined, [{ ...cloud('none'), cls: null }], false],
  ] as const)('reads %s', (origin, sources, stream) => {
    expect(gatherClassOrigin(sources, stream).classOrigin).toBe(origin);
  });
});
