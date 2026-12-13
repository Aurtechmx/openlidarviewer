/**
 * mapSheetDialogLayout.test.ts: the map sheet dialog shows the choices most
 * sheets need and folds the rest under one line; it opens on the paper last
 * exported on this device, else on the paper of the browser's region; a
 * Remember box keeps Prepared by; and while Export waits for the page, the
 * line beside it says so.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { computeTerrainCore, contoursFromCore } from '../src/terrain/contour/analyseContours';
import type { AnalyseContoursResult, TerrainCoreParams } from '../src/terrain/contour/analyseContours';

vi.mock('../src/io/download', async () => (await import('./helpers/mapSheetDialogHarness')).downloadModuleMock());
vi.mock('../src/ui/Modal', async () => (await import('./helpers/mapSheetDialogHarness')).modalModuleMock());
// A stand-in renderer, so the line beside Export is not taken by "The preview could not load".
vi.mock('../src/lazyChunks', async (orig) => {
  const { FakeEl: El } = await import('./helpers/analysePanelDom');
  return {
    ...(await orig<Record<string, unknown>>()),
    loadPdfPreviewPane: async () => ({
      createPdfPreviewPane: () => ({ element: new El('div'), show: async () => {}, say: () => {}, fail: () => {}, dispose: () => {} }),
    }),
  };
});

import { FakeEl } from './helpers/analysePanelDom';
import { enabled, fire, installDialogListeners, recorded, settingsForm, slopePositions } from './helpers/mapSheetDialogHarness';
import { rememberCompany, rememberedCompany } from '../src/ui/companyStore';
import { setCompanyDetails } from '../src/model/deliverableFields';

const disk = new Map<string, string>();
const storage = {
  getItem: (k: string) => disk.get(k) ?? null,
  setItem: (k: string, v: string) => { disk.set(k, String(v)); },
  removeItem: (k: string) => { disk.delete(k); },
};
const region = (...languages: string[]) => vi.stubGlobal('navigator', { language: languages[0], languages });

beforeAll(installDialogListeners);
beforeEach(() => {
  recorded.downloads.length = 0; recorded.modals.length = 0; disk.clear(); setCompanyDetails({});
  vi.stubGlobal('localStorage', storage); region('en-US');
});
afterEach(() => { vi.unstubAllGlobals(); });

type Field = FakeEl & { value: string; checked?: boolean; open?: boolean; placeholder?: string; disabled: boolean };
interface Internals {
  _openMapPdfDialog(b: unknown): void;
  _buildMapPdf(r: AnalyseContoursResult, o: unknown): Promise<{ ok: true; bytes: Uint8Array; fileName: string }>;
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

const labels = (n: FakeEl): string[] => n.findByClass('olv-modal-label').map((l) => l.ownText);
const picked = (s: FakeEl): string | undefined => (s.children.find((o) => (o as unknown as { selected?: boolean }).selected) as unknown as { value: string } | undefined)?.value;
const hasOption = (v: string) => (s: FakeEl): boolean => s.children.some((o) => (o as unknown as { value: string }).value === v);

function open(p: Internals) {
  p._openMapPdfDialog(new FakeEl('button'));
  const rec = recorded.modals.at(-1)!;
  const form = settingsForm(rec.body as FakeEl);
  const footer = rec.footer as FakeEl;
  const inputs = form.findByClass('olv-modal-input') as Field[];
  const selects = inputs.filter((n) => n.tagName.toLowerCase() === 'select');
  const remember = form.findByText('Remember on this device')[0]?.parent?.children.find((c) => c.tagName === 'input') as Field | undefined;
  return {
    rec, form, footer, remember,
    go: footer.findByText('Export PDF')[0]! as Field,
    pending: footer.findByClass('olv-sp-pending')[0],
    prepared: inputs.find((n) => n.placeholder?.startsWith('Name or organisation'))!,
    sheet: selects.find(hasOption('a3'))!,
    orientation: selects.find(hasOption('landscape'))!,
    background: selects.find(hasOption('white-lines'))!,
    style: selects.find(hasOption('classic'))!,
    fold: form.findByText('More options')[0]?.parent as Field | undefined,
    /** Cancel: the panel opens one map sheet dialog at a time. */
    close: () => fire(footer.findByText('Cancel')[0]!, 'click'),
    /** A change the preview is told of, as typing tells it, then Export once the page is shown. */
    export: async () => {
      fire(form, 'input');
      await new Promise((r) => setTimeout(r, 10));
      await enabled(footer.findByText('Export PDF')[0]!);
      fire(footer.findByText('Export PDF')[0]!, 'click');
      for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
    },
  };
}

describe('map sheet dialog layout', () => {
  it('folds orientation, contour style, file name and the include boxes under one closed line', async () => {
    const d = open(await panel());
    expect(d.fold?.tagName).toBe('details');
    expect(d.fold!.open).toBeFalsy();
    expect(labels(d.fold!)).toEqual(['Orientation', 'Contour style', 'File name', 'Include annotations', 'Include measurements']);
    const shown = d.form.children.find((c) => c.className === 'olv-modal-grid')!;
    expect(labels(shown)).toEqual(['Title', 'Prepared by', 'Project / Notes', 'Sheet style', 'Background', 'Paper', 'Contour interval']);
    // Beside Technical details, not inside it.
    const technical = d.form.findByText('Technical details')[0]!.parent!;
    expect(d.fold!.parent).toBe(technical.parent);
    expect(d.form.children.indexOf(d.fold!)).toBeLessThan(d.form.children.indexOf(technical));
  });
});

describe('map sheet paper', () => {
  it('with nothing kept, opens on A4 outside the United States and Canada, and on Letter there', async () => {
    region('en-GB', 'en');
    const p = await panel();
    let d = open(p);
    expect(picked(d.sheet)).toBe('a4');
    d.close();
    region('fr-CA');
    d = open(p);
    expect(picked(d.sheet)).toBe('letter');
    d.close();
    region('en-US');
    d = open(p);
    expect(picked(d.sheet)).toBe('letter');
    // No orientation kept: Auto, which turns the page to the larger map.
    expect(picked(d.orientation)).toBe('auto');
    expect(picked(d.background)).toBe('tinted');
  });

  it('opens on the paper last exported, as this device keeps it', async () => {
    region('en-GB');
    const p = await panel();
    let d = open(p);
    d.sheet.value = 'a3';
    d.orientation.value = 'landscape';
    d.background.value = 'white';
    await d.export();
    expect(recorded.downloads).toHaveLength(1);
    expect(JSON.parse(disk.get('olv.mapSheet.paper:v1')!)).toEqual({ sheet: 'a3', orientation: 'landscape', background: 'white' });
    d = open(p);
    expect([picked(d.sheet), picked(d.orientation), picked(d.background)]).toEqual(['a3', 'landscape', 'white']);
    d.close();
    // What the device keeps is read each time the dialog opens, as after a page load.
    disk.set('olv.mapSheet.paper:v1', JSON.stringify({ sheet: 'letter', orientation: 'landscape' }));
    d = open(p);
    expect([picked(d.sheet), picked(d.orientation)]).toEqual(['letter', 'landscape']);
  });

  it('a dialog closed without Export keeps nothing', async () => {
    const p = await panel();
    const d = open(p);
    d.sheet.value = 'a3';
    d.close();
    expect(disk.has('olv.mapSheet.paper:v1')).toBe(false);
    expect(picked(open(p).sheet)).toBe('letter');
  });
});

describe('map sheet background', () => {
  it('is offered for the Light style only, and says why when it is off', async () => {
    const d = open(await panel());
    expect(d.background.children.map((o) => (o as unknown as { textContent: string }).textContent)).toEqual(['Tinted', 'White', 'White, lines only']);
    expect(d.background.disabled).toBe(false);
    for (const style of ['dark', 'classic']) {
      d.style.value = style;
      fire(d.style, 'change');
      expect(d.background.disabled, style).toBe(true);
      expect((d.background as unknown as { title: string }).title).toMatch(/Light style only/);
    }
    d.style.value = 'light';
    fire(d.style, 'change');
    expect(d.background.disabled).toBe(false);
  });

  it('reaches the sheet with the orientation chosen', async () => {
    const p = await panel();
    const seen: Array<{ background?: string; orientation?: string }> = [];
    p._buildMapPdf = async (_r, o) => { seen.push(o as never); return { ok: true, bytes: new Uint8Array([1]), fileName: 'map.pdf' }; };
    const d = open(p);
    d.background.value = 'white-lines';
    d.orientation.value = 'auto';
    await d.export();
    expect(seen.at(-1)).toMatchObject({ background: 'white-lines', orientation: 'auto' });
  });
});

describe('map sheet Remember box for Prepared by', () => {
  it('ticked keeps Prepared by on this device beside the kept company; unticked forgets it', async () => {
    rememberCompany({ company: 'Kept Co' });
    const p = await panel();
    let d = open(p);
    expect(d.prepared.value).toBe('Kept Co');
    expect(d.remember!.checked).toBe(false);
    d.prepared.value = 'Field crew 7';
    d.remember!.checked = true;
    await d.export();
    expect(rememberedCompany()).toEqual({ company: 'Kept Co', preparedBy: 'Field crew 7' });
    d = open(p);
    expect(d.prepared.value).toBe('Field crew 7');
    expect(d.remember!.checked).toBe(true);
    d.remember!.checked = false;
    await d.export();
    expect(rememberedCompany()).toEqual({ company: 'Kept Co' });
  });
});

describe('map sheet Remember box, beside the settings', () => {
  it('is not a setting of the sheet, so ticking it leaves the preview and Export as they are', async () => {
    const d = open(await panel());
    expect(d.remember!.dataset.spIgnore).toBe('');
  });
});

describe('map sheet note beside Export', () => {
  it('says the page is updating while Export waits, and clears once the page is ready', async () => {
    const d = open(await panel());
    expect(d.pending).toBeDefined();
    expect(d.pending!.attrs.role).toBe('status');
    await enabled(d.go);
    expect(d.pending!.textContent).toBe('');
    fire(d.form, 'input');
    expect(d.go.disabled).toBe(true);
    expect(d.pending!.textContent).toBe('Updating the page…');
    await enabled(d.go);
    expect(d.go.disabled).toBe(false);
    expect(d.pending!.textContent).toBe('');
  });
});
