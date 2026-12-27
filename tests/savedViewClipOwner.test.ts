/**
 * savedViewClipOwner.test.ts: two saved views with one camera, name and clip
 * box are one view only when the box is on the same scan. A box with no scan
 * of its own is on the scan of the camera.
 */
import { describe, expect, it } from 'vitest';
import type { SavedView } from '../src/io/session';
import { listedView, withSavedViews, type HeldSessionWork, type SessionLayerRecord } from '../src/io/sessionFrame';
import { createAppContext } from '../src/app/appContext';
import { createViewBookmarks } from '../src/app/viewBookmarks';
import { coversHeldView, sameHeldView } from '../src/app/pendingSessionRestore';
import { restoreHeldViews, type OpenScan, type SessionIoDeps } from '../src/app/sessionIo';

const camera: SavedView['camera'] = { position: [0, 0, 10], target: [0, 0, 0], mode: 'orbit' };
const clip: NonNullable<SavedView['clip']> = { box: { min: [0, 0, 0], max: [5, 5, 5] }, mode: 'keep-inside', enabled: true };
const record = (id: string): SessionLayerRecord => ({ layerId: id, sourceName: `${id}.las`, sourceFingerprint: `fp-${id}`, sourceOrigin: [500000, 3000000, 0], sourceToProject: [0, 0, 0], upAxis: 'z' });
const [a, b] = [record('a'), record('b')];
const cut = { camera, name: 'Cut', clip, scan: a };
const boxOn = (v: { scan?: SessionLayerRecord | null; clipScans?: readonly SessionLayerRecord[] }): string | undefined => (v.clipScans ?? (v.scan ? [v.scan] : []))[0]?.layerId;

describe('saved views with one camera and clip box on different scans', () => {
  it('a merge keeps both', () => {
    const out = withSavedViews([listedView({ ...cut, clipScans: [a] })], [{ ...cut, clipScans: [b] }]);
    expect(out.map((v) => [v.name, boxOn(v)])).toEqual([['Cut', 'a'], ['Cut (2)', 'b']]);
  });

  it('a merge keeps both in either order', () => {
    const out = withSavedViews([listedView({ ...cut, clipScans: [b] })], [{ ...cut, clipScans: [a] }]);
    expect(out.map((v) => boxOn(v))).toEqual(['b', 'a']);
  });

  it('a box with no scan of its own is on the scan of the camera', () => {
    expect(withSavedViews([listedView(cut)], [{ ...cut, clipScans: [a] }])).toHaveLength(1);
    expect(withSavedViews([listedView({ ...cut, clipScans: [a] })], [cut])).toHaveLength(1);
    expect(withSavedViews([listedView(cut)], [{ ...cut, clipScans: [b] }]).map((v) => boxOn(v))).toEqual(['a', 'b']);
  });

  it('a box on no scan is not the box on the scan of the camera', () => {
    expect(withSavedViews([listedView(cut)], [{ ...cut, clipScans: [] }])).toHaveLength(2);
    // A session keeps the first scan of a box on two scans, so that one decides.
    expect(withSavedViews([listedView({ ...cut, clipScans: [a, b] })], [cut])).toHaveLength(1);
    expect(withSavedViews([listedView({ ...cut, clipScans: [b, a] })], [{ ...cut, clipScans: [b] }])).toHaveLength(1);
  });

  it('a view without a box gains the box and its scan from its copy', () => {
    const { clip: _clip, ...bare } = cut;
    const [one, ...more] = withSavedViews([listedView(bare)], [{ ...cut, clipScans: [b] }]);
    expect(more).toHaveLength(0);
    expect(one!.state?.clip).toEqual(clip);
    expect(boxOn(one!)).toBe('b');
  });

  it('adding the same two views again adds nothing', () => {
    const both = [{ ...cut, clipScans: [a] }, { ...cut, clipScans: [b] }];
    const once = withSavedViews([], both);
    const twice = withSavedViews(once, both);
    expect(twice.map((v) => [v.name, boxOn(v)])).toEqual([['Cut', 'a'], ['Cut (2)', 'b']]);
  });
});

describe('held views with one camera and clip box on different scans', () => {
  const held = (clipLayerId?: string, layerId = 'a') => ({ layerId, view: { camera, name: 'Cut', clip, ...(clipLayerId ? { clipLayerId } : {}) } });

  it('are different views', () => {
    expect(sameHeldView(held('b'), held('c'))).toBe(false);
    expect(sameHeldView(held(), held('b'))).toBe(false);
    expect(coversHeldView(held('b'), held('c'))).toBe(false);
  });

  it('are one view when the box is on one scan, named or not', () => {
    expect(sameHeldView(held('b'), held('b'))).toBe(true);
    expect(sameHeldView(held(), held('a'))).toBe(true);
    expect(sameHeldView(held(), held())).toBe(true);
  });

  it('a view without a box is alike to its copy with one', () => {
    const { clip: _clip, ...bare } = held('b').view;
    expect(sameHeldView({ layerId: 'a', view: { camera: bare.camera, name: bare.name } }, held('b'))).toBe(true);
  });
});

describe('putting back a held view whose clip box is on a second scan', () => {
  const work = (): HeldSessionWork => ({
    upAxis: 'z', projectOrigin: a.sourceOrigin, layers: [a, b], measurements: [], annotations: [],
    views: [{ layerId: 'a', view: { camera, name: 'Cut', clip, clipLayerId: 'b' } }],
  });
  const scene = () => {
    const ctx = createAppContext();
    const bookmarks = createViewBookmarks(ctx);
    bookmarks.restore([listedView({ ...cut, clipScans: [a] })]);
    const deps = { bookmarks, currentViews: () => ctx.viewBookmarks.savedViews, setInspectorViews: () => {} } as unknown as SessionIoDeps;
    return { deps, boxes: () => ctx.viewBookmarks.savedViews.map(boxOn) };
  };
  const open = (...ids: string[]) => (id: string): OpenScan | null => (ids.includes(id) ? { origin: a.sourceOrigin, scan: id === 'a' ? a : b } : null);

  it('saves it beside the view whose box is on the first scan, and counts it', () => {
    const { deps, boxes } = scene();
    const result = restoreHeldViews(deps, work(), [b], open('a', 'b'));
    expect({ count: result.count, waiting: result.rest.length, boxes: boxes() }).toEqual({ count: 1, waiting: 0, boxes: ['a', 'b'] });
  });

  it('keeps it waiting while the second scan is not open', () => {
    const { deps, boxes } = scene();
    const held = work();
    const result = restoreHeldViews(deps, held, [a], open('a'));
    expect({ count: result.count, waiting: result.rest, boxes: boxes() }).toEqual({ count: 0, waiting: held.views, boxes: ['a'] });
  });

  it('a second restore of the same view adds no copy and counts none', () => {
    const { deps, boxes } = scene();
    restoreHeldViews(deps, work(), [b], open('a', 'b'));
    const again = restoreHeldViews(deps, work(), [b], open('a', 'b'));
    expect({ count: again.count, waiting: again.rest.length, boxes: boxes() }).toEqual({ count: 0, waiting: 0, boxes: ['a', 'b'] });
  });
});

describe('view names in a merge', () => {
  const slope = { camera, name: 'Slope', clip, scan: a };

  it('words in parentheses make another name', () => {
    expect(withSavedViews([listedView({ ...slope, name: 'Slope (north)' })], [slope]).map((v) => v.name)).toEqual(['Slope (north)', 'Slope']);
    expect(withSavedViews([listedView({ ...slope, name: 'Slope (2 north)' })], [slope])).toHaveLength(2);
    expect(withSavedViews([listedView({ ...slope, name: 'Slope (2) east' })], [slope])).toHaveLength(2);
  });

  it('a numbered copy with the same camera, scan and style is still one view', () => {
    expect(withSavedViews([listedView({ ...slope, name: 'Slope (2)' })], [slope])).toHaveLength(1);
    expect(withSavedViews([listedView({ ...slope, name: 'Slope (12)' })], [slope])).toHaveLength(1);
  });
});
