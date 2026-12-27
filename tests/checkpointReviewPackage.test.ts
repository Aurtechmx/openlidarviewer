/**
 * checkpointReviewPackage.test.ts: a review package made while checkpoints are
 * marked on the scan holds no surveyed position.
 *
 * The package, its session, the review and its markers are the production code.
 * The choices and the preview panel are recorders, and the picture is the list
 * of what the scene holds when it is taken.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeEl, installLiveFakeDom } from './helpers/liveFakeDom';
import type { ReviewPackageChoices } from '../src/ui/reviewPackageDialog';

const choice = vi.hoisted(() => ({ next: null as unknown }));
vi.mock('../src/ui/reviewPackageDialog', () => ({ openReviewPackageDialog: async () => choice.next }));
const panels = vi.hoisted(() => [] as Array<{ notes: readonly string[]; download?: () => void }>);
vi.mock('../src/ui/reviewPanel', () => ({
  createReviewPanel: (opts: { notes: readonly string[]; download?: () => void }) => {
    panels.push(opts);
    return { element: new FakeEl('aside'), setSource: () => {}, setRestore: () => {}, dispose: () => {} };
  },
}));
const saved = vi.hoisted(() => [] as Blob[]);
vi.mock('../src/io/download', () => ({ triggerDownload: (b: Blob) => { saved.push(b); } }));

import { createReviewPackage, type ReviewShell } from '../src/app/reviewPackageWiring';
import { endCheckpointReview, showCheckpointReview, type CheckpointReviewInput } from '../src/app/checkpointReview';
import { withoutSceneMarks } from '../src/app/packagePictureHold';
import { overlayRegistry } from '../src/app/overlayRegistry';
import { openReviewPackage } from '../src/review/openPackage';
import { parseSession, serializeSession, type InspectionSession } from '../src/io/session';
import { compareCheckpoints } from '../src/validation/checkpointTerrain';
import { fixtureGrid, fixtureRows, FIXTURE_ORIGIN } from './helpers/checkpointFixture';

const g = globalThis as unknown as Record<string, unknown>;
const before = { createImageBitmap: g.createImageBitmap, OffscreenCanvas: g.OffscreenCanvas };
beforeAll(() => {
  installLiveFakeDom();
  Object.assign(document, { body: new FakeEl('body'), activeElement: null, contains: () => false, querySelectorAll: () => [] });
});
beforeEach(() => {
  panels.length = 0;
  saved.length = 0;
  // The packaged JPEG holds the bytes of the picture it was made from.
  g.createImageBitmap = async (b: Blob) => ({ width: 10, height: 10, close: () => {}, bytes: await b.arrayBuffer() });
  g.OffscreenCanvas = class {
    private drawn: ArrayBuffer | null = null;
    getContext() { return { drawImage: (i: { bytes: ArrayBuffer }) => { this.drawn = i.bytes; } }; }
    async convertToBlob() { return new Blob([this.drawn!], { type: 'image/jpeg' }); }
  };
});
afterEach(() => {
  endCheckpointReview();
  Object.assign(g, before);
});

const ROWS = fixtureRows();

function reviewOn(scene: string[]): void {
  const input: CheckpointReviewInput = {
    comparison: compareCheckpoints(fixtureGrid(), FIXTURE_ORIGIN, ROWS, 0.15, 'unknown'),
    frame: { worldOrigin: FIXTURE_ORIGIN, originH1: fixtureGrid().originH1, originH2: fixtureGrid().originH2, cellSizeM: fixtureGrid().cellSizeM },
    unit: 'm', about: 'ridge.laz', unplaced: null, scan: null, isStale: () => false, toast: () => {}, reopen: () => {},
    host: { add: (o) => { scene.push(o.name); }, remove: (o) => { scene.splice(scene.indexOf(o.name), 1); }, requestFrame: () => {} },
  };
  showCheckpointReview(input);
}

async function packageOf(scene: string[], snapshot: () => Promise<Blob> = async () => new Blob([scene.join()]), expectedToasts: readonly string[] = []) {
  const json = serializeSession({
    upAxis: 'z', origin: [0, 0, 0], unitSystem: 'metric', views: [], measurements: [], annotations: [], overlayVisibility: overlayRegistry.snapshot(),
  } as unknown as Omit<InspectionSession, 'app' | 'kind' | 'version'>);
  choice.next = {
    title: 'Ridge', project: {}, findings: [], includeReport: false, includeOverview: true, includeScans: false, includeOtherViews: false,
    includeComparison: false, includeImageLayer: false, acquired: { before: null, after: null },
  } satisfies ReviewPackageChoices;
  const toasts: string[] = [];
  await createReviewPackage({
    viewer: { clouds: () => ['v1'], getCloud: () => ({ name: 'ridge.laz', metadata: {} }), snapshot, annotate: { attachments: { get: () => undefined } } },
    stableIdFor: () => 'L1', sessionJson: async () => json, heldComparison: () => null, setBusy: () => {}, toast: (m: string) => { toasts.push(m); },
  } as unknown as ReviewShell);
  expect(toasts).toEqual(expectedToasts);
  panels.at(-1)!.download!();
  const opened = await openReviewPackage(saved.at(-1)!, 'ridge.olvreview');
  const files = new Map<string, string>();
  for (const a of opened.manifest.artifacts) {
    const r = await opened.readArtifact(a.path);
    if (r.ok) files.set(a.path, new TextDecoder().decode(r.bytes));
  }
  return { files, notes: panels.at(-1)!.notes, manifest: JSON.stringify(opened.manifest) };
}

const NOTE = 'The checkpoint markers on the scan are left out of the picture.';

describe('a review package made while a checkpoint review is open', () => {
  it('has a picture without the markers, says so, and draws them again', async () => {
    const scene = ['contours'];
    reviewOn(scene);
    expect(scene).toEqual(['contours', 'olv-checkpoints']);
    const p = await packageOf(scene);
    expect(p.files.get('views/overview.jpg')).toBe('contours');
    expect(p.notes).toContain(NOTE);
    expect(scene).toEqual(['contours', 'olv-checkpoints']);
  });

  it('holds no checkpoint ID, coordinate or marker state', async () => {
    const scene: string[] = [];
    reviewOn(scene);
    expect(overlayRegistry.available().map((e) => e.id)).toContain('checkpoints');
    const p = await packageOf(scene);
    // The seconds of a time, such as 23.5, are not a coordinate.
    const all = [p.manifest, ...p.files.values()].join('\n').replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '');
    expect(parseSession(p.files.get('session/review.olvsession')!).overlayVisibility).toBeUndefined();
    expect(all).not.toMatch(/overlayVisibility|olv-checkpoints/);
    for (const r of ROWS) for (const v of [`"${r.id}"`, String(r.x), String(r.y)]) expect(all).not.toContain(v);
  });

  it('does not mention markers that are hidden, and leaves them hidden', async () => {
    const scene: string[] = [];
    reviewOn(scene);
    overlayRegistry.available().find((e) => e.id === 'checkpoints')!.set(false);
    const p = await packageOf(scene);
    expect(p.notes).not.toContain(NOTE);
    expect(scene).toEqual([]);
  });

  it('draws the markers again when the picture fails', async () => {
    const scene: string[] = [];
    reviewOn(scene);
    const p = await packageOf(scene, async () => { throw new Error('no picture'); }, ['The picture of the current view could not be made. The package has no picture.']);
    expect(scene).toEqual(['olv-checkpoints']);
    // With no picture, the note about the markers has nothing to describe.
    expect(p.notes).toEqual(['The picture of the current view is left out: it could not be made.']);
  });

  it('keeps the markers of a review opened, or shown, while the picture is taken out of it', async () => {
    const scene: string[] = [];
    await withoutSceneMarks(async () => {
      reviewOn(scene);
      overlayRegistry.available().find((e) => e.id === 'checkpoints')!.set(true);
      expect(scene).toEqual([]);
    });
    expect(scene).toEqual(['olv-checkpoints']);
  });
});
