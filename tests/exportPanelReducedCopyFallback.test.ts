/**
 * The "Allow a reduced copy" box of the Export panel for a LAS export of a
 * whole local file, which reads the source again for its stored values. The
 * box stays hidden while that read is expected to keep them. When the read
 * gives nothing (the large-file confirm is cancelled, or its records do not
 * match the loaded points), nothing is written and the box appears with the
 * values a reduced copy loses. Ticked after that, the next export writes the
 * copy without reading again; unticked, it reads again. A tick given before
 * the read allowed less, so it is cleared. A tick and a failed read belong to
 * one format of one scan.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { FakeEl as BaseFakeEl } from './helpers/exportPanelPillDomFake';
import { buildSpectralLas, spectralGrid } from './helpers/spectralLas';
import { loadLas } from '../src/io/loadLas';
import { decodeFull } from '../src/convert/decodeFull';
import { wktForEpsg } from '../src/io/epsgWkt';
import type { PointCloud } from '../src/model/PointCloud';

const downloads = vi.hoisted(() => ({ names: [] as string[] }));
vi.mock('../src/io/download', () => ({ downloadBytes: (name: string) => { downloads.names.push(name); } }));

/** The shared stub with working listeners. */
class FakeEl extends BaseFakeEl {
  private readonly _on: Record<string, (() => void)[]> = {};
  override addEventListener(type: string, h: () => void): void {
    (this._on[type] ??= []).push(h);
  }
  fire(type: string): void {
    for (const h of this._on[type] ?? []) h();
  }
  click(): void {
    this.fire('click');
  }
  focus(): void {}
}

beforeAll(() => {
  (globalThis as unknown as { document: unknown }).document = {
    createElement: (tag: string) => new FakeEl(tag),
    createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
  };
  const g = globalThis as unknown as Record<string, unknown>;
  g.HTMLInputElement = class {};
  g.HTMLAnchorElement = class {};
});

const GRID = spectralGrid(6);
const WKT = wktForEpsg(32612)!;
const BYTES = buildSpectralLas(8, GRID, WKT);
const buf = (b: Uint8Array): ArrayBuffer => b.slice().buffer as ArrayBuffer;
const decode = (): Promise<PointCloud> => decodeFull(buf(BYTES), 's.las');
const otherRevision = (): Promise<PointCloud> => decodeFull(buf(buildSpectralLas(8, [...GRID].reverse(), WKT)), 's.las');
/** The row after a re-read that gave nothing: every value a reduced copy loses, and what each choice does. */
const LOSSES = 'Near-infrared (NIR) is not written; 16-bit RGB is reduced to 8 bits; '
  + 'scan angle, user data, scanner channel, scan direction and edge of flight line are written as 0. '
  + 'Ticked, the export writes this copy without reading the source file again. Unticked, it reads the source file again.';

interface PanelView {
  _spectralRow: FakeEl;
  _spectralHint: FakeEl;
  _status: FakeEl;
  _exportBtn: FakeEl;
  _formatRow: FakeEl;
  _allowSpectralLoss: boolean;
  _fullRes: boolean;
  _export(): Promise<void>;
  refresh(): void;
  whenLas14Checked(): Promise<void>;
}

interface Host {
  /** Each call answers with the next reader in turn; the last one repeats. */
  reads?: (() => Promise<PointCloud | null>)[];
  scanId?: () => string;
  reduced?: () => boolean;
  /** The loaded file; the point format 8 grid when omitted. */
  bytes?: Uint8Array;
}

async function makePanel(host: Host = {}) {
  const { ExportPanel } = await import('../src/ui/ExportPanel');
  const loaded = await loadLas(buf(host.bytes ?? BYTES), 'las', 's.las');
  const reads = host.reads ?? [decode];
  const calls = { n: 0 };
  const panel = new ExportPanel({
    getCloud: () => loaded,
    hasFullSource: () => true,
    isReduced: host.reduced ?? (() => false),
    getFullCloud: async () => reads[Math.min(calls.n++, reads.length - 1)](),
    getActiveScanId: host.scanId,
    exportMeasurements: async () => {},
    measurementCount: () => 0,
  } as never) as unknown as PanelView;
  await panel.whenLas14Checked();
  return { p: panel, calls };
}

/** The box: the first input inside the row. */
function box(p: PanelView): FakeEl {
  const find = (n: BaseFakeEl): FakeEl | null => {
    for (const c of n.children) {
      if (c.tagName === 'input') return c as FakeEl;
      const hit = find(c);
      if (hit) return hit;
    }
    return null;
  };
  return find(p._spectralRow)!;
}
const shown = (p: PanelView): boolean => !p._spectralRow.classList.contains('olv-hidden');
const pill = (p: PanelView, label: string): FakeEl => p._formatRow.findOwnText(label)[0] as FakeEl;
function setBox(p: PanelView, on: boolean): void {
  box(p).checked = on;
  box(p).fire('change');
}
async function exportOnce(p: PanelView): Promise<string> {
  downloads.names.length = 0;
  await p._export();
  return p._status.textContent;
}

describe('reduced copy box while the stored values come from a re-read', () => {
  it('is hidden before any export', async () => {
    const { p } = await makePanel();
    expect(shown(p)).toBe(false);
    expect(p._spectralHint.textContent).toBe('');
  });

  it('stays hidden when the re-read keeps the stored values', async () => {
    const { p, calls } = await makePanel();
    expect(await exportOnce(p)).toMatch(/^Exported 36 points/);
    expect(downloads.names).toHaveLength(1);
    expect(calls.n).toBe(1);
    expect(shown(p)).toBe(false);
  });

  it.each([
    ['cancelled', async () => null],
    ['of another revision', otherRevision],
  ])('appears after a re-read that is %s, and ticked, the next export writes the reduced copy without reading again', async (_, failed) => {
    const { p, calls } = await makePanel({ reads: [failed] });
    const refusal = await exportOnce(p);
    expect(refusal).toContain('The file was not written.');
    expect(refusal).toContain('Tick "Allow a reduced copy without all stored source values"');
    expect(downloads.names).toEqual([]);
    expect(shown(p)).toBe(true);
    expect(p._spectralHint.textContent).toBe(LOSSES);
    setBox(p, true);
    expect(p._exportBtn.title).not.toContain('again');
    expect(await exportOnce(p)).toMatch(/^Exported 36 points/);
    expect(downloads.names).toHaveLength(1);
    expect(calls.n).toBe(1);
  });

  it.each([
    ['cancelled', async () => null],
    ['of another revision', otherRevision],
  ])('the status of a re-read that is %s is cleared when a format that reads nothing again is picked', async (_, failed) => {
    const { p } = await makePanel({ reads: [failed] });
    expect(await exportOnce(p)).toContain('The file was not written.');
    // XYZ is written from the loaded points, so no read of the source file is asked for.
    pill(p, 'XYZ').click();
    expect(p._status.textContent).toBe('Export the open scan to another format.');
  });

  it('unticked, the next export reads again, and a read that keeps the values hides the box', async () => {
    const { p, calls } = await makePanel({ reads: [async () => null, decode] });
    expect(await exportOnce(p)).toContain('The file was not written.');
    expect(shown(p)).toBe(true);
    expect(await exportOnce(p)).toMatch(/^Exported 36 points/);
    expect(calls.n).toBe(2);
    expect(shown(p)).toBe(false);
  });

  it('ticked and then unticked, the next export reads again', async () => {
    const { p, calls } = await makePanel({ reads: [async () => null] });
    await exportOnce(p);
    setBox(p, true);
    setBox(p, false);
    expect(await exportOnce(p)).toContain('The file was not written.');
    expect(calls.n).toBe(2);
  });

  it('a failed read does not hide that full resolution carries the stored values', async () => {
    let reduced = false;
    const { p } = await makePanel({ reads: [async () => null], reduced: () => reduced });
    await exportOnce(p);
    expect(shown(p)).toBe(true);
    reduced = true;
    p._fullRes = true;
    p.refresh();
    expect(shown(p)).toBe(false);
  });
});

describe('a tick and a failed read belong to one format and one scan', () => {
  it('a tick given for XYZ is cleared when the format changes', async () => {
    const { p } = await makePanel({ reads: [async () => null] });
    pill(p, 'XYZ').click();
    expect(shown(p)).toBe(true);
    setBox(p, true);
    expect(p._allowSpectralLoss).toBe(true);
    pill(p, 'LAS 1.4').click();
    expect(box(p).checked).toBe(false);
    expect(p._allowSpectralLoss).toBe(false);
    expect(await exportOnce(p)).toContain('The file was not written.');
    expect(downloads.names).toEqual([]);
  });

  it('a failed read is forgotten when the format changes', async () => {
    const { p, calls } = await makePanel({ reads: [async () => null] });
    await exportOnce(p);
    setBox(p, true);
    pill(p, 'XYZ').click();
    pill(p, 'LAS 1.4').click();
    expect(box(p).checked).toBe(false);
    expect(shown(p)).toBe(false);
    await exportOnce(p);
    expect(calls.n).toBe(2);
  });

  it('a tick and a failed read are cleared when another scan becomes active', async () => {
    let id = 'a';
    const { p } = await makePanel({ reads: [async () => null], scanId: () => id });
    await exportOnce(p);
    setBox(p, true);
    p.refresh();
    expect(p._allowSpectralLoss).toBe(true);
    id = 'b';
    p.refresh();
    expect(box(p).checked).toBe(false);
    expect(p._allowSpectralLoss).toBe(false);
    expect(shown(p)).toBe(false);
  });
});

describe('a re-read that gives nothing writes nothing', () => {
  const NIR_ONLY = 'Near-infrared (NIR) is not written. Unticked, the export is refused.';

  it('cancel: says nothing was exported and what to do next, and lists every loss', async () => {
    const { p, calls } = await makePanel({ reads: [async () => null] });
    const status = await exportOnce(p);
    expect(downloads.names).toEqual([]);
    expect(calls.n).toBe(1);
    expect(status).toBe(
      'The source file was not read again for its stored values. The file was not written. '
      + 'Tick "Allow a reduced copy without all stored source values" to write a reduced copy, or export again to read the source file again.',
    );
    expect(p._status.className).toContain('is-warn');
    expect(shown(p)).toBe(true);
    expect(p._spectralHint.textContent).toBe(LOSSES);
  });

  it('a record mismatch names the mismatch in its status', async () => {
    const { NATIVE_CHANNELS_MISMATCH } = await import('../src/convert/nativeChannels');
    const { p } = await makePanel({ reads: [otherRevision] });
    const status = await exportOnce(p);
    expect(downloads.names).toEqual([]);
    expect(status.startsWith(`${NATIVE_CHANNELS_MISMATCH} The file was not written.`)).toBe(true);
    expect(p._status.className).toContain('is-error');
  });

  it.each([
    ['cancelled', async () => null],
    ['of another revision', otherRevision],
  ])('LAS 1.2: a tick given for the NIR loss before a read that is %s writes no 8-bit copy', async (_, failed) => {
    const { p, calls } = await makePanel({ reads: [failed] });
    pill(p, 'LAS 1.2').click();
    // Before any read the row lists only what LAS 1.2 itself drops.
    expect(shown(p)).toBe(true);
    expect(p._spectralHint.textContent).toBe(NIR_ONLY);
    setBox(p, true);
    expect(await exportOnce(p)).toContain('The file was not written.');
    expect(downloads.names).toEqual([]);
    expect(calls.n).toBe(1);
    // The row now names the 8-bit RGB too, and the earlier tick is gone.
    expect(p._spectralHint.textContent).toContain('16-bit RGB is reduced to 8 bits');
    expect(box(p).checked).toBe(false);
    expect(p._allowSpectralLoss).toBe(false);
    // A tick given now writes the reduced copy, without reading again.
    setBox(p, true);
    expect(await exportOnce(p)).toMatch(/^Exported 36 points/);
    expect(downloads.names).toHaveLength(1);
    expect(calls.n).toBe(1);
  });

  it('LAS 1.4: a tick given for the waveform loss before a cancelled read writes no reduced copy', async () => {
    const { p, calls } = await makePanel({ reads: [async () => null], bytes: buildSpectralLas(10, GRID, WKT) });
    expect(shown(p)).toBe(true);
    expect(p._spectralHint.textContent).toBe('Waveform packet references are not written. Unticked, the export is refused.');
    setBox(p, true);
    expect(await exportOnce(p)).toContain('The file was not written.');
    expect(downloads.names).toEqual([]);
    expect(calls.n).toBe(1);
    expect(p._spectralHint.textContent).toContain('16-bit RGB is reduced to 8 bits');
    expect(box(p).checked).toBe(false);
  });
});

describe('the reduced copy tick is read for the format and scan of the press', () => {
  it('a tick given on scan A does not allow the loss on scan B', async () => {
    let id = 'a';
    const { p } = await makePanel({ scanId: () => id });
    pill(p, 'XYZ').click();
    expect(shown(p)).toBe(true);
    setBox(p, true);
    // No render between the scan change and the press.
    id = 'b';
    const status = await exportOnce(p);
    expect(downloads.names).toEqual([]);
    expect(status).toContain('The file was not written.');
    expect(box(p).checked).toBe(false);
    expect(p._allowSpectralLoss).toBe(false);
  });

  it('a tick given on scan A after its failed read neither skips the read nor writes on scan B', async () => {
    let id = 'a';
    const { p, calls } = await makePanel({ reads: [async () => null], scanId: () => id });
    await exportOnce(p);
    setBox(p, true);
    id = 'b';
    expect(await exportOnce(p)).toContain('The file was not written.');
    expect(downloads.names).toEqual([]);
    expect(calls.n).toBe(2);
  });
});
