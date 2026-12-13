/**
 * profileExportOutputFold.test.ts: the profile export dialog keeps the title
 * in view and folds Output under one line that says the style, the paper and
 * the units. Unverified units are said beside Export, where the fold cannot
 * hide them.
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

const fold = (body: FakeEl, title: RegExp): (FakeEl & { open: boolean }) | undefined =>
  body.find((e) => e.tagName === 'details' && title.test(e.find((s) => s.tagName === 'summary')?.ownText ?? '')) as (FakeEl & { open: boolean }) | undefined;
const line = (d: FakeEl): string => d.find((s) => s.tagName === 'summary')!.ownText;

describe('the profile export dialog Output fold', () => {
  it('starts closed and names the style, paper and units on its line, while the sheet with the title stays open', () => {
    const d = open({});
    const out = fold(d.body, /^Output/)!;
    expect(out.open).toBe(false);
    expect(line(out)).toBe('Output: Light · A3 · metres');
    expect(fold(d.body, /^Sheet$/)!.open).toBe(true);
  });

  it('follows a change of paper or units', () => {
    const d = open({});
    d.byLabel('Paper').value = 'tabloid';
    d.byLabel('Units').value = 'imperial';
    d.body.querySelector('.olv-modal-form')!.fire('change');
    expect(line(fold(d.body, /^Output/)!)).toBe('Output: Light · Tabloid · feet');
  });

  it('says unverified units beside Export', () => {
    const d = open({}, { unitSystem: 'unverified' });
    const footer = h.modals.at(-1)!.footer as FakeEl;
    const limit = footer.find((e) => e.hasClass('olv-modal-limit'));
    expect(limit?.textContent).toMatch(/units are not verified/i);
    expect(line(fold(d.body, /^Output/)!)).toBe('Output: Light · A3 · source units (unverified)');
  });

  it('says under the language choice which sheets follow it, and that translations are drafts', () => {
    open({});
    expect(h.langNotes.at(-1)).toBe('The Light and Dark sheets follow this language. Classic is in English. Translations are drafts until reviewed.');
  });

  it('says nothing about units beside Export when they are known', () => {
    open({});
    const footer = h.modals.at(-1)!.footer as FakeEl;
    expect(footer.find((e) => e.hasClass('olv-modal-limit'))).toBeUndefined();
  });
});

describe('the profile export dialog Remember box', () => {
  it('is not a setting of the sheet, so ticking it leaves the preview and Export as they are', () => {
    const d = open({});
    const label = d.body.find((e) => e.tagName === 'label' && e.textContent.includes('Remember company, logo and people'))!;
    const box = label.children.find((c) => c.tagName === 'input')!;
    expect(box.type).toBe('checkbox');
    expect(box.dataset.spIgnore).toBe('');
  });
});
