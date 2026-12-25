/** The packaged image layer is drawn once with its scan, however that scan was opened. */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReviewPanelOptions, SourceStatus } from '../src/ui/reviewPanel';

interface PanelRecord { opts: ReviewPanelOptions; sources: Array<[string, SourceStatus]>; restores: Array<[string, string | undefined]> }
const panels = vi.hoisted(() => [] as unknown[]);
vi.mock('../src/ui/reviewPanel', () => ({
  createReviewPanel: (opts: unknown) => {
    const rec = { opts, sources: [] as unknown[], restores: [] as unknown[] };
    panels.push(rec);
    return { element: { panel: panels.length }, setSource: (id: string, st: unknown) => rec.sources.push([id, st]), setRestore: (state: string, note?: string) => rec.restores.push([state, note]), dispose: () => {} };
  },
}));

import { openReviewPackageFile, type ReviewShell } from '../src/app/reviewPackageWiring';
import { serializeSession, type InspectionSession } from '../src/io/session';
import { assembleReviewPackage } from '../src/review/assemblePackage';
import { buildReviewPackage } from '../src/review/buildPackage';
import { sha256OfBytes } from '../src/io/heavy/sha256OfBytes';
import { rememberCloudFile } from '../src/io/sourceFiles';

beforeAll(() => { (globalThis as unknown as Record<string, unknown>).document = { body: { append: () => {} } }; });
beforeEach(() => { panels.length = 0; });
const settle = async (): Promise<void> => { for (let i = 0; i < 25; i++) await new Promise((r) => setTimeout(r, 5)); };
const scanBytes = new Uint8Array(4096).map((_, i) => (i * 13) % 251);
const tif = new Uint8Array([0x49, 0x49, 42, 0, 8, 0, 0, 0, 1, 2, 3]);

async function pack(kind: 'digest' | 'no digest' | 'remote'): Promise<File> {
  const session = serializeSession({
    upAxis: 'z', origin: [0, 0, 0], unitSystem: 'metric', views: [], measurements: [],
    annotations: [{ id: 'a1', title: 'Spall', type: 'issue', createdAt: 1, updatedAt: 1, localPosition: { x: 1, y: 2, z: 3 }, layerId: 'L1' }],
  } as unknown as Omit<InspectionSession, 'app' | 'kind' | 'version'>);
  const source = kind === 'digest' ? { sha256: await sha256OfBytes(scanBytes), file: new File([scanBytes], 'pier.laz') }
    : kind === 'no digest' ? { sha256: null, sha256Note: 'not computed', file: new File([scanBytes], 'pier.laz') }
      : { sha256: null, sha256Note: 'opened from a web address', remote: { address: 'https://example.test/pier.copc.laz', headFingerprint: 'a'.repeat(64) }, file: null };
  const { input } = await assembleReviewPackage({
    title: 'East pier', project: {}, createdAt: '2026-12-14T12:00:00.000Z', generator: { app: 'OpenLiDARViewer', version: '0.7.3', commit: 'abc1234' },
    sessionJson: session, findings: [{ id: 'a1', choice: { kind: 'snapshot' } }], sources: [{ id: 'L1', name: 'pier.laz', ...source }] as never,
    includeScans: false, report: null, overview: null, attachmentBlob: () => null as never, imageLayers: [{ name: 'ortho.tif', bytes: tif, opacity: 0.6 }],
  });
  const { blob } = await buildReviewPackage(input);
  return new File([blob], 'pier.olvreview');
}
function shellOf() {
  const shown: string[] = [];
  const imported: string[] = [];
  const toasts: string[] = [];
  const clouds = new Map<string, object>();
  const handleFile = async (f: File): Promise<void> => { const c = { name: f.name }; rememberCloudFile(c, f); clouds.set(`c${clouds.size}`, c); };
  const viewer: Record<string, unknown> = { clouds: () => [...clouds.keys()], getCloud: (id: string) => clouds.get(id), streamingCloud: null, annotate: { attachments: { put: () => {} }, select: () => {} } };
  const shell = {
    viewer, stableIdFor: () => 'L1', sessionJson: async () => ({ refused: 'unused' }), report: async () => [], measurementFigure: async () => [], heldComparison: () => null,
    handleFile, importSession: async (f: File) => { imported.push(f.name); return true; }, applyView: () => {}, savedViewFrom: () => 0, toast: (m: string) => toasts.push(m), setBusy: () => {},
    imageLayer: { held: async () => [], open: async (f: File, o: number) => { shown.push(`${f.name} at ${o}`); } },
  } as unknown as ReviewShell;
  return { shell, shown, imported, toasts, handleFile, viewer };
}
const last = (): PanelRecord => panels.at(-1) as PanelRecord;

describe('the image layer of a review package', () => {
  const file = (): File => new File([scanBytes], 'pier.laz');
  const drawn = ['ortho.tif at 0.6'];

  it('is drawn once when the scan is opened from the panel', async () => {
    const s = shellOf();
    await openReviewPackageFile(await pack('digest'), s.shell);
    last().opts.checkMyCopy('L1', file());
    await settle();
    expect(s.shown).toEqual(drawn);
  });

  it('is drawn with the findings when the scan was open before the package', async () => {
    const s = shellOf();
    await s.handleFile(file());
    await openReviewPackageFile(await pack('digest'), s.shell);
    last().opts.restoreFindings();
    await settle();
    expect(s.shown).toEqual(drawn);
  });

  it('is drawn with the findings when the package records no SHA-256', async () => {
    const s = shellOf();
    await openReviewPackageFile(await pack('no digest'), s.shell);
    last().opts.checkMyCopy('L1', file());
    await settle();
    last().opts.restoreFindings();
    await settle();
    expect(s.shown).toEqual(drawn);
  });

  it('is drawn when the scan is opened after the findings, with no SHA-256 recorded', async () => {
    const s = shellOf();
    await openReviewPackageFile(await pack('no digest'), s.shell);
    last().opts.restoreFindings();
    await settle();
    expect(s.shown).toEqual([]);
    last().opts.checkMyCopy('L1', file());
    await settle();
    expect(s.shown).toEqual(drawn);
  });

  it('is drawn with the findings on a remote scan', async () => {
    const s = shellOf();
    await openReviewPackageFile(await pack('remote'), s.shell);
    s.viewer.streamingCloud = { id: 's1', name: 'pier.copc.laz' };
    last().opts.restoreFindings();
    await settle();
    expect(s.shown).toEqual(drawn);
  });

  it('waits while no scan is open', async () => {
    const s = shellOf();
    await openReviewPackageFile(await pack('digest'), s.shell);
    last().opts.restoreFindings();
    await settle();
    expect(s.shown).toEqual([]);
  });
});
