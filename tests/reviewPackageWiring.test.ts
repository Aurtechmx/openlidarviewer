/**
 * reviewPackageWiring.test.ts: making and opening review packages in the app.
 *
 * The dialog, the review panel, the attachment viewer and the download are
 * replaced with recorders; packages are built and read by the real code. The
 * tests check what the author and the recipient see: the dialog's offer, the
 * preview and its download, refusals, scan checks and the findings restore.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import type { ReviewPackageChoices, ReviewPackageDialogInput } from '../src/ui/reviewPackageDialog';
import type { ReviewPanelOptions, SourceStatus } from '../src/ui/reviewPanel';
import type { OpenedReviewPackage } from '../src/review/openPackage';

const dialog = vi.hoisted(() => ({ next: null as unknown, inputs: [] as unknown[], during: null as null | (() => void) }));
vi.mock('../src/ui/reviewPackageDialog', () => ({
  openReviewPackageDialog: vi.fn(async (input: unknown) => { dialog.inputs.push(input); dialog.during?.(); return dialog.next; }),
}));

interface PanelRecord {
  opts: ReviewPanelOptions;
  sources: Array<[string, SourceStatus]>;
  restores: Array<[string, string | undefined]>;
  disposed: boolean;
}
const panels = vi.hoisted(() => [] as unknown[]);
vi.mock('../src/ui/reviewPanel', () => ({
  createReviewPanel: (opts: unknown) => {
    const rec = { opts, sources: [] as unknown[], restores: [] as unknown[], disposed: false };
    panels.push(rec);
    return {
      element: { panel: panels.length },
      setSource: (id: string, st: unknown) => rec.sources.push([id, st]),
      setRestore: (state: string, note?: string) => rec.restores.push([state, note]),
      dispose: () => { rec.disposed = true; },
    };
  },
}));

const viewerOpens = vi.hoisted(() => [] as Array<{ name: string; mediaType: string; blob: Blob }>);
vi.mock('../src/ui/attachmentViewer', () => ({
  openAttachmentBlob: (name: string, mediaType: string, blob: Blob) => viewerOpens.push({ name, mediaType, blob }),
}));

const downloads = vi.hoisted(() => [] as Array<{ blob: Blob; name: string }>);
vi.mock('../src/io/download', () => ({
  triggerDownload: (blob: Blob, name: string) => downloads.push({ blob, name }),
}));

const openOverride = vi.hoisted(() => ({ wrap: null as null | ((p: unknown) => unknown) }));
vi.mock('../src/review/openPackage', async (importActual) => {
  const real = await importActual<typeof import('../src/review/openPackage')>();
  return {
    ...real,
    openReviewPackage: async (file: Blob, name?: string) => {
      const p = await real.openReviewPackage(file, name);
      return openOverride.wrap ? openOverride.wrap(p) : p;
    },
  };
});

import { createReviewPackage, openReviewPackageFile, REVIEW_PANEL_CACHE, type ReviewShell } from '../src/app/reviewPackageWiring';
import { serializeSession, type InspectionSession } from '../src/io/session';
import type { ReportFinding } from '../src/render/measure/reportManifest';
import { assembleReviewPackage, IMAGE_LAYER_PACKAGE_MAX_BYTES } from '../src/review/assemblePackage';
import { buildReviewPackage } from '../src/review/buildPackage';
import { ReviewPackageError } from '../src/review/openPackage';
import { sha256OfBytes } from '../src/io/heavy/sha256OfBytes';
import { rememberCloudFile } from '../src/io/sourceFiles';
import { bindRemoteSource } from '../src/io/catalog/curatedLocations';
import { sessionImportOrigins } from '../src/app/projectFrame';
import { STREAMED_SOURCE_NOTE } from '../src/science/exportDigestRecord';
import { setStreamRecord } from '../src/io/previewRecord';
import { markMemoryCopySaved, packageCopyLine, rememberMemoryCopy } from '../src/app/memoryCopies';
import { compareDtms } from '../src/terrain/change/compareDtms';
import type { DtmGrid } from '../src/terrain/ground/cellConfidence';
import type { AttachmentRef } from '../src/model/annotationAttachments';
import type { HeldDifference } from '../src/app/comparePair';
import { holdCheckpointComparison, type HeldCheckpointComparison } from '../src/app/heldCheckpointComparison';
import { compareCheckpoints } from '../src/validation/checkpointTerrain';
import { fixtureGrid, fixtureRows, FIXTURE_ORIGIN } from './helpers/checkpointFixture';
import { checkpointRecord, terrainFindingRecord, zoneRecord } from './helpers/analysisRecords';
import { holdZoneSummary, type HeldZoneSummary } from '../src/app/heldZoneSummary';
import { flightPathChanged, flightPathHeldBack } from '../src/app/packagePictureHold';
import { sessionApplied } from '../src/app/sessionApplied';
import { packageContentLines } from '../src/review/packageContents';

const appended: unknown[] = [];
beforeAll(() => {
  (globalThis as unknown as Record<string, unknown>).document = { body: { append: (el: unknown) => appended.push(el) } };
});

beforeEach(() => {
  dialog.next = null;
  dialog.inputs.length = 0;
  dialog.during = null;
  downloads.length = 0;
  viewerOpens.length = 0;
  openOverride.wrap = null;
});

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5)); };
const lastPanel = () => panels.at(-1) as PanelRecord;
const photo = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 4, 5, 6, 7]);
const scanBytes = new Uint8Array(4096).map((_, i) => (i * 13) % 251);
const UNCHECKED: SourceStatus = { kind: 'unchecked', reason: 'the package records no whole-file SHA-256 for pier.laz.' };

async function photoRef(): Promise<AttachmentRef> {
  return { id: 'att-1', name: 'spall.png', mediaType: 'image/png', bytes: photo.length, sha256: await sha256OfBytes(photo) };
}

async function sessionJson(extra: Record<string, unknown> = {}): Promise<string> {
  return serializeSession({
    upAxis: 'z', origin: [0, 0, 0], unitSystem: 'metric', views: [], measurements: [],
    annotations: [
      { id: 'a1', title: 'Spall', type: 'issue', createdAt: 1, updatedAt: 1, localPosition: { x: 1, y: 2, z: 3 }, layerId: 'L1', cameraState: { position: [0, 0, 9], target: [0, 0, 0] }, attachments: [await photoRef()], ...extra },
      { id: 'a2', title: 'Drain', type: 'note', createdAt: 1, updatedAt: 1, localPosition: { x: 4, y: 5, z: 6 }, layerId: 'L1' },
    ],
  } as unknown as Omit<InspectionSession, 'app' | 'kind' | 'version'>);
}

/** A package with one scan; `withScan` places the scan bytes inside it. */
async function packageFile(o: { withScan?: boolean; sha?: boolean; image?: Uint8Array; images?: number } = {}): Promise<File> {
  const sha = o.sha === false ? null : await sha256OfBytes(scanBytes);
  const { input } = await assembleReviewPackage({
    title: 'East pier', project: {}, createdAt: '2026-12-14T12:00:00.000Z', generator: { app: 'OpenLiDARViewer', version: '0.7.3', commit: 'abc1234' },
    sessionJson: await sessionJson(), findings: [{ id: 'a1', choice: { kind: 'snapshot' } }],
    sources: [{ id: 'L1', name: 'pier.laz', sha256: sha, ...(sha ? {} : { sha256Note: 'not computed' }), file: new File([scanBytes], 'pier.laz') }],
    includeScans: o.withScan ?? false, report: null, overview: null, attachmentBlob: () => new Blob([photo]),
    ...(o.image ? { imageLayers: Array.from({ length: o.images ?? 1 }, (_, i) => ({ name: 'ortho.tif', bytes: o.image!, opacity: 0.6 - i / 10 })) } : {}),
  });
  const { blob } = await buildReviewPackage(input);
  return new File([blob], 'pier.olvreview');
}

interface Recorder {
  shell: ReviewShell;
  toasts: string[];
  busy: Array<string | null>;
  opened: File[];
  imported: File[];
  stored: string[];
  views: number[];
  selected: string[];
}

function recorder(over: Partial<ReviewShell> = {}, viewer: Record<string, unknown> = {}): Recorder {
  const r: Recorder = { shell: null as unknown as ReviewShell, toasts: [], busy: [], opened: [], imported: [], stored: [], views: [], selected: [] };
  const clouds = new Map<string, object>();
  r.shell = {
    viewer: {
      clouds: () => [...clouds.keys()],
      getCloud: (id: string) => clouds.get(id),
      annotate: { attachments: { put: (ref: AttachmentRef) => r.stored.push(ref.sha256), get: () => new Blob([photo]) }, select: (id: string) => r.selected.push(id) },
      ...viewer,
    } as unknown as ReviewShell['viewer'],
    stableIdFor: () => 'L1',
    sessionJson: async () => ({ refused: 'unused' }),
    report: async () => [],
    measurementFigure: async () => [],
    heldComparison: () => null,
    handleFile: async (f: File) => {
      r.opened.push(f);
      const cloud = { name: f.name };
      rememberCloudFile(cloud, f);
      clouds.set(`c${clouds.size}`, cloud);
    },
    importSession: async (f: File) => { r.imported.push(f); return true; },
    applyView: (i: number) => r.views.push(i),
    savedViewFrom: (_file: File, i: number) => i,
    toast: (m: string) => r.toasts.push(m),
    setBusy: (t: string | null) => r.busy.push(t),
    ...over,
  };
  return r;
}

describe('opening a review package', () => {
  it('refuses a file that is not a ZIP and shows no panel', async () => {
    const r = recorder();
    const before = panels.length;
    await openReviewPackageFile(new File([new Uint8Array([1, 2, 3, 4, 5, 6])], 'broken.olvreview'), r.shell);
    expect(r.toasts).toHaveLength(1);
    expect(r.toasts[0]).toMatch(/^This file cannot be opened as a review package/);
    expect(panels.length).toBe(before);
  });

  it('counts a scan that opens as a stream as opened, and restores the findings', async () => {
    const viewer: Record<string, unknown> = {};
    const r = recorder({
      handleFile: async (f: File) => {
        r.opened.push(f);
        const stream = { id: 's1', name: f.name };
        rememberCloudFile(stream, f);
        (r.shell.viewer as unknown as Record<string, unknown>).streamingCloud = stream;
      },
    }, viewer);
    await openReviewPackageFile(await packageFile(), r.shell);
    const p = lastPanel();
    p.opts.checkMyCopy('L1', new File([scanBytes], 'pier.copc.laz'));
    await vi.waitFor(() => expect(p.restores.at(-1)?.[0]).toBe('restored'));
    expect(p.sources.at(-1)).toEqual(['L1', { kind: 'same' }]);
    // The line says the scan is opening from the match until it is on screen.
    expect(p.sources.at(-2)).toEqual(['L1', { kind: 'opening' }]);
    expect(r.imported).toHaveLength(1);
  });

  it('shows the package in review mode with every listed file checked', async () => {
    const r = recorder();
    await openReviewPackageFile(await packageFile(), r.shell);
    const p = lastPanel();
    expect(p.opts.mode).toBe('review');
    expect(p.opts.fileName).toBe('pier.olvreview');
    expect(p.opts.failedFiles).toEqual([]);
    expect(p.opts.download).toBeUndefined();
    expect(appended.at(-1)).toEqual({ panel: panels.length });
    expect(p.restores).toEqual([]);
  });

  it('says a package without a session has no findings to restore', async () => {
    const { blob } = await buildReviewPackage({
      title: 'Empty', createdAt: '2026-12-14T12:00:00.000Z', generator: { app: 'OpenLiDARViewer', version: '0.7.3', commit: 'abc1234' },
      project: {}, files: [], scans: [], sources: [], views: [], findings: [],
    });
    const r = recorder();
    await openReviewPackageFile(new File([blob], 'empty.olvreview'), r.shell);
    expect(lastPanel().restores).toEqual([['failed', 'The package holds no session, so there are no findings to restore.']]);
    lastPanel().opts.restoreFindings();
    await settle();
    expect(r.imported).toHaveLength(0);
  });

  it('says a copy could not be read when no digest comes back, not that it differs', async () => {
    const r = recorder();
    await openReviewPackageFile(await packageFile(), r.shell);
    const p = lastPanel();
    const g = globalThis as { Worker?: unknown };
    const had = Object.hasOwn(g, 'Worker');
    const prev = g.Worker;
    g.Worker = class { constructor() { throw new Error('worker unavailable'); } };
    try {
      p.opts.checkMyCopy('L1', new File([scanBytes], 'pier.laz'));
      await settle();
    } finally {
      if (had) g.Worker = prev; else delete g.Worker;
    }
    expect(r.opened).toHaveLength(0);
    expect(p.sources.at(-1)).toEqual(['L1', { kind: 'failed', message: 'The file could not be read, so it was not checked against the package.' }]);
  });

  it('refuses a copy with different bytes and opens a matching copy, then restores the findings once', async () => {
    const r = recorder();
    await openReviewPackageFile(await packageFile(), r.shell);
    const p = lastPanel();
    const wrong = new Uint8Array(scanBytes);
    wrong[7] ^= 1;
    p.opts.checkMyCopy('L1', new File([wrong], 'pier.laz'));
    await settle();
    expect(r.opened).toHaveLength(0);
    expect(p.sources.at(-1)).toEqual(['L1', { kind: 'different' }]);
    expect(p.sources.some(([, s]) => s.kind === 'checking')).toBe(true);

    p.opts.checkMyCopy('L1', new File([scanBytes], 'pier.laz'));
    await settle();
    expect(r.opened.map((f) => f.name)).toEqual(['pier.laz']);
    expect(p.sources.at(-1)).toEqual(['L1', { kind: 'same' }]);
    expect(r.imported.map((f) => f.name)).toEqual(['East-pier.olvsession']);
    expect(r.stored).toEqual([await sha256OfBytes(photo)]);
    expect(p.restores.map(([s]) => s)).toEqual(['restoring', 'restored']);

    // A second matching scan does not restore the findings again on its own.
    p.opts.checkMyCopy('L1', new File([scanBytes], 'pier.laz'));
    await settle();
    expect(r.imported).toHaveLength(1);
  });

  it('draws the packaged image layer once a matching scan opens, at the author\'s opacity', async () => {
    const tif = new Uint8Array([0x49, 0x49, 42, 0, 8, 0, 0, 0, 1, 2, 3]);
    const shown: Array<{ name: string; size: number; opacity: number }> = [];
    const r = recorder({ imageLayer: { held: async () => [], open: async (f, o) => { shown.push({ name: f.name, size: f.size, opacity: o }); } } });
    await openReviewPackageFile(await packageFile({ image: tif }), r.shell);
    const p = lastPanel();
    expect(p.opts.manifest.imageLayers).toEqual([{ path: 'image/ortho.tif', name: 'ortho.tif', opacity: 0.6 }]);
    expect(shown).toEqual([]);
    p.opts.checkMyCopy('L1', new File([scanBytes], 'pier.laz'));
    await settle();
    expect(shown).toEqual([{ name: 'ortho.tif', size: tif.length, opacity: 0.6 }]);
    p.opts.checkMyCopy('L1', new File([scanBytes], 'pier.laz'));
    await settle();
    expect(shown).toHaveLength(1);
  });

  it('ignores a scan id the package does not list', async () => {
    const r = recorder();
    await openReviewPackageFile(await packageFile(), r.shell);
    lastPanel().opts.checkMyCopy('nope', new File([scanBytes], 'pier.laz'));
    await settle();
    expect(r.opened).toHaveLength(0);
    expect(lastPanel().sources).toEqual([]);
  });

  it('opens a scan unchecked when the package records no SHA-256 for it', async () => {
    const r = recorder();
    await openReviewPackageFile(await packageFile({ sha: false }), r.shell);
    lastPanel().opts.checkMyCopy('L1', new File([new Uint8Array([9, 9])], 'pier.laz'));
    await settle();
    expect(r.opened).toHaveLength(1);
    expect(lastPanel().sources).toEqual([['L1', { kind: 'opening' }], ['L1', UNCHECKED]]);
    expect(r.imported).toHaveLength(0);
  });

  describe('a copy whose load ends', () => {
    /** The last two statuses once `copy` went through `load`, with `other.laz` open before it. A package that records no SHA-256 takes any copy. */
    const after = async (sha: boolean, load: (clouds: Map<string, object>) => Promise<void>, copy = new File([scanBytes], 'pier.laz')): Promise<SourceStatus[]> => {
      const other = { name: 'other.laz' };
      rememberCloudFile(other, new File([scanBytes], 'other.laz'));
      const clouds = new Map<string, object>([['c0', other]]);
      const r = recorder({ handleFile: () => load(clouds) }, { clouds: () => [...clouds.keys()], getCloud: (id: string) => clouds.get(id) });
      await openReviewPackageFile(await packageFile({ sha }), r.shell);
      lastPanel().opts.checkMyCopy('L1', copy);
      await settle();
      return lastPanel().sources.slice(-2).map(([, s]) => s);
    };
    /** Puts a scan on screen that holds another file than the one chosen. */
    const opensAnother = async (clouds: Map<string, object>): Promise<void> => {
      const cloud = { name: 'pier.laz' };
      rememberCloudFile(cloud, new File([new Uint8Array([9])], 'pier.laz'));
      clouds.set('c1', cloud);
    };

    it('is not said to be open when it is not on screen, with or without a recorded SHA-256', async () => {
      // The app's loader shows its own errors and returns, for a refused file and for a cancelled load alike.
      const refused = async (): Promise<void> => undefined;
      const throws = async (): Promise<void> => { throw new Error('out of memory'); };
      const failed = (message: string): SourceStatus[] => [{ kind: 'opening' }, { kind: 'failed', message }];
      expect(await after(false, refused)).toEqual(failed('The file did not open. The message on screen says why, unless the load was cancelled.'));
      expect(await after(false, throws)).toEqual(failed('The file did not open: out of memory'));
      expect(await after(true, refused)).toEqual(failed('The file matches the package but did not open. The message on screen says why, unless the load was cancelled.'));
      expect(await after(true, throws)).toEqual(failed('The file matches the package but did not open: out of memory'));
    });

    it('counts the scan read out of an archive, which holds its own file, as opened when nothing was checked', async () => {
      expect(await after(false, opensAnother, new File([new Uint8Array([0x50, 0x4b, 3, 4])], 'pier.zip'))).toEqual([{ kind: 'opening' }, UNCHECKED]);
    });

    it('takes only a scan of the checked file for the one that matches the package', async () => {
      expect((await after(true, opensAnother)).map((s) => s.kind)).toEqual(['opening', 'failed']);
    });
  });

  it('reports a matching scan that the loader rejected, and keeps the findings unrestored', async () => {
    const r = recorder({ handleFile: async () => { throw new Error('out of memory'); } });
    await openReviewPackageFile(await packageFile(), r.shell);
    lastPanel().opts.checkMyCopy('L1', new File([scanBytes], 'pier.laz'));
    await settle();
    expect(lastPanel().sources.at(-1)).toEqual(['L1', { kind: 'failed', message: 'The file matches the package but did not open: out of memory' }]);
    expect(r.imported).toHaveLength(0);
  });

  it('reports a matching scan that never reached the scene', async () => {
    const r = recorder({ handleFile: async () => undefined });
    await openReviewPackageFile(await packageFile(), r.shell);
    lastPanel().opts.checkMyCopy('L1', new File([scanBytes], 'pier.laz'));
    await settle();
    expect(lastPanel().sources.at(-1)).toEqual(['L1', { kind: 'failed', message: 'The file matches the package but did not open. The message on screen says why, unless the load was cancelled.' }]);
  });

  it('opens the included scan, and says so when a package carries none', async () => {
    const r = recorder();
    await openReviewPackageFile(await packageFile({ withScan: true }), r.shell);
    lastPanel().opts.openIncludedScan('L1');
    await settle();
    expect(r.opened).toHaveLength(1);
    expect(new Uint8Array(await r.opened[0]!.arrayBuffer())).toEqual(scanBytes);
    expect(lastPanel().sources.at(-1)).toEqual(['L1', { kind: 'same' }]);

    const r2 = recorder();
    await openReviewPackageFile(await packageFile(), r2.shell);
    lastPanel().opts.openIncludedScan('L1');
    await settle();
    expect(lastPanel().sources).toEqual([['L1', { kind: 'failed', message: 'The scan is not in the package.' }]]);
    expect(r2.opened).toHaveLength(0);
  });

  it('reports an included scan that cannot be read from the package', async () => {
    openOverride.wrap = (p) => ({ ...(p as OpenedReviewPackage), sourceFile: () => Promise.reject(new Error('bad entry')) });
    const r = recorder();
    await openReviewPackageFile(await packageFile({ withScan: true }), r.shell);
    lastPanel().opts.openIncludedScan('L1');
    await settle();
    expect(lastPanel().sources).toEqual([['L1', { kind: 'failed', message: 'The scan in the package could not be read: bad entry' }]]);
  });

  it('reports a failed restore and tries again on request', async () => {
    let ok = false;
    const r = recorder({ importSession: async (f: File) => { r.imported.push(f); return ok; } });
    await openReviewPackageFile(await packageFile(), r.shell);
    const p = lastPanel();
    p.opts.restoreFindings();
    await settle();
    expect(p.restores.at(-1)).toEqual(['failed', 'The findings were not restored. The message on screen says why.']);
    expect(r.stored).toEqual([]);
    ok = true;
    p.opts.restoreFindings();
    await settle();
    expect(p.restores.at(-1)).toEqual(['restored', undefined]);
    expect(r.imported).toHaveLength(2);
  });

  it('restores the findings when their session is applied later: by Apply anyway, or when its scan opens', async () => {
    const r = recorder({ importSession: async (f: File) => { r.imported.push(f); return false; } }, { streamingCloud: {} });
    await openReviewPackageFile(await packageFile(), r.shell);
    const p = lastPanel();
    p.opts.restoreFindings();
    await settle();
    expect(p.restores.at(-1)?.[0]).toBe('failed');
    expect(r.stored).toEqual([]);

    sessionApplied(r.imported[0]!);
    await settle();
    expect(p.restores.at(-1)).toEqual(['restored', undefined]);
    expect(r.stored).toEqual([await sha256OfBytes(photo)]);
    // Applied once more, as after another scan is opened, it stores nothing twice.
    sessionApplied(r.imported[0]!);
    await settle();
    expect(r.stored).toHaveLength(1);
  });

  it('stores the attached files of findings that are applied after the panel closed', async () => {
    const r = recorder({ importSession: async (f: File) => { r.imported.push(f); return false; } });
    await openReviewPackageFile(await packageFile(), r.shell);
    const p = lastPanel();
    p.opts.restoreFindings();
    await settle();
    p.opts.onClose();
    sessionApplied(r.imported[0]!);
    await settle();
    expect(r.stored).toEqual([await sha256OfBytes(photo)]);
    expect(p.restores.map(([s]) => s)).not.toContain('restored');
  });

  it('runs one restore at a time when asked twice', async () => {
    const r = recorder();
    await openReviewPackageFile(await packageFile(), r.shell);
    lastPanel().opts.restoreFindings();
    lastPanel().opts.restoreFindings();
    await settle();
    expect(r.imported).toHaveLength(1);
  });

  it('lists a file whose bytes do not match and refuses to restore from a damaged session', async () => {
    openOverride.wrap = (p) => {
      const pkg = p as OpenedReviewPackage;
      return {
        ...pkg,
        readArtifact: async (path: string) => (path === pkg.manifest.session
          ? { ok: false, reason: 'digest', message: 'SHA-256 differs', path }
          : pkg.readArtifact(path)),
      };
    };
    const r = recorder();
    await openReviewPackageFile(await packageFile(), r.shell);
    const p = lastPanel();
    expect(p.opts.failedFiles).toEqual([{ path: 'session/review.olvsession', message: 'SHA-256 differs' }]);
    p.opts.restoreFindings();
    await settle();
    expect(p.restores.at(-1)).toEqual(['failed', 'The packaged session does not match its recorded SHA-256, so findings cannot be restored.']);
    expect(r.imported).toHaveLength(0);
  });

  it('opens an attachment in the viewer and refuses one that is not in the package', async () => {
    const r = recorder();
    await openReviewPackageFile(await packageFile(), r.shell);
    const p = lastPanel();
    const att = p.opts.manifest.artifacts.find((a) => a.type === 'attachment')!;
    p.opts.openArtifact(att.path);
    await settle();
    expect(viewerOpens).toHaveLength(1);
    expect(viewerOpens[0]!.name).toBe('spall.png');
    expect(viewerOpens[0]!.mediaType).toBe('image/png');
    expect(new Uint8Array(await viewerOpens[0]!.blob.arrayBuffer())).toEqual(photo);

    p.opts.openArtifact('attachments/missing.png');
    await settle();
    expect(r.toasts).toEqual(['"attachments/missing.png" could not be read and is not opened: "attachments/missing.png" is not in the package.']);
    expect(viewerOpens).toHaveLength(1);
  });

  it('gives an image URL for a listed image and none for an unlisted path', async () => {
    const r = recorder();
    await openReviewPackageFile(await packageFile(), r.shell);
    const p = lastPanel();
    const att = p.opts.manifest.artifacts.find((a) => a.type === 'attachment')!;
    const url = await p.opts.imageUrl(att.path);
    expect(url).toMatch(/^blob:/);
    expect(await p.opts.imageUrl('views/none.jpg')).toBeNull();
    void r;
  });

  it('applies a saved view and selects its finding; the view without a session view does nothing', async () => {
    const r = recorder();
    await openReviewPackageFile(await packageFile(), r.shell);
    const p = lastPanel();
    const v = p.opts.manifest.views.find((x) => x.sessionView !== null)!;
    p.opts.restoreFindings();
    await vi.waitFor(() => expect(p.restores.at(-1)?.[0]).toBe('restored'));
    p.opts.openSavedView(v.id, 'a1');
    expect(r.views).toEqual([v.sessionView]);
    expect(r.selected).toEqual(['a1']);
    p.opts.openSavedView(v.id, null);
    expect(r.selected).toEqual(['a1']);
    p.opts.openSavedView('no-such-view', 'a1');
    expect(r.views).toHaveLength(2);
  });

  it('closes the previous panel when another package opens, and on close', async () => {
    const r = recorder();
    await openReviewPackageFile(await packageFile(), r.shell);
    const first = lastPanel();
    await openReviewPackageFile(await packageFile(), r.shell);
    const second = lastPanel();
    expect(first.disposed).toBe(true);
    expect(second.disposed).toBe(false);
    second.opts.onClose();
    expect(second.disposed).toBe(true);
  });

  it('stops checking the files of a package superseded by another open', async () => {
    const reads: string[][] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => { release = r; });
    openOverride.wrap = (p) => {
      const pkg = p as OpenedReviewPackage;
      const mine: string[] = [];
      reads.push(mine);
      const first = reads.length === 1;
      return {
        ...pkg,
        readArtifact: async (path: string) => {
          mine.push(path);
          if (first && mine.length === 1) await gate;
          return pkg.readArtifact(path);
        },
      };
    };
    const r = recorder();
    const before = panels.length;
    const a = openReviewPackageFile(await packageFile({ image: new Uint8Array([1, 2, 3, 4]) }), r.shell);
    await settle();
    expect(reads[0]).toHaveLength(1);
    await openReviewPackageFile(await packageFile(), r.shell);
    release();
    await a;
    await settle();
    expect(reads[0]).toHaveLength(1);
    expect(panels).toHaveLength(before + 1);
  });

  it('keeps checked files in memory up to the cache budget and reads the rest again on request', async () => {
    const reads: string[] = [];
    openOverride.wrap = (p) => {
      const pkg = p as OpenedReviewPackage;
      return { ...pkg, readArtifact: async (path: string) => { reads.push(path); return pkg.readArtifact(path); } };
    };
    await withNoPanelCache(async () => {
      const r = recorder();
      await openReviewPackageFile(await packageFile(), r.shell);
      const session = 'session/review.olvsession';
      expect(reads.filter((x) => x === session)).toHaveLength(1);
      lastPanel().opts.restoreFindings();
      await settle();
      expect(r.imported).toHaveLength(1);
      expect(reads.filter((x) => x === session)).toHaveLength(2);
    });
  });

  it('stops a scan check whose panel was closed, without opening the scan', async () => {
    const r = recorder();
    await openReviewPackageFile(await packageFile(), r.shell);
    const p = lastPanel();
    p.opts.checkMyCopy('L1', new File([scanBytes], 'pier.laz'));
    p.opts.onClose();
    await settle();
    expect(r.opened).toHaveLength(0);
    expect(p.sources.some(([, s]) => s.kind === 'same' || s.kind === 'failed')).toBe(false);
  });

  it('opens no scan without a recorded SHA-256 once its panel is closed', async () => {
    const r = recorder();
    await openReviewPackageFile(await packageFile({ sha: false }), r.shell);
    const p = lastPanel();
    p.opts.onClose();
    p.opts.checkMyCopy('L1', new File([new Uint8Array([9, 9])], 'pier.laz'));
    await settle();
    expect(r.opened).toHaveLength(0);
    expect(p.sources).toEqual([]);
  });

  /** Holds the second read of `match` until the returned release is called. */
  const holdSecondRead = (match: (path: string) => boolean): (() => void) => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => { release = r; });
    let seen = 0;
    openOverride.wrap = (p) => {
      const pkg = p as OpenedReviewPackage;
      return {
        ...pkg,
        readArtifact: async (path: string) => {
          if (match(path) && ++seen === 2) await gate;
          return pkg.readArtifact(path);
        },
      };
    };
    return () => release();
  };

  /** Opens a package whose second attachment read waits for the returned release. */
  const openWithHeldAttachment = async () => {
    const release = holdSecondRead((path) => path.startsWith('attachments/'));
    const r = recorder();
    await openReviewPackageFile(await packageFile(), r.shell);
    return { release, r, p: lastPanel() };
  };

  /** Runs `fn` with no files kept in the panel's memory, so every use reads the package again. */
  const withNoPanelCache = async (fn: () => Promise<void>): Promise<void> => {
    const saved = { ...REVIEW_PANEL_CACHE };
    REVIEW_PANEL_CACHE.maxTotalBytes = 1;
    try {
      await fn();
    } finally {
      Object.assign(REVIEW_PANEL_CACHE, saved);
    }
  };

  it('stores the attachments of imported findings when the panel is replaced during the restore', async () => {
    await withNoPanelCache(async () => {
      const { release, r, p } = await openWithHeldAttachment();
      p.opts.restoreFindings();
      await settle();
      expect(r.imported).toHaveLength(1);
      openOverride.wrap = null;
      await openReviewPackageFile(await packageFile(), recorder().shell);
      release();
      await settle();
      expect(r.stored).toEqual([await sha256OfBytes(photo)]);
      expect(p.restores.map(([s]) => s)).not.toContain('restored');
    });
  });

  it('says a package file that cannot be read again was not read, not that it differs', async () => {
    let reads = 0;
    openOverride.wrap = (p) => {
      const pkg = p as OpenedReviewPackage;
      return {
        ...pkg,
        readArtifact: async (path: string) =>
          path === 'session/review.olvsession' && ++reads > 1
            ? { ok: false as const, reason: 'damaged' as const, message: 'The file changed on disk.', path }
            : pkg.readArtifact(path),
      };
    };
    await withNoPanelCache(async () => {
      const r = recorder();
      await openReviewPackageFile(await packageFile(), r.shell);
      const p = lastPanel();
      p.opts.restoreFindings();
      await settle();
      expect(p.restores.at(-1)).toEqual(['failed', 'The packaged session could not be read, so findings cannot be restored: The file changed on disk.']);
      expect(r.imported).toHaveLength(0);
    });
  });

  it('opens no attachment whose read ends after the panel closed', async () => {
    await withNoPanelCache(async () => {
      const { release, r, p } = await openWithHeldAttachment();
      const att = p.opts.manifest.artifacts.find((a) => a.type === 'attachment')!;
      const before = viewerOpens.length;
      p.opts.openArtifact(att.path);
      await settle();
      p.opts.onClose();
      release();
      await settle();
      expect(viewerOpens).toHaveLength(before);
      expect(r.toasts).toEqual([]);
    });
  });

  it('gives no image URL for a read that ends after the panel closed', async () => {
    await withNoPanelCache(async () => {
      const { release, r, p } = await openWithHeldAttachment();
      const att = p.opts.manifest.artifacts.find((a) => a.type === 'attachment')!;
      const url = p.opts.imageUrl(att.path);
      await settle();
      p.opts.onClose();
      release();
      expect(await url).toBeNull();
      void r;
    });
  });
});

// ── Making a package ─────────────────────────────────────────────────────────

function grid(f: (c: number, r: number) => number): DtmGrid {
  const n = 12;
  return {
    z: Float32Array.from({ length: n }, (_, i) => f(i % 4, Math.floor(i / 4))),
    confidence: new Float32Array(n).fill(100), coverage: new Uint8Array(n).fill(2), counts: new Uint32Array(n).fill(1),
    interpDistanceCells: new Float32Array(n), cols: 4, rows: 3, cellSizeM: 2, originH1: 500000, originH2: 4100000,
    crs: 'EPSG:32612', verticalDatum: 'EPSG:5703',
  } as unknown as DtmGrid;
}

function held(): HeldDifference {
  const cmp = compareDtms(grid(() => 100), grid((c) => 100 + (c === 3 ? 1 : 0)), { levelOfDetectionM: 0.1 });
  return {
    stem: 'pier-change', asc: () => 'ncols 1\n',
    before: { viewerId: 'v1', stableId: 'L1', layer: {} },
    after: { viewerId: 'v2', stableId: 'L2', layer: {} },
    comparison: { cmp, horizontalUnitToMetres: 1, resultLines: ['Gain 8 m³'] },
  };
}

function makerViewer(o: { snapshot?: () => Promise<Blob> } = {}) {
  const fileA = new File([scanBytes], 'pier.laz');
  const a = { name: 'pier.laz', declaredPointCount: 4096, metadata: { crs: { epsg: 32612 }, captureDate: '2026-03-01' } };
  rememberCloudFile(a, fileA);
  const b = { name: 'pier-june.laz', metadata: {} };
  const clouds = new Map<string, object>([['v1', a], ['v2', b]]);
  return {
    clouds: () => [...clouds.keys()],
    getCloud: (id: string) => clouds.get(id),
    streamingCloud: { id: 's9', name: 'pier.copc.laz', sourcePointCount: 900, crs: () => ({ epsg: 32612 }) },
    snapshot: o.snapshot ?? (async () => new Blob([photo], { type: 'image/png' })),
  };
}

const stableIds = (id: string): string | null => ({ v1: 'L1', v2: 'L2', s9: 'S9' } as Record<string, string>)[id] ?? null;

function choices(over: Partial<ReviewPackageChoices> = {}): ReviewPackageChoices {
  return {
    title: 'East pier / spring', project: { Site: 'Harbour' }, findings: [{ id: 'a1', choice: { kind: 'snapshot' } }],
    includeReport: false, includeOverview: false, includeScans: false, includeOtherViews: false, includeComparison: false, includeImageLayer: false,
    acquired: { before: '2026-03-01', after: null }, ...over,
  };
}

describe('making a review package', () => {
  it('explains a failed session snapshot once and allows a fresh attempt', async () => {
    const json = await sessionJson();
    const reason = 'This session could not be saved, because it would not open again.';
    let attempts = 0;
    const r = recorder({
      sessionJson: async () => {
        if (++attempts === 1) throw new Error(reason);
        return json;
      },
      stableIdFor: stableIds,
    }, makerViewer());
    const before = panels.length;
    await createReviewPackage(r.shell);
    expect(r.toasts).toEqual([`The review package could not be prepared. ${reason}`]);
    expect(dialog.inputs).toHaveLength(0);
    expect(panels.length).toBe(before);
    expect(downloads).toEqual([]);
    expect(r.busy).toEqual([]);
    await createReviewPackage(r.shell);
    expect(dialog.inputs).toHaveLength(1);
    expect(r.toasts).toHaveLength(1);
  });

  it('offers loading advice when a part of the session writer cannot load', async () => {
    const r = recorder({ sessionJson: async () => { throw new Error('Failed to fetch dynamically imported module: /assets/session.js'); } });
    await createReviewPackage(r.shell);
    expect(r.toasts).toHaveLength(1);
    expect(r.toasts[0]).toMatch(/^The review package tool could not load\. /);
    expect(dialog.inputs).toHaveLength(0);
  });

  it('shows why the session cannot be saved and opens no dialog', async () => {
    const r = recorder({ sessionJson: async () => ({ refused: 'A scan is still loading.' }) });
    await createReviewPackage(r.shell);
    expect(r.toasts).toEqual(['A scan is still loading.']);
    expect(dialog.inputs).toHaveLength(0);
    expect(r.busy).toEqual([]);
  });

  it('offers the findings, scans and held comparison, and does nothing when cancelled', async () => {
    const json = await sessionJson();
    const sha = await sha256OfBytes(scanBytes);
    const r = recorder({
      sessionJson: async () => json,
      stableIdFor: stableIds,
      sourceIdentity: { digest: async (id: string | null) => (id === 'L1' ? { sha256: sha } : id === 'L2' ? { sha256: null, note: 'too large to hash' } : { sha256: null, remote: { address: 'https://example.test/pier.copc.laz', headFingerprint: 'copc:v1:abc' } }) } as unknown as ReviewShell['sourceIdentity'],
      heldComparison: held,
    }, makerViewer());
    await createReviewPackage(r.shell);
    const input = dialog.inputs[0] as ReviewPackageDialogInput;
    expect(input.title).toBe('Review of pier.laz');
    expect(input.findings).toEqual([{ id: 'a1', title: 'Spall', hasCamera: true, attachments: { count: 1, bytes: photo.length } }, { id: 'a2', title: 'Drain', hasCamera: false }]);
    expect(input.scans).toEqual([
      { name: 'pier.laz', bytes: 4096, unavailable: null },
      { name: 'pier-june.laz', bytes: null, unavailable: 'Not opened from a local file.' },
      { name: 'pier.copc.laz', bytes: null, unavailable: 'Not opened from a local file.' },
    ]);
    expect(input.comparison).toEqual({ before: { name: 'pier.laz', fileCreated: '2026-03-01' }, after: { name: 'pier-june.laz' } });
    expect(r.busy).toEqual([]);
    expect(downloads).toEqual([]);
  });

  it('offers a streamed scan opened from a local file', async () => {
    const json = await sessionJson();
    const file = new File([scanBytes], 'pier.copc.laz');
    const stream = { id: 's9', name: 'pier.copc.laz', sourcePointCount: 900, crs: () => ({ epsg: 32612 }) };
    rememberCloudFile(stream, file);
    const r = recorder({
      sessionJson: async () => json, stableIdFor: stableIds,
      sourceIdentity: { digest: async () => ({ sha256: await sha256OfBytes(scanBytes) }) } as unknown as ReviewShell['sourceIdentity'],
    }, { streamingCloud: stream });
    await createReviewPackage(r.shell);
    expect((dialog.inputs[0] as ReviewPackageDialogInput).scans).toEqual([{ name: 'pier.copc.laz', bytes: 4096, unavailable: null }]);
  });

  describe('of a 3D Tiles tileset opened from a web address', () => {
    const ADDRESS = 'https://tiles.example.org/harbour/tileset.json';

    /** Makes a package with the tileset opened from `url`, identified as the app does it, and opens the file it downloads. */
    const makeAndOpen = async (url: string) => {
      const stream = { id: 's9', name: 'tileset.json', sourcePointCount: null, crs: () => ({ epsg: 32612 }) };
      bindRemoteSource(stream, url);
      const { sourceIdentity } = sessionImportOrigins({
        frame: () => null, activeId: () => null, viewerIds: () => [], stableIdFor: () => null, cloud: () => null, placement: () => null, fallback: () => [0, 0, 0],
        streaming: () => stream, progress: () => ({ operation: 0, setProgress: () => {}, setCancelHandler: () => {} }),
      });
      const json = await sessionJson();
      dialog.next = choices({ includeScans: true });
      const author = recorder({ sessionJson: async () => json, stableIdFor: stableIds, sourceIdentity }, { streamingCloud: stream });
      await createReviewPackage(author.shell);
      const preview = lastPanel().opts;
      preview.download!();
      const { blob } = downloads.at(-1)!;
      const reader = recorder();
      await openReviewPackageFile(new File([blob], 'harbour.olvreview'), reader.shell);
      expect([author.toasts, reader.toasts]).toEqual([[], []]);
      return { scan: (dialog.inputs.at(-1) as ReviewPackageDialogInput).scans[0]!, preview, received: lastPanel().opts, file: await blob.text() };
    };

    it('carries its address to the recipient, and says that nothing confirms its data', async () => {
      const { scan, preview, received } = await makeAndOpen(ADDRESS);
      expect([preview.mode, received.mode, received.failedFiles]).toEqual(['preview', 'review', []]);
      for (const { manifest } of [preview, received]) {
        expect(manifest.sources).toEqual([{ id: 'S9', name: 'tileset.json', sha256: null, sha256Note: STREAMED_SOURCE_NOTE, remote: { address: ADDRESS }, crs: 'EPSG:32612' }]);
      }
      expect(scan).toEqual({ name: 'tileset.json', bytes: null, unavailable: `Not opened from a local file. The recipient opens it from ${ADDRESS}. Nothing in the package can confirm that it is the same data.` });
      expect(preview.notes).toContain('tileset.json is not included: it was not opened from a local file, so the package refers to its address. Nothing in the package can confirm that a scan opened from that address is the same data.');
      expect(packageContentLines(preview.manifest)).toContain(`Web addresses of scans: ${ADDRESS}`);
    });

    it('leaves the key of the address out of the file, and says that the full URL is needed', async () => {
      const { scan, received, file } = await makeAndOpen(`${ADDRESS}?key=SECRET9`);
      expect(received.manifest.sources[0]!.remote).toEqual({ address: ADDRESS, addressPartial: true });
      expect(file).toContain(ADDRESS);
      expect(file).not.toContain('SECRET9');
      expect(scan.unavailable).toBe(`Not opened from a local file. The recipient opens it from ${ADDRESS}, and needs the full URL from you, because the package leaves out its query string or sign-in. Nothing in the package can confirm that it is the same data.`);
    });
  });

  describe('of a large LAS or LAZ streamed from disk', () => {
    const NAME = 'harbour-survey-2026-block-07-tile-0394-0399-classified.laz';
    const OPEN_ID = '123e4567-e89b-12d3-a456-426614174000';
    const RECORD_ID = `preview-${OPEN_ID}`;

    /** The stream of such a file: its viewer ID holds the file name, and its work names its layer record. */
    const largeStream = () => {
      const stream = { id: `ooc-ooc-${NAME}-2147483648-${OPEN_ID}`, name: NAME, sourcePointCount: 900, crs: () => ({ epsg: 32612 }) };
      setStreamRecord(stream, { layerId: RECORD_ID, sourceFingerprint: 'f', sourceName: NAME, sourceOrigin: [0, 0, 0], sourceToProject: [0, 0, 0], upAxis: 'z' });
      rememberCloudFile(stream, new File([scanBytes], NAME));
      return stream;
    };
    const make = async (json: string, viewer: Record<string, unknown>) => {
      dialog.next = choices();
      const r = recorder({ sessionJson: async () => json, stableIdFor: stableIds }, viewer);
      await createReviewPackage(r.shell);
      expect(r.toasts).toEqual([]);
      return lastPanel().opts;
    };

    it('is made whatever the length of the file name', async () => {
      const { manifest } = await make(await sessionJson(), { streamingCloud: largeStream() });
      expect(manifest.sources.map((s) => [s.id, s.name])).toEqual([[RECORD_ID, NAME]]);
      expect(manifest.findings.map((f) => f.sourceId)).toEqual([RECORD_ID]);
    });

    it('names the stream as the scan of a finding placed on it beside other scans', async () => {
      const json = await sessionJson({ owner: { layerId: RECORD_ID, frame: 'source-local' } });
      const { manifest, notes } = await make(json, { ...makerViewer(), streamingCloud: largeStream() });
      expect(manifest.sources.map((s) => s.id)).toEqual(['L1', 'L2', RECORD_ID]);
      expect(manifest.findings.map((f) => f.sourceId)).toEqual([RECORD_ID]);
      expect(notes!.filter((n) => n.includes('names no scan'))).toEqual([]);
    });

    it('names the stream as the scan of a checkpoint summary made on it', async () => {
      const stream = largeStream();
      holdCheckpointComparison({
        comparison: compareCheckpoints(fixtureGrid(), FIXTURE_ORIGIN, fixtureRows(), 0.15, 'unknown'),
        layerId: stream.id, analysedBasis: { analysedPointCount: 900, declaredPointCount: 900, coverage: 'full', loadStride: null },
        crs: 'EPSG:32612', unit: 'm', terrainId: () => `grid-${'e'.repeat(58)}`, isStale: () => false,
      });
      dialog.next = choices({ checkpointSummary: { stratumNames: false } });
      const json = await sessionJson();
      const r = recorder({ sessionJson: async () => json, stableIdFor: stableIds }, { ...makerViewer(), streamingCloud: stream });
      await createReviewPackage(r.shell);
      expect(r.toasts).toEqual([]);
      expect((dialog.inputs.at(-1) as ReviewPackageDialogInput).checkpointSummary!.unavailable).toBeNull();
      expect(lastPanel().opts.manifest).toMatchObject({ analysisRecords: [{ kind: 'checkpoint-summary', sourceId: RECORD_ID }] });
    });
  });

  it('passes the days the comparison read from point times to the date notes', async () => {
    const json = await sessionJson();
    const base = held();
    const timed: HeldDifference = {
      ...base,
      comparison: {
        ...base.comparison!,
        acquisitionOrder: {
          status: 'not-checked',
          before: { ok: true, span: { firstDay: '2026-02-27', lastDay: '2026-02-28', medianS: 1.4e9, loadedOnly: false } },
          after: { ok: false, gap: 'week' },
        },
      },
    };
    const r = recorder({ sessionJson: async () => json, stableIdFor: stableIds, heldComparison: () => timed }, makerViewer());
    await createReviewPackage(r.shell);
    const input = dialog.inputs[0] as ReviewPackageDialogInput;
    expect(input.comparison).toEqual({
      before: { name: 'pier.laz', fileCreated: '2026-03-01', recorded: { days: '2026-02-27 to 2026-02-28', loadedOnly: false } },
      after: { name: 'pier-june.laz' },
    });
  });

  it('says a local scan without a whole-file SHA-256 cannot be included', async () => {
    const json = await sessionJson();
    const r = recorder({
      sessionJson: async () => json,
      sourceIdentity: { digest: async () => ({ sha256: null, note: 'hash cancelled' }) } as unknown as ReviewShell['sourceIdentity'],
    }, { ...makerViewer(), streamingCloud: null });
    await createReviewPackage(r.shell);
    const input = dialog.inputs[0] as ReviewPackageDialogInput;
    expect(input.scans[0]).toEqual({ name: 'pier.laz', bytes: 4096, unavailable: 'No whole-file SHA-256 (hash cancelled). The recipient opens their own copy, which cannot be checked against the package and opens as it is.' });
    expect(input.comparison).toBeUndefined();
  });

  it('does not say that the recipient has a scan held only in memory, when it has no SHA-256', async () => {
    const json = await sessionJson();
    const viewer = { ...makerViewer(), streamingCloud: null };
    const file = new File([scanBytes], 'pier.laz');
    rememberCloudFile(viewer.getCloud('v1')!, file);
    rememberMemoryCopy(file, 'harbour.copc.laz', []);
    const r = recorder({
      sessionJson: async () => json, stableIdFor: stableIds,
      sourceIdentity: { digest: async () => ({ sha256: null, note: 'hash cancelled' }) } as unknown as ReviewShell['sourceIdentity'],
    }, viewer);
    await createReviewPackage(r.shell);
    expect((dialog.inputs[0] as ReviewPackageDialogInput).scans[0]).toEqual({
      name: 'pier.laz',
      bytes: scanBytes.length,
      unavailable: 'No whole-file SHA-256 (hash cancelled). The recipient opens the file you send, which cannot be checked against the package and opens as it is.',
      note: 'pier.laz exists only in memory. Use Save copy and send that file: the recipient has no other copy of it.',
    });
  });

  it('tells the author and the recipient that a scan was an unsaved copy held only in memory', async () => {
    const parent = 'harbour.copc.laz';
    const box = [-8, -8, -1000, 8, 8, 1000];
    const sha = await sha256OfBytes(scanBytes);
    const plain = JSON.parse(await sessionJson()) as Record<string, unknown>;
    /** Makes a package of a scan that is a copy, saved or not, with or without its file. */
    const make = async (saved: boolean, includeScans: boolean, sha256: string | null = sha) => {
      const viewer = { ...makerViewer(), streamingCloud: null };
      const file = new File([scanBytes], 'pier.laz');
      const cloud = viewer.getCloud('v1')!;
      rememberCloudFile(cloud, file);
      rememberMemoryCopy(file, parent, [], { min: box.slice(0, 3), max: box.slice(3) });
      if (saved) markMemoryCopySaved(file);
      const summary = { fileName: 'pier.laz', sourcePoints: 4096, width: 10, depth: 10, height: 2, ...(saved ? {} : { unsavedCopyOf: parent, unsavedCopyBox: box }) };
      dialog.next = choices({ includeScans });
      const r = recorder({
        sessionJson: async () => JSON.stringify({ ...plain, scanSummary: summary }), stableIdFor: stableIds,
        sourceIdentity: { digest: async (id: string | null) => (id === 'L1' && sha256 ? { sha256 } : { sha256: null, note: 'not computed' }) } as unknown as ReviewShell['sourceIdentity'],
      }, viewer);
      await createReviewPackage(r.shell);
      const preview = lastPanel().opts;
      preview.download!();
      await openReviewPackageFile(new File([downloads.at(-1)!.blob], 'pier.olvreview'), recorder().shell);
      return { scans: (dialog.inputs.at(-1) as ReviewPackageDialogInput).scans, preview, received: lastPanel().opts };
    };
    const { scans, preview, received } = await make(false, false);
    expect(scans.map((s) => s.note)).toEqual(['pier.laz exists only in memory. Tick Scan files to put it in the package, or use Save copy and send that file: the recipient has no other copy of it.', undefined]);
    expect(received.mode).toBe('review');
    expect([...preview.unsavedCopies!.keys()]).toEqual(['L1']);
    expect(preview.unsavedCopies!.get('L1')).toBe('This scan exists only in memory, so the recipient has no copy of it. Tick Scan files when you make the package, or use Save copy and send that file.');
    expect([...received.unsavedCopies!]).toEqual([['L1', 'When the package was made, this scan was a copy of a clip of harbour.copc.laz held only in memory. Ask the sender for the file. Or open harbour.copc.laz, make an editable copy with the same clip box: X -8 to 8, Y -8 to 8, Z -1000 to 1000 in the Advanced fields of the Clip box page, then restore the findings.']]);

    // Without a whole-file SHA-256 the file cannot go in, so the note does not offer it.
    expect(packageCopyLine('pier.laz', false)).toBe('pier.laz exists only in memory. Use Save copy and send that file: the recipient has no other copy of it.');
    const unhashed = await make(false, false, null);
    expect(unhashed.preview.unsavedCopies!.get('L1')).toBe('This scan exists only in memory, so the recipient has no copy of it. Use Save copy and send that file.');

    // Saved with Save copy: a file exists, and nothing is said.
    const kept = await make(true, true);
    expect(kept.scans.map((s) => s.note)).toEqual([undefined, undefined]);
    expect(kept.preview.unsavedCopies).toBeUndefined();
    expect(kept.received.unsavedCopies).toBeUndefined();
  });

  it('builds the package with report, figure and comparison, previews it, and downloads only on request', async () => {
    const json = await sessionJson({ linkedMeasurementId: 'm1' });
    const sha = await sha256OfBytes(scanBytes);
    dialog.next = choices({ includeReport: true, includeOverview: true, includeComparison: true });
    const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 1, 2, 3]);
    const r = recorder({
      sessionJson: async () => json,
      stableIdFor: stableIds,
      sourceIdentity: { digest: async (id: string | null) => (id === 'L1' ? { sha256: sha } : { sha256: null, note: 'not computed' }) } as unknown as ReviewShell['sourceIdentity'],
      heldComparison: held,
      report: async (deliver) => { deliver(new Blob([pdf]), 'pier-report.pdf'); return ['Profiles']; },
      measurementFigure: async (id: string) => (id === 'm1' ? [{ label: 'Spall depth', value: 0.042, unit: 'm', sigma: 0.003, caveats: ['Single scan'] }] : []),
    }, makerViewer());
    await createReviewPackage(r.shell);

    expect(r.busy).toEqual(['Making the review package…', null]);
    expect(r.toasts).toEqual(['The report was made without these sections: Profiles.', 'The picture of the current view could not be made. The package has no picture.']);
    const p = lastPanel();
    expect(p.opts.mode).toBe('preview');
    expect(p.opts.notes).toContain('The picture of the current view is left out: it could not be made.');
    const m = p.opts.manifest;
    expect(m.title).toBe('East pier / spring');
    expect(m.project).toEqual({ Site: 'Harbour' });
    expect(m.reports).toHaveLength(1);
    expect(m.findings.find((f) => f.id === 'a1')!.measurement).toEqual({ label: 'Spall depth', value: 0.042, unit: 'm', sigma: 0.003, caveats: ['Single scan'] });
    expect(m.comparison).toMatchObject({ beforeSourceId: 'L1', afterSourceId: 'L2' });
    expect(p.opts.comparison?.before.acquired).toBe('2026-03-01');
    expect(m.sources.map((s) => s.id)).toEqual(['L1', 'L2', 'S9']);
    // No image decoder here, so the overview is left out and reported, and the package is made.
    expect(m.artifacts.some((a) => a.path === 'views/overview.jpg')).toBe(false);
    expect(downloads).toEqual([]);

    p.opts.download!();
    expect(downloads).toHaveLength(1);
    expect(downloads[0]!.name).toBe('East-pier-spring.olvreview');
  });

  it('names a finding whose measured figure cannot be packed, with the reason', async () => {
    const json = await sessionJson({ linkedMeasurementId: 'm1' });
    dialog.next = choices({});
    const figures: Array<ReviewShell['measurementFigure']> = [
      async (_id, refuse) => { refuse('its measurement was taken on a scan that is not open'); return []; },
      async () => { throw new Error('chunk'); },
    ];
    const notes: string[][] = [];
    for (const measurementFigure of figures) {
      const r = recorder({ sessionJson: async () => json, stableIdFor: stableIds, measurementFigure }, makerViewer());
      await createReviewPackage(r.shell);
      notes.push((lastPanel().opts.notes ?? []).filter((n) => /measured figure/.test(n)));
      expect(lastPanel().opts.manifest.findings.find((f) => f.id === 'a1')!.measurement).toBeUndefined();
    }
    const title = lastPanel().opts.manifest.findings.find((f) => f.id === 'a1')!.title;
    expect(notes).toEqual([
      [`“${title}” has no measured figure: its measurement was taken on a scan that is not open.`],
      [`“${title}” has no measured figure: it could not be read.`],
    ]);
  });

  it('names the scan a figure was measured on when the finding is on another one', async () => {
    const figure = async (): Promise<readonly ReportFinding[]> => [{ label: 'Wall length', value: 12, unit: 'm', caveats: ['Single scan'] } as ReportFinding];
    const caveatsFor = async (measuredOn: Record<string, unknown>): Promise<readonly string[]> => {
      const plain = JSON.parse(await sessionJson({ linkedMeasurementId: 'm1', owner: { layerId: 'L1', frame: 'source-local' } })) as Record<string, unknown>;
      const json = JSON.stringify({ ...plain, measurements: [{ id: 'm1', name: 'Wall length', kind: 'distance', points: [[0, 0, 0], [12, 0, 0]], ...measuredOn }] });
      dialog.next = choices();
      const r = recorder({ sessionJson: async () => json, stableIdFor: stableIds, measurementFigure: figure }, { ...makerViewer(), streamingCloud: null });
      await createReviewPackage(r.shell);
      return lastPanel().opts.manifest.findings.find((f) => f.id === 'a1')!.measurement!.caveats;
    };
    expect(await caveatsFor({ owner: { layerId: 'L1', frame: 'source-local' }, pickLayers: ['L1'] })).toEqual(['Single scan']);
    expect(await caveatsFor({ owner: { layerId: 'L2', frame: 'source-local' }, pickLayers: ['L2'] })).toEqual(['Measured on pier-june.laz.', 'Single scan']);
    expect(await caveatsFor({ owner: { layerId: 'L1', frame: 'source-local' }, pickLayers: ['L1', 'L2'] })).toEqual(['Measured on pier.laz and pier-june.laz.', 'Single scan']);
  });

  describe('when a scan opens or becomes active behind the dialog', () => {
    /** Makes a package with report and picture while `during` runs with the dialog open. */
    const makeWhile = async (during: (s: { active: string | null; clouds: Map<string, object> }) => void) => {
      const viewer = { ...makerViewer(), streamingCloud: null };
      const scene = { active: 'v1' as string | null, clouds: new Map(viewer.clouds().map((id) => [id, viewer.getCloud(id)!])) };
      let reports = 0;
      let pictures = 0;
      const json = await sessionJson();
      dialog.next = choices({ includeReport: true, includeOverview: true });
      dialog.during = () => during(scene);
      const r = recorder({
        sessionJson: async () => json, stableIdFor: (id) => stableIds(id) ?? `new-${id}`, activeScanId: () => scene.active,
        report: async (deliver) => { reports++; deliver(new Blob([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])]), 'pier-report.pdf'); return []; },
      }, { ...viewer, clouds: () => [...scene.clouds.keys()], getCloud: (id: string) => scene.clouds.get(id), snapshot: async () => { pictures++; return new Blob([photo], { type: 'image/png' }); } });
      await createReviewPackage(r.shell);
      const { manifest, notes } = lastPanel().opts;
      return { reports, pictures, inPackage: manifest.reports.length, notes: notes!.filter((n) => /report|picture/.test(n)), toasts: r.toasts };
    };
    const LEFT_OUT = [
      'The scan report is left out: a scan was opened, closed or made active while the package was being made.',
      'The picture of the current view is left out: a scan was opened, closed or made active while the package was being made.',
    ];

    it('makes the report of the scan that was active at the start', async () => {
      const r = await makeWhile(() => {});
      expect([r.reports, r.pictures, r.inPackage]).toEqual([1, 1, 1]);
      expect(r.notes).toEqual(['The picture of the current view is left out: it could not be made.']);
    });

    it('leaves the report and the picture out when another scan became active', async () => {
      expect(await makeWhile((s) => { s.active = 'v2'; })).toEqual({ reports: 0, pictures: 0, inPackage: 0, notes: LEFT_OUT, toasts: [`${LEFT_OUT[0]} ${LEFT_OUT[1]}`] });
    });

    it('leaves them out when a scan opened that the package does not list', async () => {
      expect(await makeWhile((s) => { s.clouds.set('v3', { name: 'quarry.las', metadata: {} }); })).toMatchObject({ reports: 0, pictures: 0, notes: LEFT_OUT });
    });
  });

  it('prepares one package at a time, and says so for a second press', async () => {
    const json = await sessionJson();
    let release!: () => void;
    const hashed = new Promise<void>((res) => { release = res; });
    const r = recorder({ sessionJson: async () => { await hashed; return json; }, stableIdFor: stableIds }, makerViewer());
    const first = createReviewPackage(r.shell);
    await createReviewPackage(r.shell);
    expect(r.toasts).toEqual(['A review package is being prepared.']);
    release();
    await first;
    expect(dialog.inputs).toHaveLength(1);
    // Cancelled or failed, the next press opens the dialog again.
    await createReviewPackage(recorder({ sessionJson: async () => { throw new Error('storage'); } }, makerViewer()).shell).catch(() => {});
    await createReviewPackage(r.shell);
    expect(dialog.inputs).toHaveLength(2);
  });

  it('fills in a title of at most the length the title field takes', async () => {
    const json = await sessionJson();
    const viewer = { ...makerViewer(), streamingCloud: null };
    (viewer.getCloud('v1') as { name: string }).name = `${'a'.repeat(296)}.laz`;
    const r = recorder({ sessionJson: async () => json, stableIdFor: stableIds }, viewer);
    await createReviewPackage(r.shell);
    const { title } = dialog.inputs[0] as ReviewPackageDialogInput;
    expect(title).toHaveLength(200);
    expect(title).toMatch(/^Review of a+…$/);
  });

  it('draws every packaged image layer, bottom first, once a matching scan opens', async () => {
    const tif = new Uint8Array([0x49, 0x49, 42, 0, 8, 0, 0, 0, 1, 2, 3]);
    const shown: number[] = [];
    const r = recorder({ imageLayer: { held: async () => [], open: async (_f, o) => { await new Promise((res) => setTimeout(res, o > 0.55 ? 5 : 0)); shown.push(o); } } });
    await openReviewPackageFile(await packageFile({ image: tif, images: 2 }), r.shell);
    lastPanel().opts.checkMyCopy('L1', new File([scanBytes], 'pier.laz'));
    await settle();
    await new Promise((res) => setTimeout(res, 20));
    expect(shown).toEqual([0.6, 0.5]);
  });

  it('offers the image layers held and packs them in draw order with their opacity when ticked', async () => {
    const tif = new File([new Uint8Array([0x49, 0x49, 42, 0, 9, 9])], 'site ortho.tiff');
    const imageLayer = { held: async () => [{ file: tif, opacity: 0.4 }, { file: tif, opacity: 0.9 }], open: async () => {} };
    dialog.next = choices({ includeImageLayer: true });
    const r = recorder({ sessionJson: async () => sessionJson(), stableIdFor: stableIds, imageLayer }, makerViewer());
    await createReviewPackage(r.shell);
    expect((dialog.inputs.at(-1) as ReviewPackageDialogInput).imageLayers).toEqual([{ name: 'site ortho.tiff', bytes: 6 }, { name: 'site ortho.tiff', bytes: 6 }]);
    const m = lastPanel().opts.manifest;
    expect(m.imageLayers).toEqual([
      { path: 'image/site-ortho.tif', name: 'site ortho.tiff', opacity: 0.4 },
      { path: 'image/site-ortho-2.tif', name: 'site ortho.tiff', opacity: 0.9 },
    ]);
    const art = m.artifacts.find((a) => a.type === 'image')!;
    expect(art).toMatchObject({ path: 'image/site-ortho.tif', mediaType: 'image/tiff', bytes: 6, name: 'site ortho.tiff' });
    expect(art.sha256).toBe(await sha256OfBytes(new Uint8Array(await tif.arrayBuffer())));

    dialog.next = choices();
    await createReviewPackage(r.shell);
    expect(lastPanel().opts.manifest.imageLayers).toBeUndefined();
  });

  it('leaves an image layer over 512 MiB out without reading it, ticked or not, and packs the others', async () => {
    const small = new File([new Uint8Array([0x49, 0x49, 42, 0, 9, 9])], 'site.tif');
    let reads = 0;
    const large = Object.assign(new File([], 'county.tif'), { arrayBuffer: async () => { reads++; throw new DOMException('The file could not be read.', 'NotReadableError'); } });
    Object.defineProperty(large, 'size', { value: IMAGE_LAYER_PACKAGE_MAX_BYTES + 1 });
    const imageLayer = { held: async () => [{ file: large, opacity: 1 }, { file: small, opacity: 0.9 }], open: async () => {} };
    const r = recorder({ sessionJson: async () => sessionJson(), stableIdFor: stableIds, imageLayer }, makerViewer());
    const note = 'The image layer county.tif is left out: it is over 512 MiB.';

    dialog.next = choices({ includeImageLayer: true });
    await createReviewPackage(r.shell);
    expect(r.toasts).toEqual([]);
    expect(lastPanel().opts.manifest.imageLayers).toEqual([{ path: 'image/site.tif', name: 'site.tif', opacity: 0.9 }]);
    expect(lastPanel().opts.notes).toContain(note);

    dialog.next = choices();
    await createReviewPackage(r.shell);
    expect(lastPanel().opts.manifest.imageLayers).toBeUndefined();
    expect(lastPanel().opts.notes).toContain(note);
    expect(reads).toBe(0);
  });

  it('lists an image layer opened from a web address as left out, ticked or not', async () => {
    const imageLayer = { held: async () => [], remote: async () => ['county ortho.tif'], open: async () => {} };
    const r = recorder({ sessionJson: async () => sessionJson(), stableIdFor: stableIds, imageLayer }, makerViewer());
    for (const includeImageLayer of [false, true]) {
      dialog.next = choices({ includeImageLayer });
      await createReviewPackage(r.shell);
      expect((dialog.inputs.at(-1) as ReviewPackageDialogInput).remoteImages).toEqual(['county ortho.tif']);
      expect(lastPanel().opts.notes).toContain('The image layer county ortho.tif is left out: it was opened from a web address.');
    }
  });

  it('lists a comparison summary that is not in the expected form as a failed file', async () => {
    const json = await sessionJson();
    const sha = await sha256OfBytes(scanBytes);
    dialog.next = choices({ includeComparison: true });
    openOverride.wrap = (p) => {
      const pkg = p as OpenedReviewPackage;
      return {
        ...pkg,
        readArtifact: async (path: string) => {
          const r = await pkg.readArtifact(path);
          return path === pkg.manifest.comparison?.summary && r.ok ? { ...r, bytes: new TextEncoder().encode('{"format":"other"}') } : r;
        },
      };
    };
    const r = recorder({
      sessionJson: async () => json,
      stableIdFor: stableIds,
      sourceIdentity: { digest: async (id: string | null) => (id === 'L1' ? { sha256: sha } : { sha256: null, note: 'not computed' }) } as unknown as ReviewShell['sourceIdentity'],
      heldComparison: held,
    }, { ...makerViewer(), streamingCloud: null });
    await createReviewPackage(r.shell);
    const p = lastPanel();
    expect(p.opts.comparison).toBeNull();
    expect(p.opts.failedFiles).toEqual([{ path: 'comparison/summary.json', message: 'The comparison summary is not in the expected form.' }]);
  });

  it('adds the overview picture when the browser can make one', async () => {
    const g = globalThis as unknown as Record<string, unknown>;
    g.createImageBitmap = async () => ({ width: 3200, height: 1600, close: () => {} });
    g.OffscreenCanvas = class {
      getContext() { return { drawImage: () => {} }; }
      async convertToBlob() { return new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2])], { type: 'image/jpeg' }); }
    };
    try {
      const json = await sessionJson();
      dialog.next = choices({ includeOverview: true });
      const r = recorder({ sessionJson: async () => json, stableIdFor: stableIds }, { ...makerViewer(), streamingCloud: null });
      await createReviewPackage(r.shell);
      expect(r.toasts).toEqual([]);
      const m = lastPanel().opts.manifest;
      expect(m.artifacts.some((a) => a.path === 'views/overview.jpg')).toBe(true);
      expect(m.views[0]).toMatchObject({ id: 'overview', sessionView: null });
      dialog.next = choices({ includeOverview: true, leaveOutFlightPath: true });
      const withPath = JSON.stringify({ ...JSON.parse(json), flightPath: { name: 'run3.csv', runs: [[1, 2, 3, 4, 5, 6]], skipped: 0, skippedLines: [] } });
      await createReviewPackage(recorder({ sessionJson: async () => withPath, stableIdFor: stableIds }, { ...makerViewer(), streamingCloud: null }).shell);
      expect(lastPanel().opts.notes).toContain('The flight path run3.csv is left out of the session and of the picture.');
    } finally {
      delete g.createImageBitmap;
      delete g.OffscreenCanvas;
    }
  });

  it('offers the job details and flight path of the session, and leaves them out of the file and the picture when unticked', async () => {
    const plain = await sessionJson();
    const json = JSON.stringify({ ...JSON.parse(plain), job: { client: 'Harbour Trust' }, flightPath: { name: 'run3.csv', runs: [[1, 2, 3, 4, 5, 6]], skipped: 0, skippedLines: [] } });
    const held: boolean[] = [];
    const make = async (session: string, over: Partial<ReviewPackageChoices>) => {
      dialog.next = choices({ includeOverview: true, ...over });
      await createReviewPackage(recorder({ sessionJson: async () => session, stableIdFor: stableIds }, { ...makerViewer({ snapshot: async () => { held.push(flightPathHeldBack()); throw new Error('no canvas'); } }), streamingCloud: null }).shell);
      const o = lastPanel().opts;
      o.download!();
      return { offered: (dialog.inputs.at(-1) as ReviewPackageDialogInput).sessionHolds!, notes: o.notes!, line: packageContentLines(o.manifest, o.sessionHolds)[0]!, file: await downloads.at(-1)!.blob.text() };
    };
    const kept = await make(json, {});
    expect(kept.offered).toMatchObject({ jobDetails: ['client'], flightPath: { name: 'run3.csv', positionCount: 2 } });
    expect(kept.line).toContain('It also holds the job details (client) and the flight path run3.csv with its 2 positions.');
    expect(kept.file).toContain('Harbour Trust');
    const out = await make(json, { leaveOutJobDetails: true, leaveOutFlightPath: true });
    expect(out.notes).toEqual(expect.arrayContaining(['The job details are left out: client.', 'The flight path run3.csv is left out of the session.']));
    expect(out.line).not.toContain('It also holds');
    expect(out.file).not.toContain('Harbour Trust');
    expect(out.file).not.toContain('run3.csv');
    const none = await make(plain, {});
    expect(none.offered).toMatchObject({ jobDetails: [], flightPath: null });
    expect(none.line).not.toContain('It also holds');
    expect(held).toEqual([false, true, true]);
  });

  it.each(['session', 'dialog', 'snapshot'])('hides a path replaced during the %s and still makes the overview', async during => {
    const g = globalThis as unknown as Record<string, unknown>;
    g.createImageBitmap = async () => ({ width: 40, height: 20, close: () => {} });
    g.OffscreenCanvas = class {
      getContext() { return { drawImage: () => {} }; }
      async convertToBlob() { return new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2])], { type: 'image/jpeg' }); }
    };
    try {
      const path = { name: 'flight.csv', runs: [[1, 2, 3, 4, 5, 6]], skipped: 0, skippedLines: [] };
      const json = JSON.stringify({ ...JSON.parse(await sessionJson()), flightPath: path });
      const held: boolean[] = [];
      dialog.next = choices({ includeOverview: true });
      if (during === 'dialog') dialog.during = flightPathChanged;
      const r = recorder({
        sessionJson: async () => {
          if (during === 'session') flightPathChanged();
          return json;
        },
        stableIdFor: stableIds,
      }, { ...makerViewer({ snapshot: async () => {
        held.push(flightPathHeldBack());
        await Promise.resolve();
        if (during === 'snapshot') flightPathChanged();
        held.push(flightPathHeldBack());
        return new Blob([photo], { type: 'image/png' });
      } }), streamingCloud: null });
      await createReviewPackage(r.shell);
      expect(held).toEqual([during !== 'snapshot', true]);
      expect(flightPathHeldBack()).toBe(false);
      expect(lastPanel().opts.manifest.artifacts.some(a => a.path === 'views/overview.jpg')).toBe(true);
      expect(lastPanel().opts.notes).toContain('The flight path changed during preparation. The picture may omit the saved path.');
    } finally {
      delete g.createImageBitmap;
      delete g.OffscreenCanvas;
    }
  });

  it('takes the picture with the markers of the ticked findings only, in the order of the packaged session', async () => {
    const json = await sessionJson();
    const markers = async (ids: string[]): Promise<unknown> => {
      const asked: Array<{ annotations?: unknown }> = [];
      dialog.next = choices({ includeOverview: true, findings: ids.map((id) => ({ id, choice: { kind: 'snapshot' as const } })) });
      const v = { ...makerViewer(), snapshot: async (o: { annotations?: unknown }) => { asked.push(o); throw new Error('no canvas'); }, streamingCloud: null };
      await createReviewPackage(recorder({ sessionJson: async () => json, stableIdFor: stableIds }, v).shell);
      return asked[0]!.annotations;
    };
    expect(await markers(['a2'])).toEqual(['a2']);
    expect(await markers(['a2', 'a1'])).toEqual(['a1', 'a2']);
    expect(await markers([])).toEqual([]);
  });

  it('names what the session left out in the dialog and in the preview', async () => {
    const json = await sessionJson();
    const sentence = '1 measurement or annotation left out of the session: taken on a scan that is no longer open, so there is no frame to save it in.';
    const make = async (leftOut: readonly string[]) => {
      dialog.next = choices();
      await createReviewPackage(recorder({ sessionJson: async (tell) => { leftOut.forEach(tell); return json; }, stableIdFor: stableIds }, { ...makerViewer(), streamingCloud: null }).shell);
      return { offered: (dialog.inputs.at(-1) as ReviewPackageDialogInput).sessionLeftOut, notes: lastPanel().opts.notes! };
    };
    const some = await make([sentence]);
    expect(some.offered).toEqual([sentence]);
    expect(some.notes).toContain(sentence);
    const none = await make([]);
    expect(none.offered).toBeUndefined();
    expect(none.notes).not.toContain(sentence);
  });

  it('names what is wrong when the package it made does not open', async () => {
    const json = await sessionJson();
    dialog.next = choices();
    openOverride.wrap = () => { throw new ReviewPackageError('The package is not valid.', ['Finding "Spall" names an unknown view.', 'The report list is missing.']); };
    const r = recorder({ sessionJson: async () => json, stableIdFor: stableIds }, { ...makerViewer(), streamingCloud: null });
    await createReviewPackage(r.shell);
    expect(r.toasts).toEqual(['The review package could not be made: The package is not valid. Finding "Spall" names an unknown view. The report list is missing.']);
  });

  it('reports a package that cannot be made and clears the busy line', async () => {
    const json = await sessionJson();
    dialog.next = choices({ findings: [{ id: 'gone', choice: { kind: 'snapshot' } }] });
    const r = recorder({ sessionJson: async () => json, stableIdFor: stableIds }, { ...makerViewer(), streamingCloud: null });
    const before = panels.length;
    await createReviewPackage(r.shell);
    expect(r.toasts).toEqual(['The review package could not be made: The finding "gone" is not in the saved session.']);
    expect(r.busy).toEqual(['Making the review package…', null]);
    expect(panels.length).toBe(before);
    expect(downloads).toEqual([]);
  });
});

afterEach(() => { openOverride.wrap = null; });

describe('the terrain record of a finding', () => {
  const { id: _id, kind: _kind, version: _version, sourceId: _source, viewId: _view, findingId: _finding, ...data } = terrainFindingRecord();
  const make = async (terrainRecord: boolean) => {
    const json = await sessionJson({ owner: { layerId: 'L1', frame: 'project' }, terrainFinding: { ...data, scans: 1 } });
    dialog.next = choices({ findings: [{ id: 'a1', choice: { kind: 'snapshot' }, ...(terrainRecord ? { terrainRecord: true as const } : {}) }] });
    const r = recorder({ sessionJson: async () => json, stableIdFor: stableIds }, makerViewer());
    await createReviewPackage(r.shell);
    expect(r.toasts).toEqual([]);
    return (dialog.inputs.at(-1) as ReviewPackageDialogInput).findings;
  };

  it('is offered on that finding only, and stays out until it is ticked', async () => {
    const offered = await make(false);
    expect(offered.map((f) => f.terrainRecord?.unavailable)).toEqual([null, undefined]);
    expect(lastPanel().opts.manifest.version).toBe(1);
  });

  it('is shown in the preview with the lines the dialog gave, and has a format 1 copy without it', async () => {
    const [offer] = await make(true);
    const p = lastPanel();
    expect(p.opts.manifest).toMatchObject({ version: 2, analysisRecords: [{ id: 'terrain-finding-1', kind: 'terrain-finding', sourceId: 'L1', findingId: 'a1' }] });
    const { analysisRecordLines } = await import('../src/review/analysisText');
    expect(analysisRecordLines(p.opts.analysis![0]!.record!)).toEqual(offer!.terrainRecord!.lines());
    expect(p.opts.formatOne!.omitted).toEqual(['Terrain record (pier.laz)']);
  });
});

describe('a checkpoint summary in a review package', () => {
  const ROWS = fixtureRows().map((r) => ({ ...r, stratum: 'Secret meadow' }));
  function hold(over: Partial<HeldCheckpointComparison> = {}): HeldCheckpointComparison {
    const h: HeldCheckpointComparison = {
      comparison: compareCheckpoints(fixtureGrid(), FIXTURE_ORIGIN, ROWS, 0.15, 'unknown'),
      layerId: 'v1', analysedBasis: { analysedPointCount: 4096, declaredPointCount: 4096, coverage: 'full', loadStride: null },
      crs: 'EPSG:32612', unit: 'm', terrainId: () => `grid-${'e'.repeat(58)}`, isStale: () => false, ...over,
    };
    holdCheckpointComparison(h);
    return h;
  }
  afterEach(() => { hold({ isStale: () => true }); });
  const make = async (over: Partial<ReviewPackageChoices> | null, shell: Partial<ReviewShell> = {}) => {
    const json = await sessionJson();
    dialog.next = over === null ? null : choices(over);
    const r = recorder({ sessionJson: async () => json, stableIdFor: stableIds, ...shell }, makerViewer());
    await createReviewPackage(r.shell);
    return { r, offer: (dialog.inputs.at(-1) as ReviewPackageDialogInput).checkpointSummary };
  };

  it('is offered with the lines the recipient reads, and is not in a package unless ticked', async () => {
    hold();
    const { offer } = await make({});
    expect(offer!.unavailable).toBeNull();
    expect(offer!.strata).toEqual(['Secret meadow']);
    expect(offer!.lines(false)).toContain('Within ±0.15 m: 20 of 21.');
    expect(String(offer!.lines(false))).not.toContain('Secret meadow');
    expect(String(offer!.lines(true))).toContain('Secret meadow (20)');
    const p = lastPanel();
    expect(p.opts.manifest.version).toBe(1);
    expect(p.opts.analysis ?? []).toEqual([]);
    expect(p.opts.formatOne).toBeUndefined();
  });

  it('goes in when ticked: format 2, its scan by package ID, neutral stratum names, no IDs or coordinates', async () => {
    const h = hold();
    const { r, offer } = await make({ checkpointSummary: { stratumNames: false } });
    expect(r.toasts).toEqual([]);
    const p = lastPanel();
    expect(p.opts.manifest).toMatchObject({ version: 2, analysisRecords: [{ id: 'checkpoint-summary-1', kind: 'checkpoint-summary', version: 1, sourceId: 'L1' }] });
    const [shown] = p.opts.analysis!;
    expect(shown!.problem).toBeNull();
    const { analysisRecordLines } = await import('../src/review/analysisText');
    expect(analysisRecordLines(shown!.record!)).toEqual(offer!.lines(false));
    const text = JSON.stringify(shown!.record);
    expect(text).not.toContain('Secret meadow');
    for (const row of h.comparison.samples) expect(text).not.toContain(`"${row.row.id}"`);
    expect(downloads).toEqual([]);
  });

  it('downloads a format 1 copy that says what it leaves out', async () => {
    hold();
    await make({ checkpointSummary: { stratumNames: true } });
    const { formatOne } = lastPanel().opts;
    expect(formatOne!.omitted).toEqual(['Checkpoint summary (pier.laz)']);
    formatOne!.download();
    await settle();
    expect(downloads.map((d) => d.name)).toEqual(['East-pier-spring-format-1.olvreview']);
    const { openReviewPackage } = await import('../src/review/openPackage');
    const copy = (await openReviewPackage(downloads[0]!.blob)).manifest;
    expect(copy.version).toBe(1);
    expect(copy.project).toEqual({ Site: 'Harbour', 'Not in this copy': 'Checkpoint summary (pier.laz)' });
  });

  it('does not download the copy once the panel closed', async () => {
    hold();
    await make({ checkpointSummary: { stratumNames: true } });
    const p = lastPanel();
    p.opts.formatOne!.download();
    p.opts.onClose();
    await settle();
    expect(downloads).toEqual([]);
  });

  it.each([
    ['its scan is not open', { layerId: 'gone' }, 'Its scan is not open.'],
    ['its scan is not known', { layerId: null }, 'Its scan is not open.'],
    ['the points read were not recorded', { analysedBasis: null }, 'The analysis did not record how many points it read.'],
    ['the terrain was made from several scans', { analysedBasis: { analysedPointCount: 5, declaredPointCount: 5, coverage: 'full', loadStride: null, scanCount: 2 } }, 'Its terrain was made from 2 scans together, and a record names one scan.'],
  ] as const)('gives the reason when %s', async (_what, over, reason) => {
    hold(over as Partial<HeldCheckpointComparison>);
    const { offer } = await make(null);
    expect(offer!.unavailable).toBe(reason);
  });

  const many = (n: number, stratum: (i: number) => string) => compareCheckpoints(fixtureGrid(), FIXTURE_ORIGIN, Array.from({ length: n }, (_, i) => ({ ...ROWS[i % 20]!, line: i + 2, id: `m${i}`, stratum: stratum(i) })), 0.15, 'unknown');

  it('says before anything is made that a file with thousands of strata does not fit', async () => {
    hold({ comparison: many(3000, (i) => `s${i}`) });
    const { offer } = await make(null);
    expect(offer!.unavailable).toBeNull();
    expect(offer!.lines(false)).toEqual({ refused: 'It is over 1 MiB, the most one record holds. The checkpoint file has 3,000 strata: compare again with no stratum column, or with fewer strata.' });
  });

  it('gives the reason for stratum names that hold a path, and packages the neutral ones', async () => {
    hold({ comparison: many(40, () => ['', 'Users', 'me', 'site'].join('/')) });
    const { r, offer } = await make({ checkpointSummary: { stratumNames: false } });
    expect(offer!.lines(true)).toEqual({ refused: 'It holds a local path or a private web address.' });
    expect(offer!.lines(false)).toContain('Within ±0.15 m: 40 of 40.');
    expect(r.toasts).toEqual([]);
    expect(lastPanel().opts.manifest.version).toBe(2);
  });

  it('is not offered when no comparison is held, or the one held is stale', async () => {
    hold({ isStale: () => true });
    expect((await make(null)).offer).toBeUndefined();
  });

  it('is left out, with a note, when the terrain changed while the package was being made', async () => {
    let stale = false;
    hold({ isStale: () => stale });
    await make({ includeReport: true, checkpointSummary: { stratumNames: false } }, { report: async () => { stale = true; return []; } });
    const p = lastPanel();
    expect(p.opts.manifest.version).toBe(1);
    expect(p.opts.notes).toContain('The checkpoint summary is left out: the terrain on screen changed, or the checkpoints were compared again.');
  });
});

describe('a zone summary in a review package', () => {
  const RECORD = zoneRecord();
  function hold(over: Partial<HeldZoneSummary> = {}): void {
    holdZoneSummary({
      name: 'Secret field', payload: RECORD.payload, ring: [[0, 0], [9, 0], [9, 9]], settings: { rule: 'center-included-v1', edgeTolerance: 0.001, cellSize: 0.5 }, result: {} as never, layerId: 'v1', isStale: () => false,
      analysedBasis: { analysedPointCount: 500, declaredPointCount: 1000, coverage: 'full', loadStride: null, area: { polygon: [[0, 0], [9, 0], [9, 9]], heightRange: null, edgeTolerance: 0.001, nodesRequired: 4, nodesRead: 4, complete: true, pastSource: false, cellSize: 0.5 } } as never,
      ...over,
    });
  }
  afterEach(() => { hold({ isStale: () => true }); });
  const make = async (over: Partial<ReviewPackageChoices> | null, shell: Partial<ReviewShell> = {}) => {
    const json = await sessionJson();
    dialog.next = over === null ? null : choices(over);
    const r = recorder({ sessionJson: async () => json, stableIdFor: stableIds, ...shell }, makerViewer());
    await createReviewPackage(r.shell);
    return { r, offer: (dialog.inputs.at(-1) as ReviewPackageDialogInput).zoneSummary };
  };

  it('is offered with the lines the recipient reads, and is not in a package unless ticked', async () => {
    hold();
    const { offer } = await make({});
    expect(offer).toMatchObject({ name: 'Secret field', unavailable: null });
    expect(offer!.lines()).toContain('Zone ID: zone-1.');
    expect(lastPanel().opts.manifest.version).toBe(1);
  });

  it('goes in when ticked, without the name of the boundary or its outline', async () => {
    hold();
    const { r, offer } = await make({ zoneSummary: true });
    expect(r.toasts).toEqual([]);
    const p = lastPanel();
    expect(p.opts.manifest).toMatchObject({ version: 2, analysisRecords: [{ id: 'zone-summary-1', kind: 'zone-summary', version: 1, sourceId: 'L1' }] });
    const [shown] = p.opts.analysis!;
    expect(shown!.problem).toBeNull();
    expect(shown!.record!.payload).toEqual(RECORD.payload);
    const { analysisRecordLines } = await import('../src/review/analysisText');
    expect(analysisRecordLines(shown!.record!)).toEqual(offer!.lines());
    expect(JSON.stringify(shown!.record)).not.toMatch(/Secret field|polygon|ring/);
  });

  it('is off with a reason when its scan is not a source, and is not offered when it is stale', async () => {
    hold({ layerId: 'gone' });
    expect((await make(null)).offer!.unavailable).toBe('Its scan is not open.');
    hold({ isStale: () => true });
    expect((await make(null)).offer).toBeUndefined();
  });

  it('is left out, with a note, when the terrain changed while the package was being made', async () => {
    let stale = false;
    hold({ isStale: () => stale });
    await make({ includeReport: true, zoneSummary: true }, { report: async () => { stale = true; return []; } });
    expect(lastPanel().opts.manifest.version).toBe(1);
    expect(lastPanel().opts.notes).toContain('The zone summary is left out: the scan or the terrain on screen changed, or another boundary was analysed.');
  });
});

describe('opening a package with analysis records', () => {
  async function file(records: Parameters<typeof assembleReviewPackage>[0]['analysis'], edit?: (path: string, bytes: Uint8Array) => Uint8Array): Promise<File> {
    const { input } = await assembleReviewPackage({
      title: 'East pier', project: {}, createdAt: '2026-12-14T12:00:00.000Z', generator: { app: 'OpenLiDARViewer', version: '0.7.3', commit: 'abc1234' },
      sessionJson: await sessionJson(), findings: [], sources: [{ id: 's1', name: 'pier.laz', sha256: null, file: null }],
      includeScans: false, report: null, overview: null, attachmentBlob: () => undefined, analysis: records,
    });
    // Files changed before the digests are taken: a package that was made wrong, not one that was damaged.
    const files = edit ? input.files.map((f) => ({ ...f, bytes: edit(f.path, f.bytes) })) : input.files;
    return new File([(await buildReviewPackage({ ...input, files })).blob], 'pier.olvreview');
  }

  it('reads each record, and refuses one alone with its reason', async () => {
    const swap = (path: string, bytes: Uint8Array) => path === 'analysis/zone-summary-1.json' ? new TextEncoder().encode(new TextDecoder().decode(bytes).replace('"missing": 2', '"missing": 3')) : bytes;
    const r = recorder();
    await openReviewPackageFile(await file([checkpointRecord(), zoneRecord()], swap), r.shell);
    const { analysis, failedFiles, formatOne } = lastPanel().opts;
    expect(analysis!.map((a) => a.record?.id ?? a.problem)).toEqual(['checkpoint-summary-1', 'The record is not valid: the cells do not add up to the selected count.']);
    expect(failedFiles).toEqual([]);
    expect(formatOne).toBeUndefined();
    expect([r.toasts, r.opened, r.imported]).toEqual([[], [], []]);
  });

  it('does not parse a record whose bytes fail their digest', async () => {
    openOverride.wrap = (p) => {
      const pkg = p as OpenedReviewPackage;
      return { ...pkg, readArtifact: async (path: string) => (path.startsWith('analysis/') ? { ok: false, reason: 'digest', message: 'Its SHA-256 differs.' } : pkg.readArtifact(path)) };
    };
    await openReviewPackageFile(await file([checkpointRecord()]), recorder().shell);
    expect(lastPanel().opts.analysis).toMatchObject([{ record: null, problem: 'Its SHA-256 differs.' }]);
    expect(lastPanel().opts.failedFiles).toHaveLength(1);
  });
});
