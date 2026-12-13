/**
 * changeExportGate.test.ts — the difference raster is not offered on a
 * comparison the panel refuses to call measured.
 *
 * `summarizeChange` has three refusals and one caveat, and the .asc export was
 * gated on ONE of the refusals (`frameIncompatible`). So a pair whose CRS was
 * merely unstated, or whose linear unit was unknown, produced a panel that
 * printed no numbers and an Export button that wrote a full grid of them.
 *
 * That asymmetry matters more for the file than for the panel. An .asc is a
 * bare header plus a rectangle of numbers: opened in a GIS it carries no note
 * about an unconfirmed frame, no "indicative, not measured" line, nothing. The
 * caveat cannot travel with it, so the export is gated on the whole
 * co-registration verdict rather than on the subset that happens to be provable.
 *
 * Two halves. The first pins the property in `compareDtms`, where it is
 * computable. The second reads `main.ts` — the gate lives inline in the compare
 * handler and there is no seam to call — and checks that the guard there is the
 * full verdict, since a future edit narrowing it back would reopen exactly this.
 */

import { describe, it, expect, vi } from 'vitest';
import { compareLoadedLayers } from '../src/app/compareExport';
import { CrsService, type CrsOverridePort } from '../src/geo/CrsService';
import type { CrsOverride } from '../src/geo/CrsOverrideStore';
import type { CrsInfo } from '../src/io/crs';
import type { Inspector } from '../src/ui/Inspector';
import type { PointCloud } from '../src/model/PointCloud';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { compareDtms } from '../src/terrain/change/compareDtms';
import type { DtmGrid } from '../src/terrain/ground/cellConfidence';

const COLS = 2;
const ROWS = 2;

function grid(height: number, over: Partial<DtmGrid> = {}): DtmGrid {
  const n = COLS * ROWS;
  return {
    z: Float32Array.from({ length: n }, () => height),
    confidence: new Float32Array(n).fill(100),
    coverage: new Uint8Array(n).fill(1),
    counts: new Uint32Array(n).fill(1),
    interpDistanceCells: new Float32Array(n),
    cols: COLS,
    rows: ROWS,
    cellSizeM: 1,
    originH1: 0,
    originH2: 0,
    crs: 'EPSG:32610',
    verticalDatum: 'EPSG:5703',
    ...over,
  } as unknown as DtmGrid;
}

describe('the co-registration verdict covers every case the summary refuses', () => {
  it('is false whenever the summary declines to report a measured figure', () => {
    const cases: ReadonlyArray<readonly [string, ReturnType<typeof compareDtms>]> = [
      ['unstated CRS', compareDtms(grid(10, { crs: null }), grid(10.5, { crs: null }))],
      ['unstated vertical datum',
        compareDtms(grid(10, { verticalDatum: null }), grid(10.5, { verticalDatum: null }))],
      ['unknown linear unit',
        compareDtms(grid(10), grid(10.5), { horizontalUnitKnown: false })],
      ['offset origins', compareDtms(grid(10), grid(10.5, { originH1: 0.49 }))],
      ['differing CRS', compareDtms(grid(10), grid(10.5, { crs: 'EPSG:32613' }))],
    ];
    for (const [label, cmp] of cases) {
      expect(cmp.coregistered, `"${label}" was reported as co-registered`).toBe(false);
    }
    // And a clean pair still IS co-registered, so the gate is not simply closed.
    expect(compareDtms(grid(10), grid(10.5)).coregistered).toBe(true);
    // A geographic pair is co-registered: both frames are known and equal. What
    // the degree grid withholds is the VOLUME, through volumesComputable, and the
    // summary keeps the elevation differences. Counting the degree note against
    // co-registration once swept every EPSG:4326 pair into "cannot be confirmed
    // to share a frame", which is false.
    const geo = compareDtms(grid(10), grid(10.5), { isGeographic: true });
    expect(geo.coregistered).toBe(true);
    expect(geo.volumesComputable).toBe(false);
  });
});

describe('compareExport.ts gates the difference raster on that whole verdict', () => {
  it('withholds the export on anything short of co-registered', () => {
    const src = readFileSync(resolve(__dirname, '..', 'src', 'app', 'compareExport.ts'), 'utf8');
    // The comparison itself runs in epochComparison.ts (runEpochComparison),
    // which compareDtms feeds; the handler takes `cmp` from that run.
    expect(src).toContain('runEpochComparison(');
    const start = src.indexOf('const { alignment, dtms, cmp } = run;');
    expect(start, 'the compare handler no longer takes its comparison from runEpochComparison').toBeGreaterThan(0);
    const offer = src.indexOf('inspector.setDifferenceAvailable(true)', start);
    expect(offer, 'the compare handler no longer offers the difference raster')
      .toBeGreaterThan(start);
    const between = src.slice(start, offer);
    expect(between, 'the difference raster is offered without checking co-registration')
      .toMatch(/if\s*\(\s*!\s*cmp\.coregistered\b/);
    // And on a comparison in which nothing was compared, which is an all-NaN raster.
    expect(between).toMatch(/cmp\.result\.stats\.comparable === 0/);
    // Narrowing it back to the provable subset is the regression this guards.
    expect(between).not.toMatch(/if\s*\(\s*cmp\.frameIncompatible\s*\)\s*\{\s*\n\s*inspector\.setDifferenceAvailable\(false\)/);
  });

  it('offers no difference download for two scans in different horizontal frames', async () => {
    const port: CrsOverridePort = (() => {
      const store = new Map<string, CrsOverride>();
      return { get: (k) => store.get(k), set: (k, o) => void store.set(k, { ...o, updatedAt: 1 }), clear: (k) => void store.delete(k) };
    })();
    const utm = (zone: number): CrsInfo => ({ source: 'wkt', name: `WGS 84 / UTM zone ${zone}N`, epsg: 32600 + zone, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false });
    const cloud = (name: string, crs: CrsInfo) => ({ name, sourceFormat: 'las' as const, positions: new Float32Array([0, 0, 0, 1, 1, 1, 2, 2, 2]), sourceOrigin: [10, 20, 0] as [number, number, number], metadata: { crs } });
    const clouds = new Map<string, unknown>([['a', cloud('a.las', utm(12))], ['b', cloud('b.las', utm(13))]]);
    const offered: boolean[] = [], results: string[][] = [];
    let held = 0;
    const inspector = {
      beginCompareRun: () => ({ ok: true, current: () => true, beforeId: 'a', afterId: 'b' }),
      setDifferenceAvailable: (on: boolean) => void offered.push(on),
      setCompareResult: (lines: readonly string[]) => void results.push([...lines]),
      compareDifference: { begin: () => {}, hold: () => { held++; } },
    };
    compareLoadedLayers({
      inspector: inspector as unknown as Inspector,
      viewer: { clouds: () => [...clouds.keys()], getCloud: (id: string) => clouds.get(id) as PointCloud | undefined },
      crsService: new CrsService(port),
      digestOf: async () => null,
    });
    await vi.waitFor(() => expect(results.length).toBeGreaterThan(1), { timeout: 10_000 });
    expect(results.at(-1)!.join(' ')).not.toMatch(/^Compare failed/);
    expect(results.at(-1)!.join(' ')).toMatch(/different coordinate systems/);
    expect(held).toBe(0);
    expect(offered).not.toContain(true);
    expect(offered.at(-1)).toBe(false);
  });
});
