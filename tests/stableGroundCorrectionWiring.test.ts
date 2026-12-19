/**
 * stableGroundCorrectionWiring.test.ts: Compare elevation offers "Remove the
 * stable-ground offset" when the Keep-inside box holds at least 30 cells
 * measured in both epochs. Off by default; turning it on republishes the
 * result, the held comparison and the difference file from the corrected grid
 * with the offset stated, and turning it off restores the uncorrected result.
 */
import { describe, expect, it, vi } from 'vitest';
import { compareLoadedLayers } from '../src/app/compareExport';
import { CrsService, type CrsOverridePort } from '../src/geo/CrsService';
import type { CrsOverride } from '../src/geo/CrsOverrideStore';
import type { CrsInfo } from '../src/io/crs';
import type { Inspector } from '../src/ui/Inspector';
import type { PointCloud } from '../src/model/PointCloud';
import type { EpochComparison } from '../src/terrain/change/compareDtms';
import type { StableClip } from '../src/terrain/change/stableGround';

const crs: CrsInfo = { source: 'wkt', name: 'WGS 84 / UTM zone 12N', epsg: 32612, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false, verticalDatum: 'NAVD88', verticalEpsg: 5703 } as unknown as CrsInfo;

function epoch(name: string, z: number) {
  const pts: number[] = [];
  for (let y = 0; y < 40; y++) for (let x = 0; x < 40; x++) pts.push(x, y, z + 0.01 * x);
  return { name, sourceFormat: 'las' as const, positions: new Float32Array(pts), sourceOrigin: [500000, 4000000, 0] as [number, number, number], metadata: { crs } };
}

interface Held { asc: () => string; sidecars: readonly { suffix: string; text: string }[]; comparison?: { cmp: EpochComparison; resultLines: readonly string[] } }
interface Option { label: string; applied: boolean; onChange: (on: boolean) => void }

async function compare(clip: StableClip | null) {
  const port: CrsOverridePort = (() => {
    const store = new Map<string, CrsOverride>();
    return { get: (k) => store.get(k), set: (k, o) => void store.set(k, { ...o, updatedAt: 1 }), clear: (k) => void store.delete(k) };
  })();
  const clouds = new Map<string, unknown>([['a', epoch('a.las', 100)], ['b', epoch('b.las', 100.5)]]);
  const results: string[][] = [], offered: boolean[] = [], options: (Option | null)[] = [];
  let held: Held | null = null;
  const inspector = {
    beginCompareRun: () => ({ ok: true, current: () => true, beforeId: 'a', afterId: 'b' }),
    setDifferenceAvailable: (on: boolean) => void offered.push(on),
    setCompareResult: (lines: readonly string[]) => void results.push([...lines]),
    setStableOffsetOption: (o: Option | null) => void options.push(o),
    compareDifference: { begin: () => {}, hold: (h: Held) => { held = h; } },
  };
  compareLoadedLayers({
    inspector: inspector as unknown as Inspector,
    viewer: { clouds: () => [...clouds.keys()], getCloud: (id: string) => clouds.get(id) as PointCloud | undefined, getClip: () => clip, layerProjectOffset: () => null },
    crsService: new CrsService(port),
    digestOf: async (c) => ((c as { name: string }).name === 'a.las' ? 'a'.repeat(64) : 'b'.repeat(64)),
  });
  await vi.waitFor(() => expect(offered.at(-1) === true || results.length > 2).toBe(true), { timeout: 20_000 });
  const meta = () => (held as unknown as Held).sidecars.find((s) => s.suffix === '-metadata.txt')!.text;
  return { results, options, held: () => held as unknown as Held, meta };
}

const inside = (min: number[], max: number[]): StableClip => ({ enabled: true, mode: 'keep-inside', box: { min, max } });

describe('Remove the stable-ground offset in Compare elevation', () => {
  it('is offered off, and applying it republishes every output from the corrected grid', async () => {
    const r = await compare(inside([4, 4, -50], [30, 30, 50]));
    const opt = r.options.filter((o): o is Option => o !== null).at(-1)!;
    expect(opt).toBeDefined();
    expect(opt.applied).toBe(false);
    expect(opt.label).toMatch(/^Remove the stable-ground offset \(\+0\.500 m, \d+ stable cells\)$/);
    const plainLines = r.results.at(-1)!;
    const plainHeld = r.held();
    expect(plainHeld.comparison?.cmp.verticalCorrection).toBeUndefined();
    expect(plainHeld.comparison!.cmp.result.stats.gained).toBeGreaterThan(0);
    expect(plainLines.join('\n')).not.toContain('was removed');

    opt.onChange(true);
    const on = r.results.at(-1)!.join('\n');
    const cells = r.held().comparison!.cmp.verticalCorrection!.cells;
    expect(on).toContain(`A vertical offset of +0.500 m from ${cells} user-marked stable cells was removed`);
    expect(on).toContain('(0 gained, 0 lost,');
    const h = r.held();
    expect(h.comparison!.cmp.result.stats.gained).toBe(0);
    expect(h.comparison!.resultLines).toEqual(r.results.at(-1));
    expect(r.meta()).toContain('user-marked stable cells was removed');
    // The .asc carries the corrected cells: every value is near zero.
    const values = h.asc().split('\n').slice(6).join(' ').trim().split(/\s+/).map(Number).filter((v) => v !== -9999);
    expect(values.length).toBeGreaterThan(0);
    expect(Math.max(...values.map(Math.abs))).toBeLessThan(0.01);
    expect(r.options.at(-1)?.applied).toBe(true);

    r.options.at(-1)!.onChange(false);
    expect(r.results.at(-1)).toEqual(plainLines);
    expect(r.held().comparison?.cmp.verticalCorrection).toBeUndefined();
    expect(r.meta()).not.toContain('was removed');
  });

  it('is not offered with fewer than 30 stable cells or without a Keep-inside box', async () => {
    for (const clip of [inside([10, 10, -50], [13, 13, 50]), null]) {
      const r = await compare(clip);
      expect(r.options.every((o) => o === null)).toBe(true);
      expect(r.held().comparison?.cmp.verticalCorrection).toBeUndefined();
    }
  });
});
