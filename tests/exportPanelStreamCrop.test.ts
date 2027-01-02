/**
 * The Export panel with a streamed COPC scan open: full resolution is offered,
 * an export reads the clip box from the file through the host, writes that
 * cloud with the scope and basis lines the read gave, and never builds the
 * display sample. A refusal and a cancel write nothing and say so.
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { FakeEl } from './helpers/exportPanelPillDomFake';

const cap = vi.hoisted(() => ({ converted: [] as Array<{ cloud: unknown; opts: Record<string, unknown> }> }));
vi.mock('../src/lazyChunks', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  loadConvertEngine: async () => ({
    convertCloud: (cloud: unknown, opts: Record<string, unknown>) => {
      cap.converted.push({ cloud, opts });
      return { file: null, report: { log: [{ level: 'error', message: 'stop here' }] } };
    },
    resolveExportDigests: async () => undefined,
  }),
}));

beforeAll(() => {
  (globalThis as unknown as { document: unknown }).document = {
    createElement: (tag: string) => new FakeEl(tag),
    createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
  };
  const g = globalThis as unknown as Record<string, unknown>;
  g.HTMLInputElement = class {};
  g.HTMLAnchorElement = class {};
});

const CLIP = { box: { min: [0, 0, 0], max: [1, 1, 1] }, mode: 'keep-inside', enabled: true } as const;
const BASIS = { pointCount: 5, statedCounts: { sourcePoints: 900, readPoints: null } };
const CROP = { pointCount: 5, declaredPointCount: 5, sourceOrigin: [0, 0, 0], sourceFormat: 'laz', metadata: {} };

async function panelWith(
  read: (clip: unknown, signal: AbortSignal, progress: (t: string) => void) => Promise<unknown>,
  spectral?: unknown,
  extra: Record<string, unknown> = {},
  streaming = true,
) {
  const { ExportPanel } = await import('../src/ui/ExportPanel');
  let snapshots = 0;
  const panel = new ExportPanel({
    getCloud: () => { snapshots++; return { pointCount: 3, sourceOrigin: [0, 0, 0], sourceFormat: 'laz', metadata: {} }; },
    summaryInfo: () => ({ pointCount: 3, hasRgb: false, hasGpsTime: false, crsName: null, hasWkt: false, classProvenance: 'source', ...(spectral ? { spectral } : {}) }),
    getResolvedSourceCrs: () => null,
    hasFullSource: () => false,
    isReduced: () => true,
    getFullCloud: async () => null,
    getActiveClip: () => CLIP,
    streamCrop: { sourceTotal: () => 900, read },
    exportMeasurements: async () => {},
    measurementCount: () => 0,
    ...extra,
  } as never);
  // The host marks a streamed scan open (openStreaming's enterStreamingInspectorMode).
  if (streaming) panel.setStreamingMode(true);
  const p = panel as unknown as {
    _fullRes: boolean; _export(): Promise<void>; _status: FakeEl; _fullResRow: FakeEl; _cropCancel: FakeEl; _cropAbort: AbortController | null; _renderFullResRow(): void;
  };
  return { p, snapshots: () => snapshots };
}

describe('Export panel, streamed COPC at full resolution', () => {
  it('offers full resolution and says it reads the clip box from the file', async () => {
    const { setClipOn } = await import('../src/render/clip/clipScope');
    const { p } = await panelWith(async () => ({ refusal: 'x' }));
    const hints = (): string[] => p._fullResRow.findByClass('olv-export-fullres-hint').map((h) => h.textContent);
    setClipOn('keep-inside');
    p._renderFullResRow();
    const box = p._fullResRow.findByClass('olv-export-fullres-box')[0] as unknown as { disabled: boolean };
    expect(box.disabled).toBe(false);
    expect(hints()).toEqual(['Tick this to read every point inside the clip box from the file.']);
    // Without a Keep inside clip box one short line says what is needed.
    setClipOn(null);
    p._renderFullResRow();
    expect(hints()).toEqual(['Needs a Keep inside clip box.']);
    // Ticked, the summary says it, so the row adds no second line.
    p._fullRes = true;
    p._renderFullResRow();
    expect(hints()).toEqual([]);
    // With a Keep inside clip box, ticked drops the tick prompt too.
    setClipOn('keep-inside');
    p._renderFullResRow();
    expect(hints()).toEqual([]);
    setClipOn(null);
    p._fullRes = false;
  });

  it('states in the summary what the read will take, or what it needs first', async () => {
    const { setClipOn } = await import('../src/render/clip/clipScope');
    const { p } = await panelWith(async () => ({ refusal: 'x' }));
    const q = p as unknown as { _summary: FakeEl; _summaryNote: FakeEl; refreshSummary(): void };
    p._fullRes = true;
    setClipOn(null);
    q.refreshSummary();
    expect(q._summary.textContent).toBe('Turn on a Keep inside clip box: full resolution of a streamed scan reads only the points inside it.');
    setClipOn('keep-outside');
    expect(q._summary.textContent).toBe('Set the clip box to Keep inside: full resolution of a streamed scan reads only the points inside it.');
    setClipOn('keep-inside');
    expect(q._summary.findByClass('olv-export-summary-line').map((l) => l.textContent)).toEqual([
      'Format: LAS 1.4',
      'Every point inside the clip box, counted as it is read from the file',
      'Point basis: full file, clipped',
    ]);
    // The display-view hint is for an unticked box; ticked, the read is the file's.
    expect(q._summaryNote.textContent).not.toMatch(/reduced display view/);
    setClipOn(null);
  });

  it('states the basis of a file streamed from disk, and says why nothing is written of one that was not read whole', async () => {
    const { setClipOn } = await import('../src/render/clip/clipScope');
    let hints: string[] = [];
    const lines = async (truncation: unknown): Promise<string[]> => {
      const { p } = await panelWith(async () => ({ refusal: 'x' }), undefined, { streamCrop: { sourceTotal: () => 100, wholeFile: () => true, truncation: () => truncation, read: async () => ({ refusal: 'x' }) } });
      const q = p as unknown as { _summary: FakeEl; refreshSummary(): void };
      q.refreshSummary();
      p._renderFullResRow();
      hints = p._fullResRow.findByClass('olv-export-fullres-hint').map((h) => h.textContent);
      return q._summary.findByClass('olv-export-summary-line').map((l) => l.textContent);
    };
    const [low, cut] = [{ read: 100, declared: 300, lowCount: true }, { read: 100, declared: 300 }];
    for (const [clip, which, whole] of [
      [null, 'Every point of the file', 'Point basis: full file'],
      ['keep-inside', 'Every point inside the clip box', 'Point basis: full file, clipped'],
      ['keep-outside', 'Every point outside the clip box', 'Point basis: full file, clipped'],
    ] as const) {
      setClipOn(clip);
      const head = ['Format: LAS 1.4', `${which}, read again from the file in parts`];
      expect(await lines(null)).toEqual([...head, whole]);
      // The export of such a file is refused, with or without a clip box.
      expect(await lines(low)).toEqual([
        'Nothing can be exported at full resolution: the header declares 100 points, but the file holds 300.',
        'Correct the point count in the header and open the file again.',
        'Point basis: truncated file (100 of 300 points read)',
      ]);
      expect(hints).toEqual([]);
      expect((await lines({ ...low, atLeast: true }))[0]).toBe('Nothing can be exported at full resolution: the header declares 100 points, but the file holds at least 300.');
      expect((await lines({ ...low, read: 1 }))[0]).toBe('Nothing can be exported at full resolution: the header declares 1 point, but the file holds 300.');
      expect(await lines(cut)).toEqual([
        'Nothing can be exported at full resolution: the file holds 100 of the 300 points its header declares.',
        'Open a complete copy of the file, or open this one in full to export it with the shortfall recorded.',
        'Point basis: truncated file (100 of 300 declared points read)',
      ]);
      expect(hints).toEqual([]);
    }
    setClipOn(null);
    // The shell hands the panel the truncation the stream carries.
    const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
    expect(main).toMatch(/streamCrop: \{.*wholeFile: .*truncation: \(\) => viewer\?\.streamingCloud\?\.truncation \?\? null, read: /);
  });

  it('with full resolution ticked, the reduced-copy caption names what the read from the file loses', async () => {
    const { setClipOn } = await import('../src/render/clip/clipScope');
    const spectral = { rgb: 'unknown', pointTime: true, extraBytes: 6, extraBytesFields: ['intensity_valid', 'rgb_valid', 'source_row_id'] };
    const { p } = await panelWith(async () => ({ refusal: 'x' }), spectral);
    const q = p as unknown as { _format: string; _spectralHint: FakeEl; refreshSummary(): void };
    setClipOn('keep-inside');
    q._format = 'xyz';
    p._fullRes = true;
    q.refreshSummary();
    expect(q._spectralHint.textContent).toBe(
      'RGB stored with more than 8 bits of detail is reduced to 8 bits; 6 extra bytes per point (LASF_Spec record 4: intensity_valid, rgb_valid, source_row_id) are not written; ' +
        'per-point GPS time is not written (LAS 1.2 and LAS 1.4 keep it). Unticked, the export is refused.',
    );
    // The display sample holds 8-bit display colours only, and says so.
    p._fullRes = false;
    q.refreshSummary();
    expect(q._spectralHint.textContent).toMatch(/^RGB is written from 8-bit display colours, not the stored 16-bit values; 6 extra bytes per point/);
    setClipOn(null);
  });

  it('when the RGB depth is the only loss, the caption says the refusal depends on the stored values', async () => {
    const { setClipOn } = await import('../src/render/clip/clipScope');
    const { streamedSpectral } = await import('../src/io/sourceSpectral');
    // Format 7 with no Extra Bytes and a GPS time range of 0 to 0: only the RGB depth is unknown.
    const spectral = streamedSpectral({ kind: 'copc', metadata: { header: { pointDataRecordFormat: 7, pointRecordLength: 36 }, info: { gpsTimeRange: [0, 0] } } });
    expect(spectral).toEqual({ rgb: 'unknown' });
    const { p } = await panelWith(async () => ({ refusal: 'x' }), spectral);
    const q = p as unknown as { _format: string; _spectralHint: FakeEl; refreshSummary(): void };
    setClipOn('keep-inside');
    q._format = 'xyz';
    p._fullRes = true;
    q.refreshSummary();
    expect(q._spectralHint.textContent).toBe(
      'RGB stored with more than 8 bits of detail is reduced to 8 bits. Unticked, the export is refused if the points read hold more than 8 bits of RGB detail.',
    );
    setClipOn(null);
  });

  it('with a clip on and no kept count, the display summary states no count and no size', async () => {
    const { setClipOn } = await import('../src/render/clip/clipScope');
    const { CLIP_NOT_COUNTED } = await import('../src/export/exportSummary');
    const { p } = await panelWith(async () => ({ refusal: 'x' }));
    const q = p as unknown as { _summary: FakeEl; refreshSummary(): void };
    p._fullRes = false;
    setClipOn('keep-inside');
    q.refreshSummary();
    const lines = q._summary.findByClass('olv-export-summary-line').map((l) => l.textContent);
    expect(lines[0]).toBe(CLIP_NOT_COUNTED);
    expect(lines[lines.length - 1]).toBe('Point basis: display sample, clipped');
    expect(lines.join(' ')).not.toMatch(/3 points|MiB|KiB/);
    // With the clip off the loaded count and size come back.
    setClipOn(null);
    expect(q._summary.findByClass('olv-export-summary-line')[0].textContent).toMatch(/^3 points, ~/);
  });

  it('with a clip on and no kept count, a fully loaded stream is the full file, clipped', async () => {
    const { setClipOn } = await import('../src/render/clip/clipScope');
    const { p } = await panelWith(async () => ({ refusal: 'x' }), undefined, { isReduced: () => false });
    const q = p as unknown as { _summary: FakeEl; refreshSummary(): void };
    p._fullRes = false;
    setClipOn('keep-inside');
    q.refreshSummary();
    const lines = q._summary.findByClass('olv-export-summary-line').map((l) => l.textContent);
    expect(lines[lines.length - 1]).toBe('Point basis: full file, clipped');
    setClipOn(null);
  });

  it('with a clip on and no kept count, the check\'s scope row says the count is known once written', async () => {
    const { setClipOn } = await import('../src/render/clip/clipScope');
    const { CLIP_NOT_COUNTED } = await import('../src/export/exportSummary');
    const health = {
      verdict: 'caution',
      rows: [{ label: 'Scan scope', value: 'Streamed-in part', tier: 'caution' }],
      blockers: [],
      items: [],
    };
    const { p } = await panelWith(async () => ({ refusal: 'x' }), undefined, { exportHealth: () => health });
    const q = p as unknown as { _health: FakeEl; _renderHealth(): void };
    const scopeValue = (): string => q._health.findByClass('olv-health-v').map((v) => v.textContent)[0];
    setClipOn('keep-inside');
    q._renderHealth();
    expect(scopeValue()).toBe(CLIP_NOT_COUNTED);
    // With the clip off the row states its own value.
    setClipOn(null);
    q._renderHealth();
    expect(scopeValue()).toBe('Streamed-in part');
  });

  it('a static scan whose clip count has not landed yet is not called uncounted', async () => {
    const { setClipOn } = await import('../src/render/clip/clipScope');
    const { CLIP_NOT_COUNTED } = await import('../src/export/exportSummary');
    const health = {
      // A caution row stays unfolded, so the rail's Details control is not touched.
      verdict: 'caution',
      rows: [{ label: 'Scan scope', value: 'Whole file', tier: 'caution' }],
      blockers: [],
      items: [],
    };
    // Opened without a remembered File: hasFullSource is false, but nothing streams.
    const { p } = await panelWith(async () => ({ refusal: 'x' }), undefined, { exportHealth: () => health, streamCrop: undefined }, false);
    const q = p as unknown as { _summary: FakeEl; _health: FakeEl; refreshSummary(): void; _renderHealth(): void };
    p._fullRes = false;
    // ClipPanel sets clipOn at once and the kept count after its debounce.
    setClipOn('keep-inside');
    q.refreshSummary();
    q._renderHealth();
    const lines = q._summary.findByClass('olv-export-summary-line').map((l) => l.textContent);
    expect(lines).not.toContain(CLIP_NOT_COUNTED);
    expect(lines[0]).toMatch(/^3 points, ~/);
    expect(q._health.findByClass('olv-health-v').map((v) => v.textContent)[0]).toBe('Whole file');
    setClipOn(null);
  });

  it('writes the cloud the read gave, with its scope and basis lines, and builds no display sample', async () => {
    cap.converted = [];
    const seen: unknown[] = [];
    const { p, snapshots } = await panelWith(async (clip, _signal, progress) => {
      seen.push(clip);
      progress('Reading crop inside the clip box: 1 of 2 nodes, 5 points kept.');
      return { cloud: CROP, scopeNote: 'Clipped: 5 of 900 points', pointBasis: 'Point basis: full file (900 points)', scopeBasis: BASIS };
    });
    p._fullRes = true;
    await p._export();
    expect(seen).toEqual([CLIP]);
    expect(cap.converted).toHaveLength(1);
    expect(cap.converted[0].cloud).toBe(CROP);
    expect(cap.converted[0].opts).toMatchObject({ scopeNote: 'Clipped: 5 of 900 points', pointBasis: 'Point basis: full file (900 points)', displaySample: null });
    // The selection history states the file's 900 points, not the crop's 5.
    expect(cap.converted[0].opts.scopeBasis).toBe(BASIS);
    expect(snapshots()).toBe(0);
    expect(p._cropCancel.classList.contains('olv-hidden')).toBe(true);
  });

  it('states whether the classes were changed from the crop itself, not from the scan on screen', async () => {
    const editedOf = async (cloud: unknown): Promise<unknown> => {
      cap.converted = [];
      const { p } = await panelWith(async () => ({ cloud, scopeNote: 's', pointBasis: 'b', scopeBasis: BASIS }), undefined, { hasClassEdits: () => false });
      p._fullRes = true;
      await p._export();
      return cap.converted[0].opts.classesEdited;
    };
    expect(await editedOf({ ...CROP, classificationProvenance: 'derived', classMark: {} })).toBe(true);
    expect(await editedOf({ ...CROP, classificationProvenance: 'cleared', classMark: {} })).toBe(true);
    // Control: the producer's own classes.
    expect(await editedOf({ ...CROP, classificationProvenance: 'source', classMark: {} })).toBe(false);
  });

  it('states a refusal and writes nothing', async () => {
    cap.converted = [];
    const { p } = await panelWith(async () => ({ refusal: 'The clip box keeps no points of this scan.' }));
    p._fullRes = true;
    await p._export();
    expect(p._status.textContent).toBe('The clip box keeps no points of this scan.');
    expect(cap.converted).toHaveLength(0);
  });

  it('shows Cancel while reading, and a cancel writes nothing', async () => {
    cap.converted = [];
    let visibleDuringRead = false;
    let panelRef: { _cropCancel: FakeEl; _cropAbort: AbortController | null } | null = null;
    const { p } = await panelWith((_clip, signal) => new Promise((_resolve, reject) => {
      visibleDuringRead = !panelRef!._cropCancel.classList.contains('olv-hidden');
      signal.addEventListener('abort', () => reject(new DOMException('cancelled', 'AbortError')));
      // What the Cancel button runs.
      panelRef!._cropAbort!.abort();
    }));
    panelRef = p;
    p._fullRes = true;
    await p._export();
    expect(visibleDuringRead).toBe(true);
    expect(p._status.textContent).toBe('Export cancelled. Nothing was written.');
    expect(cap.converted).toHaveLength(0);
    expect(p._cropCancel.classList.contains('olv-hidden')).toBe(true);
  });

  it('takes the display sample, as before, when full resolution is not ticked', async () => {
    const read = vi.fn();
    const { p, snapshots } = await panelWith(read);
    p._fullRes = false;
    await p._export();
    // The display sample is taken (this fake one is too thin to convert); the file is not read.
    expect(read).not.toHaveBeenCalled();
    expect(snapshots()).toBeGreaterThan(0);
  });
});

describe('Export panel, editable copy of the clip', () => {
  const row = async (extra: Record<string, unknown>): Promise<FakeEl> => {
    const { p } = await panelWith(async () => ({ refusal: 'x' }), undefined, extra);
    p._renderFullResRow();
    return p._fullResRow;
  };
  const host = (offered: boolean) => ({ offered: () => offered, open: () => {}, unsaved: () => null, save: () => {} });

  it('offers the copy under full resolution for a scan that can be copied', async () => {
    const button = (await row({ editableCopy: host(true) })).findByClass('olv-copy-open');
    expect(button.map((b) => b.textContent)).toEqual(['Open editable copy']);
  });

  it('keeps one button when the row is drawn again, so a question opened from it gives the focus back to it', async () => {
    let offered = true;
    const { p } = await panelWith(async () => ({ refusal: 'x' }), undefined, { editableCopy: { ...host(true), offered: () => offered } });
    const buttons = (): FakeEl[] => { p._renderFullResRow(); return p._fullResRow.findByClass('olv-copy-open'); };
    const [first] = buttons();
    expect(first).toBeDefined();
    const again = buttons();
    expect(again).toHaveLength(1);
    expect(again[0]).toBe(first);
    offered = false;
    expect(buttons()).toHaveLength(0);
    offered = true;
    expect(buttons()).toEqual([first]);
  });

  it('shows nothing for a scan that cannot be copied, or with no host', async () => {
    expect((await row({ editableCopy: host(false) })).findByClass('olv-copy-offer')).toHaveLength(0);
    expect((await row({})).findByClass('olv-copy-offer')).toHaveLength(0);
  });
});
