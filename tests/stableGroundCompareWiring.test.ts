/**
 * stableGroundCompareWiring.test.ts: Compare elevation reads a Keep-inside
 * clip box as ground marked stable. The check's lines join the result, the
 * held comparison carries it for a review package, and the difference
 * metadata states it. Without a Keep-inside box the result is as it was.
 */
import { describe, expect, it, vi } from 'vitest';
import { compareLoadedLayers } from '../src/app/compareExport';
import { CrsService, type CrsOverridePort } from '../src/geo/CrsService';
import type { CrsOverride } from '../src/geo/CrsOverrideStore';
import type { CrsInfo } from '../src/io/crs';
import type { Inspector } from '../src/ui/Inspector';
import type { PointCloud } from '../src/model/PointCloud';
import { STABLE_GROUND_OFFSET_TEXT, type StableClip, type StableGroundCheck } from '../src/terrain/change/stableGround';

const crs: CrsInfo = { source: 'wkt', name: 'WGS 84 / UTM zone 12N', epsg: 32612, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false, verticalDatum: 'NAVD88', verticalEpsg: 5703 } as unknown as CrsInfo;

/** A 40 m square of ground on a 1 m spacing at `z`. */
function epoch(name: string, z: number) {
  const pts: number[] = [];
  for (let y = 0; y < 40; y++) for (let x = 0; x < 40; x++) pts.push(x, y, z + 0.01 * x);
  return { name, sourceFormat: 'las' as const, positions: new Float32Array(pts), sourceOrigin: [500000, 4000000, 0] as [number, number, number], metadata: { crs } };
}

interface Held { sidecars: readonly { suffix: string; text: string }[]; comparison?: { resultLines: readonly string[]; stableGround?: StableGroundCheck } }

async function compare(clip: StableClip | null, offset: readonly [number, number, number] | null = null) {
  const port: CrsOverridePort = (() => {
    const store = new Map<string, CrsOverride>();
    return { get: (k) => store.get(k), set: (k, o) => void store.set(k, { ...o, updatedAt: 1 }), clear: (k) => void store.delete(k) };
  })();
  const clouds = new Map<string, unknown>([['a', epoch('a.las', 100)], ['b', epoch('b.las', 100.5)]]);
  const results: string[][] = [], offered: boolean[] = [];
  let held: Held | null = null;
  const inspector = {
    beginCompareRun: () => ({ ok: true, current: () => true, beforeId: 'a', afterId: 'b' }),
    setDifferenceAvailable: (on: boolean) => void offered.push(on),
    setCompareResult: (lines: readonly string[]) => void results.push([...lines]),
    setStableOffsetOption: () => {},
    compareDifference: { begin: () => {}, hold: (h: Held) => { held = h; } },
  };
  compareLoadedLayers({
    inspector: inspector as unknown as Inspector,
    viewer: {
      clouds: () => [...clouds.keys()],
      getCloud: (id: string) => clouds.get(id) as PointCloud | undefined,
      getClip: () => clip,
      layerProjectOffset: () => offset,
    },
    crsService: new CrsService(port),
    digestOf: async (c) => ((c as { name: string }).name === 'a.las' ? 'a'.repeat(64) : 'b'.repeat(64)),
  });
  await vi.waitFor(() => expect(offered.at(-1) === true || results.length > 2).toBe(true), { timeout: 20_000 });
  expect(held, results.at(-1)?.join(' | ')).not.toBeNull();
  const h = held as unknown as Held;
  return { lines: results.at(-1)!, held: h, meta: h.sidecars.find((s) => s.suffix === '-metadata.txt')!.text };
}

const inside = (min: number[], max: number[]): StableClip => ({ enabled: true, mode: 'keep-inside', box: { min, max } });

describe('Compare elevation with a Keep-inside clip box', () => {
  it('states the offset over the box in the result, the held comparison and the metadata', async () => {
    const { lines, held, meta } = await compare(inside([4, 4, -50], [30, 30, 50]));
    const text = lines.join('\n');
    expect(text).toMatch(/Stable ground check .*Median difference \+0\.500 m/);
    expect(text).toContain(STABLE_GROUND_OFFSET_TEXT);
    expect(held.comparison?.stableGround?.status).toBe('figures');
    expect(held.comparison?.resultLines).toEqual(lines);
    expect(meta).toContain('Stable ground area: x 500004 to 500030, y 4000004 to 4000030');
    expect(meta).toContain('Median difference +0.500 m');
  });

  it('reads the box in the project frame of a placed layer', async () => {
    const placed = await compare(inside([14, 4, -50], [40, 30, 50]), [10, 0, 0]);
    expect(placed.meta).toContain('Stable ground area: x 500004 to 500030, y 4000004 to 4000030');
  });

  it('adds nothing without a clip box or with a Keep-outside box', async () => {
    const none = await compare(null);
    const outside = await compare({ ...inside([4, 4, -50], [30, 30, 50]), mode: 'keep-outside' });
    for (const r of [none, outside]) {
      expect(r.lines.join('\n')).not.toContain('Stable ground check');
      expect(r.held.comparison?.stableGround).toBeUndefined();
      expect(r.meta).not.toContain('Stable ground');
    }
    expect(outside.lines).toEqual(none.lines);
  });
});
