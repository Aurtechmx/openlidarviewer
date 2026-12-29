/**
 * reviewPackageDialog.test.ts: the package dialog states what the saved
 * session carries and offers the saved views no ticked finding opens behind
 * one tick box, unticked, shown only when there are such views.
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';

const h = vi.hoisted(() => ({ modals: [] as Array<{ body: unknown; footer: unknown; close: () => void }> }));
vi.mock('../src/ui/Modal', async () => {
  const { FakeEl } = await import('./helpers/liveFakeDom');
  return {
    openModal: (o: { body: unknown; footer: unknown; onClose?: () => void }) => {
      const close = (): void => o.onClose?.();
      h.modals.push({ body: o.body, footer: o.footer, close });
      return { element: new FakeEl('div'), close };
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

describe('the review package dialog selection limits', () => {
  it('keeps the selection open to correct an overlong imported ID without losing other findings', async () => {
    const d = open({ findings: [
      { id: 'a'.repeat(101), title: 'Crack', hasCamera: true },
      { id: 'b'.repeat(100), title: 'Spall', hasCamera: true },
    ] });
    void d.create();
    const footer = h.modals.at(-1)!.footer as FakeEl;
    expect(footer.find((e) => e.attrs.role === 'status')!.textContent).toMatch(/Crack.*100/);
    d.byLabel('Include Crack').checked = false;
    d.body.fire('change');
    expect(footer.find((e) => e.attrs.role === 'status')!.textContent).toBe('');
    expect((await d.create())!.findings.map((f) => f.id)).toEqual(['b'.repeat(100)]);
  });
});

describe('a scan held only in memory in the package dialog', () => {
  const notes = (scan: Partial<ReviewPackageDialogInput['scans'][number]>): string[] =>
    open({ scans: [{ name: 'pier-clip.las', bytes: 10, unavailable: null, ...scan }] }).body.findAll((e) => e.className === 'olv-review-dialog-note').map((e) => e.textContent);

  it('shows its note, also when the scan cannot be included, and nothing for any other scan', () => {
    expect(notes({ note: 'Only in memory.' })).toContain('Only in memory.');
    const both = notes({ note: 'Only in memory.', unavailable: 'No whole-file SHA-256 (stopped).' });
    expect(both).toEqual(expect.arrayContaining(['Only in memory.', 'pier-clip.las: No whole-file SHA-256 (stopped).']));
    expect(notes({}).join(' ')).not.toContain('pier-clip.las');
  });
});

describe('the scan files box in the package dialog', () => {
  it('says that a copy is checked only of the scans it can include', () => {
    const titleOf = (scans: ReviewPackageDialogInput['scans']): string =>
      open({ scans }).body.find((e) => /^Scan files/.test(e.attrs['aria-label'] ?? ''))!.parent!.title;
    const pier = { name: 'pier.laz', bytes: 4096, unavailable: null };
    const yard = { name: 'yard.laz', bytes: 4096, unavailable: 'No whole-file SHA-256 (not computed: the hash was cancelled).' };
    const checked = 'Without these files the recipient needs their own copies, which are checked against the package';
    expect(titleOf([pier])).toBe(checked);
    expect(titleOf([pier, yard])).toBe(checked);
    expect(titleOf([yard])).toBe('No open scan can be included in the package');
    expect(titleOf([])).toBe('No open scan can be included in the package');
  });
});

describe('saved views in the package dialog', () => {
  it('states what the saved session carries', () => {
    const d = open();
    const notes = d.body.findAll((e) => e.hasClass('olv-review-dialog-note')).map((e) => e.ownText);
    expect(notes).toContain('The saved session is included: all measurements, layer and scan file names, and the camera and display settings.');
  });

  it('names what the session left out, and then does not say that it holds all measurements', () => {
    const left = '1 measurement or annotation left out of the session: taken on a scan that is no longer open, so there is no frame to save it in.';
    const notes = open({ sessionLeftOut: [left] }).body.findAll((e) => e.hasClass('olv-review-dialog-note')).map((e) => e.ownText);
    expect(notes).toContain(left);
    expect(notes).toContain('The saved session is included: its measurements, layer and scan file names, and the camera and display settings.');
    expect(notes.join(' ')).not.toContain('all measurements');
  });

  it('offers the other saved views unticked, counted against the ticked findings’ choices', async () => {
    const d = open();
    expect(d.otherBox()).toBeDefined();
    expect(d.otherBox()!.checked).toBe(false);
    expect(d.otherRow()!.hidden).toBe(false);
    expect(d.otherBox()!.attrs['aria-label']).toBe('Include the other saved views (3)');

    const spall = d.byLabel('Saved view for Spall');
    spall.value = '2';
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
    crack.value = '0';
    crack.fire('change');
    expect(d.otherRow()!.hidden).toBe(true);
    d.otherBox()!.checked = true;
    expect((await d.create())!.includeOtherViews).toBe(false);

    const none = open({ viewNames: [] });
    expect(none.otherRow()!.hidden).toBe(true);
  });

  it('tells two views with one name apart, and returns the one chosen', async () => {
    const d = open({ viewNames: ['Detail', 'Wide', 'Detail'] });
    const crack = d.byLabel('Saved view for Crack');
    expect(crack.children.map((o) => (o as FakeEl).ownText).slice(1)).toEqual([
      'Saved view: Detail (1 of 2 with this name)', 'Saved view: Wide', 'Saved view: Detail (2 of 2 with this name)',
    ]);
    crack.value = '0';
    crack.fire('change');
    const spall = d.byLabel('Saved view for Spall');
    spall.value = '2';
    spall.fire('change');
    expect(d.otherBox()!.attrs['aria-label']).toBe('Include the other saved views (1)');
    expect((await d.create())!.findings.map((f) => f.choice)).toEqual([
      { kind: 'existing', viewName: 'Detail', viewIndex: 0 },
      { kind: 'existing', viewName: 'Detail', viewIndex: 2 },
    ]);
  });

  it('chooses the first saved view for a finding with no camera, and none when there is no view', async () => {
    const findings = [{ id: 'a1', title: 'Crack', hasCamera: false }];
    expect((await open({ findings }).create())!.findings[0]!.choice).toEqual({ kind: 'existing', viewName: 'North pier', viewIndex: 0 });
    expect((await open({ findings, viewNames: [] }).create())!.findings[0]!.choice).toEqual({ kind: 'snapshot' });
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

describe('the terrain replay inputs in the package dialog', () => {
  const lines = ['The package then holds the coordinates and classes of 900 points.', 'They give the location: X 1 to 2, Y 3 to 4.'];
  const label = 'Terrain replay inputs (900 points, 15 KB)';
  const holds = (d: ReturnType<typeof open>): FakeEl => d.body.find((e) => e.attrs['aria-label'] === 'What the terrain replay inputs disclose')!;

  it('are unticked, and state their size and what they disclose before the package is made', async () => {
    const d = open({ replayInputs: { unavailable: null, rows: 900, bytes: 15_000, lines, read: async () => {} } });
    expect(d.byLabel(label).checked).toBe(false);
    expect(holds(d).hidden).toBe(true);
    d.byLabel(label).checked = true;
    d.byLabel(label).fire('change');
    expect(holds(d).hidden).toBe(false);
    expect(holds(d).textContent).toContain(lines[1]);
    expect((await d.create())!.replayInputs).toBe(true);
    expect((await open({ replayInputs: { unavailable: null, rows: 900, bytes: 15_000, lines, read: async () => {} } }).create())!.replayInputs).toBeUndefined();
  });

  it('are off with the reason, or absent when there is no area terrain', async () => {
    const d = open({ replayInputs: { unavailable: 'Its scan is not open.', rows: 900, bytes: 15_000, lines, read: async () => {} } });
    expect(d.byLabel(label).disabled).toBe(true);
    expect(d.body.textContent).toContain('Terrain replay inputs: Its scan is not open.');
    d.byLabel(label).checked = true;
    expect((await d.create())!.replayInputs).toBeUndefined();
    expect(open().byLabel('Terrain replay inputs').parent!.hidden).toBe(true);
  });
});

describe('creating a package with the terrain replay inputs', () => {
  /** The dialog with the inputs ticked; each read ends when the test says so. */
  function ticked() {
    const reads: Array<{ signal: AbortSignal; end: () => void }> = [];
    const d = open({
      replayInputs: {
        unavailable: null, rows: 900, bytes: 15_000, lines: [],
        read: (signal) => new Promise<void>((end) => { reads.push({ signal, end }); }),
      },
    });
    const footer = h.modals.at(-1)!.footer as FakeEl;
    const box = d.body.find((e) => /^Terrain replay inputs/.test(e.attrs['aria-label'] ?? '')) as Input;
    box.checked = true;
    let settled: ReviewPackageChoices | null | undefined;
    void d.result.then((v) => { settled = v; });
    const button = (text: string): FakeEl | undefined => footer.find((e) => e.tagName === 'button' && e.ownText === text);
    return {
      ...d, box, reads, button,
      press: (text: string) => button(text)!.fire('click'),
      status: () => footer.find((e) => e.attrs.role === 'status')!.ownText,
      inert: () => (d.body as FakeEl & { inert?: boolean }).inert === true,
      settled: async () => { await new Promise((r) => setTimeout(r, 0)); return settled; },
    };
  }

  it('stays open while the points are read, then gives the choices', async () => {
    const d = ticked();
    d.press('Create package');
    expect(d.reads).toHaveLength(1);
    expect(d.status()).toBe('Reading the 900 points from the scan again.');
    expect([d.inert(), d.button('Create package')!.disabled, d.button('Cancel')]).toEqual([true, true, undefined]);
    expect(await d.settled()).toBeUndefined();
    d.reads[0]!.end();
    expect(await d.settled()).toMatchObject({ title: 'Deck review', replayInputs: true });
  });

  it('is usable again after the read is stopped, and a late end of that read makes nothing', async () => {
    const d = ticked();
    d.press('Create package');
    d.press('Stop reading');
    expect(d.reads[0]!.signal.aborted).toBe(true);
    expect(d.status()).toBe('Reading was stopped. No package was made.');
    expect([d.inert(), d.button('Create package')!.disabled, d.button('Stop reading')]).toEqual([false, false, undefined]);
    d.reads[0]!.end();
    expect(await d.settled()).toBeUndefined();
    d.press('Create package');
    d.reads[1]!.end();
    expect(await d.settled()).toMatchObject({ replayInputs: true });
  });

  it('can go on without the points after the read is stopped', async () => {
    const d = ticked();
    d.press('Create package');
    d.press('Stop reading');
    d.box.checked = false;
    const choices = await d.create();
    expect(choices).toMatchObject({ title: 'Deck review' });
    expect(choices!.replayInputs).toBeUndefined();
    expect(d.reads).toHaveLength(1);
  });

  it('stops the read when the dialog is closed', async () => {
    const d = ticked();
    d.press('Create package');
    h.modals.at(-1)!.close();
    expect(d.reads[0]!.signal.aborted).toBe(true);
    expect(await d.settled()).toBeNull();
  });
});
