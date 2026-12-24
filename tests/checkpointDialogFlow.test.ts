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
import { sampleCheckpoints, summariseCheckpoints, type CheckpointGrid } from '../src/validation/checkpointTerrain';
import type { CheckpointRow } from '../src/validation/checkpointCsv';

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
  openCheckpointDialog(d);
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
    d, m, compared, saved, choose, byLabel,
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
