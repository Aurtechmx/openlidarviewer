/**
 * The batch converter's information-loss block: the list before a run, the
 * check, strict mode, ticks that end with the request they were given for, a
 * withheld file between two written ones, and the saved list.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeEl as BaseFakeEl } from './helpers/exportPanelPillDomFake';
import { readSpectralLas, buildSpectralLas, spectralGrid } from './helpers/spectralLas';
import { buildLas } from './helpers/rawLas';

const rec = vi.hoisted(() => ({
  downloads: [] as { name: string; bytes: Uint8Array }[],
  hold: null as null | Promise<void>,
  onHeld: () => {},
}));

vi.mock('../src/io/download', async (orig) => ({
  ...(await orig<typeof import('../src/io/download')>()),
  downloadBytes: (name: string, bytes: Uint8Array) => { rec.downloads.push({ name, bytes }); },
}));
vi.mock('../src/convert/decodeFull', async (orig) => {
  const real = await orig<typeof import('../src/convert/decodeFull')>();
  return {
    decodeFull: async (...args: Parameters<typeof real.decodeFull>) => {
      if (rec.hold) { rec.onHeld(); await rec.hold; }
      if (args[2]?.aborted) throw new Error('Load cancelled');
      return real.decodeFull(...args);
    },
  };
});

class FakeEl extends BaseFakeEl {
  files: File[] = [];
  private readonly _on: Record<string, ((e: unknown) => void)[]> = {};
  override addEventListener(type?: string, handler?: (e: never) => void): void { (this._on[type!] ??= []).push(handler as never); }
  fire(type: string): void {
    for (const h of this._on[type] ?? []) h({ target: this, preventDefault() {}, stopPropagation() {} });
  }
}

beforeAll(() => {
  const g = globalThis as unknown as Record<string, unknown>;
  g.document = {
    createElement: (tag: string) => new FakeEl(tag), createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
    querySelector: () => new FakeEl('span'), activeElement: null, addEventListener() {}, removeEventListener() {},
  };
  g.HTMLInputElement = class {};
  g.HTMLAnchorElement = class {};
});
beforeEach(() => { rec.downloads = []; rec.hold = null; });

interface Converter { element: FakeEl; _convert(): Promise<void>; _check(): Promise<void>; _busy: boolean; _abort?: AbortController; close(): void }

const nirLas = (name: string): File => new File([buildSpectralLas(8, spectralGrid()).slice()], name);
const rgbLas = (name: string): File => new File([buildSpectralLas(7, spectralGrid()).slice()], name);
const N = spectralGrid().length;
const all = (bc: Converter, cls: string): FakeEl[] => bc.element.findByClass(cls) as FakeEl[];
const text = (bc: Converter, cls: string): string => all(bc, cls).map((e) => e.textContent).join(' | ');
const states = (bc: Converter): string[] => all(bc, 'olv-bc-file-row').map((r) => r.dataset.state);
const settle = async (): Promise<void> => { for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0)); };
const boxOf = (bc: Converter, label: string): FakeEl =>
  all(bc, 'olv-export-fullres-label').find((l) => l.textContent.includes(label))!.children[0] as FakeEl;
const tick = (bc: Converter, label: string, on = true): void => { const b = boxOf(bc, label); b.checked = on; b.fire('change'); };
const format = (bc: Converter, label: string): void => { all(bc, 'olv-bc-pill').find((p) => p.textContent === label)!.fire('click'); };
const pick = async (bc: Converter, ...files: File[]): Promise<void> => {
  const input = all(bc, 'olv-file-input')[0];
  input.files = files;
  input.fire('change');
  await settle();
};
const REDUCED = 'Allow a reduced copy';
const STRICT = 'Stop on information loss';
const SAVE = 'Save conversion-losses.json';

async function converter(label: string, ...files: File[]): Promise<Converter> {
  const { BatchConverter } = await import('../src/ui/BatchConverter');
  const bc = new BatchConverter(new FakeEl('div') as unknown as HTMLElement) as unknown as Converter;
  format(bc, label);
  await pick(bc, ...files);
  return bc;
}

describe('the list before a run', () => {
  it('names the fields the header shows a target cannot hold, with the point count, and what is open', async () => {
    const bc = await converter('LAS 1.2', nirLas('a.las'));
    const rows = text(bc, 'olv-loss-row');
    expect(rows).toContain(`Near-infrared not written · ${N} points`);
    expect(rows).toContain('Refused unless its box is ticked. LAS 1.4 keeps it.');
    expect(text(bc, 'olv-loss-basis')).toBe(`From the file header (${N} points).`);
    expect(text(bc, 'olv-loss-open')).toContain('Classes above 31 written as another class');
    format(bc, 'LAS 1.4');
    expect(text(bc, 'olv-loss-row')).not.toContain('Near-infrared');
  });

  it('names the class descriptions of a file as open, and holds nothing back for them', async () => {
    const data = new Uint8Array(256 * 16);
    data.set([66, ...new TextEncoder().encode('Kerb')], 0);
    const bytes = buildLas({ version: '1.4', pdrf: 6, points: [{ cls: 66 }, { cls: 2 }], vlrs: [{ userId: 'LASF_Spec', recordId: 0, data }] });
    const bc = await converter('LAS 1.2', new File([bytes.slice()], 'a.las'));
    expect(text(bc, 'olv-loss-open')).toContain('Class descriptions not written');
    tick(bc, 'Allow classes above 31 to wrap');
    await bc._convert();
    expect(states(bc)).toEqual(['done']);
  });

  it('counts the records a cut file does not hold', async () => {
    const bytes = buildLas({ version: '1.2', pdrf: 0, points: [{ cls: 2 }, { cls: 2 }, { cls: 5 }] });
    const bc = await converter('LAS 1.4', new File([bytes.slice(0, bytes.length - 20)], 'cut.las'));
    expect(text(bc, 'olv-loss-row')).toContain('Source points not in the output · 1 point');
  });

  it('names the columns XYZ and ASC leave out', async () => {
    const bc = await converter('XYZ', rgbLas('a.las'));
    for (const label of ['Classes not written', 'Return numbers not written', 'Intensity not written']) expect(text(bc, 'olv-loss-row')).toContain(label);
    format(bc, 'ASC');
    expect(text(bc, 'olv-loss-row')).toContain('Colour not written');
    expect(text(bc, 'olv-loss-row')).not.toContain('Intensity not written');
  });

  it('says a file of another format is listed once it is read', async () => {
    const bc = await converter('LAS 1.4', new File(['0 0 0\n1 1 1\n'], 'a.xyz'));
    expect(text(bc, 'olv-loss-basis')).toBe('The file has not been read.');
    expect(text(bc, 'olv-loss-open')).toBe('Known once the file is read: Fields of this file.');
  });

  it('leaves a list opened or closed by hand as it is when the lists are drawn again', async () => {
    const open = (bc: Converter): boolean[] => all(bc, 'olv-loss-file').map((d) => 'open' in d.attrs);
    const bc = await converter('LAS 1.2', nirLas('a.las'));
    expect(open(bc)).toEqual([true]);
    await pick(bc, nirLas('b.las'));
    expect(open(bc)).toEqual([false, false]);
    all(bc, 'olv-loss-file')[1].setAttribute('open', '');
    format(bc, 'XYZ');
    expect(open(bc)).toEqual([false, true]);
    await pick(bc, nirLas('c.las'));
    expect(open(bc)).toEqual([false, true, false]);
    delete all(bc, 'olv-loss-file')[1].attrs.open;
    format(bc, 'LAS 1.2');
    expect(open(bc)).toEqual([false, false, false]);
  });

  it('keeps the header of a list that is held down until its click is over', async () => {
    const bc = await converter('LAS 1.2', nirLas('a.las'));
    const page = new EventTarget();
    vi.stubGlobal('window', page);
    try {
      const list = all(bc, 'olv-loss-file')[0];
      all(bc, 'olv-loss-lists')[0].fire('pointerdown');
      format(bc, 'XYZ');
      expect(all(bc, 'olv-loss-file')[0]).toBe(list);
      page.dispatchEvent(new Event('click'));
      await settle();
      expect(all(bc, 'olv-loss-file')[0]).not.toBe(list);
      expect(text(bc, 'olv-loss-row')).toContain('Classes not written');
    } finally { vi.unstubAllGlobals(); }
  });

  it('gives the reason the check cannot start', async () => {
    const bc = await converter('XYZ');
    const check = all(bc, 'olv-loss-check')[0];
    expect(check.attrs['aria-disabled']).toBe('true');
    expect(text(bc, 'olv-loss-reason')).not.toBe('');
    check.fire('click');
    expect(text(bc, 'olv-loss-status')).toBe(text(bc, 'olv-loss-reason'));
    await pick(bc, rgbLas('a.las'));
    expect(check.attrs['aria-disabled']).toBe('false');
  });
});

describe('the check', () => {
  it('reads every point, lists exact counts and writes nothing', async () => {
    const bc = await converter('LAS 1.2', nirLas('a.las'));
    await bc._check();
    expect(text(bc, 'olv-loss-basis')).toBe(`Counted in every point read (${N} points).`);
    expect(text(bc, 'olv-loss-status')).toBe('Checked 1 file. 1 with a change that cannot be undone or settled.');
    expect(states(bc)).toEqual(['checked']);
    expect(text(bc, 'olv-bc-row-dl')).toBe('');
    expect(rec.downloads).toEqual([]);
  });

  it('says which files could not be checked', async () => {
    const bc = await converter('LAS 1.4', new File([new Uint8Array(40)], 'bad.las'));
    await bc._check();
    expect(text(bc, 'olv-loss-problem')).toMatch(/^bad\.las: \S/);
    expect(text(bc, 'olv-loss-status')).toContain('1 could not be checked.');
  });

  it('keeps no list when it is cancelled or the dialog is closed', async () => {
    for (const stop of [(bc: Converter) => bc._abort!.abort(), (bc: Converter) => bc.close()]) {
      const bc = await converter('LAS 1.2', nirLas('a.las'));
      let release!: () => void;
      rec.hold = new Promise((r) => { release = r; });
      const held = new Promise<void>((r) => { rec.onHeld = r; });
      const run = bc._check();
      await held;
      expect(boxOf(bc, STRICT).disabled).toBe(true);
      stop(bc);
      release();
      await run;
      rec.hold = null;
      expect(text(bc, 'olv-loss-basis')).not.toContain('Counted in every point');
      expect(bc._busy).toBe(false);
      expect(boxOf(bc, STRICT).disabled).toBe(false);
    }
  });
});

describe('ticks that allow a loss', () => {
  const changes: [string, (bc: Converter) => void | Promise<void>][] = [
    ['the output format', (bc) => format(bc, 'XYZ')],
    ['the queue', (bc) => pick(bc, rgbLas('b.las'))],
    ['strict mode', (bc) => tick(bc, STRICT)],
    ['the coordinate system', (bc) => { all(bc, 'olv-bc-pill').find((p) => p.textContent.startsWith('Assign'))!.fire('click'); }],
    ['the list a check gave', (bc) => bc._check()],
  ];
  for (const [what, change] of changes) {
    it(`are cleared, and said to be, when ${what} changes`, async () => {
      const { APPROVALS_CLEARED } = await import('../src/ui/lossPreflight');
      const bc = await converter('LAS 1.2', nirLas('a.las'));
      tick(bc, REDUCED);
      expect(boxOf(bc, REDUCED).checked).toBe(true);
      await change(bc);
      expect(boxOf(bc, REDUCED).checked).toBe(false);
      if (what !== 'the list a check gave') expect(text(bc, 'olv-loss-status')).toBe(APPROVALS_CLEARED);
    });
  }

  it('stay ticked through a run and a second run of the same request', async () => {
    const bc = await converter('LAS 1.2', nirLas('a.las'));
    tick(bc, REDUCED);
    await bc._convert();
    await bc._convert();
    expect(states(bc)).toEqual(['done']);
    expect(boxOf(bc, REDUCED).checked).toBe(true);
  });

  it('do not carry to a target chosen after them: the run is refused', async () => {
    const bc = await converter('XYZ', nirLas('a.las'));
    tick(bc, REDUCED);
    format(bc, 'LAS 1.2');
    await bc._convert();
    expect(states(bc)).toEqual(['failed']);
    expect(text(bc, 'olv-bc-row')).toContain('Near-infrared');
  });
});

describe('strict mode and the saved list', () => {
  it('withholds the lossy file, writes the valid one after it, and lists both', async () => {
    const bc = await converter('LAS 1.2', nirLas('lossy.las'), new File(['0 0 0\n1 1 1\n'], 'plain.xyz'));
    tick(bc, STRICT);
    tick(bc, REDUCED);
    tick(bc, SAVE);
    await bc._convert();
    expect(states(bc)).toEqual(['withheld', 'done']);
    expect(text(bc, 'olv-bc-results')).toContain('withheld');
    const dl = all(bc, 'olv-bc-row-dl');
    expect(dl).toHaveLength(2);
    for (const d of dl) d.fire('click');
    expect(rec.downloads.map((d) => d.name)).toEqual(['plain.las', 'conversion-losses.json']);
    expect(readSpectralLas(rec.downloads[0].bytes).version).toBe('1.2');
    const saved = JSON.parse(new TextDecoder().decode(rec.downloads[1].bytes)) as { files: { outcome: string; approvals: Record<string, boolean>; source: { points: number; sha256: string } }[] };
    expect(saved.files.map((f) => f.outcome)).toEqual(['withheld', 'written']);
    expect(saved.files[0].approvals.allowSpectralLoss).toBe(true);
    expect(saved.files[0].source.points).toBe(N);
    expect(saved.files[0].source.sha256).toMatch(/^[0-9a-f]{64}$/);
    // The withheld file's full list is in view for review.
    expect(text(bc, 'olv-loss-basis')).toContain('Counted in every point read');
  });

  it('agrees with the list of the check for a source whose coordinate system is a name and a unit', async () => {
    const words = Uint16Array.of(1, 1, 0, 4, 1024, 0, 1, 1, 3072, 0, 1, 32767, 3073, 34737, 11, 0, 3076, 0, 1, 9003);
    const bytes = buildLas({
      version: '1.2', pdrf: 0, points: [{ cls: 2 }, { cls: 2 }],
      vlrs: [{ userId: 'LASF_Projection', recordId: 34735, data: new Uint8Array(words.buffer) }, { userId: 'LASF_Projection', recordId: 34737, data: new TextEncoder().encode('Site grid|\0') }],
    });
    const bc = await converter('LAS 1.2', new File([bytes.slice()], 'site.las'));
    tick(bc, SAVE);
    await bc._check();
    expect(text(bc, 'olv-loss-row')).toContain('Coordinate system not recorded · whole file');
    await bc._convert();
    expect(states(bc)).toEqual(['done']);
    for (const d of all(bc, 'olv-bc-row-dl')) d.fire('click');
    const saved = JSON.parse(new TextDecoder().decode(rec.downloads[1].bytes)) as { files: { entries: { fieldCode: string }[] }[] };
    expect(saved.files[0].entries.map((e) => e.fieldCode)).toContain('crs.record.omitted');
  });

  it('makes no list file unless it is asked for', async () => {
    const bc = await converter('LAS 1.2', nirLas('a.las'));
    tick(bc, REDUCED);
    await bc._convert();
    expect(all(bc, 'olv-bc-row-dl')).toHaveLength(1);
  });
});
