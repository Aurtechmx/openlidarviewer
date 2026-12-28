/**
 * kmlSavedViewScan.test.ts: the site KML holds the saved views made on the scan
 * it is placed by. A view made on another scan is left out, and the file and a
 * message give the number and the reason, as they do for notes.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { PointCloud } from '../src/model/PointCloud';
import type { Vec3 } from '../src/render/navMath';
import { installFakeDom } from './support/measurePanelDom';
import { gridScan, scanScene, UTM31, UTM33, type ScanScene } from './support/scanScene';
import { siteKml } from './support/siteKml';

beforeAll(() => {
  installFakeDom({ ns: true });
  (globalThis as { window?: unknown }).window = {
    addEventListener: () => {}, removeEventListener: () => {}, setTimeout: () => 0, clearTimeout: () => {}, innerWidth: 1000, innerHeight: 1000,
  };
});

const first = (): PointCloud => gridScan('first.las', [500_000, 4_500_000, 100], UTM33);
const tile = (): PointCloud => gridScan('tile.las', [501_000, 4_500_500, 100], UTM33);
const zone31 = (): PointCloud => gridScan('zone31.las', [400_000, 4_600_000, 80], UTM31);
/** The tile with the content fingerprint its file gives it, by which it is known again in another visit. */
const readTile = (): PointCloud => Object.assign(tile(), { sourceDigest: 'fp-tile' });
const EYE: Vec3 = [10, 10, 60];
const TARGET: Vec3 = [10, 10, 2];
/** 500010 east, 4500010 north in EPSG:32633. */
const PLACE = '15.00011828, 40.6509466';
/** 501010 east, 4500510 north in EPSG:32633. */
const TILE_PLACE = '15.0119473, 40.65545038';
const LEFT_OUT = '1 saved view left out of the KML: made on another scan; open that scan alone to export it.';
const TWO_LEFT_OUT = '2 saved views left out of the KML: made on another scan; open that scan alone to export them.';

describe('a saved view in the site KML', () => {
  it('is at its place while its scan is the open one', async () => {
    const s = scanScene();
    s.open(first());
    s.saveView(EYE, TARGET);
    const kml = await siteKml(s);
    expect(kml).toMatchObject({ file: 'first.kml', names: ['View 1', 'Scan bounding rectangle'], views: { 'View 1': PLACE }, refused: [], said: [] });
    expect(kml.about).not.toContain('left out');
  });

  it.each([['in another zone', zone31], ['in the same system', tile]])('is left out once its scan is removed and one %s stays open', async (_, other) => {
    const s = scanScene();
    const a = s.open(first());
    s.saveView(EYE, TARGET);
    s.open(other());
    expect((await siteKml(s)).status).toEqual({ ready: false, reason: 'Site KML needs one open scan.' });
    s.remove(a);
    const kml = await siteKml(s);
    expect(kml.names).toEqual(['Scan bounding rectangle']);
    expect(kml.about).toContain(LEFT_OUT);
    expect(kml.said).toEqual([LEFT_OUT]);
    expect(kml.refused).toEqual([]);
  });

  it('is counted with the others left out, and those of the open scan stay', async () => {
    const s = scanScene();
    const a = s.open(first());
    s.saveView(EYE, TARGET);
    s.saveView([5, 5, 40], [5, 5, 1]);
    s.open(zone31());
    s.saveView(EYE, TARGET);
    s.remove(a);
    const alone = scanScene();
    alone.open(zone31());
    alone.saveView(EYE, TARGET);
    const { 'View 1': place } = (await siteKml(alone)).views;
    expect(place).toMatch(/^1\.8\d+, 41\.5\d+$/);
    const kml = await siteKml(s);
    expect(kml.views).toEqual({ 'View 3': place });
    expect(kml.about).toContain(TWO_LEFT_OUT);
    expect(kml.said).toEqual([TWO_LEFT_OUT]);
  });

  it('is written again when its scan is the open one again', async () => {
    const s = scanScene();
    const a = s.open(first());
    s.saveView(EYE, TARGET);
    const b = s.open(zone31());
    s.remove(a);
    s.open(first());
    s.remove(b);
    expect(await siteKml(s)).toMatchObject({ views: { 'View 1': PLACE }, said: [] });
  });

  it('made on a scan placed beside another keeps its place when that scan is alone, also after it was opened again', async () => {
    const s = scanScene();
    const a = s.open(first());
    const b = s.open(tile());
    expect(s.viewer.layerProjectOffset(b)).toEqual([1000, 500, 0]);
    s.saveView([1010, 510, 60], [1010, 510, 2]);
    s.remove(a);
    expect(await siteKml(s)).toMatchObject({ file: 'tile.kml', views: { 'View 1': TILE_PLACE }, said: [] });
    const c = s.open(zone31());
    s.remove(b);
    const again = s.open(tile());
    expect(s.viewer.layerProjectOffset(again) ?? [0, 0, 0]).toEqual([0, 0, 0]);
    s.remove(c);
    expect(await siteKml(s)).toMatchObject({ file: 'tile.kml', views: { 'View 1': TILE_PLACE }, said: [] });
  });

  it.each([
    ['a layer placed beside another', (s: ScanScene) => { s.open(first()); s.open(readTile()); }, [1010, 510], (s: ScanScene) => { s.open(readTile()); }, 'tile.kml'],
    ['a scan streamed from another place', (s: ScanScene) => { s.stream([501_000, 4_500_500, 100], UTM33); }, [10, 10], (s: ScanScene) => { s.stream([501_010, 4_500_510, 0], UTM33); }, 'stream.kml'],
  ] as const)('saved in another visit on %s is at its place with that scan alone', async (_, visit, [x, y], open, file) => {
    const before = scanScene();
    visit(before);
    before.saveView([x, y, 60], [x, y, 2]);
    const s = scanScene();
    open(s);
    s.savedViews.push(...before.savedViews);
    expect(await siteKml(s)).toMatchObject({ file, views: { 'View 1': TILE_PLACE }, said: [] });
  });

  it.each([['names no scan', undefined], ['is of a layer with no proven identity', null]])('that %s is placed by the open scan', async (_, scan) => {
    const s = scanScene();
    s.open(first());
    s.savedViews.push({ name: 'View 1', pose: { position: [...EYE], target: [...TARGET] }, ...(scan === undefined ? {} : { scan }) });
    expect(await siteKml(s)).toMatchObject({ views: { 'View 1': PLACE }, said: [] });
  });

  it('made on a scan streamed beside the open one is left out, and is placed once the stream is alone', async () => {
    const s = scanScene();
    const a = s.open(first());
    s.saveView(EYE, TARGET);
    s.stream([501_000, 4_500_500, 100], UTM33);
    s.saveView(EYE, TARGET);
    const beside = await siteKml(s);
    expect(beside.file).toBe('first.kml');
    expect(beside.views).toEqual({ 'View 1': PLACE });
    expect(beside.about).toContain(LEFT_OUT);
    expect(beside.said).toEqual([LEFT_OUT]);
    s.remove(a);
    const alone = await siteKml(s);
    expect(alone.file).toBe('stream.kml');
    expect(alone.views).toEqual({ 'View 2': TILE_PLACE });
    expect(alone.said).toEqual([LEFT_OUT]);
  });

  it('that is left out is no content of its own', async () => {
    const s = scanScene();
    const a = s.open(first());
    s.saveView(EYE, TARGET);
    s.open(zone31());
    s.remove(a);
    const bare = await siteKml(s, { scanExtent: () => null });
    expect(bare.status).toEqual({ ready: false, reason: 'The scan has no measured extent to place yet.' });
  });
});

describe('saved views of several scans in the site KML', () => {
  it('are left out while none of them is open, and each scan opened alone has its views', async () => {
    const s = scanScene();
    const a = s.open(first());
    s.saveView(EYE, TARGET);
    const b = s.open(tile());
    s.saveView([1010, 510, 60], [1010, 510, 2]);
    s.saveView([1000, 500, 60], [1000, 500, 2]);
    const c = s.open(zone31());
    s.remove(a);
    s.remove(b);
    const none = await siteKml(s);
    const left = '3 saved views left out of the KML: made on scans that are not open; open each one alone to export its views.';
    expect(none.names).toEqual(['Scan bounding rectangle']);
    expect(none.about).toContain(left);
    expect(none.said).toEqual([left]);
    const again = s.open(first());
    s.remove(c);
    expect(await siteKml(s)).toMatchObject({ views: { 'View 1': PLACE }, said: [TWO_LEFT_OUT] });
    s.open(tile());
    s.remove(again);
    const last = await siteKml(s);
    expect([Object.keys(last.views), last.views['View 2'], last.said]).toEqual([['View 2', 'View 3'], TILE_PLACE, [LEFT_OUT]]);
  });

  it('are not said to be on scans that are not open when one of those is streamed beside the layer', async () => {
    const s = scanScene();
    const a = s.open(zone31());
    s.saveView(EYE, TARGET);
    s.open(first());
    s.remove(a);
    s.stream([501_000, 4_500_500, 100], UTM33);
    s.saveView(EYE, TARGET);
    expect((await siteKml(s)).said).toEqual(['2 saved views left out of the KML: made on other scans; open each one alone to export its views.']);
  });

  it('are on one scan when its file was open under two records', async () => {
    const visit = (): ScanScene => { const v = scanScene(); v.open(readTile()); v.saveView(EYE, TARGET); return v; };
    const s = visit();
    s.savedViews.push(...visit().savedViews);
    expect(new Set(s.savedViews.map((v) => v.scan!.layerId)).size).toBe(2);
    const [a] = s.viewer.clouds();
    s.open(zone31());
    s.remove(a!);
    expect((await siteKml(s)).said).toEqual([TWO_LEFT_OUT]);
  });
});

describe('a note in the site KML', () => {
  it('on a scan that was removed is left out as a view is, and the file and the message say so', async () => {
    const s = scanScene();
    const a = s.open(first());
    s.annotate.add({ title: 'Crack', type: 'issue', localPosition: { x: 10, y: 10, z: 2 } });
    s.saveView(EYE, TARGET);
    expect((await siteKml(s)).names).toEqual(['Crack', 'View 1', 'Scan bounding rectangle']);
    s.open(zone31());
    s.annotate.add({ title: 'Joint', type: 'issue', localPosition: { x: 5, y: 5, z: 1 } });
    s.remove(a);
    const kml = await siteKml(s);
    expect(kml.names).toEqual(['Joint', 'Scan bounding rectangle']);
    const withheld = '1 annotation withheld: placed on a scan that is no longer open, so the units and frame cannot be resolved.';
    expect(kml.about).toContain(withheld);
    expect(kml.about).toContain(LEFT_OUT);
    expect(kml.said).toEqual([`${withheld} ${LEFT_OUT}`]);
  });

  it('on a scan placed beside another keeps its place when that scan is alone, also after it was opened again', async () => {
    const s = scanScene();
    const a = s.open(first());
    const b = s.open(tile());
    s.annotate.add({ title: 'Crack', type: 'issue', localPosition: { x: 1010, y: 510, z: 2 } });
    s.remove(a);
    expect(await siteKml(s)).toMatchObject({ file: 'tile.kml', points: { Crack: TILE_PLACE }, said: [] });
    const c = s.open(zone31());
    s.remove(b);
    expect((await siteKml(s)).points).toEqual({});
    s.open(tile());
    s.remove(c);
    expect(await siteKml(s)).toMatchObject({ file: 'tile.kml', points: { Crack: TILE_PLACE }, said: [] });
  });
});
