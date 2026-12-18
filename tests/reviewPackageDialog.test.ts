/**
 * reviewPackageDialog.test.ts: the package dialog states what the saved
 * session carries and offers the saved views no ticked finding opens behind
 * one tick box, unticked, shown only when there are such views.
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';

const h = vi.hoisted(() => ({ modals: [] as Array<{ body: unknown; footer: unknown }> }));
vi.mock('../src/ui/Modal', async () => {
  const { FakeEl } = await import('./helpers/liveFakeDom');
  return {
    openModal: (o: { body: unknown; footer: unknown; onClose?: () => void }) => {
      h.modals.push({ body: o.body, footer: o.footer });
      return { element: new FakeEl('div'), close: () => o.onClose?.() };
    },
  };
});

import { FakeEl, installLiveFakeDom } from './helpers/liveFakeDom';
import { openReviewPackageDialog, type ReviewPackageChoices, type ReviewPackageDialogInput } from '../src/ui/reviewPackageDialog';

beforeAll(() => installLiveFakeDom());

type Input = FakeEl & { checked: boolean; value: string };

function open(over: Partial<ReviewPackageDialogInput> = {}) {
  const result = openReviewPackageDialog({
    title: 'Deck review',
    findings: [
      { id: 'a1', title: 'Crack', hasCamera: true },
      { id: 'a2', title: 'Spall', hasCamera: true },
    ],
    viewNames: ['North pier', 'Owner yard', 'South deck'],
    scans: [],
    ...over,
  });
  const m = h.modals.at(-1)!;
  const body = m.body as FakeEl;
  const footer = m.footer as FakeEl;
  const otherBox = (): Input | undefined => body.find((e) => /^Include the other saved views/.test(e.attrs['aria-label'] ?? '')) as Input | undefined;
  return {
    body,
    result,
    otherBox,
    otherRow: (): FakeEl | null | undefined => otherBox()?.parent,
    byLabel: (label: string): Input => body.find((e) => e.attrs['aria-label'] === label) as Input,
    create: async (): Promise<ReviewPackageChoices | null> => {
      footer.find((e) => e.tagName === 'button' && e.ownText === 'Create package')!.fire('click');
      return result;
    },
  };
}

describe('saved views in the package dialog', () => {
  it('states what the saved session carries', () => {
    const d = open();
    const notes = d.body.findAll((e) => e.hasClass('olv-review-dialog-note')).map((e) => e.ownText);
    expect(notes).toContain('The saved session is included: all measurements, layer and scan file names, and the camera and display settings.');
  });

  it('offers the other saved views unticked, counted against the ticked findings’ choices', async () => {
    const d = open();
    expect(d.otherBox()).toBeDefined();
    expect(d.otherBox()!.checked).toBe(false);
    expect(d.otherRow()!.hidden).toBe(false);
    expect(d.otherBox()!.attrs['aria-label']).toBe('Include the other saved views (3)');

    const spall = d.byLabel('Saved view for Spall');
    spall.value = 'South deck';
    spall.fire('change');
    expect(d.otherBox()!.attrs['aria-label']).toBe('Include the other saved views (2)');
    expect(d.otherRow()!.textContent).toContain('Include the other saved views (2)');

    const tick = d.byLabel('Include Spall');
    tick.checked = false;
    tick.fire('change');
    expect(d.otherBox()!.attrs['aria-label']).toBe('Include the other saved views (3)');
    tick.checked = true;
    tick.fire('change');

    expect((await d.create())!.includeOtherViews).toBe(false);
  });

  it('keeps every saved view when ticked', async () => {
    const d = open();
    d.otherBox()!.checked = true;
    expect((await d.create())!.includeOtherViews).toBe(true);
  });

  it('hides the box when every saved view is chosen, or there are none', async () => {
    const d = open({ viewNames: ['South deck'] });
    const crack = d.byLabel('Saved view for Crack');
    crack.value = 'South deck';
    crack.fire('change');
    expect(d.otherRow()!.hidden).toBe(true);
    d.otherBox()!.checked = true;
    expect((await d.create())!.includeOtherViews).toBe(false);

    const none = open({ viewNames: [] });
    expect(none.otherRow()!.hidden).toBe(true);
  });

  it('counts a repeated name as one view chosen', () => {
    const d = open({ viewNames: ['Detail', 'Detail', 'Wide'] });
    const crack = d.byLabel('Saved view for Crack');
    crack.value = 'Detail';
    crack.fire('change');
    expect(d.otherBox()!.attrs['aria-label']).toBe('Include the other saved views (2)');
  });
});

describe('scan dates in the package dialog', () => {
  const note = (body: FakeEl, name: string): string =>
    body.find((e) => e.className === 'olv-review-dialog-note' && e.ownText.startsWith(`${name}:`))?.ownText ?? '';

  it('names the days the comparison read from the GPS time, and leaves the date field to the user', () => {
    const d = open({
      comparison: {
        before: { name: 'north.laz', fileCreated: 'May 8, 2020', recorded: { days: '2019-08-20', loadedOnly: false } },
        after: { name: 'south.laz', fileCreated: 'May 8, 2020', recorded: { days: '2020-08-19 to 2020-08-21', loadedOnly: true } },
      },
    });
    expect(note(d.body, 'north.laz')).toBe('north.laz: recorded 2019-08-20 UTC, from the GPS time of its points. The package states this with the comparison.');
    expect(note(d.body, 'south.laz')).toBe('south.laz: recorded 2020-08-19 to 2020-08-21 UTC, from the GPS time of the loaded points. The package states this with the comparison.');
    expect(d.byLabel('Before scan acquired').value ?? '').toBe('');
  });

  it('falls back to the file-creation date when the points carry no usable time', () => {
    const d = open({ comparison: { before: { name: 'north.laz', fileCreated: 'May 8, 2020' }, after: { name: 'south.laz' } } });
    expect(note(d.body, 'north.laz')).toBe('north.laz: file created May 8, 2020, which is not the acquisition date.');
    expect(note(d.body, 'south.laz')).toBe('south.laz: optional.');
  });
});
