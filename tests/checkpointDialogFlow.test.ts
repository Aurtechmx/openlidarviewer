/**
 * checkpointDialogFlow.test.ts: the checkpoint dialog's file, Compare and Save
 * handlers, driven through a small element stand-in.
 *
 * `el` and `openModal` are replaced so the dialog builds plain objects; every
 * handler is the production code. Each file read is a promise the test settles
 * by hand, so reads can finish in any order.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

type Handler = (e?: unknown) => void;

class Node {
  readonly tag: string;
  children: Node[] = [];
  private ownText = '';
  readonly attrs: Record<string, string> = {};
  private readonly listeners: Record<string, Handler[]> = {};
  disabled = false;
  selected = false;
  title = '';
  className = '';
  type = '';
  accept = '';
  inputMode = '';
  files: unknown[] | null = null;
  private ownValue = '';
  constructor(tag: string) { this.tag = tag; }
  get textContent(): string { return this.ownText + this.children.map((c) => c.textContent).join(''); }
  set textContent(v: string) { this.ownText = v; this.children = []; }
  get value(): string {
    if (this.tag !== 'select') return this.ownValue;
    const opts = this.children.filter((c) => c.tag === 'option');
    return (opts.find((o) => o.selected) ?? opts[0])?.value ?? '';
  }
  set value(v: string) {
    if (this.tag !== 'select') { this.ownValue = v; return; }
    for (const o of this.children) o.selected = o.value === v;
  }
  setAttribute(n: string, v: string): void { this.attrs[n] = v; }
  getAttribute(n: string): string | null { return this.attrs[n] ?? null; }
  append(...kids: Array<Node | string>): void {
    for (const k of kids) {
      if (typeof k === 'string') { const t = new Node('#text'); t.textContent = k; this.children.push(t); } else this.children.push(k);
    }
  }
  replaceChildren(...kids: Array<Node | string>): void { this.children = []; this.append(...kids); }
  addEventListener(type: string, fn: Handler): void { (this.listeners[type] ??= []).push(fn); }
  fire(type: string): void { for (const fn of this.listeners[type] ?? []) fn({ type }); }
  *walk(): Generator<Node> { yield this; for (const c of this.children) yield* c.walk(); }
}

vi.mock('../src/ui/dom', () => ({
  el: (tag: string, props: Record<string, string> = {}, children: Array<Node | string> = []) => {
    const n = new Node(tag);
    if (props.className) n.className = props.className;
    if (props.text !== undefined) n.textContent = props.text;
    if (props.title) n.title = props.title;
    if (props.ariaLabel) n.setAttribute('aria-label', props.ariaLabel);
    if (props.type) n.type = props.type;
    n.append(...children);
    return n;
  },
  focusIfLost: () => {},
}));

const modals = vi.hoisted(() => [] as Array<{ body: unknown; footer: unknown; onClose?: () => void; close: () => void }>);
vi.mock('../src/ui/Modal', () => ({
  openModal: (opts: { body: unknown; footer: unknown; onClose?: () => void }) => {
    let closed = false;
    const m = { ...opts, close: () => { if (closed) return; closed = true; opts.onClose?.(); } };
    modals.push(m);
    return { close: m.close };
  },
}));

import { openCheckpointDialog, type CheckpointDialogInput } from '../src/ui/checkpointDialog';
import { compareCheckpoints, sampleCheckpoints, summariseCheckpoints, type CheckpointGrid } from '../src/validation/checkpointTerrain';
import type { CheckpointRow } from '../src/validation/checkpointCsv';
import type { SurveyScanFrame } from '../src/validation/landXmlFrame';
import type { SurveySource } from '../src/validation/landXmlRecord';
import { landXml, TWO_POINTS, xmlBytes } from './helpers/landXml';

const GRID: CheckpointGrid = { z: new Float32Array([0, 1, 2, 3]), coverage: new Uint8Array([2, 2, 2, 2]), cols: 2, rows: 2, cellSizeM: 10, originH1: 0, originH2: 0 };

interface Deferred { promise: Promise<string>; resolve: (t: string) => void; reject: (e: unknown) => void }
function deferred(): Deferred {
  let resolve!: (t: string) => void, reject!: (e: unknown) => void;
  const promise = new Promise<string>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
const flush = () => new Promise<void>((r) => setTimeout(r, 0));

function open(over: Partial<CheckpointDialogInput> = {}) {
  const compared: Array<readonly CheckpointRow[]> = [];
  const saved: unknown[] = [];
  const d: CheckpointDialogInput = {
    crsLabel: 'EPSG:26919',
    unitLabel: 'm',
    compare: (rows, tolerance, meaning) => {
      compared.push(rows);
      const samples = sampleCheckpoints(GRID, { x: 0, y: 0, z: 0 }, rows, tolerance);
      return { samples, summary: summariseCheckpoints(samples, tolerance, meaning), tolerance };
    },
    save: (c) => { saved.push(c); },
    ...over,
  };
  const reopen = openCheckpointDialog(d);
  const m = modals.at(-1)!;
  const all = () => [...(m.body as Node).walk(), ...(m.footer as Node).walk()];
  const byLabel = (label: string) => all().find((n) => n.getAttribute('aria-label') === label)!;
  const button = (text: string) => all().find((n) => n.tag === 'button' && n.textContent === text)!;
  const file = byLabel('Checkpoint file');
  const choose = (name: string, read: Deferred | null) => {
    file.files = read ? [{ name, text: () => read.promise }] : [];
    file.fire('change');
  };
  return {
    d, m, compared, saved, choose, byLabel, reopen, button,
    status: () => byLabel('Checkpoint status').textContent,
    compare: button('Compare'),
    save: button('Save results CSV'),
    close: button('Close'),
    results: () => all().filter((n) => n.tag === 'li').map((n) => n.textContent),
    table: () => all().filter((n) => n.tag === 'tr').map((tr) => tr.children.map((c) => c.textContent)),
    text: () => all().map((n) => n.textContent).join('\n'),
  };
}

const CSV_A = 'id,x,y,z,usage\nA1,5,5,0,independent\nA2,15,5,1,independent\n';
const CSV_B = 'id,x,y,z,usage\nB1,5,15,2,independent\n';
const CSV_NO_USAGE = 'id,x,y,z\nC1,5,5,0\n';

beforeEach(() => { modals.length = 0; });

describe('checkpoint dialog: file reads that finish out of order', () => {
  it('keeps the last chosen file when an earlier read finishes after it', async () => {
    const ui = open();
    const a = deferred(), b = deferred();
    ui.choose('A.csv', a);
    ui.choose('B.csv', b);
    b.resolve(CSV_B);
    await flush();
    a.resolve(CSV_A);
    await flush();
    expect(ui.status()).toBe('1 lines read from B.csv.');
    expect(ui.compare.disabled).toBe(false);
    ui.compare.fire('click');
    expect(ui.compared.at(-1)!.map((r) => r.id)).toEqual(['B1']);
  });

  it('leaves Compare and Save off when the last chosen file fails to read, even if an earlier read succeeds later', async () => {
    const ui = open();
    const a = deferred(), b = deferred();
    ui.choose('A.csv', a);
    ui.choose('B.csv', b);
    b.reject(new Error('gone'));
    await flush();
    a.resolve(CSV_A);
    await flush();
    expect(ui.status()).toBe('The file could not be read.');
    expect(ui.compare.disabled).toBe(true);
    expect(ui.save.disabled).toBe(true);
  });

  it('leaves Compare and Save off when the last chosen file is empty', async () => {
    const ui = open();
    const a = deferred(), b = deferred();
    ui.choose('A.csv', a);
    a.resolve(CSV_A);
    await flush();
    ui.compare.fire('click');
    expect(ui.save.disabled).toBe(false);
    ui.choose('B.csv', b);
    b.resolve('');
    await flush();
    expect(ui.compare.disabled).toBe(true);
    expect(ui.save.disabled).toBe(true);
  });

  it('ignores a read that finishes after the dialog closed', async () => {
    const ui = open();
    const a = deferred();
    ui.choose('A.csv', a);
    ui.close.fire('click');
    a.resolve(CSV_A);
    await flush();
    expect(ui.status()).toBe('Reading the file…');
    expect(ui.compare.disabled).toBe(true);
  });

  it('ignores a read that finishes after the modal closed by other means', async () => {
    const ui = open();
    const a = deferred();
    ui.choose('A.csv', a);
    ui.m.close();
    a.resolve(CSV_A);
    await flush();
    expect(ui.compare.disabled).toBe(true);
  });
});

describe('checkpoint dialog: results after a refusal', () => {
  it('clears the earlier results and turns Save off when Compare is refused', async () => {
    let refuse = false;
    const ui = open({
      compare: (rows, tolerance, meaning) => {
        if (refuse) throw new Error('The terrain on screen changed since this dialog opened. Close it and open it again to compare with the current terrain.');
        const samples = sampleCheckpoints(GRID, { x: 0, y: 0, z: 0 }, rows, tolerance);
        return { samples, summary: summariseCheckpoints(samples, tolerance, meaning), tolerance };
      },
    });
    const a = deferred();
    ui.choose('A.csv', a);
    a.resolve(CSV_A);
    await flush();
    ui.compare.fire('click');
    expect(ui.save.disabled).toBe(false);
    expect(ui.results().length).toBeGreaterThan(0);
    refuse = true;
    ui.compare.fire('click');
    expect(ui.status()).toBe('The terrain on screen changed since this dialog opened. Close it and open it again to compare with the current terrain.');
    expect(ui.save.disabled).toBe(true);
    expect(ui.results()).toEqual([]);
    ui.save.fire('click');
    expect(ui.saved).toEqual([]);
  });

  it('shows the refusal and turns Save off when Save is refused', async () => {
    const ui = open({ save: () => { throw new Error('The terrain on screen changed since this dialog opened. Close it and open it again to compare with the current terrain.'); } });
    const a = deferred();
    ui.choose('A.csv', a);
    a.resolve(CSV_A);
    await flush();
    ui.compare.fire('click');
    ui.save.fire('click');
    expect(ui.status()).toBe('The terrain on screen changed since this dialog opened. Close it and open it again to compare with the current terrain.');
    expect(ui.save.disabled).toBe(true);
  });

  it('passes the comparison it showed to Save', async () => {
    const ui = open();
    const a = deferred();
    ui.choose('A.csv', a);
    a.resolve(CSV_A);
    await flush();
    ui.compare.fire('click');
    ui.save.fire('click');
    expect(ui.saved).toHaveLength(1);
    expect((ui.saved[0] as { samples: unknown[] }).samples).toHaveLength(2);
  });
});

describe('checkpoint dialog: settings from an earlier file', () => {
  it('resets the usage for files with no usage column on each new file', async () => {
    const ui = open();
    const a = deferred(), b = deferred();
    ui.choose('A.csv', a);
    a.resolve(CSV_NO_USAGE);
    await flush();
    const usage = ui.byLabel('Usage of every checkpoint');
    usage.value = 'independent';
    usage.fire('change');
    expect(usage.value).toBe('independent');
    ui.choose('B.csv', b);
    expect(usage.value).toBe('');
    b.resolve(CSV_NO_USAGE);
    await flush();
    expect(usage.value).toBe('');
    ui.compare.fire('click');
    expect(ui.compared.at(-1)!.map((r) => r.usage)).toEqual([null]);
  });
});

describe('checkpoint dialog: one column for two roles', () => {
  it('turns Compare off with a message while two required roles share a column', async () => {
    const ui = open();
    const a = deferred();
    ui.choose('A.csv', a);
    a.resolve(CSV_A);
    await flush();
    expect(ui.compare.disabled).toBe(false);
    const z = ui.byLabel('Column for Surveyed Z');
    z.value = '1'; // the x column
    z.fire('change');
    expect(ui.compare.disabled).toBe(true);
    expect(ui.text()).toContain('X (easting) and Surveyed Z are set to the same column. Choose a separate column for each.');
    z.value = '3';
    z.fire('change');
    expect(ui.compare.disabled).toBe(false);
    expect(ui.text()).not.toContain('the same column');
  });
});

describe('checkpoint dialog: values that may be one number', () => {
  it('names the line beside the column mapping and leaves Compare on', async () => {
    const ui = open();
    const a = deferred();
    ui.choose('A.csv', a);
    a.resolve('id,x,y,z,sigma\nA1,5,5,100,75\nA2,15,5,1.5,0.02\n');
    await flush();
    const note = () => ui.byLabel('Column check').textContent;
    expect(note()).toBe('Line 2 has 100,75, read as 100 and then 75. If that is one number, write it with no comma inside, such as 100.75 or 1250.5.');
    expect(ui.compare.disabled).toBe(false);
    const b = deferred();
    ui.choose('B.csv', b);
    b.resolve('id,x,y,z,sigma\nB1,5,5,100,75\nB2,15,5,7,5\n');
    await flush();
    expect(note()).toBe('2 lines have a pair such as 100,75 on line 2, read as 100 and then 75. If that is one number, write it with no comma inside, such as 100.75 or 1250.5.');
    const c = deferred();
    ui.choose('C.csv', c);
    c.resolve('id,x,y,z,sigma\nC1,5,5,100.75,0.02\n');
    await flush();
    expect(note()).toBe('');
  });
});

describe('checkpoint dialog: a file with no header row', () => {
  it('refuses it with the line number and leaves Compare off', async () => {
    const ui = open();
    const a = deferred();
    ui.choose('A.csv', a);
    a.resolve('P17,3210000.25,512345.75,82.125,CHK\nP18,3210010.25,512355.75,83.5,CHK\n');
    await flush();
    expect(ui.status()).toBe('Line 1 holds values, not column names. Add a header row above it that names the columns.');
    expect(ui.compare.disabled).toBe(true);
  });
});

describe('checkpoint dialog: results table', () => {
  it('writes a difference just past the tolerance with enough decimals to show it', async () => {
    const ui = open();
    const a = deferred();
    ui.choose('A.csv', a);
    a.resolve('id,x,y,z,usage\nin,5,5,0.15,independent\nout,5,5,0.1501,independent\n');
    await flush();
    ui.byLabel('Tolerance in m (optional)').value = '0.15';
    ui.compare.fire('click');
    expect(ui.table().slice(1).map((r) => [r[1], r[5]])).toEqual([['in', '-0.150'], ['out', '-0.1501']]);
  });

  it('writes a difference that rounds to zero without a sign', async () => {
    const ui = open();
    const a = deferred();
    ui.choose('A.csv', a);
    a.resolve('id,x,y,z,usage\nlow,5,5,0.0004,independent\n');
    await flush();
    ui.compare.fire('click');
    expect(ui.table()[1]![5]).toBe('0.000');
  });

  it('brings the first result line into view after Compare', async () => {
    const ui = open();
    const a = deferred();
    ui.choose('A.csv', a);
    a.resolve(CSV_A);
    await flush();
    const seen: unknown[] = [];
    const list = [...(ui.m.body as Node).walk()].find((x) => x.className === 'olv-ground-summary')!;
    Object.assign(list, { scrollIntoView: (o: unknown) => { seen.push([o, list.children.length > 0]); } });
    ui.compare.fire('click');
    expect(seen).toEqual([[{ block: 'start' }, true]]);
  });

  it('names the cell of each checkpoint as measured or interpolated', async () => {
    const mixed: CheckpointGrid = { ...GRID, coverage: new Uint8Array([2, 1, 0, 2]), z: new Float32Array([0, 1, NaN, 3]) };
    const ui = open({
      compare: (rows, tolerance, meaning) => {
        const samples = sampleCheckpoints(mixed, { x: 0, y: 0, z: 0 }, rows, tolerance);
        return { samples, summary: summariseCheckpoints(samples, tolerance, meaning), tolerance };
      },
    });
    const a = deferred();
    ui.choose('A.csv', a);
    a.resolve(CSV_A + CSV_B.split('\n')[1] + '\n');
    await flush();
    ui.compare.fire('click');
    expect(ui.table()).toEqual([
      ['Line', 'ID', 'Usage', 'Status', 'Cell', 'Terrain − survey (m)'],
      ['2', 'A1', 'independent', 'height', 'measured', '0.000'],
      ['3', 'A2', 'independent', 'height', 'interpolated', '0.000'],
      ['4', 'B1', 'independent', 'no height', '', ''],
    ]);
  });
});

describe('checkpoint dialog: a table of any length', () => {
  it('pages through 501 rows in file order and reaches the last one', async () => {
    const ui = open();
    const a = deferred();
    ui.choose('long.csv', a);
    a.resolve('id,x,y,z,usage\n' + Array.from({ length: 501 }, (_, i) => `R${i},5,5,0,independent`).join('\n'));
    await flush();
    ui.compare.fire('click');
    expect(ui.table()).toHaveLength(101);
    expect(ui.table()[1]![1]).toBe('R0');
    expect(ui.text()).toContain('of 6: rows 1 to 100 of 501');
    expect(ui.button('Previous').getAttribute('aria-disabled')).toBe('true');
    for (let i = 0; i < 5; i++) ui.button('Next').fire('click');
    expect(ui.table().slice(1).map((r) => r[1])).toEqual(['R500']);
    expect(ui.button('Next').getAttribute('aria-disabled')).toBe('true');
    const page = ui.byLabel('Page');
    page.value = '3';
    page.fire('change');
    expect(ui.table()[1]![1]).toBe('R200');
    page.value = 'x';
    page.fire('change');
    expect([ui.table()[1]![1], page.value]).toEqual(['R200', '3']);
  });
});

describe('checkpoint dialog: Review on scan', () => {
  async function compared(over: Partial<CheckpointDialogInput> = {}) {
    const steps: string[] = [];
    const ui = open({
      review: () => { steps.push(`asked ${modals.length}`); return () => { steps.push('shown'); }; },
      dropped: () => { steps.push('dropped'); },
      ...over,
    });
    const a = deferred();
    ui.choose('A.csv', a);
    a.resolve(CSV_A);
    await flush();
    const review = ui.button('Review on scan');
    expect([review.disabled, review.title]).toEqual([true, 'Press Compare first']);
    ui.compare.fire('click');
    return { ui, steps, review };
  }

  it('is not offered when nothing can show it', () => {
    expect(open().button('Review on scan')).toBeUndefined();
  });

  it('closes the dialog, then shows the review; opened again, the dialog holds the same results', async () => {
    const { ui, steps, review } = await compared();
    const before = ui.table();
    expect(review.disabled).toBe(false);
    review.fire('click');
    expect(steps).toEqual(['asked 1', 'shown']);
    ui.reopen(null);
    expect(modals).toHaveLength(2);
    expect(ui.table()).toEqual(before);
    expect(ui.save.disabled).toBe(false);
    ui.reopen(null);
    expect(modals).toHaveLength(2);
  });

  it.each([
    ['the file', (ui: ReturnType<typeof open>) => { ui.choose('B.csv', deferred()); }],
    ['a column', (ui: ReturnType<typeof open>) => { ui.byLabel('Column for X (easting)').fire('change'); }],
    ['the default usage', (ui: ReturnType<typeof open>) => { ui.byLabel('Usage of every checkpoint').fire('change'); }],
    ['the meaning of the uncertainty', (ui: ReturnType<typeof open>) => { ui.byLabel('Meaning of the reference uncertainty').fire('change'); }],
    ['the tolerance', (ui: ReturnType<typeof open>) => { ui.byLabel('Tolerance in m (optional)').fire('input'); }],
  ])('drops the comparison and turns the saves and the review off once %s changes', async (_, change) => {
    const { ui, steps, review } = await compared();
    review.fire('click');
    ui.reopen(null);
    change(ui);
    expect(steps.at(-1)).toBe('dropped');
    expect([ui.save.disabled, review.disabled, ui.table().length]).toEqual([true, true, 0]);
  });

  it('shows the refusal and stays open when the review is refused', async () => {
    const { ui, steps, review } = await compared({ review: () => { throw new Error('The terrain changed.'); } });
    review.fire('click');
    expect(ui.status()).toBe('The terrain changed.');
    expect(steps).toEqual(['dropped']);
    ui.reopen(null);
    expect(modals).toHaveLength(1);
  });

  it('a file read that ends after the review opened restores nothing', async () => {
    const { ui, steps, review } = await compared();
    review.fire('click');
    ui.reopen(null);
    const late = deferred();
    ui.choose('late.csv', late);
    ui.close.fire('click');
    late.resolve(CSV_B);
    await flush();
    expect(steps).toEqual(['asked 1', 'shown', 'dropped']);
    expect(ui.compare.disabled).toBe(true);
  });

  it('states what is taken as given before a file is chosen', () => {
    expect(open({ assumptions: ['The vertical reference is not checked.'] }).text()).toContain('The vertical reference is not checked.');
  });
});

describe('checkpoint dialog: CSV and summary ZIP', () => {
  const ZIP = 'Save CSV and summary (ZIP)';
  type SaveVersioned = NonNullable<CheckpointDialogInput['saveVersioned']>;
  type Result = Awaited<ReturnType<SaveVersioned>>;
  const ready = (warnings: string[] = []): Result => ({ state: 'ready', key: {} as never, basis: null, value: null, warnings });
  async function compared(saveVersioned: SaveVersioned) {
    const ui = open({ saveVersioned });
    const a = deferred();
    ui.choose('A.csv', a);
    a.resolve(CSV_A);
    await flush();
    const zip = [...(ui.m.footer as Node).walk()].find((n) => n.tag === 'button' && n.textContent === ZIP)!;
    return { ui, zip };
  }

  it('is not offered when nothing can save it', () => {
    const ui = open();
    expect([...(ui.m.footer as Node).walk()].some((n) => n.textContent === ZIP)).toBe(false);
  });

  it('is off before Compare with the reason, and passes on the comparison shown', async () => {
    const got: unknown[] = [];
    const { ui, zip } = await compared(async (c) => { got.push(c); return ready(); });
    expect([zip.disabled, zip.title]).toEqual([true, 'Press Compare first']);
    ui.compare.fire('click');
    expect(zip.disabled).toBe(false);
    ui.save.fire('click');
    zip.fire('click');
    expect(ui.status()).toBe('Preparing the ZIP…');
    expect(zip.disabled).toBe(true);
    await flush();
    expect(got).toEqual(ui.saved);
    expect(got[0]).toBe(ui.saved[0]);
    expect(ui.status()).toBe('ZIP saved.');
    expect(zip.disabled).toBe(false);
  });

  it('shows what the saved ZIP does not record', async () => {
    const { ui, zip } = await compared(async () => ready(['The scan has no SHA-256.']));
    ui.compare.fire('click');
    zip.fire('click');
    await flush();
    expect(ui.status()).toBe('ZIP saved. The scan has no SHA-256.');
  });

  it('clears the results when the terrain changed, and keeps them when the file could not be made', async () => {
    let next: Result = { state: 'failed', code: 'artifact.mismatch', detail: 'The results were not saved: the counts differ.' };
    const { ui, zip } = await compared(async () => next);
    ui.compare.fire('click');
    zip.fire('click');
    await flush();
    expect(ui.status()).toBe('The results were not saved: the counts differ.');
    expect(ui.save.disabled).toBe(false);
    next = { state: 'stale', code: 'source.changed', detail: 'The terrain on screen changed.' };
    zip.fire('click');
    await flush();
    expect(ui.status()).toBe('The terrain on screen changed.');
    expect([ui.save.disabled, zip.disabled, ui.results().length]).toEqual([true, true, 0]);
  });

  it.each(['close', 'a changed tolerance'])('aborts the save on %s and ignores its result', async (how) => {
    let signal!: AbortSignal;
    let settle!: (r: Result) => void;
    const { ui, zip } = await compared((_c, s) => { signal = s; return new Promise((r) => { settle = r; }); });
    ui.compare.fire('click');
    zip.fire('click');
    expect(signal.aborted).toBe(false);
    if (how === 'close') ui.close.fire('click');
    else ui.byLabel('Tolerance in m (optional)').fire('input');
    expect(signal.aborted).toBe(true);
    const before = ui.status();
    settle(ready());
    await flush();
    expect(ui.status()).toBe(before);
    expect(before).toBe('');
  });

  it('says what the share and the CSV column count, once there are results', async () => {
    const { ui } = await compared(async () => ready());
    const note = 'The share within the tolerance counts every independent checkpoint on the terrain, with or without a height. In the results CSV, eligible counts only those with a height.';
    expect(ui.text()).not.toContain(note);
    ui.compare.fire('click');
    expect(ui.text()).toContain(note);
  });

  it('announces its status', () => {
    expect(open().byLabel('Checkpoint status').getAttribute('role')).toBe('status');
  });
});

describe('checkpoint dialog: survey points from a LandXML file', () => {
  const SCAN: SurveyScanFrame = { crs: 'EPSG:26919', crsNamed: true, verticalReference: null, unit: 'm' };
  /** One cell, 82.25 high, around the point P17. */
  const CELL: CheckpointGrid = { z: new Float32Array([82.25]), coverage: new Uint8Array([2]), cols: 1, rows: 1, cellSizeM: 10, originH1: 0, originH2: 0 };
  const AT = { x: 512345, y: 3209995, z: 0 };

  function openSurvey(over: Partial<CheckpointDialogInput> = {}, scan = SCAN) {
    const sources: Array<SurveySource | undefined> = [];
    let dropped = 0;
    const ui = open({
      survey: { scan, notes: ['The scan names no height unit.'] },
      compare: (rows, tolerance, meaning, survey) => {
        ui.compared.push(rows);
        sources.push(survey);
        return compareCheckpoints(CELL, AT, rows, tolerance, meaning);
      },
      dropped: () => { dropped++; },
      ...over,
    });
    const xml = ui.byLabel('Survey points file');
    const set = (label: string, value: string) => { const s = ui.byLabel(label); s.value = value; s.fire('change'); };
    const facts = () => ui.byLabel('What the file declares').children.map((c) => c.textContent);
    return {
      ...ui, xml, set, sources,
      /** The lines of the comparison, without those that state what the file declares. */
      results: () => ui.results().slice(facts().length),
      facts,
      drops: () => dropped,
      pick: (name: string, bytes: Promise<ArrayBuffer>, size = 1) => { xml.files = [{ name, size, arrayBuffer: () => bytes }]; xml.fire('change'); },
      async give(text: string, name = 'site.xml') {
        const b = xmlBytes(text);
        xml.files = [{ name, size: b.length, arrayBuffer: async () => b.buffer }];
        xml.fire('change');
        await vi.waitFor(() => { if (/^Reading/.test(ui.status())) throw new Error('reading'); });
      },
      confirm(unit = 'm') {
        set('Horizontal system of the file', 'scan');
        set('Vertical reference of the file', 'scan');
        set('Order of the values', 'northing-first');
        set('Unit of X and Y in the file', unit);
        set('Unit of heights in the file', unit);
      },
      frame: () => ui.byLabel('Frame check').textContent,
      roles: () => ui.byLabel('Roles given').textContent,
    };
  }

  it('offers the file only when the dialog is given a frame to compare it with', () => {
    expect(open().byLabel('Survey points file')).toBeUndefined();
    expect(openSurvey().xml.accept).toContain('.xml');
  });

  it('compares nothing until the frame is confirmed, then P17 only once it has a role', async () => {
    const ui = openSurvey();
    await ui.give(landXml(TWO_POINTS));
    expect(ui.status()).toBe('2 survey points read from site.xml.');
    expect(ui.facts()).toEqual(['Units: Metric', 'Unit of X and Y: meter', 'Unit of heights: meter', 'The scan names no height unit.']);
    expect(ui.compare.disabled).toBe(true);
    expect(ui.compare.title).toBe('Confirm the horizontal system, the vertical reference, the order of the values, the unit of X and Y and the unit of heights of the file.');
    ui.confirm();
    expect([ui.compare.disabled, ui.frame()]).toEqual([false, '']);
    expect(ui.roles()).toBe('2 points. No role: 2. Ticked: 0.');

    // With no role, the terrain is read and nothing counts.
    ui.compare.fire('click');
    expect(ui.compared.at(-1)!.map((r) => [r.id, r.usage])).toEqual([['P17', null], ['CTRL1', null]]);
    expect(ui.results()[0]).toBe('Checkpoints in the file: 2. Not read: 0. Outside the terrain: 0. Not independent: 2.');
    expect(ui.table().find((r) => r[1] === 'P17' && r.length === 6 && r[3] === 'height')).toEqual(['1', 'P17', 'not read: not stated', 'height', 'measured', '0.125']);

    ui.set('Role of point 2, CTRL1', 'control');
    expect(ui.save.disabled).toBe(true);
    ui.compare.fire('click');
    expect(ui.results()[1]).toBe('Independent checkpoints on the terrain: 0. With a height: 0. Over a cell with no height: 0.');

    ui.set('Role of point 1, P17', 'independent');
    ui.compare.fire('click');
    expect(ui.results()).toEqual([
      'Checkpoints in the file: 2. Not read: 0. Outside the terrain: 0. Not independent: 1.',
      'Independent checkpoints on the terrain: 1. With a height: 1. Over a cell with no height: 0.',
      'No accuracy figure: 1 independent checkpoints with a height, fewer than 20.',
    ]);
    const [p17] = ui.compared.at(-1)!;
    expect(p17).toMatchObject({ line: 1, id: 'P17', x: 512345.75, y: 3210000.25, z: 82.125, usage: 'independent', sigma: null });
    expect(ui.sources.at(-1)).toMatchObject({ fileName: 'site.xml', xyUnit: 'm', zUnit: 'm', roles: ['independent', 'control'] });
    expect(ui.sources.at(-1)!.fileSha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('gives a role to one point, to the ticked points and to all', async () => {
    const ui = openSurvey();
    await ui.give(landXml(`${TWO_POINTS}<CgPoint name="P18">3210002 512346 82</CgPoint><CgPoint>3210003 512346 82</CgPoint>`));
    ui.confirm();
    const ticked = ui.button('Assign to the ticked points');
    expect([ticked.disabled, ticked.title]).toEqual([true, 'Tick a point first']);
    const tick = (label: string) => { const c = ui.byLabel(label) as unknown as { checked: boolean; fire: (t: string) => void }; c.checked = true; c.fire('change'); };
    tick('Tick point 1, P17');
    tick('Tick point 3, P18');
    ui.set('Role to assign', 'independent');
    ticked.fire('click');
    expect(ui.roles()).toBe('4 points. Independent: 2. No role: 2. Ticked: 2.');
    expect(ui.byLabel('Role of point 3, P18').value).toBe('independent');
    ui.button('Clear ticks').fire('click');
    expect(ticked.disabled).toBe(true);

    ui.button('Assign to all points').fire('click');
    expect(ui.roles()).toBe('4 points. Independent: 3. No role: 1. Ticked: 0. 1 point has no name and was left as it was: an independent checkpoint needs one.');
    expect(ui.byLabel('Role of point 4').children.map((c) => c.value)).toEqual(['', 'control', 'registration', 'parameter-tuning', 'manual-correction']);
    ui.set('Role to assign', 'control');
    ui.button('Tick this page').fire('click');
    ticked.fire('click');
    expect(ui.roles()).toBe('4 points. Control: 4. No role: 0. Ticked: 4.');
    ui.set('Role to assign', '');
    ui.button('Assign to all points').fire('click');
    expect(ui.roles()).toBe('4 points. No role: 4. Ticked: 4.');
  });

  it('lists the coordinates of a point before its role, beside its name', async () => {
    const ui = openSurvey();
    await ui.give(landXml(TWO_POINTS));
    const [head, first] = ui.table();
    expect(head).toEqual(['Tick', 'Point', 'Name', 'Northing, easting, elevation', 'Role', 'Description']);
    expect([first![2], first![3]]).toEqual(['P17', '3210000.25\n512345.75\n82.125']);
  });

  it('keeps ticks and roles on other pages of a long list', async () => {
    const ui = openSurvey();
    await ui.give(landXml(Array.from({ length: 150 }, (_, i) => `<CgPoint name="p${i + 1}">1 2 3</CgPoint>`).join('')));
    ui.button('Tick this page').fire('click');
    expect(ui.roles()).toBe('150 points. No role: 150. Ticked: 100.');
    ui.set('Role to assign', 'control');
    ui.button('Assign to the ticked points').fire('click');
    expect(ui.byLabel('Page of survey points')).toBeDefined();
    ui.byLabel('Next page of survey points').fire('click');
    expect([ui.byLabel('Role of point 150, p150').value, ui.roles()]).toEqual(['', '150 points. Control: 100. No role: 50. Ticked: 100.']);
    ui.button('Previous').fire('click');
    expect(ui.byLabel('Role of point 100, p100').value).toBe('control');
  });

  it('drops the comparison when a role, a confirmation or the file changes', async () => {
    const ui = openSurvey();
    await ui.give(landXml(TWO_POINTS));
    ui.confirm();
    for (const change of [
      () => ui.set('Role of point 1, P17', 'control'),
      () => ui.set('Vertical reference of the file', 'scan'),
      () => ui.button('Assign to all points').fire('click'),
    ]) {
      ui.compare.fire('click');
      expect(ui.save.disabled).toBe(false);
      const before = ui.drops();
      change();
      expect([ui.save.disabled, ui.results(), ui.drops()]).toEqual([true, [], before + 1]);
    }
    ui.set('Vertical reference of the file', 'other');
    expect(ui.compare.disabled).toBe(true);
    expect(ui.frame()).toBe('Points with another vertical reference than the scan are not compared. Heights are not transformed.');
  });

  it('converts a file in feet and says so', async () => {
    const ui = openSurvey();
    await ui.give(landXml('<CgPoint name="P17">10531497.0472 1680924.3766 269.4390</CgPoint>', '<Units><Imperial linearUnit="foot" elevationUnit="feet"/></Units>'));
    ui.confirm('ft');
    expect(ui.frame()).toBe('Coordinates are converted to m by unit factors only.');
    ui.compare.fire('click');
    const [r] = ui.compared.at(-1)!;
    expect([r!.x, r!.y, r!.z]).toEqual([1680924.3766 * 0.3048, 10531497.0472 * 0.3048, 269.439 * 0.3048]);
    ui.set('Unit of X and Y in the file', 'US ft');
    expect(ui.frame()).toBe('The file declares X and Y in "foot", and US survey feet (US ft) is chosen.');
  });

  it('says which point shares the ID of an independent one when it has no role', async () => {
    const ui = openSurvey();
    await ui.give(landXml('<CgPoint name="P17">3210000.25 512345.75 82.125</CgPoint><CgPoint name="P17">3210000.25 512345.75</CgPoint>'));
    expect(ui.status()).toBe('2 survey points read from site.xml. 1 of them cannot be compared; the reason is in the list.');
    ui.confirm();
    ui.set('Role of point 1, P17', 'independent');
    ui.compare.fire('click');
    expect(ui.results()[0]).toContain('Not read: 1.');
    expect(ui.results().at(-1)).toBe('No accuracy figure: a point with no role has the ID of an independent checkpoint (P17).');
  });

  it('uses the standard error of the file only once its meaning is chosen', async () => {
    const ui = openSurvey();
    const meaning = ui.byLabel('Meaning of the reference uncertainty');
    await ui.give(landXml(TWO_POINTS));
    expect([meaning.disabled, meaning.title]).toEqual([true, 'The file gives no standard error of its elevations']);
    await ui.give(landXml(TWO_POINTS.replace('name="P17"', 'name="P17" elevationStdError="0.01"')));
    expect(ui.facts()).toContain('A standard error of the height for 1 point. It is used only when you choose what the reference uncertainty states.');
    ui.confirm();
    expect(meaning.disabled).toBe(false);
    ui.compare.fire('click');
    expect(ui.compared.at(-1)![0]!.sigma).toBeNull();
    meaning.value = 'standard-deviation';
    meaning.fire('change');
    ui.compare.fire('click');
    expect(ui.compared.at(-1)![0]!.sigma).toBe(0.01);
  });

  it('does not carry the meaning of the uncertainty from one CSV to the next, with or without a survey file option', async () => {
    for (const ui of [open(), openSurvey()]) {
      const meaning = ui.byLabel('Meaning of the reference uncertainty');
      const give = async (name: string) => {
        const csv = deferred();
        ui.choose(name, csv);
        csv.resolve('id,x,y,z,usage,sigma\nA1,5,5,0,independent,0.05\n');
        await flush();
      };
      await give('first.csv');
      meaning.value = 'standard-deviation';
      meaning.fire('change');
      await give('second.csv');
      expect(meaning.value).toBe('unknown');
    }
  });

  it('does not carry the meaning of the uncertainty from one file to the next', async () => {
    const ui = openSurvey();
    const meaning = ui.byLabel('Meaning of the reference uncertainty');
    const withError = landXml(TWO_POINTS.replace('name="P17"', 'name="P17" elevationStdError="0.05"'));
    const table = async () => {
      const csv = deferred();
      ui.choose('sigma.csv', csv);
      csv.resolve('id,x,y,z,usage,sigma\nA1,5,5,0,independent,0.05\n');
      await flush();
    };
    const choose = () => { meaning.value = 'standard-deviation'; meaning.fire('change'); };
    const points = async () => {
      await ui.give(withError);
      ui.confirm();
      ui.compare.fire('click');
    };
    // From a table to survey points.
    await table();
    choose();
    await points();
    expect([meaning.value, meaning.disabled, ui.compared.at(-1)![0]!.sigma, ui.sources.at(-1)!.meaning]).toEqual(['unknown', false, null, 'unknown']);
    // From survey points to survey points.
    choose();
    await points();
    expect([meaning.value, ui.compared.at(-1)![0]!.sigma, ui.sources.at(-1)!.meaning]).toEqual(['unknown', null, 'unknown']);
    // From survey points to a table.
    choose();
    await table();
    expect([meaning.value, meaning.disabled]).toEqual(['unknown', false]);
  });

  it('gives the focus of a control that goes off to the one beside it', async () => {
    const page = { activeElement: null as unknown };
    vi.stubGlobal('document', page);
    try {
      const ui = openSurvey();
      const focusable = (n: unknown) => Object.assign(n as object, { focus() { page.activeElement = n; } });
      for (const c of [ui.xml, ui.button('Tick this page')]) focusable(c);
      const cancel = ui.button('Cancel reading');
      for (const bytes of [xmlBytes(landXml(TWO_POINTS)), xmlBytes('no XML')]) {
        ui.pick('site.xml', Promise.resolve(bytes.buffer));
        page.activeElement = cancel;
        await vi.waitFor(() => { if (/^Reading/.test(ui.status())) throw new Error('reading'); });
        expect(page.activeElement).toBe(ui.xml);
      }
      await ui.give(landXml(TWO_POINTS));
      const clear = ui.button('Clear ticks');
      ui.button('Tick this page').fire('click');
      page.activeElement = clear;
      clear.fire('click');
      expect(clear.disabled).toBe(true);
      expect(page.activeElement).toBe(ui.button('Tick this page'));

      // Focus anywhere else stays where it is.
      page.activeElement = ui.compare;
      await ui.give(landXml(TWO_POINTS));
      clear.fire('click');
      expect(page.activeElement).toBe(ui.compare);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('marks what the file declares and the results do not record', async () => {
    const ui = openSurvey();
    await ui.give(landXml(TWO_POINTS, '<CoordinateSystem name="Site" fileLocation="site.csmap"/>'));
    expect(ui.facts().slice(0, 2)).toEqual(['Coordinate system: Site', 'File location (left out of the ZIP): site.csmap']);
  });

  it('refuses a file whole, with the reason, and keeps nothing of the one before', async () => {
    const ui = openSurvey();
    await ui.give(landXml(TWO_POINTS));
    ui.confirm();
    await ui.give(landXml(TWO_POINTS).replace('<LandXML', '<!DOCTYPE LandXML SYSTEM "http://127.0.0.1/x.dtd"><LandXML'));
    expect(ui.status()).toBe('Line 2: the file has a document type or entity declaration. Files with one are not read.');
    expect([ui.compare.disabled, ui.facts()]).toEqual([true, []]);
    ui.compare.fire('click');
    expect(ui.compared).toHaveLength(0);
    await ui.give(landXml(TWO_POINTS, '<CoordinateSystem epsgCode="26918"/>'));
    expect(ui.status()).toBe('The file declares EPSG:26918 and the scan is in EPSG:26919. Coordinates are not transformed between them.');
    // The confirmation of the first file does not carry over.
    await ui.give(landXml(TWO_POINTS));
    expect(ui.byLabel('Horizontal system of the file').value).toBe('');
  });

  it('refuses a large file before it is read', () => {
    const ui = openSurvey();
    const bytes = vi.fn();
    ui.xml.files = [{ name: 'big.xml', size: 16 * 1024 * 1024 + 1, arrayBuffer: bytes }];
    ui.xml.fire('change');
    return vi.waitFor(() => {
      expect(ui.status()).toBe('The file is 16.1 MiB. Files up to 16 MiB are read.');
      expect(bytes).not.toHaveBeenCalled();
    });
  });

  it('stops a read on Cancel, on close and when a table is chosen, and drops what arrives late', async () => {
    const bytes = xmlBytes(landXml(TWO_POINTS)).buffer;
    for (const how of ['cancel', 'close', 'table'] as const) {
      const ui = openSurvey();
      let arrive!: (b: ArrayBuffer) => void;
      ui.pick('site.xml', new Promise((r) => { arrive = r; }));
      const cancel = ui.button('Cancel reading') as unknown as { hidden: boolean; fire: (t: string) => void };
      expect([ui.status(), cancel.hidden]).toEqual(['Reading the survey points…', false]);
      if (how === 'cancel') cancel.fire('click');
      else if (how === 'close') ui.m.close();
      else {
        const csv = deferred();
        ui.choose('B.csv', csv);
        csv.resolve(CSV_B);
      }
      await flush();
      arrive(bytes);
      await flush();
      await flush();
      expect(cancel.hidden).toBe(true);
      expect(ui.status()).toBe(how === 'table' ? '1 lines read from B.csv.' : 'Reading was cancelled. Choose the file again to read it.');
      expect([ui.compare.disabled, ui.facts()]).toEqual([how !== 'table', []]);
    }
  });

  it('shows the file chosen last when an earlier one fails late', async () => {
    const ui = openSurvey();
    let fail!: (e: Error) => void;
    let arrive!: (b: ArrayBuffer) => void;
    ui.pick('first.xml', new Promise((_, no) => { fail = no; }));
    ui.pick('second.xml', new Promise((yes) => { arrive = yes; }));
    fail(new Error('gone'));
    await flush();
    await flush();
    expect([ui.status(), (ui.button('Cancel reading') as unknown as { hidden: boolean }).hidden]).toEqual(['Reading the survey points…', false]);
    arrive(xmlBytes(landXml(TWO_POINTS)).buffer);
    await vi.waitFor(() => expect(ui.status()).toBe('2 survey points read from second.xml.'));
  });

  it('holds one file at a time', async () => {
    const ui = openSurvey();
    const a = deferred();
    ui.choose('A.csv', a);
    a.resolve(CSV_A);
    await flush();
    const usage = ui.byLabel('Usage of every checkpoint');
    ui.compare.fire('click');
    await ui.give(landXml(TWO_POINTS));
    expect(ui.byLabel('Column for X (easting)')).toBeUndefined();
    expect(ui.compare.disabled).toBe(true);
    ui.confirm();
    ui.compare.fire('click');
    expect(ui.sources.map((s) => s?.fileName)).toEqual([undefined, 'site.xml']);

    // A table read before the points were chosen does not come back.
    const late = deferred();
    ui.choose('late.csv', late);
    await ui.give(landXml(TWO_POINTS));
    late.resolve(CSV_B);
    await flush();
    expect(ui.status()).toBe('2 survey points read from site.xml.');

    const b = deferred();
    ui.choose('B.csv', b);
    b.resolve(CSV_B);
    await flush();
    expect([ui.facts(), ui.compare.disabled, usage.disabled]).toEqual([[], false, true]);
    ui.compare.fire('click');
    expect(ui.compared.at(-1)!.map((r) => r.id)).toEqual(['B1']);
    expect(ui.sources.at(-1)).toBeUndefined();
  });
});
