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

const dialog = vi.hoisted(() => ({ next: null as unknown, inputs: [] as unknown[] }));
vi.mock('../src/ui/reviewPackageDialog', () => ({
  openReviewPackageDialog: vi.fn(async (input: unknown) => { dialog.inputs.push(input); return dialog.next; }),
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
import { assembleReviewPackage } from '../src/review/assemblePackage';
import { buildReviewPackage, sha256OfBytes } from '../src/review/buildPackage';
import { rememberCloudFile } from '../src/io/sourceFiles';
import { compareDtms } from '../src/terrain/change/compareDtms';
import type { DtmGrid } from '../src/terrain/ground/cellConfidence';
import type { AttachmentRef } from '../src/model/annotationAttachments';
import type { HeldDifference } from '../src/app/comparePair';

const appended: unknown[] = [];
beforeAll(() => {
  (globalThis as unknown as Record<string, unknown>).document = { body: { append: (el: unknown) => appended.push(el) } };
});

beforeEach(() => {
  dialog.next = null;
  dialog.inputs.length = 0;
  downloads.length = 0;
  viewerOpens.length = 0;
  openOverride.wrap = null;
});

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5)); };
const lastPanel = () => panels.at(-1) as PanelRecord;
const photo = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 4, 5, 6, 7]);
const scanBytes = new Uint8Array(4096).map((_, i) => (i * 13) % 251);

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
    expect(lastPanel().sources).toEqual([['L1', { kind: 'unchecked', reason: 'the package records no whole-file SHA-256 for pier.laz.' }]]);
    expect(r.imported).toHaveLength(0);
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
    expect(lastPanel().sources.at(-1)).toEqual(['L1', { kind: 'failed', message: 'The file matches the package but did not open. The message on screen says why.' }]);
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
      sourceIdentity: { digest: async (id: string | null) => (id === 'L1' ? { sha256: sha } : id === 'L2' ? { sha256: null, note: 'too large to hash' } : { sha256: null, remote: { url: 'https://example.test/pier.copc.laz' } }) } as unknown as ReviewShell['sourceIdentity'],
      heldComparison: held,
    }, makerViewer());
    await createReviewPackage(r.shell);
    const input = dialog.inputs[0] as ReviewPackageDialogInput;
    expect(input.title).toBe('Review of pier.laz');
    expect(input.findings).toEqual([{ id: 'a1', title: 'Spall', hasCamera: true }, { id: 'a2', title: 'Drain', hasCamera: false }]);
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
    expect(input.scans[0]).toEqual({ name: 'pier.laz', bytes: 4096, unavailable: 'No whole-file SHA-256 (hash cancelled).' });
    expect(input.comparison).toBeUndefined();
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
    expect(r.toasts).toEqual(['The report was made without these sections: Profiles.']);
    const p = lastPanel();
    expect(p.opts.mode).toBe('preview');
    const m = p.opts.manifest;
    expect(m.title).toBe('East pier / spring');
    expect(m.project).toEqual({ Site: 'Harbour' });
    expect(m.reports).toHaveLength(1);
    expect(m.findings.find((f) => f.id === 'a1')!.measurement).toEqual({ label: 'Spall depth', value: 0.042, unit: 'm', sigma: 0.003, caveats: ['Single scan'] });
    expect(m.comparison).toMatchObject({ beforeSourceId: 'L1', afterSourceId: 'L2' });
    expect(p.opts.comparison?.before.acquired).toBe('2026-03-01');
    expect(m.sources.map((s) => s.id)).toEqual(['L1', 'L2', 'S9']);
    // No image decoder here, so the overview is left out rather than failing the package.
    expect(m.artifacts.some((a) => a.path === 'views/overview.jpg')).toBe(false);
    expect(downloads).toEqual([]);

    p.opts.download!();
    expect(downloads).toHaveLength(1);
    expect(downloads[0]!.name).toBe('East-pier-spring.olvreview');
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
    } finally {
      delete g.createImageBitmap;
      delete g.OffscreenCanvas;
    }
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
