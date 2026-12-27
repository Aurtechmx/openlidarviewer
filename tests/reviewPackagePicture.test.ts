/**
 * reviewPackagePicture.test.ts: making a review package of two scans in the
 * app. Each finding keeps its scan, and a ticked picture that cannot be made is
 * reported to the author while the package is still made.
 *
 * The dialog and the review panel are replaced with recorders; the session, the
 * package and its reopening are the real code.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as io from '../src/io/session';
import { createReviewPackage, type ReviewShell } from '../src/app/reviewPackageWiring';
import { projectFrameInputFrom } from '../src/app/projectFrame';
import { serializePackagedSession, type SessionSnapshotDeps } from '../src/app/sessionSnapshot';
import { marksHeldBack, ownSceneMarks } from '../src/app/packagePictureHold';
import type { ReviewPanelOptions } from '../src/ui/reviewPanel';
import type { ReviewPackageDialogInput } from '../src/ui/reviewPackageDialog';

const seen = vi.hoisted(() => ({ wantPicture: false, previews: [] as unknown[], thumbnail: null as Blob | null }));
vi.mock('../src/ui/reviewPackageDialog', () => ({
  openReviewPackageDialog: (d: ReviewPackageDialogInput) => ({
    title: d.title, project: {}, findings: d.findings.map((f) => ({ id: f.id, choice: { kind: 'snapshot' } })),
    includeScans: false, includeOverview: seen.wantPicture, includeReport: false,
  }),
}));
vi.mock('../src/app/sidePanelRoom', () => ({ showSidePanel: () => {} }));
vi.mock('../src/ui/reviewPanel', () => ({
  createReviewPanel: (o: unknown) => {
    seen.previews.push(o);
    return { element: {}, dispose: () => {}, setRestore: () => {}, setSource: () => {} };
  },
}));
vi.mock('../src/model/annotationAttachments', async (importActual) => ({
  ...(await importActual<typeof import('../src/model/annotationAttachments')>()),
  imageThumbnail: async () => seen.thumbnail,
}));

const PICTURE_NOTE = 'The picture of the current view is left out: it could not be made.';
const PICTURE_TOAST = 'The picture of the current view could not be made. The package has no picture.';
const JPEG = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' });

async function make(wantPicture: boolean, snapshot: () => Promise<Blob | null> = async () => null) {
  seen.wantPicture = wantPicture;
  const origins: Record<string, [number, number, number]> = { a: [500000, 4600000, 50], b: [500100, 4600000, 50] };
  const ids = ['a', 'b'];
  const layers = ids.map((id) => ({ viewerId: id, stableId: `layer_${id}`, name: `${id}.laz` }));
  const annotations = layers.map(({ stableId, name, viewerId }, i) => ({
    id: `note${viewerId}`, title: `Spot ${viewerId}`, type: 'issue', createdAt: 1, updatedAt: 1,
    localPosition: { x: 100 * i, y: 1, z: 0 }, cameraState: { position: [100 * i, 0, 10], target: [100 * i, 0, 0] },
    layerId: name, owner: { layerId: stableId, frame: 'project' },
  }));
  const getCloud = (id: string) => ({
    sourceFormat: 'las' as const, name: `${id}.laz`, pointCount: 10, sourceOrigin: origins[id]!,
    bounds: () => ({ min: [0, 0, 0], max: [1, 1, 1] }),
  });
  const viewer = {
    snapshot, streamingCloud: null, clouds: () => ids, getCloud,
    measure: { unitSystem: 'metric', getMeasurements: () => [] },
    annotate: { getAnnotations: () => annotations, attachments: { get: () => undefined } },
  } as unknown as ReviewShell['viewer'];
  const deps: SessionSnapshotDeps = {
    getViewer: () => viewer, activeCloud: () => getCloud('b') as never, analysedResult: () => null,
    verticalUnitToMetres: () => null, captureViewState: () => ({}) as never, savedViews: () => [], origin: () => origins.b!, crs: () => null,
    layerGroups: () => [], appVersion: 'test', ownershipView: () => ({ layers, activeViewerId: 'b' }),
    projectFrame: () => projectFrameInputFrom({
      frame: { projectOrigin: origins.a! }, layerIds: ids, cloud: getCloud,
      record: (id) => ({ layerId: `layer_${id}`, displayName: `${id}.laz`, fingerprint: `fingerprint ${id}` }), placement: () => ({ vertical: true }),
    }),
  };
  const toasts: string[] = [];
  const shell = {
    viewer, stableIdFor: (id: string) => `layer_${id}`,
    sessionJson: async (leftOut: (s: string) => void) => serializePackagedSession(io, deps, leftOut),
    heldComparison: () => null, toast: (s: string) => toasts.push(s), setBusy: () => {},
  } as unknown as ReviewShell;
  await createReviewPackage(shell);
  const preview = seen.previews.at(-1) as ReviewPanelOptions | undefined;
  return { preview, toasts };
}

beforeEach(() => {
  seen.previews.length = 0;
  seen.thumbnail = null;
});

describe('a review package of two scans made in the app', () => {
  it('names the scan of each finding by the owner of its annotation', async () => {
    const { preview, toasts } = await make(false);
    expect(toasts).toEqual([]);
    expect(preview!.manifest.sources.map((s) => s.id)).toEqual(['layer_a', 'layer_b']);
    expect(preview!.manifest.findings.map((f) => f.sourceId)).toEqual(['layer_a', 'layer_b']);
    expect(preview!.manifest.views.map((v) => v.sourceIds)).toEqual([['layer_a'], ['layer_b']]);
    expect(preview!.notes).toEqual([]);
  });
});

describe('the picture of the current view, ticked in the package dialog', () => {
  it('is in the package, with no note, when it is made', async () => {
    seen.thumbnail = JPEG;
    const { preview, toasts } = await make(true, async () => new Blob(['png']));
    expect(preview!.manifest.views[0]).toMatchObject({ id: 'overview', thumbnail: 'views/overview.jpg' });
    expect(preview!.notes).toEqual([]);
    expect(toasts).toEqual([]);
  });

  const failures: ReadonlyArray<readonly [string, () => Promise<Blob | null>]> = [
    ['the snapshot is refused', async () => { throw new Error('capture unavailable'); }],
    ['the snapshot gives no image', async () => null],
    ['the snapshot cannot be made into a JPEG', async () => new Blob(['png'])],
  ];
  it.each(failures)('is reported as left out, and the package is made, when %s', async (_why, snapshot) => {
    const { preview, toasts } = await make(true, snapshot);
    expect(toasts).toEqual([PICTURE_TOAST]);
    expect(preview!.notes).toEqual([PICTURE_NOTE]);
    expect(preview!.manifest.views.some((v) => v.id === 'overview')).toBe(false);
    expect(preview!.manifest.findings).toHaveLength(2);
  });

  it('is reported as left out, with the marks drawn again, when hiding the marks fails', async () => {
    const off = ownSceneMarks({ note: 'Checkpoint markers', shown: () => true, redraw: () => { if (marksHeldBack()) throw new Error('redraw failed'); } });
    try {
      seen.thumbnail = JPEG;
      const { preview, toasts } = await make(true, async () => new Blob(['png']));
      expect(toasts).toEqual([PICTURE_TOAST]);
      expect(preview!.notes).toEqual([PICTURE_NOTE]);
      expect(marksHeldBack()).toBe(false);
    } finally {
      off();
    }
  });

  it('is not mentioned when it is not ticked', async () => {
    const { preview, toasts } = await make(false, async () => { throw new Error('capture unavailable'); });
    expect(toasts).toEqual([]);
    expect(preview!.notes).toEqual([]);
  });
});
