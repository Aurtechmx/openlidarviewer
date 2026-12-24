/**
 * The queue during a batch run: the file list is locked, a refused change says
 * why, a dropped file stays in the dialog, and a stop keeps what finished.
 * The runner is the real one; only the decode can be held.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeEl as BaseFakeEl } from './helpers/exportPanelPillDomFake';
import { PointCloud } from '../src/model/PointCloud';

const rec = vi.hoisted(() => ({
  decoded: [] as string[],
  hold: null as null | Promise<void>,
  onHeld: () => {},
  reject: null as null | Error,
}));

vi.mock('../src/convert/decodeFull', () => ({
  decodeFull: async (_buf: ArrayBuffer, name: string, signal?: AbortSignal) => {
    rec.decoded.push(name);
    if (rec.hold && rec.decoded.length === 1) { rec.onHeld(); await rec.hold; }
    if (signal?.aborted) throw new Error('Load cancelled');
    return new PointCloud({ positions: Float32Array.from([0, 0, 0, 1, 1, 1]), origin: [0, 0, 0], sourceFormat: 'xyz', name });
  },
}));

vi.mock('../src/convert/convertRunner', async (orig) => {
  const real = await orig<typeof import('../src/convert/convertRunner')>();
  return {
    ...real,
    runBatch: async (...args: Parameters<typeof real.runBatch>) => {
      const out = await real.runBatch(...args);
      if (rec.reject) throw rec.reject;
      return out;
    },
  };
});

type FakeEvent = { target?: unknown; relatedTarget?: unknown; dataTransfer?: { files: File[]; items?: { webkitGetAsEntry(): { isDirectory: boolean } }[] }; prevented: boolean; stopped: boolean; preventDefault(): void; stopPropagation(): void };

class FakeEl extends BaseFakeEl {
  files: File[] = [];
  private readonly _on: Record<string, ((e: FakeEvent) => void)[]> = {};
  override addEventListener(type?: string, handler?: (e: FakeEvent) => void): void {
    (this._on[type!] ??= []).push(handler!);
  }
  fire(type: string, props: Partial<FakeEvent> = {}): FakeEvent {
    const e: FakeEvent = {
      target: this, prevented: false, stopped: false, ...props,
      preventDefault() { this.prevented = true; },
      stopPropagation() { this.stopped = true; },
    };
    for (const h of this._on[type] ?? []) h(e);
    return e;
  }
}

const region = new FakeEl('span');

beforeAll(() => {
  const g = globalThis as unknown as Record<string, unknown>;
  g.document = {
    createElement: (tag: string) => new FakeEl(tag),
    createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
    querySelector: () => region,
    activeElement: null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  g.HTMLInputElement = class {};
  g.HTMLAnchorElement = class {};
});

beforeEach(() => {
  rec.decoded = [];
  rec.hold = null;
  rec.reject = null;
  region.textContent = '';
});

interface Converter { element: FakeEl; _convert(): Promise<void> }

const file = (name: string): File => new File([new Uint8Array(8)], name);
const all = (bc: Converter, cls: string): FakeEl[] => bc.element.findByClass(cls) as FakeEl[];
const names = (bc: Converter): string[] => all(bc, 'olv-bc-file-name').map((n) => n.textContent);
const states = (bc: Converter): string[] => all(bc, 'olv-bc-file-row').map((r) => r.dataset.state);
const removeRow = (bc: Converter, i: number): void => { all(bc, 'olv-bc-file-del')[i].fire('click'); };
const pick = (bc: Converter, ...files: File[]): void => {
  const input = all(bc, 'olv-file-input')[0];
  input.files = files;
  input.fire('change');
};

async function converter(...queued: string[]): Promise<Converter> {
  const { BatchConverter } = await import('../src/ui/BatchConverter');
  const bc = new BatchConverter(new FakeEl('div') as unknown as HTMLElement) as unknown as Converter;
  all(bc, 'olv-bc-pill').find((p) => p.textContent === 'XYZ')!.fire('click');
  pick(bc, ...queued.map(file));
  return bc;
}

/** Start a run and return once its first file is held in the decode. */
async function heldRun(bc: Converter): Promise<{ finish(): Promise<void> }> {
  let release!: () => void;
  rec.hold = new Promise((r) => { release = r; });
  const held = new Promise<void>((r) => { rec.onHeld = r; });
  const run = bc._convert();
  await held;
  return { finish: () => { release(); return run; } };
}

describe('the queue during a run', () => {
  it('refuses to remove a file, says why, and converts every queued file', async () => {
    const { QUEUE_LOCKED_REASON } = await import('../src/ui/BatchConverter');
    const bc = await converter('a.las', 'b.las', 'c.las');
    const run = await heldRun(bc);
    expect(all(bc, 'olv-bc-file-del').map((b) => b.attrs['aria-disabled'])).toEqual(['true', 'true', 'true']);
    removeRow(bc, 2);
    removeRow(bc, 0);
    expect(names(bc)).toEqual(['a.las', 'b.las', 'c.las']);
    expect(region.textContent).toBe(QUEUE_LOCKED_REASON);
    await run.finish();
    expect(rec.decoded).toEqual(['a.las', 'b.las', 'c.las']);
    expect(states(bc)).toEqual(['done', 'done', 'done']);
    expect(all(bc, 'olv-bc-row-dl')).toHaveLength(3);
  });

  it('refuses picked and dropped files and keeps the file picker closed', async () => {
    const { QUEUE_LOCKED_REASON } = await import('../src/ui/BatchConverter');
    const bc = await converter('a.las', 'b.las');
    const run = await heldRun(bc);
    for (const add of [
      () => { expect(all(bc, 'olv-file-input')[0].fire('click').prevented).toBe(true); },
      () => { pick(bc, file('d.las')); },
      () => { bc.element.fire('drop', { dataTransfer: { files: [file('d.las')] } }); },
    ]) {
      region.textContent = '';
      add();
      expect(region.textContent).toBe(QUEUE_LOCKED_REASON);
    }
    expect(names(bc)).toEqual(['a.las', 'b.las']);
    await run.finish();
    expect(states(bc)).toEqual(['done', 'done']);
  });

  it('states the reason in the file field while the run is on, then takes files again', async () => {
    const { QUEUE_LOCKED_REASON } = await import('../src/ui/BatchConverter');
    const bc = await converter('a.las', 'b.las');
    const fieldText = (): string => all(bc, 'olv-bc-drop-text')[0].textContent;
    expect(fieldText()).toContain('Drop point-cloud files here');
    const run = await heldRun(bc);
    expect(fieldText()).toBe(QUEUE_LOCKED_REASON);
    await run.finish();
    expect(fieldText()).toContain('Drop point-cloud files here');
    expect(all(bc, 'olv-file-input')[0].fire('click').prevented).toBe(false);
    removeRow(bc, 0);
    pick(bc, file('d.las'));
    expect(names(bc)).toEqual(['b.las', 'd.las']);
    expect(region.textContent).toBe('');
  });
});

describe('a run that stops', () => {
  it('shows the reason and marks no file converted when no output came back', async () => {
    const bc = await converter('a.las', 'b.las');
    rec.reject = new Error('out of memory');
    await bc._convert();
    expect(all(bc, 'olv-bc-row-error').map((p) => p.textContent)).toEqual(['Conversion stopped: out of memory']);
    expect(states(bc)).toEqual(['waiting', 'waiting']);
  });
});

describe('a drop on the open dialog', () => {
  it('queues the files and does not reach the page behind it', async () => {
    const bc = await converter();
    const over = bc.element.fire('dragover');
    expect([over.prevented, over.stopped]).toEqual([true, true]);
    expect(all(bc, 'olv-bc-drop')[0].classList.contains('is-drag')).toBe(true);
    const drop = bc.element.fire('drop', { dataTransfer: { files: [file('a.las'), file('b.las')] } });
    expect([drop.prevented, drop.stopped]).toEqual([true, true]);
    expect(all(bc, 'olv-bc-drop')[0].classList.contains('is-drag')).toBe(false);
    expect(names(bc)).toEqual(['a.las', 'b.las']);
  });

  it('leaves a folder out, says so, and queues the files that came with it', async () => {
    const { FOLDER_REFUSED } = await import('../src/ui/BatchConverter');
    const bc = await converter();
    const entry = (isDirectory: boolean) => ({ webkitGetAsEntry: () => ({ isDirectory }) });
    const fieldText = (): string => all(bc, 'olv-bc-drop-text')[0].textContent;
    bc.element.fire('drop', { dataTransfer: { files: [file('Scans')], items: [entry(true)] } });
    expect(names(bc)).toEqual([]);
    expect([fieldText(), region.textContent]).toEqual([FOLDER_REFUSED, FOLDER_REFUSED]);
    bc.element.fire('drop', { dataTransfer: { files: [file('a.las'), file('Scans')], items: [entry(false), entry(true)] } });
    expect(names(bc)).toEqual(['a.las']);
    expect(fieldText()).toBe(FOLDER_REFUSED);
    bc.element.fire('drop', { dataTransfer: { files: [file('b.las')], items: [entry(false)] } });
    expect(fieldText()).toContain('Drop point-cloud files here');
  });

  it('gives the lock as the reason when a folder is dropped during a run', async () => {
    const { QUEUE_LOCKED_REASON } = await import('../src/ui/BatchConverter');
    const bc = await converter('a.las');
    const run = await heldRun(bc);
    bc.element.fire('drop', { dataTransfer: { files: [file('Scans')], items: [{ webkitGetAsEntry: () => ({ isDirectory: true }) }] } });
    expect(region.textContent).toBe(QUEUE_LOCKED_REASON);
    await run.finish();
  });

  it('leaves the finished dots alone when it, or the picker, brings no file', async () => {
    const bc = await converter('a.las');
    await bc._convert();
    bc.element.fire('drop', { dataTransfer: { files: [] } });
    pick(bc);
    expect(states(bc)).toEqual(['done']);
  });
});
