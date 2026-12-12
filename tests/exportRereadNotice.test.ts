/**
 * A LAS export of a whole local file reads the source file again for its
 * stored 16-bit RGB, NIR, extra bytes or acquisition fields. The Export button's helper text, its
 * busy label and the large-file confirm say so, and only when it happens.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { FakeEl } from './helpers/exportPanelPillDomFake';
import { buildSpectralLas, spectralGrid } from './helpers/spectralLas';
import { loadLas } from '../src/io/loadLas';
import { wktForEpsg } from '../src/io/epsgWkt';
import type { PointCloud } from '../src/model/PointCloud';

const confirms = vi.hoisted(() => ({ seen: [] as { title: string; message: string }[] }));
vi.mock('../src/ui/Modal', () => ({
  openConfirm: async (o: { title: string; message: string }) => { confirms.seen.push(o); return false; },
}));
vi.mock('../src/io/download', () => ({ downloadBytes: () => {} }));

beforeAll(() => {
  (globalThis as unknown as { document: unknown }).document = {
    createElement: (tag: string) => new FakeEl(tag),
    createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
  };
  const g = globalThis as unknown as Record<string, unknown>;
  g.HTMLInputElement = class {};
  g.HTMLAnchorElement = class {};
});

const WKT = wktForEpsg(32612)!;
const GRID = spectralGrid(6);
const buf = (b: Uint8Array): ArrayBuffer => b.slice().buffer as ArrayBuffer;
const REREAD = 'This export reads the source file again for its stored 16-bit RGB, NIR, extra bytes or acquisition fields.';

interface PanelView {
  _exportBtn: FakeEl;
  _summaryNote: FakeEl;
  _spectralHint: FakeEl;
  _export(): Promise<void>;
  _format: string;
  _renderSummary(): void;
  whenLas14Checked(): Promise<void>;
}

async function makePanel(pdrf: 7 | 8, over: { reduced?: boolean; full?: (purpose?: string) => Promise<PointCloud | null> } = {}) {
  const { ExportPanel } = await import('../src/ui/ExportPanel');
  const src = pdrf === 7 ? GRID.map((p) => ({ ...p, rgb: [257, 257, 257] as [number, number, number], nir: undefined })) : GRID;
  const loaded = await loadLas(buf(buildSpectralLas(pdrf, src, WKT)), 'las', 's.las');
  const panel = new ExportPanel({
    getCloud: () => loaded,
    hasFullSource: () => true,
    isReduced: () => over.reduced ?? false,
    getFullCloud: over.full ?? (async () => null),
    exportMeasurements: async () => {},
    measurementCount: () => 0,
  } as never) as unknown as PanelView;
  await panel.whenLas14Checked();
  return panel;
}

describe('Export button helper text', () => {
  it('names the re-read when a LAS export needs the stored values', async () => {
    const { EXPORT_BUTTON_TOOLTIP } = await import('../src/ui/ExportPanel');
    const p = await makePanel(8);
    expect(p._exportBtn.title).toBe(`${EXPORT_BUTTON_TOOLTIP} ${REREAD}`);
  });

  it('names the re-read for the acquisition fields of a file whose display colours hold everything', async () => {
    const { EXPORT_BUTTON_TOOLTIP } = await import('../src/ui/ExportPanel');
    const p = await makePanel(7);
    expect(p._exportBtn.title).toBe(`${EXPORT_BUTTON_TOOLTIP} ${REREAD}`);
  });

  it.each([
    ['an XYZ export', 8, false, 'xyz'],
    ['an XYZ export of a file whose display colours hold everything', 7, false, 'xyz'],
    ['a reduced view, which writes its display sample', 8, true, 'las14'],
  ] as const)('does not for %s', async (_, pdrf, reduced, format) => {
    const { EXPORT_BUTTON_TOOLTIP } = await import('../src/ui/ExportPanel');
    const p = await makePanel(pdrf, { reduced });
    p._format = format;
    p._renderSummary();
    expect(p._exportBtn.title).toBe(EXPORT_BUTTON_TOOLTIP);
    expect(p._exportBtn.title).not.toContain('again');
  });
});

describe('acquisition fields an export does not read again', () => {
  it('are named before writing when a reduced view is exported as LAS', async () => {
    const p = await makePanel(7, { reduced: true });
    expect(p._summaryNote.textContent).toContain('Scan angle, user data, scanner channel, scan direction and edge of flight line are written as 0');
    // Not refused for them, so the reduced copy box does not list them.
    expect(p._spectralHint.textContent).toBe('');
    p._format = 'las';
    p._renderSummary();
    expect(p._summaryNote.textContent).toContain('Scan angle, user data, scan direction and edge of flight line are written as 0');
  });

  it('are not named when the export reads the source again, or writes no LAS', async () => {
    const p = await makePanel(7);
    expect(p._summaryNote.textContent).not.toContain('written as 0');
    const q = await makePanel(7, { reduced: true });
    q._format = 'xyz';
    q._renderSummary();
    expect(q._summaryNote.textContent).not.toContain('written as 0');
  });
});

describe('Export button busy label', () => {
  it('says the source file is read again while it is, and asks for the stored values', async () => {
    const seen: { label: string; purpose?: string }[] = [];
    // The busy indicator puts the label beside its emblem as a text node.
    const label = (): string => (p._exportBtn.children as unknown[]).filter((c) => typeof c === 'string').join('');
    const p: PanelView = await makePanel(8, { full: async (purpose) => { seen.push({ label: label(), purpose }); return null; } });
    await p._export();
    expect(seen).toEqual([{ label: 'Reading the source file again…', purpose: 'stored-values' }]);
  });

  it('reads nothing again for an XYZ export', async () => {
    let calls = 0;
    const p = await makePanel(8, { full: async () => { calls++; return null; } });
    p._format = 'xyz';
    await p._export();
    expect(calls).toBe(0);
  });
});

describe('large-file confirm', () => {
  const big = { name: 'big.las', size: 800 * 1024 * 1024 } as File;

  it('names the stored values when the re-read is for them', async () => {
    const { confirmFullExport } = await import('../src/convert/confirmFullExport');
    confirms.seen.length = 0;
    expect(await confirmFullExport(big, 'stored-values')).toBe(false);
    expect(confirms.seen[0].title).toBe('Large source re-read');
    expect(confirms.seen[0].message).toMatch(/^This LAS export reads big\.las again for its stored 16-bit RGB, NIR, extra bytes or acquisition fields\. /);
    expect(confirms.seen[0].message).not.toContain('full resolution');
  });

  it('keeps the full-resolution wording otherwise', async () => {
    const { confirmFullExport } = await import('../src/convert/confirmFullExport');
    confirms.seen.length = 0;
    await confirmFullExport(big);
    expect(confirms.seen[0].title).toBe('Large full-resolution export');
    expect(confirms.seen[0].message).toMatch(/^Re-decoding big\.las at full resolution reads the whole /);
    expect(confirms.seen[0].message).not.toContain('stored 16-bit RGB');
  });
});
