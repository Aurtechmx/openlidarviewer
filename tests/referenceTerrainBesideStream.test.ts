/**
 * An elevation raster compared with a terrain run while a large LAS is streamed
 * from disk beside a loaded scan.
 *
 * A run beside a stream reads the loaded scans only, so its heights are in the
 * loaded scan's own coordinate system and the raster is checked against that
 * system. The stream's system never takes part.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
const dialogs = vi.hoisted(() => [] as unknown[]);
vi.mock('../src/ui/ResultFocus', () => ({ openResultFocus: () => {} }));
vi.mock('../src/ui/DerivedLayersList', () => ({ createDerivedLayersList: () => ({ element: {} }) }));
vi.mock('../src/ui/referenceTerrainDialog', () => ({ openReferenceTerrainDialog: (d: unknown) => { dialogs.push(d); } }));
import { openReferenceTerrain, type ReferenceTerrainHost } from '../src/app/referenceTerrainWiring';
import type { CrsInfo } from '../src/io/crs';
import type { ReferenceChoice, ReferenceTerrainDialogDeps } from '../src/ui/referenceTerrainDialog';
import { elevationTiff, fileOf } from './helpers/elevationTiff';
import { COLORADO_FEET, gridTile, installPage, openMixedScene, UTM31, UTM33, type MixedScene } from './support/mixedScene';

const STREAMS: readonly (readonly [string, CrsInfo | undefined])[] = [
  ['US survey feet', COLORADO_FEET],
  ['another UTM zone', UTM31],
  ['WGS 84 degrees', { source: 'wkt', epsg: 4326, name: 'WGS 84', linearUnit: 'unknown', linearUnitToMetres: 1, isGeographic: true }],
  ['no coordinate system', undefined],
];
/** The codes a raster states: its grid, its height reference and the unit of its heights. */
const RASTERS = { utm33: [32633, 3855, 9001], utm32: [32632, 3855, 9001], colorado: [6430, 5703, 9003] } as const;
const CHOICE: ReferenceChoice = { surface: 'dtm', missing: null, read: 'whole' };
const idle = (): AbortSignal => new AbortController().signal;

beforeAll(installPage);
beforeEach(() => { dialogs.length = 0; });

const scan = (crs: CrsInfo | undefined): MixedScene => {
  const s = openMixedScene();
  s.open(gridTile('a.las', [500_000, 4_500_000, 100], crs));
  return s;
};

/** Run the terrain, then compare it with a raster of one height that lies on its cells: what blocks it, or its figures. */
async function compared(s: MixedScene, raster: keyof typeof RASTERS) {
  const { result, frame, said } = await s.analyse();
  if (!result) return { blocked: [`No run: ${said}`] };
  const { dtm } = result, panel = s.heldPanel(frame), at = panel.flowPulseInput(), [horizontal, vertical, verticalUnit] = RASTERS[raster];
  await openReferenceTerrain({ panel: async () => panel as unknown as Awaited<ReturnType<ReferenceTerrainHost['panel']>>, crs: s.crs, toast: (m) => { throw new Error(m); } });
  const rows = Array.from({ length: dtm.rows }, () => Array.from({ length: dtm.cols }, () => at.worldOriginZ + 1));
  const file = fileOf('flat.tif', elevationTiff({ rows, place: [at.worldOriginX + dtm.originH1, at.worldOriginY + dtm.originH2, dtm.cellSizeM], horizontal, vertical, verticalUnit, noData: '-9999' }));
  const preview = await (dialogs.at(-1) as ReferenceTerrainDialogDeps).preview([file], idle());
  if ('refusal' in preview) throw new Error(preview.refusal);
  const blocked = preview.issues(CHOICE).map((i) => i.detail);
  if (blocked.length > 0) return { blocked };
  const made = await preview.run(CHOICE, idle(), () => {});
  if (made.state !== 'ready') throw new Error(made.message);
  return { blocked, compared: made.value.compared, mean: made.value.all.mean };
}

describe('a reference terrain and a run on a loaded scan beside a stream', { timeout: 60_000 }, () => {
  it.each(STREAMS)('are compared in the system of the scan: the stream declares %s', async (_, crs) => {
    const s = scan(UTM33);
    s.stream(crs);
    const seen = await compared(s, 'utm33');
    expect(seen).toEqual(await compared(scan(UTM33), 'utm33'));
    expect(seen.blocked).toEqual([]);
    expect(seen.compared).toBeGreaterThan(0);
  });

  it('are not compared when the raster is in the system of the stream', async () => {
    const s = scan(UTM33);
    s.stream(COLORADO_FEET);
    const seen = await compared(s, 'colorado');
    expect(seen).toEqual(await compared(scan(UTM33), 'colorado'));
    expect(seen.blocked[0]).toBe('The terrain is in WGS 84 / UTM zone 33N and the reference file in EPSG:6430. No conversion is made here.');
  });

  it('are compared in a system set on the scan by hand', async () => {
    const s = scan(UTM33);
    s.setCrs(32632);
    s.stream(COLORADO_FEET);
    const alone = scan(UTM33);
    alone.setCrs(32632);
    for (const raster of ['utm32', 'utm33', 'colorado'] as const) expect(await compared(s, raster), raster).toEqual(await compared(alone, raster));
  });

  it('a scan with no system takes no raster in the system of the stream', async () => {
    const s = scan(undefined);
    s.stream(COLORADO_FEET);
    const seen = await compared(s, 'colorado');
    expect(seen).toEqual(await compared(scan(undefined), 'colorado'));
    expect(seen.blocked).not.toEqual([]);
  });
});

describe('a reference terrain with the loaded scan hidden beside a stream', { timeout: 60_000 }, () => {
  it('has no run to be compared with: the run is refused, and the stream is not read', async () => {
    const p: number[] = [];
    for (let i = 0; i <= 40; i++) for (let j = 0; j <= 40; j++) p.push(i / 2, j / 2, i / 8);
    const s = openMixedScene();
    const a = s.open(gridTile('a.las', [500_000, 4_500_000, 100], UTM33));
    s.stream(COLORADO_FEET, undefined, { node: Float32Array.from(p) });
    s.hide(a);
    for (const raster of ['colorado', 'utm33'] as const) expect(await compared(s, raster)).toEqual({ blocked: ['No run: The open scan is hidden. Show it in Data, then run terrain analysis.'] });
  });
});
