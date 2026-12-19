/**
 * The Export panel's format row and its Compression row. LAZ is a compression
 * of the LAS formats, so the format row has no LAZ pill; the Compression row
 * offers None, LAZ and Gzip for the two LAS formats only: XYZ and ASC are
 * text, so the row is hidden for them and a choice does not carry over. An
 * export with LAZ chosen downloads `.laz` bytes whose records are the LAS
 * file's. Node environment via the recording DOM stub.
 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import {
  installFakeDom,
  classifiedCloud,
  pickFormat,
  checkRow,
  panelFor,
  pressExport,
  exportStatus,
  type FakeEl,
} from './helpers/exportPanelHarness';
import { GZIP_HINT, LAZ_HINT } from '../src/ui/ExportPanel';

const hoisted = vi.hoisted(() => ({ downloads: [] as { name: string; bytes: Uint8Array }[] }));
vi.mock('../src/io/download', () => ({
  downloadBytes: (name: string, bytes: Uint8Array) => { hoisted.downloads.push({ name, bytes }); },
}));

beforeAll(() => { installFakeDom(); });

const compressRow = (root: FakeEl): FakeEl | undefined => checkRow(root, 'Compression');
const choices = (root: FakeEl): FakeEl[] => compressRow(root)!.findByClass('olv-bc-pill');
const chosen = (root: FakeEl): string[] =>
  choices(root).filter((p) => p.getAttribute('aria-pressed') === 'true').map((p) => p.textContent);
/** A cloud LAS 1.4 can be written for, so both LAS pills are live. */
const panel = (): Promise<FakeEl> => panelFor(classifiedCloud([2, 6]), { getResolvedSourceCrs: () => ({ epsg: 32612 }) });

describe('Export panel format row', () => {
  it('offers the four formats, LAZ not among them, and no note under the row', async () => {
    const root = await panel();
    const labels = root.findByClass('olv-bc-pills')[0].children.map((c) => c.textContent);
    expect(labels).toEqual(['LAS 1.4', 'LAS 1.2', 'XYZ', 'ASC']);
    expect(root.findByClass('olv-export-laz-note')).toEqual([]);
  });
});

describe('Export panel Compression row', () => {
  it.each(['LAS 1.4', 'LAS 1.2'])('offers None, LAZ and Gzip for %s, with None chosen', async (format) => {
    const root = await panel();
    pickFormat(root, format);
    expect(compressRow(root)?.hidden).toBe(false);
    expect(choices(root).map((p) => p.textContent)).toEqual(['None', 'LAZ (.laz)', 'Gzip (.las.gz)']);
    expect(choices(root).every((p) => !p.disabled)).toBe(true);
    expect(chosen(root)).toEqual(['None']);
  });

  it('gives the hint of the chosen compression', async () => {
    const root = await panel();
    pickFormat(root, 'LAZ (.laz)');
    expect(chosen(root)).toEqual(['LAZ (.laz)']);
    expect(compressRow(root)!.textContent).toContain(LAZ_HINT);
    pickFormat(root, 'Gzip (.las.gz)');
    expect(compressRow(root)!.textContent).toContain(GZIP_HINT);
    expect(GZIP_HINT).toContain('The viewer opens it again as it is');
  });

  it('names .laz in the summary line', async () => {
    const root = await panel();
    pickFormat(root, 'LAZ (.laz)');
    expect(root.findByClass('olv-export-summary').map((s) => s.textContent).join(' ')).toContain('LAS 1.4 (.laz)');
  });

  it.each(['XYZ', 'ASC'])('is hidden for %s, and a choice does not carry over', async (format) => {
    const root = await panel();
    pickFormat(root, 'LAZ (.laz)');
    pickFormat(root, format);
    expect(compressRow(root)?.hidden ?? true).toBe(true);
    pickFormat(root, 'LAS 1.4');
    expect(compressRow(root)?.hidden).toBe(false);
    expect(chosen(root)).toEqual(['None']);
  });
});

describe('Export with LAZ chosen', () => {
  it.each(['LAS 1.4', 'LAS 1.2'])('downloads a .laz whose records are the %s records', async (format) => {
    hoisted.downloads.length = 0;
    const root = await panel();
    pickFormat(root, format);
    await pressExport(root);
    const las = hoisted.downloads.at(-1)!;
    expect(las.name).toBe('survey.las');

    hoisted.downloads.length = 0;
    exportStatus(root).textContent = '';
    pickFormat(root, 'LAZ (.laz)');
    await pressExport(root);
    expect(exportStatus(root).textContent).toMatch(/^Exported 2 points/);
    const laz = hoisted.downloads.at(-1)!;
    expect(laz.name).toBe('survey.laz');
    expect(laz.bytes[104]).toBe(las.bytes[104] | 0x80);
    // The same records: compress the LAS download and compare with the LAZ download.
    const { lasToLaz } = await import('../src/convert/lazWrite');
    const again = lasToLaz(las.bytes);
    // Only the creation date may differ between the two exports (bytes 90 to 93).
    for (const i of [90, 91, 92, 93]) again[i] = laz.bytes[i];
    expect(Buffer.compare(Buffer.from(again), Buffer.from(laz.bytes))).toBe(0);
  });
});
