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
import { IMAGE_LAYER_PACKAGE_MAX_BYTES } from '../src/review/assemblePackage';
import { openReviewPackageDialog, type ReviewPackageChoices, type ReviewPackageDialogInput } from '../src/ui/reviewPackageDialog';

beforeAll(() => installLiveFakeDom());

type Input = FakeEl & { checked: boolean; value: string; disabled: boolean };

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

describe('the checkpoint summary in the package dialog', () => {
  const summary = (over: Partial<NonNullable<ReviewPackageDialogInput['checkpointSummary']>> = {}): Pick<ReviewPackageDialogInput, 'checkpointSummary'> => ({
    checkpointSummary: { unavailable: null, strata: ['Meadow', 'Road'], lines: (named) => ['Checkpoints: 21.', named ? 'Meadow (21)' : 'stratum-1 (21)'], ...over },
  });
  const LABEL = 'Checkpoint summary';
  const region = (d: ReturnType<typeof open>) => d.body.find((e) => e.attrs['aria-label'] === 'What the checkpoint summary holds')!;

  it('is left out unless ticked', async () => {
    const d = open(summary());
    expect(d.byLabel(LABEL).checked).toBe(false);
    expect(region(d).hidden).toBe(true);
    expect((await d.create())!.checkpointSummary).toBeUndefined();
  });

  it('shows what it holds when ticked, with neutral stratum names until the author asks for theirs', async () => {
    const d = open(summary());
    const tick = d.byLabel(LABEL);
    tick.checked = true;
    tick.fire('change');
    expect(region(d).hidden).toBe(false);
    expect(region(d).textContent).toContain('stratum-1 (21)');
    expect(region(d).textContent).toContain('It holds no checkpoint file, checkpoint IDs or coordinates.');
    const names = d.byLabel('Include stratum names (Meadow, Road)');
    expect(names.checked).toBe(false);
    names.checked = true;
    names.fire('change');
    expect(region(d).textContent).toContain('Meadow (21)');
    expect(region(d).textContent).not.toContain('stratum-1');
    expect((await d.create())!.checkpointSummary).toEqual({ stratumNames: true });
  });

  it('ticked alone, keeps the stratum names out', async () => {
    const d = open(summary());
    d.byLabel(LABEL).checked = true;
    expect((await d.create())!.checkpointSummary).toEqual({ stratumNames: false });
  });

  it('offers no stratum names when the file has none', () => {
    const d = open(summary({ strata: [] }));
    expect(d.body.find((e) => /^Include stratum names/.test(e.attrs['aria-label'] ?? ''))?.parent?.hidden).toBe(true);
  });

  it('is off with its reason when it cannot be included, and hidden when there is none', async () => {
    const d = open(summary({ unavailable: 'Its scan is not open.' }));
    expect(d.byLabel(LABEL).disabled).toBe(true);
    expect(d.body.textContent).toContain('Checkpoint summary: Its scan is not open.');
    d.byLabel(LABEL).checked = true;
    expect((await d.create())!.checkpointSummary).toBeUndefined();
    expect(open().byLabel(LABEL).parent!.hidden).toBe(true);
  });
});

describe('a checkpoint summary that cannot be packaged', () => {
  const LABEL = 'Checkpoint summary';
  const NAMES = 'Include stratum names (Meadow)';
  const offer = (lines: NonNullable<ReviewPackageDialogInput['checkpointSummary']>['lines']): Pick<ReviewPackageDialogInput, 'checkpointSummary'> => ({ checkpointSummary: { unavailable: null, strata: ['Meadow'], lines } });
  const status = (d: ReturnType<typeof open>) => d.body.find((e) => e.attrs.role === 'status')!.textContent;
  const tick = (box: Input) => { box.checked = true; box.fire('change'); };

  it('is unticked with the reason, and the box still takes focus', async () => {
    const d = open(offer(() => ({ refused: 'It is over 1 MiB.' })));
    expect(status(d)).toBe('');
    tick(d.byLabel(LABEL));
    expect([d.byLabel(LABEL).checked, d.byLabel(LABEL).disabled]).toEqual([false, false]);
    expect(status(d)).toBe('The checkpoint summary is not included. It is over 1 MiB.');
    expect((await d.create())!.checkpointSummary).toBeUndefined();
  });

  it('keeps neutral stratum names when the names from the file cannot go in', async () => {
    const d = open(offer((named) => (named ? { refused: 'It holds a local path.' } : ['stratum-1 (21)'])));
    tick(d.byLabel(LABEL));
    tick(d.byLabel(NAMES));
    expect(d.byLabel(NAMES).checked).toBe(false);
    expect(status(d)).toBe('The stratum names are not included. It holds a local path.');
    expect(d.body.textContent).toContain('stratum-1 (21)');
    expect((await d.create())!.checkpointSummary).toEqual({ stratumNames: false });
  });

  it('names ten strata and counts the rest', () => {
    const d = open({ checkpointSummary: { unavailable: null, strata: Array.from({ length: 12 }, (_, i) => `s${i}`), lines: () => [] } });
    expect(d.byLabel('Include stratum names (s0, s1, s2, s3, s4, s5, s6, s7, s8, s9 and 2 more)')).toBeDefined();
  });
});

describe('what a ticked finding carries', () => {
  it('says so under each finding, with the size of its attachments', () => {
    const d = open({ findings: [
      { id: 'a1', title: 'Crack', hasCamera: true, hasNote: true, attachments: { count: 2, bytes: 3 * 1024 * 1024 } },
      { id: 'a2', title: 'Spall', hasCamera: true },
    ] });
    expect(d.body.textContent).toContain('Carries its position, its dates, its note and 2 attachments (3 MB).');
    expect(d.body.textContent).toContain('Carries its position and its dates.');
  });

  it('cautions about private text and pictures', () => {
    expect(open().body.textContent).toContain('Anyone who has the package can read all of it. Check the notes, file names, attachments and pictures for anything private.');
  });
});

describe('remote image layers in the package dialog', () => {
  it('names each image opened from a web address and says it is left out', () => {
    const notes = (d: ReturnType<typeof open>): string[] => d.body.findAll((e) => e.hasClass('olv-review-dialog-note')).map((e) => e.ownText);
    expect(notes(open({ remoteImages: ['Image from data.example.org'] }))).toContain(
      'Image from data.example.org: not included, because it was opened from a web address. The picture of the current view shows it where it is in view.',
    );
    expect(notes(open()).some((n) => n.includes('web address'))).toBe(false);
  });
});

describe('image layers over the package limit in the package dialog', () => {
  const small = { name: 'site.tif', bytes: 200 * 1024 };
  const large = { name: 'county.tif', bytes: IMAGE_LAYER_PACKAGE_MAX_BYTES + 1 };
  const notes = (d: ReturnType<typeof open>): string[] => d.body.findAll((e) => e.hasClass('olv-review-dialog-note')).map((e) => e.ownText);
  const refusal = 'county.tif: not included, because it is over 512 MiB.';

  it('offers the layers that fit and names the one that does not', async () => {
    const d = open({ imageLayers: [large, small] });
    d.byLabel('Image layer (site.tif, 0.2 MB)').checked = true;
    expect(notes(d)).toContain(refusal);
    expect((await d.create())!.includeImageLayer).toBe(true);
  });

  it('has nothing to tick when no layer fits', async () => {
    const d = open({ imageLayers: [large] });
    const box = d.byLabel('Image layers (none can be included)');
    expect(box.disabled).toBe(true);
    box.checked = true;
    expect(notes(d)).toContain(refusal);
    expect((await d.create())!.includeImageLayer).toBe(false);
  });

  it('takes a layer of exactly 512 MiB', () => {
    const d = open({ imageLayers: [{ name: 'edge.tif', bytes: IMAGE_LAYER_PACKAGE_MAX_BYTES }] });
    expect(d.byLabel('Image layer (edge.tif, 512 MB)').disabled).toBeFalsy();
    expect(notes(d).some((n) => n.includes('512 MiB'))).toBe(false);
  });
});

describe('the zone summary in the package dialog', () => {
  const zone = (over: Partial<NonNullable<ReviewPackageDialogInput['zoneSummary']>> = {}): Pick<ReviewPackageDialogInput, 'zoneSummary'> => ({
    zoneSummary: { name: 'North pad', unavailable: null, lines: () => ['Zone ID: zone-1.'], ...over },
  });
  const LABEL = 'Zone summary (North pad)';
  const region = (d: ReturnType<typeof open>) => d.body.find((e) => e.attrs['aria-label'] === 'What the zone summary holds')!;

  it('is left out unless ticked, and shows what it holds when it is', async () => {
    const left = open(zone());
    expect(left.byLabel(LABEL).checked).toBe(false);
    expect(region(left).hidden).toBe(true);
    expect((await left.create())!.zoneSummary).toBeUndefined();
    const d = open(zone());
    d.byLabel(LABEL).checked = true;
    d.byLabel(LABEL).fire('change');
    expect(region(d).hidden).toBe(false);
    expect(region(d).textContent).toBe('Zone ID: zone-1. It holds no boundary file, boundary name or coordinates.');
    expect((await d.create())!.zoneSummary).toBe(true);
  });

  it('is off with its reason, unticks itself when it does not fit, and is hidden when there is none', async () => {
    const off = open(zone({ unavailable: 'Its scan is not open.' }));
    expect(off.byLabel(LABEL).disabled).toBe(true);
    expect(off.body.textContent).toContain('Zone summary: Its scan is not open.');
    const d = open(zone({ lines: () => ({ refused: 'It is over 1 MiB.' }) }));
    d.byLabel(LABEL).checked = true;
    d.byLabel(LABEL).fire('change');
    expect(d.byLabel(LABEL).checked).toBe(false);
    expect(d.body.textContent).toContain('The zone summary is not included. It is over 1 MiB.');
    expect((await d.create())!.zoneSummary).toBeUndefined();
    expect(open().byLabel('Zone summary').parent!.hidden).toBe(true);
  });
});
