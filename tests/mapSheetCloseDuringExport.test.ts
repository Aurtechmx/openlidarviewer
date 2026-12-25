/**
 * mapSheetCloseDuringExport.test.ts: closing the map sheet dialog (Escape or
 * the close button) while Export is building the sheet again means the user
 * changed their mind. Nothing downloads and none of the entered values are
 * kept for the next dialog.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { computeTerrainCore, contoursFromCore } from '../src/terrain/contour/analyseContours';
import type { AnalyseContoursResult, TerrainCoreParams } from '../src/terrain/contour/analyseContours';

vi.mock('../src/io/download', async () => (await import('./helpers/mapSheetDialogHarness')).downloadModuleMock());
vi.mock('../src/ui/Modal', async () => (await import('./helpers/mapSheetDialogHarness')).modalModuleMock());
vi.mock('../src/lazyChunks', async (orig) => (await import('./helpers/mapSheetDialogHarness')).lazyChunksWithoutPreview(orig as never));

import { FakeEl } from './helpers/analysePanelDom';
import { enabled, fire, installDialogListeners, recorded, settingsForm, slopePositions } from './helpers/mapSheetDialogHarness';

beforeAll(installDialogListeners);
// A browser in the United States: with nothing kept, the sheet opens on Letter.
beforeEach(() => { recorded.downloads.length = 0; recorded.modals.length = 0; vi.stubGlobal('navigator', { language: 'en-US', languages: ['en-US'] }); });
afterEach(() => { vi.unstubAllGlobals(); });

type Made = { ok: true; bytes: Uint8Array; fileName: string };
interface Internals {
  _openMapPdfDialog(b: unknown): void;
  _buildMapPdf(r: AnalyseContoursResult, o: unknown): Promise<Made>;
  _contourStyle: unknown;
}

async function panel(): Promise<Internals> {
  const { AnalysePanel } = await import('../src/ui/AnalysePanel');
  const p = new AnalysePanel({
    getActiveScanId: () => 'scan-a', getExportBasename: () => 'river',
    getMapContext: () => ({ worldOrigin: { x: 0, y: 0, z: 0 }, linearUnit: 'metre' as const, verticalUnitToMetres: 1 }),
  });
  const params: TerrainCoreParams = { cellSizeM: 1, crs: 'EPSG:32610', verticalUnitToMetres: 1 };
  p.update(contoursFromCore(computeTerrainCore(slopePositions(), params), { intervalM: 0.5 }));
  const live = p as unknown as Internals;
  live._buildMapPdf = async () => ({ ok: true, bytes: new Uint8Array([1]), fileName: 'map.pdf' });
  return live;
}

function open(p: Internals) {
  p._openMapPdfDialog(new FakeEl('button'));
  const rec = recorded.modals.at(-1)!;
  const body = rec.body as FakeEl;
  const inputs = body.findByClass('olv-modal-input') as Array<FakeEl & { value: string; placeholder?: string }>;
  const selects = inputs.filter((n) => n.tagName.toLowerCase() === 'select');
  const sheet = selects.find((s) => s.children.some((o) => (o as unknown as { value: string }).value === 'a3'))!;
  return {
    rec, body,
    go: (rec.footer as FakeEl).findByText('Export PDF')[0]!,
    notes: inputs.find((n) => n.tagName.toLowerCase() === 'textarea')!,
    prepared: inputs.find((n) => n.placeholder?.startsWith('Name or organisation'))!,
    sheet,
    sheetPicked: () => (sheet.children.find((o) => (o as unknown as { selected?: boolean }).selected) as unknown as { value: string } | undefined)?.value,
  };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
}

describe('map sheet dialog closed while Export builds the sheet', () => {
  it('downloads nothing and keeps none of the entered values', async () => {
    const p = await panel();
    const d = open(p);
    const generated = d.notes.value;
    expect(d.sheetPicked()).toBe('letter');
    d.prepared.value = 'Field crew 7';
    d.notes.value = 'Bank survey, phase 2';
    d.sheet.value = 'a3';
    fire(settingsForm(d.body), 'input');
    await new Promise((r) => setTimeout(r, 10));
    await enabled(d.go);
    expect((d.go as unknown as { disabled: boolean }).disabled).toBe(false);
    const styleBefore = p._contourStyle;

    // Export's own build waits until the dialog has been closed.
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    p._buildMapPdf = async () => { await gate; return { ok: true, bytes: new Uint8Array([1]), fileName: 'map.pdf' }; };
    fire(d.go, 'click');
    await settle();
    // Escape and the close button both close the dialog this way.
    d.rec.close();
    release();
    await settle();

    expect(recorded.downloads).toEqual([]);
    expect(d.rec.closed).toBe(1);
    expect(p._contourStyle).toBe(styleBefore);
    const again = open(p);
    expect(again.prepared.value).toBe('');
    expect(again.notes.value).toBe(generated);
    expect(again.sheetPicked()).toBe('letter');
  }, 20_000);
});

describe('report series dialog closed while its pages are made', () => {
  it('stops the pages and downloads nothing', async () => {
    vi.stubGlobal('HTMLInputElement', class { readonly inert = true; });
    const { openReportSeriesDialog } = await import('../src/ui/reportSeriesDialog');
    const { triggerDownload } = await import('../src/io/download');
    let release!: () => void;
    let signal: AbortSignal | undefined;
    openReportSeriesDialog({
      scanLabel: 'river', notes: [], methodPage: null, onScanChange: () => () => {},
      items: [{ id: 'a', title: 'Scour', kind: 'finding', displays: [{ value: 'plan', label: 'Map' }], unavailable: null, note: false, position: false, attachments: 0 }],
      build: async (_choices, hooks) => {
        signal = hooks.signal;
        await new Promise<void>((r) => { release = r; });
        return { state: 'ready', notes: [], bytes: new Uint8Array([1]), plan: { items: [], pages: [], exceptions: [], revisedDenominator: null, estimatedBytes: 0 } };
      },
      save: (bytes, title) => { triggerDownload(new Blob([bytes as BlobPart]), title); return { name: title }; },
    });
    const rec = recorded.modals.at(-1)!;
    const save = (rec.footer as FakeEl).findByText('Export PDF')[0]!;
    await settle();
    rec.close();
    release();
    await settle();
    fire(save, 'click');
    expect(signal!.aborted).toBe(true);
    expect(recorded.downloads).toEqual([]);
  }, 20_000);
});
