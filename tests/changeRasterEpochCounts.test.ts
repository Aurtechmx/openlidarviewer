/**
 * The difference raster's metadata file states each epoch's points as the
 * comparison that made the raster read them: every point, the points analysed,
 * the Withheld points left out (or unknown), and the noise-class points left
 * out that were not also Withheld. It also states the change threshold. The
 * .asc grid itself does not change.
 */
import { describe, expect, it, vi } from 'vitest';
import { epochPointCounts, excludeWithheldEpoch } from '../src/terrain/change/compareEpochs';
import { packageChangeRaster } from '../src/terrain/change/changeRaster';
import { compareLoadedLayers } from '../src/app/compareExport';
import { CrsService, type CrsOverridePort } from '../src/geo/CrsService';
import type { CrsOverride } from '../src/geo/CrsOverrideStore';
import type { CrsInfo } from '../src/io/crs';
import type { Inspector } from '../src/ui/Inspector';
import type { PointCloud } from '../src/model/PointCloud';

const WITHHELD = 4; // LAS classification flag bit
const cloud = (n: number) => ({ positions: new Float32Array(n * 3) });

describe('per-epoch point counts', () => {
  it('counts ordinary, noise only, Withheld only and both once each', () => {
    // ordinary, noise only, Withheld only, Withheld and noise
    const e = excludeWithheldEpoch(cloud(4), [0, 0, WITHHELD, WITHHELD], [2, 7, 2, 18]);
    expect(epochPointCounts(e)).toEqual({ source: 4, analysed: 1, withheld: 2, noiseOnly: 1 });
  });

  it('records Withheld as unknown without flags, and still counts noise', () => {
    const e = excludeWithheldEpoch(cloud(4), undefined, [2, 7, 2, 18]);
    expect(epochPointCounts(e)).toEqual({ source: 4, analysed: 2, withheld: 'unknown', noiseOnly: 2 });
  });

  it('records zero exclusions as zero', () => {
    const e = excludeWithheldEpoch(cloud(3), [0, 0, 0], [2, 2, 2]);
    expect(epochPointCounts(e)).toEqual({ source: 3, analysed: 3, withheld: 0, noiseOnly: 0 });
  });

  it('writes both epochs and the threshold to the metadata, leaving the .asc as it was', () => {
    const grid = { diff: Float32Array.from([0.1, -0.2, 0.3, 0.4]), ncols: 2, nrows: 2, cellSizeM: 1, xllCorner: 0, yllCorner: 0 };
    const crs = { kind: 'local' as const, name: 'local', epsg: null };
    const base = { crs, valueUnit: 'metre', beforeScan: 'a.las', afterScan: 'b.las' } as unknown as Parameters<typeof packageChangeRaster>[1];
    const plain = packageChangeRaster(grid, base);
    const lod = { valueM: 0.1, basis: 'incomplete', t: 1.96, sigmaZBeforeM: 0.02, sigmaZAfterM: null, sigmaRegM: null, cellSigmaM: 0.05, missing: ['registration'], knownComponentM: 0.04, belowKnownComponent: false, floorApplied: true } as const;
    const full = packageChangeRaster(grid, {
      ...base,
      beforePoints: { source: 4, analysed: 1, withheld: 2, noiseOnly: 1 },
      afterPoints: { source: 9, analysed: 7, withheld: 'unknown', noiseOnly: 2 },
      levelOfDetection: lod as unknown as NonNullable<Parameters<typeof packageChangeRaster>[1]['levelOfDetection']>,
    });
    expect(full.asc()).toBe(plain.asc());
    const meta = full.sidecars.find((s) => s.suffix === '-metadata.txt')!.text;
    expect(meta).toContain('Before scan points: 4 in the scan, 1 analysed, 2 Withheld left out, 1 noise-class (7, 18) left out that were not Withheld');
    expect(meta).toContain('After scan points: 9 in the scan, 7 analysed, Withheld not known (no flags), 2 noise-class (7, 18) left out that were not Withheld');
    expect(meta).toContain('Level of detection: applied threshold 0.100 m (incomplete, default floor); lower bound from the known terms 0.040 m; missing terms: registration');
  });
});

describe('the difference download from a real comparison', () => {
  const crs: CrsInfo = { source: 'wkt', name: 'WGS 84 / UTM zone 12N', epsg: 32612, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false, verticalDatum: 'NAVD88', verticalEpsg: 5703 } as unknown as CrsInfo;
  /** A 40 m square of ground on a 1 m spacing at `z`, with three extra flagged points. */
  function epoch(name: string, z: number, flagged: ReadonlyArray<readonly [flags: number, cls: number]>) {
    const pts: number[] = [], flags: number[] = [], cls: number[] = [];
    for (let y = 0; y < 40; y++) for (let x = 0; x < 40; x++) { pts.push(x, y, z + 0.01 * x); flags.push(0); cls.push(2); }
    for (const [f, c] of flagged) { pts.push(5, 5, z - 3); flags.push(f); cls.push(c); }
    return { name, sourceFormat: 'las' as const, positions: new Float32Array(pts), sourceOrigin: [500000, 4000000, 0] as [number, number, number], classification: Uint8Array.from(cls), classificationFlags: Uint8Array.from(flags), metadata: { crs } };
  }

  it('carries the counts of the comparison that made the raster', async () => {
    const port: CrsOverridePort = (() => {
      const store = new Map<string, CrsOverride>();
      return { get: (k) => store.get(k), set: (k, o) => void store.set(k, { ...o, updatedAt: 1 }), clear: (k) => void store.delete(k) };
    })();
    const clouds = new Map<string, unknown>([
      ['a', epoch('a.las', 100, [[0, 7], [WITHHELD, 2], [WITHHELD, 18]])],
      ['b', epoch('b.las', 100.5, [[0, 18], [0, 7], [WITHHELD, 2]])],
    ]);
    const results: string[][] = [], offered: boolean[] = [];
    let held: { sidecars: readonly { suffix: string; text: string }[]; asc: () => string } | null = null;
    const inspector = {
      beginCompareRun: () => ({ ok: true, current: () => true, beforeId: 'a', afterId: 'b' }),
      setDifferenceAvailable: (on: boolean) => void offered.push(on),
      setCompareResult: (lines: readonly string[]) => void results.push([...lines]),
      compareDifference: { begin: () => {}, hold: (h: typeof held) => { held = h; } },
    };
    compareLoadedLayers({
      inspector: inspector as unknown as Inspector,
      viewer: { clouds: () => [...clouds.keys()], getCloud: (id: string) => clouds.get(id) as PointCloud | undefined },
      crsService: new CrsService(port),
      digestOf: async (c) => ((c as { name: string }).name === 'a.las' ? 'a'.repeat(64) : 'b'.repeat(64)),
    });
    await vi.waitFor(() => expect(offered.at(-1) === true || results.length > 2).toBe(true), { timeout: 20_000 });
    expect(held, results.at(-1)?.join(' | ')).not.toBeNull();
    const meta = held!.sidecars.find((s) => s.suffix === '-metadata.txt')!.text;
    const line = (k: string) => meta.split('\n').find((l) => l.startsWith(k));
    expect(line('Before scan points:')).toBe('Before scan points: 1,603 in the scan, 1,600 analysed, 2 Withheld left out, 1 noise-class (7, 18) left out that were not Withheld');
    expect(line('After scan points:')).toBe('After scan points: 1,603 in the scan, 1,600 analysed, 1 Withheld left out, 2 noise-class (7, 18) left out that were not Withheld');
    expect(line('Level of detection:')).toMatch(/^Level of detection: applied threshold \d+\.\d{3} m \(/);
    expect(held!.asc().startsWith('ncols')).toBe(true);
  });
});
