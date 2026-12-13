/**
 * The Export panel's LAS 1.2 opt-in boxes. Each allows one loss the LAS 1.2
 * write refuses by default. A box stays hidden until a refusal for the open
 * format and scan names it (the class wrap also shows while the live preview
 * names it). Then exactly the named boxes appear, so the user can tick them
 * and export again. A tick belongs to one format of one scan: a format change
 * or a scan change clears every tick and hides the boxes again. Node
 * environment via the recording DOM stub; the converter is the real one.
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import {
  LEGACY_ACQUISITION_LOSS_OPT_IN,
  LEGACY_CLASS_REINTERPRETATION_OPT_IN,
  LEGACY_CLASS_WRAP_OPT_IN,
  LEGACY_OVERLAP_DROP_OPT_IN,
  LEGACY_RETURN_CLAMP_OPT_IN,
} from '../src/convert/types';
import { loadLas } from '../src/io/loadLas';
import type { PointCloud } from '../src/model/PointCloud';
import { buildLas, type RawPoint } from './helpers/rawLas';
import {
  installFakeDom,
  classifiedCloud,
  pickFormat,
  checkRow,
  tickShown as tick,
  exportStatus as status,
  pressExport,
  settleTicks,
  type FakeEl,
} from './helpers/exportPanelHarness';

const hoisted = vi.hoisted(() => ({ downloads: [] as string[] }));

vi.mock('../src/io/download', () => ({
  downloadBytes: (name: string) => { hoisted.downloads.push(name); },
  triggerDownload: () => { /* unused here */ },
}));

beforeAll(() => { installFakeDom(); });
beforeEach(() => { hoisted.downloads.length = 0; });

const ALL = [
  LEGACY_CLASS_WRAP_OPT_IN,
  LEGACY_RETURN_CLAMP_OPT_IN,
  LEGACY_ACQUISITION_LOSS_OPT_IN,
  LEGACY_CLASS_REINTERPRETATION_OPT_IN,
  LEGACY_OVERLAP_DROP_OPT_IN,
];
/** What a LAS 1.2 write of {@link lossy} refuses: a clipped angle and a channel, class 10, the overlap flag. */
const NAMED = [LEGACY_ACQUISITION_LOSS_OPT_IN, LEGACY_CLASS_REINTERPRETATION_OPT_IN, LEGACY_OVERLAP_DROP_OPT_IN];

async function decode(points: RawPoint[]): Promise<PointCloud> {
  const bytes = buildLas({ version: '1.4', pdrf: 6, points });
  return loadLas(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, 'las', 'src.las', 1, undefined, true);
}

/** A LAS 1.4 source whose LAS 1.2 write loses three things, none of them a class above 31 or a return above 7. */
const lossy = (): Promise<PointCloud> => decode([{ cls: 10, flags: 0x8, angle: 120, channel: 2 }, { cls: 2 }]);

async function panelWith(cloud: PointCloud, extra: Record<string, unknown> = {}) {
  const { ExportPanel } = await import('../src/ui/ExportPanel');
  const panel = new ExportPanel({
    getCloud: () => cloud,
    hasFullSource: () => false,
    isReduced: () => false,
    getFullCloud: () => Promise.resolve(null),
    ...extra,
  });
  return { panel, root: panel.element as unknown as FakeEl };
}

/** The opt-in labels whose rows are in view. */
const shown = (root: FakeEl): string[] => ALL.filter((label) => checkRow(root, label)?.hidden === false);
const ticked = (root: FakeEl): string[] =>
  ALL.filter((label) => root.findByClass('olv-export-fullres-label').find((l) => l.textContent.includes(label))?.children[0].checked);

/** Press Export again; the status is cleared first, so the same refusal still counts as an outcome. */
async function exportAgain(root: FakeEl): Promise<void> {
  status(root).textContent = '';
  await pressExport(root);
}

describe('LAS 1.2 opt-in boxes before a refusal', () => {
  it('shows none for LAS 1.2 before an export, however many losses the file has', async () => {
    const { root } = await panelWith(await lossy());
    expect(shown(root)).toEqual([]);
    pickFormat(root, 'LAS 1.2');
    await settleTicks();
    expect(shown(root)).toEqual([]);
  });
});

describe('LAS 1.2 opt-in boxes after a refusal', () => {
  it('shows exactly the boxes the refusal names', async () => {
    const { root } = await panelWith(await lossy());
    pickFormat(root, 'LAS 1.2');
    await pressExport(root);
    expect(hoisted.downloads).toEqual([]);
    expect(status(root).className).toContain('is-error');
    for (const label of NAMED) expect(status(root).textContent).toContain(`"${label}"`);
    expect(shown(root)).toEqual(NAMED);
  });

  it('ticked, the next export writes the file', async () => {
    const { root } = await panelWith(await lossy());
    pickFormat(root, 'LAS 1.2');
    await pressExport(root);
    for (const label of NAMED) tick(root, label);
    await pressExport(root);
    expect(hoisted.downloads).toEqual(['src.las']);
    expect(shown(root)).toEqual(NAMED);
  });

  it('keeps a box in view while its tick stands, when the next refusal names only the rest', async () => {
    const { root } = await panelWith(await lossy());
    pickFormat(root, 'LAS 1.2');
    await pressExport(root);
    tick(root, LEGACY_OVERLAP_DROP_OPT_IN);
    await pressExport(root);
    expect(status(root).textContent).not.toContain(LEGACY_OVERLAP_DROP_OPT_IN);
    expect(shown(root)).toEqual(NAMED);
    expect(ticked(root)).toEqual([LEGACY_OVERLAP_DROP_OPT_IN]);
  });

  it('shows the class wrap box while the preview names it, and only that one', async () => {
    const { root } = await panelWith(classifiedCloud([2, 64]));
    pickFormat(root, 'LAS 1.2');
    await import('../src/convert/legacyClassGuard');
    await settleTicks();
    expect(shown(root)).toEqual([LEGACY_CLASS_WRAP_OPT_IN]);
  });
});

describe('a tick belongs to one format and one scan', () => {
  it('a format change clears every tick and hides the boxes', async () => {
    const { root } = await panelWith(await lossy());
    pickFormat(root, 'LAS 1.2');
    await pressExport(root);
    for (const label of NAMED) tick(root, label);
    pickFormat(root, 'XYZ');
    expect(shown(root)).toEqual([]);
    pickFormat(root, 'LAS 1.2');
    expect(shown(root)).toEqual([]);
    expect(ticked(root)).toEqual([]);
    await exportAgain(root);
    expect(hoisted.downloads).toEqual([]);
    expect(status(root).className).toContain('is-error');
    expect(shown(root)).toEqual(NAMED);
  });

  it('a scan change clears every tick and hides the boxes', async () => {
    let scan = 'a';
    const { panel, root } = await panelWith(await lossy(), { getActiveScanId: () => scan });
    pickFormat(root, 'LAS 1.2');
    await pressExport(root);
    for (const label of NAMED) tick(root, label);
    scan = 'b';
    panel.refresh();
    expect(shown(root)).toEqual([]);
    expect(ticked(root)).toEqual([]);
  });

  it('a tick given on scan A does not allow the loss on scan B', async () => {
    let scan = 'a';
    const { root } = await panelWith(await lossy(), { getActiveScanId: () => scan });
    pickFormat(root, 'LAS 1.2');
    await pressExport(root);
    for (const label of NAMED) tick(root, label);
    // No render between the scan change and the press.
    scan = 'b';
    await exportAgain(root);
    expect(hoisted.downloads).toEqual([]);
    expect(status(root).className).toContain('is-error');
    expect(ticked(root)).toEqual([]);
    expect(shown(root)).toEqual(NAMED);
  });
});
