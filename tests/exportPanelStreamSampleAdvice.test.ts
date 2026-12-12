/**
 * A reduced view with no file to read in full (a partly streamed COPC or EPT
 * scan) exports its display sample. The Export panel then says so, and does
 * not tell the user to tick Convert at full resolution: ticking cannot re-read
 * the whole file of a stream. A local file keeps the advice, since ticking it
 * there re-reads every point.
 *
 * A LAS or LAZ file streamed from disk (its preview sample or its built index)
 * has no points the writers can read. The panel says so in the summary and on
 * Export, and writes nothing.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { PointCloud } from '../src/model/PointCloud';
import { buildExportSummary, displaySampleStatus, REDUCED_VIEW_NOTE } from '../src/export/exportSummary';
import { STREAMED_FROM_DISK_NO_EXPORT, pointExportRefusalOf } from '../src/ui/ExportPanel';
import { installFakeDom, exportNote, exportStatus, pickFormat, pressExport, type FakeEl } from './helpers/exportPanelHarness';

const downloads = vi.hoisted(() => [] as string[]);
vi.mock('../src/io/download', () => ({
  downloadBytes: (filename: string) => { downloads.push(filename); },
  triggerDownload: () => { /* unused here */ },
}));

beforeAll(installFakeDom);

const TICK_ADVICE = /tick .*full resolution/i;

function sampleCloud(): PointCloud {
  return new PointCloud({
    positions: Float32Array.from([0, 0, 0, 10, 20, 1, 30, 40, 2]),
    origin: [500000, 4000000, 100],
    sourceFormat: 'las',
    name: 'reduced.las',
  });
}

async function panel(hasFullSource: boolean, streaming: boolean): Promise<FakeEl> {
  const { ExportPanel } = await import('../src/ui/ExportPanel');
  const cloud = sampleCloud();
  const p = new ExportPanel({
    getCloud: () => cloud,
    hasFullSource: () => hasFullSource,
    isReduced: () => true,
    getFullCloud: () => Promise.resolve(null),
  });
  if (streaming) p.setStreamingMode(true);
  const root = p.element as unknown as FakeEl;
  // LAS 1.2 writes a scan with no known CRS; LAS 1.4 would refuse it.
  pickFormat(root, 'LAS 1.2');
  return root;
}

function fullResBox(root: FakeEl): FakeEl {
  const label = root.findByClass('olv-export-fullres-label').find((l) => l.textContent.includes('Convert at full resolution'));
  expect(label, 'full-resolution row missing').toBeDefined();
  return label!.children[0];
}

describe('the reduced-view note in the export summary', () => {
  it('names the full-resolution tick only when the whole file can be read again', () => {
    const base = { pointCount: 3, format: 'las' as const, crsMode: 'keep' as const, viewDecimated: true };
    const info = (wholeFileReread?: boolean): string[] =>
      buildExportSummary({ ...base, wholeFileReread }).warnings.filter((w) => w.level === 'info').map((w) => w.message);
    expect(info(true)).toEqual([`${REDUCED_VIEW_NOTE} Tick "convert at full resolution" to write the whole scan.`]);
    expect(info(false)).toEqual([REDUCED_VIEW_NOTE]);
    expect(info(undefined)).toEqual([REDUCED_VIEW_NOTE]);
  });

  it('the post-export status names the tick only when the whole file can be read again', () => {
    expect(displaySampleStatus({ held: 3, source: 9 }, true))
      .toBe(' · display sample of 9 source points; tick Convert at full resolution to export every point');
    expect(displaySampleStatus({ held: 3, source: 9 }, false)).toBe(' · display sample of 9 source points');
    expect(displaySampleStatus({ held: 3, source: null }, false)).toBe(' · display sample');
  });
});

describe('Export panel: a reduced stream with no file to read in full', () => {
  it('disables the full-resolution box and gives no advice to tick it, before or after an export', async () => {
    const root = await panel(false, true);
    expect(fullResBox(root).disabled).toBe(true);
    const note = exportNote(root).textContent;
    expect(note).toBe(REDUCED_VIEW_NOTE);
    expect(note).not.toMatch(TICK_ADVICE);
    expect(root.findByClass('olv-export-summary-line').map((l) => l.textContent)).toContain('Point basis: display sample (3 points)');

    downloads.length = 0;
    await pressExport(root);
    expect(downloads).toEqual(['reduced-sample.las']);
    const status = exportStatus(root).textContent;
    expect(status).toMatch(/display sample/);
    expect(status).not.toMatch(TICK_ADVICE);
  });

  it('a reduced local file keeps the advice, since ticking re-reads every point', async () => {
    const root = await panel(true, false);
    expect(fullResBox(root).disabled).toBe(false);
    expect(exportNote(root).textContent).toMatch(TICK_ADVICE);

    downloads.length = 0;
    await pressExport(root);
    expect(downloads).toEqual(['reduced-sample.las']);
    expect(exportStatus(root).textContent).toMatch(/tick Convert at full resolution to export every point/);
  });
});

describe('Export panel: a stream with no points to write', () => {
  const summary = { pointCount: 160000, hasRgb: false, hasGpsTime: false, crsName: null, hasWkt: false, classProvenance: 'none' as const };

  async function streamPanel(refusal: string | null, withHealth = false): Promise<FakeEl> {
    const { ExportPanel } = await import('../src/ui/ExportPanel');
    const { buildExportHealth } = await import('../src/intelligence/scanStory');
    const p = new ExportPanel({
      summaryInfo: () => summary,
      getCloud: () => null,
      hasFullSource: () => false,
      isReduced: () => true,
      getFullCloud: () => Promise.resolve(null),
      pointExportRefusal: () => refusal,
      ...(withHealth ? { exportHealth: () => buildExportHealth({ pointCount: 160000 }) } : {}),
    });
    p.setStreamingMode(true);
    const root = p.element as unknown as FakeEl;
    pickFormat(root, 'LAS 1.2');
    p.refresh();
    return root;
  }

  it('a clip on a stream it cannot export promises no count once the file is written', async () => {
    const { CLIP_NOT_COUNTED } = await import('../src/export/exportSummary');
    const { setClipOn, setClipScope } = await import('../src/render/clip/clipScope');
    setClipScope(null);
    setClipOn('keep-inside');
    try {
      const refused = await streamPanel(STREAMED_FROM_DISK_NO_EXPORT, true);
      expect(refused.textContent).not.toContain(CLIP_NOT_COUNTED);
      expect(refused.textContent).toContain(STREAMED_FROM_DISK_NO_EXPORT);
      // A stream it can export still says the count comes with the file.
      const allowed = await streamPanel(null, true);
      expect(allowed.textContent).toContain(CLIP_NOT_COUNTED);
    } finally {
      setClipOn(null);
    }
  });

  it('refuses a file streamed from disk: no file, and no word about full resolution', () => {
    expect(pointExportRefusalOf({ kind: 'tiles' }, null)).toBe(STREAMED_FROM_DISK_NO_EXPORT);
    expect(pointExportRefusalOf({ kind: 'copc' }, null)).toBeNull();
    expect(pointExportRefusalOf({ kind: 'ept' }, null)).toBeNull();
    expect(pointExportRefusalOf({ kind: '3dtiles' }, null)).toBeNull();
    expect(pointExportRefusalOf({ kind: 'tiles' }, 'scan-1')).toBeNull();
    expect(pointExportRefusalOf(null, null)).toBeNull();
  });

  it('shows the refusal as the summary and writes nothing on Export', async () => {
    const root = await streamPanel(STREAMED_FROM_DISK_NO_EXPORT);
    const lines = root.findByClass('olv-export-summary-line').map((l) => l.textContent);
    expect(lines).toEqual([STREAMED_FROM_DISK_NO_EXPORT]);
    expect(lines.join(' ')).not.toMatch(/Point basis/);

    downloads.length = 0;
    await pressExport(root);
    expect(downloads).toEqual([]);
    const status = exportStatus(root).textContent;
    expect(status).toBe(`${STREAMED_FROM_DISK_NO_EXPORT} Nothing was written.`);
    expect(status).not.toMatch(/full resolution/i);
  });

  it('does not name a full-resolution read it never tried when there is nothing to write', async () => {
    const root = await streamPanel(null);
    downloads.length = 0;
    await pressExport(root);
    expect(downloads).toEqual([]);
    const status = exportStatus(root).textContent;
    expect(status).not.toMatch(/full resolution/i);
    expect(status).toMatch(/Nothing was written/);
  });
});
