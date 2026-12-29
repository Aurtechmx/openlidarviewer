/**
 * The point files of a loaded scan while a large LAS is streamed from disk
 * beside it.
 *
 * A file holds the points of the active scan, so the coordinate system it
 * states and the one its points are reprojected from are that scan's own, a
 * system set by hand included. What the Export panel says of the scan before
 * the file is written is about the same system.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
vi.mock('../src/ui/ResultFocus', () => ({ openResultFocus: () => {} }));
import type { ConvertOptions } from '../src/convert/types';
import { buildExportHealth } from '../src/intelligence/scanStory';
import type { CrsInfo } from '../src/io/crs';
import { COLORADO_FEET, gridTile, installPage, openMixedScene, UTM31, UTM33, type MixedScene } from './support/mixedScene';

const STREAMS: readonly (readonly [string, CrsInfo | undefined])[] = [
  ['US survey feet', COLORADO_FEET],
  ['another UTM zone', UTM31],
  ['WGS 84 degrees', { source: 'wkt', epsg: 4326, name: 'WGS 84', linearUnit: 'unknown', linearUnitToMetres: 1, isGeographic: true }],
  ['no coordinate system', undefined],
];
const CONVERSIONS: readonly ConvertOptions[] = [
  { format: 'xyz' }, { format: 'las' }, { format: 'las14' }, { format: 'xyz', crsMode: 'reproject', targetEpsg: 4326 }, { format: 'las', crsMode: 'reproject', targetEpsg: 32632 },
];

beforeAll(installPage);

/** a.las, with what is done to it before the stream opens. */
const scan = (crs: CrsInfo | undefined, before: (s: MixedScene) => void = () => {}): MixedScene => {
  const s = openMixedScene();
  s.open(gridTile('a.las', [500_000, 4_500_000, 100], crs));
  before(s);
  return s;
};

/** Every point file of the active scan, with what the panel says of it. The time of the export is left out. */
async function written(s: MixedScene): Promise<{ files: string[]; converted: unknown[]; story: unknown; health: unknown }> {
  const files: string[] = [];
  for (const format of ['csv', 'xyz', 'ply', 'obj'] as const) for (const f of await s.pointFile(format)) files.push(`${f.name}\n${f.text}`.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'now'));
  const converted = CONVERSIONS.map((o) => {
    const { file, report } = s.converted(o);
    return { ...o, ok: report.ok, crsNote: report.crsNote, log: report.log.map((l) => l.message), prj: file?.prj ?? null, bytes: file ? new TextDecoder('latin1').decode(file.bytes) : null };
  });
  const { pointCount, areaM2, crsKnown, datumKnown, localFrameName } = s.story();
  return { files, converted, story: { pointCount, areaM2, crsKnown, datumKnown, localFrameName }, health: buildExportHealth(s.story()).rows.filter((r) => /Coordinate|datum/.test(r.label)) };
}

describe('a point file of a loaded scan beside a stream', () => {
  it.each(STREAMS)('is the file written with the scan alone: the stream declares %s', async (_, crs) => {
    const alone = await written(scan(UTM33));
    const s = scan(UTM33);
    s.stream(crs);
    expect(await written(s)).toEqual(alone);
    expect(alone.files.find((f) => f.startsWith('a.provenance.txt'))).toContain('crs: EPSG:32633');
    expect((s.converted(CONVERSIONS[3]!).file?.bytes ?? new Uint8Array()).length).toBeGreaterThan(0);
    expect(new TextDecoder().decode(s.converted(CONVERSIONS[3]!).file!.bytes)).toMatch(/\n15\.0000030 40\.6508588 /);
  });

  it.each(STREAMS)('states no system for a scan that has none: the stream declares %s', async (_, crs) => {
    const alone = await written(scan(undefined));
    const s = scan(undefined);
    s.stream(crs);
    expect(await written(s)).toEqual(alone);
    expect(alone.story).toMatchObject({ crsKnown: false });
  });

  it('states a system set on the scan by hand', async () => {
    const byHand = (s: MixedScene): void => s.setCrs(32632);
    const s = scan(undefined, byHand);
    s.stream(COLORADO_FEET);
    const seen = await written(s);
    expect(seen).toEqual(await written(scan(undefined, byHand)));
    expect(seen.files.find((f) => f.startsWith('a.provenance.txt'))).toContain('EPSG:32632');
  });

  it('follows the scan that is made active', async () => {
    const two = (stream: boolean): MixedScene => {
      const s = openMixedScene();
      const a = s.open(gridTile('a.las', [500_000, 4_500_000, 100], UTM33));
      s.open(gridTile('b.las', [500_000, 4_500_000, 100], UTM31));
      if (stream) s.stream(COLORADO_FEET);
      s.activate(a);
      return s;
    };
    expect(await written(two(true))).toEqual(await written(two(false)));
  });
});
