/**
 * The Coordinate system card with a large file streamed beside loaded scans.
 *
 * The card describes the active loaded scan. One line above it names that scan
 * and says which system the streamed scan is in and where it is drawn. The
 * line follows a press on another row, a system set by hand and the streamed
 * scan's own system, and is gone when either kind of scan is open alone.
 *
 * The subscriber is run from the text of main.ts, over the real panel, the
 * real coordinator and the real CRS service.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
vi.mock('../src/ui/ResultFocus', () => ({ openResultFocus: () => {} }));
import { byClass, type FakeEl } from './support/measurePanelDom';
import { fakeCallbacks, installInspectorFakeDom } from './helpers/inspectorLazyHarness';
import { COLORADO_FEET, gridTile, installPage, openMixedScene, UTM31, UTM33 } from './support/mixedScene';
import * as streamBesideText from '../src/app/streamBesideText';
import type { CrsInfo } from '../src/io/crs';
import { markSourceDigestSettled } from '../src/io/sourceFiles';
import type { PointCloud } from '../src/model/PointCloud';
import { Inspector } from '../src/ui/Inspector';

beforeAll(() => {
  installPage();
  installInspectorFakeDom();
});
let bytes = 0;
beforeEach(() => { bytes++; });

const main = readFileSync(join(process.cwd(), 'src/main.ts'), 'utf8');
const HEAD = 'crsService.subscribe((resolved) => {\n';
const subscriber = main.slice(main.indexOf(HEAD) + HEAD.length, main.indexOf('\n});', main.indexOf(HEAD)));
const tile = (name: string, crs: CrsInfo | undefined, x = 500_000): PointCloud => gridTile(name, [x, 4_500_000, 100], crs, { n: 3 });

/** A scene whose Coordinate system card is kept by what main.ts subscribes. */
function card() {
  const s = openMixedScene(), inspector = new Inspector(fakeCallbacks());
  const env = { ...streamBesideText, inspector, crsService: s.crs, viewer: s.viewer, scans: s.scans, streamCrs: s.streamCrs };
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const run = new Function(...Object.keys(env), 'resolved', subscriber) as (...a: unknown[]) => void;
  s.crs.subscribe((resolved) => { run(...Object.values(env), resolved); });
  const root = (inspector as unknown as { element: FakeEl }).element;
  return {
    s,
    /** The line, or null while it is hidden. */
    line: (): string | null => {
      const box = byClass(root, 'olv-crs-beside');
      return !box || box.classList.contains('olv-hidden') ? null : box.textContent;
    },
    /** The code of the system the card itself shows. */
    code: async (): Promise<string | undefined> => {
      await vi.waitFor(() => { expect(root.textContent).not.toContain('Loading coordinate system'); });
      return byClass(root, 'olv-crs-epsg')?.textContent;
    },
  };
}
const OPEN_ALONE = 'To set its system, open it alone.';

describe('the line of the Coordinate system card beside a streamed scan', () => {
  it.each<[string, CrsInfo | undefined, CrsInfo | undefined, string, string | undefined]>([
    ['two UTM zones', UTM33, UTM31, 'is streamed in WGS 84 / UTM zone 31N (EPSG:32631) and', 'EPSG:32633'],
    ['metres beside US survey feet', UTM33, COLORADO_FEET, 'is streamed in NAD83(2011) / Colorado North (ftUS) (EPSG:6430) and', 'EPSG:32633'],
    ['a streamed scan without a system', UTM33, undefined, 'states no coordinate system and is', 'EPSG:32633'],
    ['a loaded scan without a system', undefined, UTM31, 'is streamed in WGS 84 / UTM zone 31N (EPSG:32631) and', undefined],
  ])('names the loaded scan and gives the system and the place of the streamed one: %s', async (_what, loaded, streamed, system, code) => {
    const c = card();
    c.s.open(tile('a.las', loaded));
    expect(c.line()).toBeNull();
    c.s.stream(streamed);
    expect(c.line()).toBe(`Coordinate system of a.las. stream.las ${system} drawn from its own origin, not placed against a.las. ${OPEN_ALONE}`);
    expect(await c.code()).toBe(code);
  });

  it('follows a press on another row, and speaks of the loaded scans when there are several', async () => {
    const c = card();
    const a = c.s.open(tile('a.las', UTM33)), b = c.s.open(tile('b.las', COLORADO_FEET, 3_000_000));
    c.s.stream(UTM31);
    const rest = `stream.las is streamed in WGS 84 / UTM zone 31N (EPSG:32631) and drawn from its own origin, not placed against the loaded scans. ${OPEN_ALONE}`;
    expect(c.line()).toBe(`Coordinate system of b.las. ${rest}`);
    c.s.activate(a);
    expect(c.line()).toBe(`Coordinate system of a.las. ${rest}`);
    expect(await c.code()).toBe('EPSG:32633');
    // The other loaded scan leaves, and one is left.
    c.s.remove(b);
    expect(c.line()).toBe(`Coordinate system of a.las. ${rest.replace('the loaded scans', 'a.las')}`);
  });

  it('names the scan of the pressed row when the loaded scans share one system, which is no change of it', () => {
    const c = card();
    const a = c.s.open(tile('a.las', UTM33)), b = c.s.open(tile('b.las', UTM33, 500_010));
    c.s.stream(UTM31);
    const revision = c.s.crs.crsRevision();
    c.s.activate(a);
    expect(c.line()).toMatch(/^Coordinate system of a\.las\. /);
    c.s.activate(b);
    expect(c.line()).toMatch(/^Coordinate system of b\.las\. /);
    expect(c.s.crs.crsRevision()).toBe(revision);
  });

  it('stays through a system set by hand for the loaded scan, which is not the streamed scan’s', async () => {
    const c = card();
    c.s.open(tile('a.las', UTM33));
    c.s.stream(UTM31);
    const line = c.line();
    expect(line).toContain('EPSG:32631');
    c.s.setCrs(32632);
    expect([c.line(), await c.code()]).toEqual([line, 'EPSG:32632']);
    c.s.useDetected();
    expect([c.line(), await c.code()]).toEqual([line, 'EPSG:32633']);
  });

  it('takes up a system stored for the file of the streamed scan when its checksum is known', () => {
    const c = card(), sha = bytes.toString(16).padStart(64, '0');
    c.s.stored.set(`sha256:${sha}`, { epsg: 32635, kind: 'projected' });
    c.s.open(tile('a.las', UTM33));
    const file = new File([new Uint8Array([bytes])], 'stream.las');
    c.s.stream(UTM31, undefined, { file });
    expect(c.line()).toContain('EPSG:32631');
    markSourceDigestSettled(file, sha);
    expect(c.line()).toContain('stream.las is streamed in EPSG:32635 and drawn from its own origin');
  });

  it('says local coordinates for a streamed scan that is set to them', () => {
    const c = card(), sha = bytes.toString(16).padStart(64, '0');
    c.s.stored.set(`sha256:${sha}`, { epsg: null, kind: 'local' });
    c.s.open(tile('a.las', UTM33));
    const file = new File([new Uint8Array([bytes])], 'stream.las');
    c.s.stream(UTM31, undefined, { file });
    markSourceDigestSettled(file, sha);
    expect(c.line()).toContain('stream.las is streamed in local coordinates and drawn from its own origin');
  });

  it('follows another large file that takes the place of the first, and goes when it closes', () => {
    const c = card();
    c.s.open(tile('a.las', UTM33));
    c.s.stream(UTM31);
    c.s.stream(COLORADO_FEET, undefined, { name: 'second.las' });
    expect(c.line()).toContain('second.las is streamed in NAD83(2011) / Colorado North (ftUS) (EPSG:6430)');
    c.s.closeStream();
    expect(c.line()).toBeNull();
  });

  it('goes with the last loaded scan, and is not shown for a streamed scan open alone', async () => {
    const c = card();
    const a = c.s.open(tile('a.las', UTM33));
    c.s.stream(UTM31);
    expect(c.line()).not.toBeNull();
    c.s.remove(a);
    expect([c.line(), await c.code()]).toEqual([null, 'EPSG:32631']);
    const alone = card();
    alone.s.stream(UTM31);
    expect([alone.line(), await alone.code()]).toEqual([null, 'EPSG:32631']);
  });
});

describe('what the page says when a streamed scan opens', () => {
  it('names one loaded scan, and speaks of several together', () => {
    const { ownOriginNotice } = streamBesideText;
    const viewer = (...names: string[]) => ({ clouds: () => names, getCloud: (id: string) => ({ name: id }) }) as unknown as Parameters<typeof ownOriginNotice>[0];
    expect(ownOriginNotice(viewer(), 'large.las')).toBeNull();
    expect(ownOriginNotice(viewer('first.las'), 'large.las')).toBe('large.las is drawn from its own origin, not placed against first.las.');
    expect(ownOriginNotice(viewer('first.las', 'second.las'), 'large.las')).toBe('large.las is drawn from its own origin, not placed against the loaded scans.');
  });
});
