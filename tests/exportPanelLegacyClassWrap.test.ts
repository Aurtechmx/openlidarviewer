/**
 * exportPanelLegacyClassWrap.test.ts
 *
 * The Export panel's LAS 1.2 path when the cloud carries classes above 31.
 * The write gate in `convertCloud` refuses such a file unless the request opts
 * in, because each wrapped class lands on another valid class and the file
 * reads back without an error. These tests drive the panel with the REAL
 * converter and pin what the user sees: a blocked export with the reason, the
 * two ways forward it names (LAS 1.4, or the opt-in checkbox), the same
 * sentence in the live preview before the click, and a written file once the
 * opt-in is ticked. The opt-in box shows while the preview or a refusal names
 * it. The same panel path for returns above 5 is pinned at the end. Node
 * environment via a recording DOM stub.
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { PointCloud } from '../src/model/PointCloud';
import { LEGACY_CLASS_WRAP_OPT_IN, LEGACY_RETURN_CLAMP_OPT_IN } from '../src/convert/types';
import {
  legacyClassWrapRefusal,
  legacyClassWrapWarning,
  legacyReturnClampRefusal,
  legacyReturnClampWarning,
} from '../src/convert/legacyClassGuard';
import {
  installFakeDom,
  classifiedCloud as cloud,
  pickFormat,
  checkRow,
  setCheckbox,
  tickShown,
  panelFor,
  exportStatus as status,
  exportNote as note,
  settleTicks,
  pressExport,
  type FakeEl,
} from './helpers/exportPanelHarness';

const hoisted = vi.hoisted(() => ({
  /** Filenames and bytes that reached the browser download helper. */
  downloads: [] as { name: string; bytes: Uint8Array }[],
}));

vi.mock('../src/io/download', () => ({
  downloadBytes: (name: string, bytes: Uint8Array) => { hoisted.downloads.push({ name, bytes }); },
  triggerDownload: () => { /* unused here */ },
}));

beforeAll(() => {
  installFakeDom();
});

beforeEach(() => {
  hoisted.downloads.length = 0;
});

/**
 * Let the preview's lazily loaded guard arrive and the panel render again. The
 * module is imported here first so the panel's own import resolves from cache.
 */
const settle = async (): Promise<void> => {
  await import('../src/convert/legacyClassGuard');
  await settleTicks();
};

describe('ExportPanel — LAS 1.2 with classes above 31', () => {
  it('blocks the export and gives the reason, naming LAS 1.4 and the opt-in', async () => {
    const root = await panelFor(cloud([2, 64, 64, 33]));
    pickFormat(root, 'LAS 1.2');
    await pressExport(root);

    expect(hoisted.downloads, 'a wrapped file was written').toEqual([]);
    const refusal = legacyClassWrapRefusal({ points: 3, codes: [33, 64] });
    expect(status(root).textContent).toBe(refusal);
    expect(status(root).className).toContain('is-error');
    expect(refusal).toContain('LAS 1.4');
    expect(refusal).toContain(LEGACY_CLASS_WRAP_OPT_IN);
    // The control the message names is on screen.
    expect(checkRow(root, LEGACY_CLASS_WRAP_OPT_IN)?.hidden).toBe(false);
  });

  it('previews the same refusal before the click', async () => {
    const root = await panelFor(cloud([2, 64, 64, 33]));
    pickFormat(root, 'LAS 1.2');
    await settle(); // the preview's class tables load lazily, then it re-renders
    expect(note(root).textContent).toBe(legacyClassWrapRefusal({ points: 3, codes: [33, 64] }));
    expect(note(root).className).toContain('is-error');
  });

  it('writes the file once the opt-in is ticked, and reports the wrap as a warning', async () => {
    const root = await panelFor(cloud([2, 64]));
    pickFormat(root, 'LAS 1.2');
    await settle();
    tickShown(root, LEGACY_CLASS_WRAP_OPT_IN);
    expect(note(root).className).toContain('is-warn');
    await pressExport(root);

    expect(hoisted.downloads.map((d) => d.name)).toEqual(['survey.las']);
    expect(status(root).textContent).toBe('Exported 2 points with 1 warning · no CRS recorded (coordinates unchanged)');
    expect(root.findByClass('olv-conv-note').map((n) => n.textContent)).toEqual([legacyClassWrapWarning(1)]);
    expect(status(root).className).toContain('is-warn');
  });

  it('choosing LAS 1.4 writes the full classes with no opt-in', async () => {
    const root = await panelFor(cloud([2, 64]), { getResolvedSourceCrs: () => ({ epsg: 32612 }) });
    pickFormat(root, 'LAS 1.2');
    pickFormat(root, 'LAS 1.4');
    await pressExport(root);
    expect(hoisted.downloads.length).toBe(1);
    const bytes = hoisted.downloads[0].bytes;
    const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const start = header.getUint32(96, true);
    const stride = header.getUint16(105, true);
    expect([bytes[start + 16], bytes[start + stride + 16]]).toEqual([2, 64]);
    expect(status(root).className).not.toContain('is-error');
  });

  it('refuses at full resolution when only the re-decoded file carries the codes', async () => {
    // The display subsample has no class above 31, so the preview is silent;
    // the write gate reads the file that is actually converted.
    const full = cloud([2, 6, 200]);
    const root = await panelFor(cloud([2, 6]), {
      hasFullSource: () => true,
      isReduced: () => true,
      getFullCloud: async () => full,
      getActiveScanId: () => 'scan-a',
    });
    setCheckbox(root, 'Convert at full resolution', true);
    pickFormat(root, 'LAS 1.2');
    await pressExport(root);

    expect(hoisted.downloads).toEqual([]);
    expect(status(root).textContent).toBe(legacyClassWrapRefusal({ points: 1, codes: [200] }));
    // The refusal brings into view the box the preview had no reason to show.
    expect(checkRow(root, LEGACY_CLASS_WRAP_OPT_IN)?.hidden).toBe(false);
  });
});

describe('ExportPanel — LAS 1.2 whose classes all fit', () => {
  it('exports as before and the preview says nothing about wrapping', async () => {
    const root = await panelFor(cloud([0, 2, 6, 31]));
    pickFormat(root, 'LAS 1.2');
    await settle();
    expect(note(root).textContent).not.toMatch(/wrap|above 31|5-bit|5 bits|clamp/i);
    await pressExport(root);
    expect(hoisted.downloads.length).toBe(1);
    expect(status(root).className).not.toContain('is-error');
  });
});

describe('ExportPanel — the opt-in row', () => {
  it('shows while the LAS 1.2 preview names it and a classification is written', async () => {
    const root = await panelFor(cloud([2, 64]));
    const row = (): FakeEl | undefined => checkRow(root, LEGACY_CLASS_WRAP_OPT_IN);
    expect(row(), 'the opt-in row is missing').toBeDefined();
    expect(row()!.hidden, 'shown for the default LAS 1.4').toBe(true);
    pickFormat(root, 'LAS 1.2');
    await settle();
    expect(row()!.hidden).toBe(false);
    setCheckbox(root, 'Include classification', false);
    expect(row()!.hidden, 'shown with the classification omitted').toBe(true);
  });

  it('stays hidden for LAS 1.2 when every class fits', async () => {
    const root = await panelFor(cloud([0, 2, 6, 31]));
    pickFormat(root, 'LAS 1.2');
    await settle();
    expect(checkRow(root, LEGACY_CLASS_WRAP_OPT_IN)!.hidden).toBe(true);
  });

  it('stays hidden for a cloud with no classification', async () => {
    const plain = new PointCloud({
      positions: new Float32Array([0, 0, 0]),
      origin: [0, 0, 0],
      sourceFormat: 'las',
      name: 'plain.las',
    });
    const root = await panelFor(plain);
    pickFormat(root, 'LAS 1.2');
    expect(checkRow(root, LEGACY_CLASS_WRAP_OPT_IN)!.hidden).toBe(true);
  });
});

/** Two points, one of them return 8 of 12. */
function multiReturn(): PointCloud {
  return new PointCloud({
    positions: new Float32Array([0, 0, 0, 1, 1, 1]),
    returnNumber: Uint8Array.from([8, 1]),
    returnCount: Uint8Array.from([12, 12]),
    origin: [0, 0, 0],
    sourceFormat: 'las',
    name: 'survey.las',
  });
}

describe('ExportPanel: LAS 1.2 with returns above 5', () => {
  it('blocks the export and shows the opt-in once the refusal names it', async () => {
    const root = await panelFor(multiReturn());
    expect(checkRow(root, LEGACY_RETURN_CLAMP_OPT_IN)?.hidden).toBe(true);
    pickFormat(root, 'LAS 1.2');
    expect(checkRow(root, LEGACY_RETURN_CLAMP_OPT_IN)?.hidden).toBe(true);
    await pressExport(root);
    expect(hoisted.downloads).toEqual([]);
    expect(status(root).textContent).toBe(legacyReturnClampRefusal(2));
    expect(status(root).className).toContain('is-error');
    expect(checkRow(root, LEGACY_RETURN_CLAMP_OPT_IN)?.hidden).toBe(false);
  });

  it('writes the file once the opt-in is ticked, with a warning', async () => {
    const root = await panelFor(multiReturn());
    pickFormat(root, 'LAS 1.2');
    await pressExport(root);
    tickShown(root, LEGACY_RETURN_CLAMP_OPT_IN);
    await pressExport(root);
    expect(hoisted.downloads.map((d) => d.name)).toEqual(['survey.las']);
    // Return 8 of 12 is written as 5 of 5. The one warning says so and that
    // none of the five legacy header counts covers it.
    expect(status(root).textContent).toBe('Exported 2 points with 1 warning · no CRS recorded (coordinates unchanged)');
    const texts = root.findByClass('olv-conv-note').map((n) => n.textContent);
    expect(texts[0]).toBe(legacyReturnClampWarning(2));
    expect(texts.some((t) => /return 6 or 7/.test(t ?? ''))).toBe(false);
    expect(status(root).className).toContain('is-warn');
  });
});

describe('exportClassFacts', () => {
  it('hands the host the class buffer by reference with its provenance', async () => {
    const { exportClassFacts } = await import('../src/ui/ExportPanel');
    const c = cloud([2, 64]);
    const facts = exportClassFacts(c);
    expect(facts.classProvenance).toBe('source');
    expect(facts.classification).toBe(c.classification);
  });
});
