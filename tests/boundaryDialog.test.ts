/**
 * boundaryDialog.test.ts: the file, Run and Cancel handlers of the boundary
 * dialog, and the drawing's view, over a small element stand-in. Focus and
 * layout are checked in the browser (tests/e2e/boundaryAnalysis.spec.ts).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { FakeEl } from './helpers/liveFakeDom';
import { figureView, openBoundaryDialog, type BoundaryDialogDeps, type BoundaryPreview, type BoundaryRunResult } from '../src/ui/boundaryDialog';
import type { ZoneSummaryPayload } from '../src/terrain/export/zoneSummaryPayload';

vi.mock('../src/ui/Modal', () => ({
  openModal: (o: { body: unknown; footer: unknown; onClose?: () => void }) => {
    modal = { body: o.body as FakeEl, footer: o.footer as FakeEl };
    let closed = false;
    const card = new FakeEl('div');
    card.className = 'olv-modal';
    card.append(modal.body, modal.footer);
    return { element: card, close: () => { if (closed) return; closed = true; o.onClose?.(); } };
  },
}));
let modal: { body: FakeEl; footer: FakeEl };

const summary = (o: Partial<ZoneSummaryPayload> = {}): ZoneSummaryPayload => ({
  zoneId: 'zone-1', geometrySha256: 'a'.repeat(64), gridId: 'grid-1', rule: 'center-included-v1', selected: 4, measured: 2, interpolated: 1, missing: 1, validFraction: 0.75,
  allValid: { count: 3, min: 10, max: 40, mean: 70 / 3 }, measuredOnly: { count: 2, min: 10, max: 40, mean: 25 },
  coverage: 'sampled', complete: true, pastSource: false, units: 'm', methodVersion: 1, receiptSha256: 'b'.repeat(64), ...o,
});
const deferred = <T>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
};
const settle = async (): Promise<void> => { for (let i = 0; i < 6; i++) await Promise.resolve(); };

function open(preview: BoundaryDialogDeps['preview']) {
  let scanChanged = (): void => {};
  const unwatch = vi.fn();
  const handle = openBoundaryDialog({ scanLabel: 'site.copc.laz', preview, onScanChange: (f) => { scanChanged = f; return unwatch; } });
  const button = (text: string): FakeEl => modal.footer.find((e) => e.tagName === 'button' && e.textContent === text)!;
  const input = modal.body.find((e) => e.type === 'file')! as FakeEl & { files?: unknown[]; value?: string; click?: () => void };
  const card = modal.body.closest('.olv-modal')!;
  /** Drag or drop files on the dialog; returns which of the event's own effects were stopped. */
  const drag = async (type: 'dragover' | 'drop', names: string[]) => {
    const ev = { preventDefault: vi.fn(), stopPropagation: vi.fn(), dataTransfer: { files: names.map((name) => ({ name })), dropEffect: '' } };
    card.fire(type, ev);
    await settle();
    return [ev.preventDefault.mock.calls.length, ev.stopPropagation.mock.calls.length];
  };
  return {
    handle, unwatch, drag, scanChanged: () => scanChanged(), pick: modal.body.find((e) => e.tagName === 'button' && /Choose a GeoJSON file/.test(e.textContent))!, run: button('Run analysis'), cancel: button('Cancel run'), close: button('Close'), input,
    status: () => modal.body.find((e) => e.attrs['role'] === 'status')!.textContent,
    text: () => modal.body.textContent,
    choose: async (name: string | null) => { input.files = name === null ? [] : [{ name }]; input.fire('change'); await settle(); },
  };
}
const previewOf = (name: string, run: BoundaryPreview['run'], refusal: string | null = null): BoundaryPreview => ({
  name, refusal, run, facts: [['Grid spacing', '0.25 m'], ['Heights', `of ${name}`]],
  figure: { ring: [[0, 0], [10, 0], [10, 10]], scan: [-5, -5, 20, 20], margin: 2 },
});
const never: BoundaryPreview['run'] = () => new Promise(() => {});

let body: FakeEl;
beforeEach(() => {
  body = new FakeEl('body');
  const make = (tag: string): FakeEl => new FakeEl(tag);
  vi.stubGlobal('document', { createElement: make, createElementNS: (_: string, tag: string) => make(tag), activeElement: null, body });
  // `el` writes `type` on an input it recognises by class.
  vi.stubGlobal('HTMLInputElement', { [Symbol.hasInstance]: (e: FakeEl) => e.tagName === 'input' });
  vi.stubGlobal('HTMLButtonElement', class {});
  vi.stubGlobal('HTMLAnchorElement', class {});
});

describe('the boundary dialog', () => {
  it('starts with nothing to run, and each disabled button says why', () => {
    const d = open(async () => ({ refusal: 'x' }));
    expect(d.status()).toBe('No boundary chosen.');
    expect([d.run.disabled, d.run.title]).toEqual([true, 'Choose a boundary file first.']);
    expect([d.cancel.disabled, d.cancel.title]).toEqual([true, 'Nothing is running.']);
  });

  it('shows the preview and reads nothing until Run', async () => {
    const run = vi.fn(never);
    const d = open(async () => previewOf('North pad', run));
    await d.choose('pad.geojson');
    expect(d.status()).toBe('North pad is ready to run. Nothing has been read from the scan yet.');
    expect(d.text()).toContain('Grid spacing');
    expect(modal.body.find((e) => e.tagName === 'svg')!.attrs['aria-label']).toBe('Plan of North pad, its margin and the scan\'s extent, north up');
    expect(d.run.disabled).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it('does not call a boundary ready when its run may be refused, and still lets it run', async () => {
    const d = open(async () => ({ ...previewOf('Dunes', never), caution: 'The run may be refused.' }));
    await d.choose('dunes.geojson');
    expect(d.status()).toBe('Dunes can be run. The run may be refused. Nothing has been read from the scan yet.');
    expect(d.run.disabled).toBe(false);
  });

  it('a refused file clears the earlier preview, and a plan over the limits keeps Run off with the reason', async () => {
    const answers: Record<string, BoundaryPreview | { refusal: string }> = { 'a.json': previewOf('A', never), 'b.json': { refusal: 'The polygon crosses itself.' }, 'c.json': previewOf('C', never, 'Too much to read. Use a smaller boundary.') };
    const d = open(async (f) => answers[f.name]!);
    await d.choose('a.json');
    await d.choose('b.json');
    expect(d.status()).toBe('b.json was not used. The polygon crosses itself.');
    expect(d.text()).not.toContain('Grid spacing');
    expect(d.run.disabled).toBe(true);
    await d.choose('c.json');
    expect(d.status()).toBe('Too much to read. Use a smaller boundary.');
    expect(d.text()).toContain('Grid spacing');
    expect([d.run.disabled, d.run.title]).toEqual([true, 'Too much to read. Use a smaller boundary.']);
    d.run.fire('click');
    await d.choose(null);
    expect(d.status()).toBe('No boundary chosen.');
  });

  it('keeps the last file chosen when an earlier read ends after it, and none after closing', async () => {
    const slow = deferred<BoundaryPreview>();
    const last = deferred<BoundaryPreview>();
    const reads: Record<string, Promise<BoundaryPreview>> = { 'slow.json': slow.promise, 'last.json': last.promise };
    const d = open((f) => reads[f.name] ?? Promise.resolve(previewOf('Quick', never)));
    await d.choose('slow.json');
    expect(d.status()).toBe('Reading the file.');
    await d.choose('quick.json');
    slow.resolve(previewOf('Slow', never));
    await settle();
    expect(d.status()).toContain('Quick is ready');
    expect(d.text()).not.toContain('of Slow');
    await d.choose('last.json');
    d.close.fire('click');
    last.resolve(previewOf('Last', never));
    await settle();
    expect(d.text()).not.toContain('of Last');
  });

  it('says when a file cannot be read', async () => {
    const d = open(() => Promise.reject(new Error('gone')));
    await d.choose('x.json');
    expect(d.status()).toBe('x.json could not be read.');
  });

  it('runs, reports progress, and shows every figure of the summary', async () => {
    const end = deferred<BoundaryRunResult>();
    let line: (t: string) => void = () => {};
    const d = open(async () => previewOf('North pad', (_s, l) => { line = l; return end.promise; }));
    await d.choose('pad.geojson');
    d.run.fire('click');
    expect([d.run.disabled, d.cancel.disabled, d.input.disabled]).toEqual([true, false, true]);
    expect(d.run.title).toBe('The analysis is running.');
    line('Reading: 1 of 2 nodes');
    expect(d.status()).toBe('Reading: 1 of 2 nodes');
    end.resolve({ state: 'ready', name: 'North pad', summary: summary(), notes: ['Cells are 1 m wide.'], problems: [] });
    await settle();
    expect(d.status()).toBe('North pad is analysed. Its terrain is on the Analyse panel.');
    const rows = modal.body.findAll((e) => e.tagName === 'tr').map((r) => r.children.map((c) => c.textContent));
    expect(rows).toEqual([
      ['Cells', '4'], ['Measured', '2'], ['Interpolated', '1'], ['No height', '1'], ['Share with a height', '75.0 %'],
      ['', 'Every cell with a height', 'Measured cells only'],
      ['Cells', '3', '2'], ['Lowest', '10.000 m', '10.000 m'], ['Highest', '40.000 m', '40.000 m'], ['Mean', '23.333 m', '25.000 m'],
    ]);
    expect(modal.body.find((e) => e.tagName === 'h3')!.textContent).toBe('Summary');
    expect([d.run.disabled, d.cancel.disabled, d.input.disabled]).toEqual([false, true, false]);
  });

  it('calls a partial read partial and lists what is missing; an empty zone shows no figures as numbers', async () => {
    const none = { count: 0, min: null, max: null, mean: null };
    const d = open(async () => previewOf('P', async () => ({
      state: 'ready', name: 'P', notes: ['3 of the 4 nodes were read.'], problems: ['node 1-0-0-0 could not be read'],
      summary: summary({ complete: false, selected: 0, measured: 0, interpolated: 0, missing: 0, validFraction: null, allValid: none, measuredOnly: none }),
    })));
    await d.choose('p.json');
    d.run.fire('click');
    await settle();
    expect(d.status()).toMatch(/analysed in part/);
    expect(modal.body.find((e) => e.tagName === 'h3')!.textContent).toBe('Partial summary');
    expect(modal.body.findAll((e) => e.tagName === 'li').map((e) => e.textContent)).toEqual(['node 1-0-0-0 could not be read']);
    expect(d.text()).not.toMatch(/0\.000|NaN/);
  });

  it('Cancel stops the run and keeps the earlier summary; a failure says why', async () => {
    const results: Array<(s: AbortSignal) => Promise<BoundaryRunResult>> = [
      async () => ({ state: 'ready', name: 'P', notes: [], problems: [], summary: summary() }),
      (s) => new Promise((r) => { s.addEventListener('abort', () => r({ state: 'cancelled', message: 'Analysis of P cancelled.' })); }),
      () => Promise.reject(new Error('disk gone')),
    ];
    const d = open(async () => previewOf('P', (s) => results.shift()!(s)));
    await d.choose('p.json');
    d.run.fire('click');
    await settle();
    d.run.fire('click');
    d.run.fire('click');
    expect(results).toHaveLength(1);
    d.cancel.fire('click');
    expect(d.status()).toBe('Cancelling.');
    await settle();
    expect(d.status()).toBe('Analysis of P cancelled.');
    expect(d.text()).toContain('23.333 m');
    d.run.fire('click');
    await settle();
    expect(d.status()).toBe('The analysis stopped: disk gone');
    expect(d.run.disabled).toBe(false);
  });

  it('closing cancels the run, and its result is not shown', async () => {
    let signal!: AbortSignal;
    const end = deferred<BoundaryRunResult>();
    const d = open(async () => previewOf('P', (s) => { signal = s; return end.promise; }));
    await d.choose('p.json');
    d.run.fire('click');
    d.handle.close();
    expect(signal.aborted).toBe(true);
    end.resolve({ state: 'ready', name: 'P', notes: [], problems: [], summary: summary() });
    await settle();
    expect(d.text()).not.toContain('23.333 m');
  });
});

describe('choosing again, and dropping', () => {
  it('forgets the picked file at once, so picking the same name again reads it again, and shows its name', async () => {
    let n = 0;
    const d = open(async () => previewOf(`Read ${++n}`, never));
    d.input.click = vi.fn();
    d.pick.fire('click');
    expect(d.input.click).toHaveBeenCalledTimes(1);
    d.input.value = 'C:\\fakepath\\pad.geojson';
    await d.choose('pad.geojson');
    expect(d.input.value).toBe('');
    expect(modal.body.find((e) => e.hasClass('olv-boundary-file-name'))!.textContent).toBe('pad.geojson');
    await d.choose('pad.geojson');
    expect(d.status()).toContain('Read 2 is ready to run');
  });

  it('takes a file dropped anywhere on the dialog and keeps it from the page behind', async () => {
    const preview = vi.fn(async (f: File) => previewOf(`Pad from ${f.name}`, never));
    const d = open(preview);
    body.classList.add('olv-dragging');
    expect(await d.drag('dragover', ['pad.geojson'])).toEqual([1, 1]);
    expect(body.hasClass('olv-dragging')).toBe(false);
    expect(preview).not.toHaveBeenCalled();
    body.classList.add('olv-dragging');
    expect(await d.drag('drop', ['pad.geojson'])).toEqual([1, 1]);
    expect(body.hasClass('olv-dragging')).toBe(false);
    expect(d.status()).toContain('Pad from pad.geojson is ready to run');
  });

  it('refuses two files at once, ignores a drop without a file, and takes none during a run', async () => {
    const preview = vi.fn(async (f: File) => previewOf(f.name, never));
    const d = open(preview);
    await d.choose('one.json');
    expect(await d.drag('drop', [])).toEqual([1, 1]);
    expect(d.status()).toContain('one.json is ready to run');
    await d.drag('drop', ['a.json', 'b.json']);
    expect(d.status()).toBe('2 files were dropped and one is read at a time. Drop one.');
    expect(d.run.disabled).toBe(true);
    await d.drag('drop', ['c.json']);
    d.run.fire('click');
    expect(d.pick.disabled).toBe(true);
    expect(await d.drag('drop', ['d.json'])).toEqual([1, 1]);
    expect(preview.mock.calls.map(([f]) => f.name)).toEqual(['one.json', 'c.json']);
    expect(d.text()).toContain('of c.json');
  });
});

describe('when the scan is closed or replaced', () => {
  const GONE = /^The scan was closed or replaced, or its coordinate system changed.*open it again/;
  const cleared = (d: ReturnType<typeof open>): void => {
    expect(d.status()).toMatch(GONE);
    expect(d.text()).not.toContain('Grid spacing');
    expect(d.text()).not.toContain('23.333 m');
    expect([d.run.disabled, d.cancel.disabled, d.pick.disabled, d.input.disabled]).toEqual([true, true, true, true]);
    expect(d.run.title).toMatch(/open it again/);
    expect(d.pick.title).toMatch(/open it again/);
    expect(d.unwatch).toHaveBeenCalledTimes(1);
  };

  it('clears a preview and takes no more files', async () => {
    const preview = vi.fn(async () => previewOf('P', never));
    const d = open(preview);
    await d.choose('p.json');
    d.scanChanged();
    cleared(d);
    await d.drag('drop', ['q.json']);
    expect(preview).toHaveBeenCalledTimes(1);
    cleared(d);
  });

  it('clears a finished summary', async () => {
    const d = open(async () => previewOf('P', async () => ({ state: 'ready', name: 'P', notes: [], problems: [], summary: summary() })));
    await d.choose('p.json');
    d.run.fire('click');
    await settle();
    expect(d.text()).toContain('23.333 m');
    d.scanChanged();
    cleared(d);
  });

  it('stops a run, and drops its result and a file still being read', async () => {
    let signal!: AbortSignal;
    const end = deferred<BoundaryRunResult>();
    const d = open(async () => previewOf('P', (s) => { signal = s; return end.promise; }));
    await d.choose('p.json');
    d.run.fire('click');
    d.scanChanged();
    expect(signal.aborted).toBe(true);
    end.resolve({ state: 'ready', name: 'P', notes: [], problems: [], summary: summary() });
    await settle();
    cleared(d);
    const slow = deferred<BoundaryPreview>();
    const e = open(() => slow.promise);
    await e.choose('slow.json');
    e.scanChanged();
    slow.resolve(previewOf('P', never));
    await settle();
    cleared(e);
  });

  it('stops watching when the dialog closes', () => {
    const d = open(async () => previewOf('P', never));
    d.handle.close();
    expect(d.unwatch).toHaveBeenCalledTimes(1);
  });
});

describe('the drawing', () => {
  const ring = [[100, 100], [110, 100], [110, 110], [100, 110]] as const;
  it('holds the boundary, its margin and a scan of like size', () => {
    const [x0, y0, x1, y1] = figureView({ ring, scan: [90, 95, 130, 120], margin: 2 });
    expect(x0).toBeLessThan(90);
    expect(y0).toBeLessThan(95);
    expect(x1).toBeGreaterThan(130);
    expect(y1).toBeGreaterThan(120);
  });
  it('stays near a small boundary on a wide scan, and round one the scan does not reach', () => {
    const wide = figureView({ ring, scan: [-1e5, -1e5, 1e5, 1e5], margin: 0 });
    expect(wide[2] - wide[0]).toBeLessThan(100);
    expect(wide[0]).toBeLessThan(100);
    const past = figureView({ ring, scan: [105, 105, 106, 106], margin: 1 });
    expect(past[0]).toBeLessThan(99);
    expect(past[2]).toBeGreaterThan(111);
  });
});
