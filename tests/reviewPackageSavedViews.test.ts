/**
 * reviewPackageSavedViews.test.ts: a review package's session keeps only the
 * saved views its ticked findings open, unless the author asks for all of
 * them. Every manifest reference into the packaged session's views resolves to
 * the view the finding was given, after the package is reopened, and the
 * preview names the saved views left out.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import type { ReviewPackageChoices } from '../src/ui/reviewPackageDialog';
import type { ReviewPanelOptions } from '../src/ui/reviewPanel';

const dialog = vi.hoisted(() => ({ next: null as unknown }));
vi.mock('../src/ui/reviewPackageDialog', () => ({ openReviewPackageDialog: vi.fn(async () => dialog.next) }));
const panels = vi.hoisted(() => [] as Array<{ opts: ReviewPanelOptions }>);
vi.mock('../src/ui/reviewPanel', () => ({
  createReviewPanel: (opts: ReviewPanelOptions) => {
    panels.push({ opts });
    return { element: {}, setSource: () => {}, setRestore: () => {}, dispose: () => {} };
  },
}));
const downloads = vi.hoisted(() => [] as Blob[]);
vi.mock('../src/io/download', () => ({ triggerDownload: (blob: Blob) => downloads.push(blob) }));

import { serializeSession, parseSession, type InspectionSession } from '../src/io/session';
import { assembleReviewPackage, PACKAGED_SESSION_PATH, type AssembleInput } from '../src/review/assemblePackage';
import { buildReviewPackage } from '../src/review/buildPackage';
import { openReviewPackage } from '../src/review/openPackage';
import { createReviewPackage, openReviewPackageFile, type ReviewShell } from '../src/app/reviewPackageWiring';
import type { ReviewManifest } from '../src/review/packageManifest';

beforeAll(() => {
  (globalThis as unknown as Record<string, unknown>).document = { body: { append: () => {} } };
});
beforeEach(() => {
  panels.length = 0;
  downloads.length = 0;
});

type Cam = { position: [number, number, number]; target: [number, number, number] };
const cam = (x: number): Cam => ({ position: [x, 0, 10], target: [x, 0, 0] });

function sessionJson(views: Array<{ name: string; camera: Cam }>, o: { liveCamera?: boolean } = {}): string {
  return serializeSession({
    upAxis: 'z',
    origin: [0, 0, 0],
    unitSystem: 'metric',
    views,
    measurements: [],
    annotations: [
      { id: 'a1', title: 'Crack', type: 'issue', createdAt: 1, updatedAt: 1, localPosition: { x: 1, y: 2, z: 3 }, cameraState: cam(7) },
      { id: 'a2', title: 'Spall', type: 'issue', createdAt: 2, updatedAt: 2, localPosition: { x: 4, y: 5, z: 6 }, cameraState: cam(8) },
      { id: 'a3', title: 'Drain', type: 'note', createdAt: 3, updatedAt: 3, localPosition: { x: 7, y: 8, z: 9 } },
    ],
    colorMode: 'intensity',
    ...(o.liveCamera ? { camera: cam(9) } : {}),
  } as unknown as Omit<InspectionSession, 'app' | 'kind' | 'version'>);
}

const THREE_VIEWS = [
  { name: 'North pier', camera: cam(1) },
  { name: 'Owner yard', camera: cam(2) },
  { name: 'South deck', camera: cam(3) },
];

function input(json: string, findings: AssembleInput['findings'], over: Partial<AssembleInput> = {}): AssembleInput {
  return {
    title: 'Deck review',
    project: {},
    createdAt: '2026-12-17T12:00:00.000Z',
    generator: { app: 'OpenLiDARViewer', version: '0.7.3', commit: 'abc1234' },
    sessionJson: json,
    findings,
    sources: [{ id: 'L1', name: 'deck.laz', sha256: null, sha256Note: 'not computed', file: null }],
    includeScans: false,
    report: null,
    overview: null,
    attachmentBlob: () => undefined,
    ...over,
  };
}

/** Build, reopen, and read back the packaged session as the reader sees it. */
async function reopen(a: AssembleInput) {
  const { input: pkgIn, notes } = await assembleReviewPackage(a);
  const { blob } = await buildReviewPackage(pkgIn);
  const pkg = await openReviewPackage(blob, 'deck.olvreview');
  const read = await pkg.readArtifact(PACKAGED_SESSION_PATH);
  if (!read.ok) throw new Error(read.message);
  const text = new TextDecoder().decode(read.bytes);
  return { manifest: pkg.manifest, session: parseSession(text), text, notes };
}

/** The packaged saved view a finding opens, through its manifest view's `sessionView`. */
function viewOf(m: ReviewManifest, s: InspectionSession, findingId: string) {
  const f = m.findings.find((x) => x.id === findingId)!;
  const v = m.views.find((x) => x.id === f.viewId)!;
  expect(v.sessionView).not.toBeNull();
  return s.views[v.sessionView!];
}

function expectReferencesResolve(m: ReviewManifest, s: InspectionSession): void {
  for (const v of m.views) {
    if (v.sessionView === null) continue;
    expect(v.sessionView).toBeGreaterThanOrEqual(0);
    expect(v.sessionView).toBeLessThan(s.views.length);
    expect(s.views[v.sessionView]!.name).toBe(v.title);
  }
  for (const f of m.findings) if (f.viewId) expect(m.views.some((v) => v.id === f.viewId)).toBe(true);
}

describe('saved views in a review package', () => {
  it('keeps only the ticked finding’s saved view, and the reopened package opens it', async () => {
    const json = sessionJson(THREE_VIEWS);
    const r = await reopen(input(json, [{ id: 'a2', choice: { kind: 'existing', viewName: 'South deck' } }]));
    expect(r.session.views.map((v) => v.name)).toEqual(['South deck']);
    expect(r.text).not.toContain('Owner yard');
    expect(r.text).not.toContain('North pier');
    expectReferencesResolve(r.manifest, r.session);
    expect(viewOf(r.manifest, r.session, 'a2')).toMatchObject({ name: 'South deck', camera: cam(3) });
    expect(r.notes).toEqual(['2 saved views are left out: no ticked finding opens them (“North pier”, “Owner yard”).']);
  });

  it('keeps two ticked findings’ views in saved order and leaves the unrelated one out', async () => {
    const json = sessionJson(THREE_VIEWS);
    const r = await reopen(input(json, [
      { id: 'a2', choice: { kind: 'existing', viewName: 'South deck' } },
      { id: 'a1', choice: { kind: 'existing', viewName: 'North pier' } },
    ]));
    expect(r.session.views.map((v) => v.name)).toEqual(['North pier', 'South deck']);
    expectReferencesResolve(r.manifest, r.session);
    expect(viewOf(r.manifest, r.session, 'a1')!.camera).toEqual(cam(1));
    expect(viewOf(r.manifest, r.session, 'a2')!.camera).toEqual(cam(3));
    expect(r.notes).toEqual(['The saved view “Owner yard” is left out: no ticked finding opens it.']);
  });

  it('places a new view after the kept saved views and points its finding at it', async () => {
    const json = sessionJson(THREE_VIEWS);
    const r = await reopen(input(json, [
      { id: 'a1', choice: { kind: 'snapshot' } },
      { id: 'a2', choice: { kind: 'existing', viewName: 'South deck' } },
    ]));
    expect(r.session.views.map((v) => v.name)).toEqual(['South deck', 'Finding: Crack']);
    expectReferencesResolve(r.manifest, r.session);
    expect(viewOf(r.manifest, r.session, 'a1')).toMatchObject({ camera: cam(7), colorMode: 'intensity' });
    expect(viewOf(r.manifest, r.session, 'a2')!.camera).toEqual(cam(3));
  });

  it('keeps every saved view when the author asks, with every reference correct', async () => {
    const json = sessionJson(THREE_VIEWS);
    const r = await reopen(input(json, [
      { id: 'a1', choice: { kind: 'snapshot' } },
      { id: 'a2', choice: { kind: 'existing', viewName: 'South deck' } },
    ], { includeOtherViews: true }));
    expect(r.session.views.map((v) => v.name)).toEqual(['North pier', 'Owner yard', 'South deck', 'Finding: Crack']);
    expectReferencesResolve(r.manifest, r.session);
    expect(viewOf(r.manifest, r.session, 'a1')!.camera).toEqual(cam(7));
    expect(viewOf(r.manifest, r.session, 'a2')!.camera).toEqual(cam(3));
    expect(r.notes).toEqual([]);
  });

  it('packages a finding with no view and no saved views it does not need', async () => {
    const json = sessionJson(THREE_VIEWS);
    const r = await reopen(input(json, [{ id: 'a3', choice: { kind: 'snapshot' } }]));
    expect(r.session.views).toEqual([]);
    expect(r.manifest.findings[0]!.viewId).toBeUndefined();
    expect(r.manifest.views).toEqual([]);
    expect(r.notes).toEqual([
      '3 saved views are left out: no ticked finding opens them (“North pier”, “Owner yard”, “South deck”).',
      '“Drain” has no saved view: The finding has no recorded camera and the session has none.',
    ]);
  });

  it('keeps the one view a repeated name opens, and the right one of two when all are kept', async () => {
    const json = sessionJson([
      { name: 'Detail', camera: cam(4) },
      { name: 'Detail', camera: cam(5) },
      { name: 'Wide', camera: cam(6) },
    ]);
    const chosen: AssembleInput['findings'] = [{ id: 'a1', choice: { kind: 'existing', viewName: 'Detail' } }];
    const only = await reopen(input(json, chosen));
    expect(only.session.views).toHaveLength(1);
    expect(viewOf(only.manifest, only.session, 'a1')).toMatchObject({ name: 'Detail', camera: cam(5) });
    expect(only.notes).toEqual(['2 saved views are left out: no ticked finding opens them (“Detail”, “Wide”).']);

    const all = await reopen(input(json, chosen, { includeOtherViews: true }));
    expect(all.session.views.map((v) => v.camera)).toEqual([cam(4), cam(5), cam(6)]);
    expect(viewOf(all.manifest, all.session, 'a1')!.camera).toEqual(cam(5));
  });

  it('names a new view without regard to a saved view that is left out', async () => {
    const json = sessionJson([{ name: 'Finding: Spall', camera: cam(1) }]);
    const r = await reopen(input(json, [{ id: 'a2', choice: { kind: 'snapshot' } }]));
    expect(r.session.views.map((v) => v.name)).toEqual(['Finding: Spall']);
    expect(viewOf(r.manifest, r.session, 'a2')!.camera).toEqual(cam(8));
  });

  it('counts the left-out views past ten', async () => {
    const views = Array.from({ length: 13 }, (_, i) => ({ name: `V${i + 1}`, camera: cam(i) }));
    const r = await reopen(input(sessionJson(views), [{ id: 'a1', choice: { kind: 'existing', viewName: 'V1' } }]));
    expect(r.notes).toEqual(['12 saved views are left out: no ticked finding opens them (“V2”, “V3”, “V4”, “V5”, “V6”, “V7”, “V8”, “V9”, “V10”, “V11” and 2 more).']);
  });
});

describe('saved views from the dialog to a reopened package', () => {
  function shell(json: string, rec: { views: number[]; imported: File[] }): ReviewShell {
    return {
      viewer: {
        clouds: () => [],
        getCloud: () => undefined,
        streamingCloud: null,
        annotate: { attachments: { put: () => {}, get: () => undefined }, select: () => {} },
      } as unknown as ReviewShell['viewer'],
      stableIdFor: () => null,
      sessionJson: async () => json,
      report: async () => [],
      measurementFigure: async () => [],
      heldComparison: () => null,
      handleFile: async () => {},
      importSession: async (f: File) => { rec.imported.push(f); return true; },
      applyView: (i: number) => rec.views.push(i),
      savedViewFrom: (_file: File, i: number) => i,
      toast: () => {},
      setBusy: () => {},
    };
  }

  const choices = (includeOtherViews: boolean): ReviewPackageChoices => ({
    title: 'Deck review',
    project: {},
    findings: [{ id: 'a2', choice: { kind: 'existing', viewName: 'South deck' } }],
    includeReport: false,
    includeOverview: false,
    includeScans: false,
    includeOtherViews,
    includeComparison: false,
    includeImageLayer: false,
    acquired: { before: null, after: null },
  } as ReviewPackageChoices);

  async function makeAndReopen(includeOtherViews: boolean) {
    const rec = { views: [] as number[], imported: [] as File[] };
    const s = shell(sessionJson(THREE_VIEWS), rec);
    dialog.next = choices(includeOtherViews);
    await createReviewPackage(s);
    const preview = panels.at(-1)!.opts;
    preview.download!();
    await openReviewPackageFile(new File([downloads.at(-1)!], 'deck.olvreview'), s);
    const review = panels.at(-1)!.opts;
    review.restoreFindings();
    for (let i = 0; i < 20 && rec.imported.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
    const restored = parseSession(await rec.imported[0]!.text());
    const f = review.manifest.findings.find((x) => x.id === 'a2')!;
    review.openSavedView(f.viewId!, 'a2');
    return { preview, restored, opened: restored.views[rec.views[0]!] };
  }

  it('leaves the other saved views out by default, says so in the preview, and opens the finding’s view', async () => {
    const r = await makeAndReopen(false);
    expect(r.preview.notes).toContain('2 saved views are left out: no ticked finding opens them (“North pier”, “Owner yard”).');
    expect(r.restored.views.map((v) => v.name)).toEqual(['South deck']);
    expect(r.opened).toMatchObject({ name: 'South deck', camera: cam(3) });
  });

  it('keeps every saved view when the box is ticked, and opens the same view', async () => {
    const r = await makeAndReopen(true);
    expect(r.preview.notes ?? []).toEqual([]);
    expect(r.restored.views.map((v) => v.name)).toEqual(['North pier', 'Owner yard', 'South deck']);
    expect(r.opened).toMatchObject({ name: 'South deck', camera: cam(3) });
  });
});
