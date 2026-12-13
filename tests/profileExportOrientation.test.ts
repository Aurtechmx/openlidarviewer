/**
 * profileExportOrientation.test.ts: the profile export dialog offers the
 * sheet's orientation and, for the Light style, its page background. Both are
 * passed to the sheet, kept for the next export of the tab, and disabled with
 * the reason while the style cannot use them.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => ({ modals: [] as Array<{ body: unknown; footer: unknown; close: () => void }>, writes: 0, langNotes: [] as string[] }));
vi.mock('../src/ui/Modal', async () => {
  const { FakeEl } = await import('./helpers/liveFakeDom');
  return {
    openModal: (o: { body: unknown; footer: unknown; onClose?: () => void }) => {
      let shut = false;
      const rec = { body: o.body, footer: o.footer, close: () => { if (!shut) { shut = true; o.onClose?.(); } } };
      h.modals.push(rec);
      return { element: new FakeEl('div'), close: rec.close };
    },
  };
});
// No PDF renderer in a test DOM: the preview falls back to Export saving the sheet built.
vi.mock('../src/lazyChunks', async (orig) => ({ ...(await orig<typeof import('../src/lazyChunks')>()), loadPdfPreviewPane: () => Promise.reject(new Error('no renderer in tests')) }));
vi.mock('../src/ui/companyStore', () => ({ rememberedCompany: () => null, rememberCompany: () => { h.writes++; return true; } }));
vi.mock('../src/ui/exportLanguageControl', async () => {
  const { FakeEl } = await import('./helpers/liveFakeDom');
  return { exportLanguageControl: (note: string) => { h.langNotes.push(note); return new FakeEl('div'); } };
});
vi.mock('../src/ui/sheetStyleControl', async () => {
  const { FakeEl } = await import('./helpers/liveFakeDom');
  return { sheetStyleControl: () => new FakeEl('div') };
});

import { FakeEl, installLiveFakeDom } from './helpers/liveFakeDom';
import { setCompanyDetails, setJobDetails } from '../src/model/deliverableFields';
import { setSheetStyle } from '../src/export/sheetKit/sessionStyle';
import { openProfileExportDialog, type ProfileExportChoice, type ProfileExportDialogInput } from '../src/ui/profileExportDialog';

beforeAll(() => {
  installLiveFakeDom();
  (FakeEl.prototype as unknown as { prepend(...k: FakeEl[]): void }).prepend = function (this: FakeEl, ...k: FakeEl[]) { for (const n of k) this.insertBefore(n, this.firstChild); };
});
beforeEach(() => { setCompanyDetails({}); setJobDetails({}); h.writes = 0; });

type Box = FakeEl & { value: string };

function open(owner: object, over: Partial<ProfileExportDialogInput> = {}, run: (c: ProfileExportChoice) => Promise<void> = async () => {}) {
  void openProfileExportDialog({
    profileName: 'Profile 1', scanName: 'scan', lengthM: 50, unitSystem: 'metric', fields: {}, defaultFileName: 'a.pdf', draftOwner: owner, ...over,
  }, { build: async () => ({ bytes: new Uint8Array([1]), notes: [] }), save: async (_b, c) => run(c) });
  const m = h.modals.at(-1)!;
  const body = m.body as FakeEl, footer = m.footer as FakeEl;
  const byLabel = (label: string): Box => {
    const l = body.find((e) => e.tagName === 'label' && e.ownText === label)!;
    return body.find((e) => e.id === l.attrs.for)! as Box;
  };
  const button = (text: string): FakeEl => [body, footer].flatMap((r) => r.findAll((e) => e.tagName === 'button' && e.ownText === text))[0]!;
  return {
    body, byLabel, button, close: m.close,
    cell: (name: string): Box | undefined => body.find((e) => e.attrs['aria-label'] === name) as Box | undefined,
    held: (): string | undefined => body.querySelector('.olv-pe-held')?.textContent,
    logo: (): FakeEl => body.querySelector('.olv-pe-logo')!,
    addMark: (chainage: string, text: string): void => {
      button('Add a marked point').fire('click');
      const rows = body.findAll((e) => /^Chainage, marked point/.test(e.attrs['aria-label'] ?? '')).length;
      (body.find((e) => e.attrs['aria-label'] === `Chainage, marked point ${rows}`) as Box).value = chainage;
      (body.find((e) => e.attrs['aria-label'] === `Text, marked point ${rows}`) as Box).value = text;
    },
    /** Export once the preview holds a sheet of the settings typed. */
    export: async (): Promise<void> => {
      const go = button('Export PDF');
      // The settings were typed straight into the boxes, so tell the preview, then let it build.
      body.querySelector('.olv-modal-form')!.fire('input');
      await new Promise((r) => setTimeout(r, 10));
      for (let i = 0; i < 100 && (go as FakeEl & { disabled: boolean }).disabled; i++) await new Promise((r) => setTimeout(r, 20));
      go.fire('click');
      for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
    },
  };
}

const line = (d: FakeEl): string => d.find((s) => s.tagName === 'summary' && /^Output/.test(s.ownText))!.ownText;
const options = (s: FakeEl): string[] => s.findAll((e) => e.tagName === 'option').map((o) => o.ownText);

describe('the profile export dialog orientation and background', () => {
  beforeEach(() => setSheetStyle('light'));

  it('offers Auto, Portrait and Landscape, opening on Auto', () => {
    const d = open({});
    expect(options(d.byLabel('Orientation'))).toEqual(['Auto', 'Portrait', 'Landscape']);
    expect(d.byLabel('Orientation').value).toBe('auto');
  });

  it('offers the Light background choices, opening on Tinted', () => {
    const d = open({});
    expect(options(d.byLabel('Background'))).toEqual(['Tinted', 'White', 'White, lines only']);
    expect(d.byLabel('Background').value).toBe('tinted');
  });

  it('passes both to the sheet and opens the next dialog on them', async () => {
    const got: ProfileExportChoice[] = [];
    const d = open({}, {}, async (c) => { got.push(c); });
    d.byLabel('Orientation').value = 'portrait';
    d.byLabel('Background').value = 'white-lines';
    await d.export();
    expect(got.at(-1)?.orientation).toBe('portrait');
    expect(got.at(-1)?.background).toBe('white-lines');
    const next = open({});
    expect(next.byLabel('Orientation').value).toBe('portrait');
    expect(next.byLabel('Background').value).toBe('white-lines');
    next.byLabel('Orientation').value = 'auto';
    next.byLabel('Background').value = 'tinted';
    await next.export();
  });

  it('names a portrait or landscape choice on the Output line', () => {
    const d = open({});
    d.byLabel('Orientation').value = 'portrait';
    d.body.querySelector('.olv-modal-form')!.fire('change');
    expect(line(d.body)).toBe('Output: Light · A3 portrait · metres');
    d.byLabel('Orientation').value = 'auto';
    d.body.querySelector('.olv-modal-form')!.fire('change');
    expect(line(d.body)).toBe('Output: Light · A3 · metres');
  });

  it('disables both for Classic, saying why', () => {
    setSheetStyle('classic');
    const d = open({});
    const o = d.byLabel('Orientation') as Box & { disabled: boolean; title: string };
    const b = d.byLabel('Background') as Box & { disabled: boolean; title: string };
    expect(o.disabled).toBe(true);
    expect(o.title).toBe('Classic is a fixed A3 landscape drawing.');
    expect(b.disabled).toBe(true);
    expect(b.title).toMatch(/Light style only/);
  });

  it('disables the background for Dark, keeping the orientation', () => {
    setSheetStyle('dark');
    const d = open({});
    expect((d.byLabel('Orientation') as Box & { disabled: boolean }).disabled).toBe(false);
    expect((d.byLabel('Background') as Box & { disabled: boolean }).disabled).toBe(true);
  });
});
