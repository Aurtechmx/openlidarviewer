/**
 * The Export panel names each validity field of a streamed scan that is not
 * yet confirmed as flags across the whole file, one line per field, instead
 * of showing no missing count at all.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { FakeEl } from './helpers/exportPanelPillDomFake';
import { validityUnconfirmedPanelLine } from '../src/convert/spectralLoss';

beforeAll(() => {
  (globalThis as unknown as { document: unknown }).document = {
    createElement: (tag: string) => new FakeEl(tag),
    createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
  };
  const g = globalThis as unknown as Record<string, unknown>;
  g.HTMLInputElement = class {};
  g.HTMLAnchorElement = class {};
});

type PanelView = { _summary: FakeEl; _spectralHint: FakeEl; _format: string; _fullRes: boolean; refreshSummary(): void };

async function panelWith(spectral: unknown, streamCrop?: unknown, local = false): Promise<PanelView> {
  const { ExportPanel } = await import('../src/ui/ExportPanel');
  const panel = new ExportPanel({
    getCloud: () => null,
    summaryInfo: () => ({ pointCount: 3, hasRgb: true, hasGpsTime: true, crsName: null, hasWkt: false, classProvenance: 'source', spectral }),
    hasFullSource: () => local,
    isReduced: () => true,
    getFullCloud: async () => null,
    exportMeasurements: async () => {},
    measurementCount: () => 0,
    ...(streamCrop ? { streamCrop } : {}),
  } as never);
  return panel as unknown as PanelView;
}

const linesOf = (q: PanelView): string[] => q._summary.findByClass('olv-export-summary-line').map((l) => l.textContent);

async function summaryLines(spectral: unknown): Promise<string[]> {
  const q = await panelWith(spectral);
  q.refreshSummary();
  return linesOf(q);
}

describe('Export panel, validity flags not yet confirmed', () => {
  it('adds one plain line per unconfirmed field', async () => {
    const lines = await summaryLines({ validityUnconfirmed: ['intensity_valid', 'rgb_valid'] });
    expect(lines.slice(-2)).toEqual([validityUnconfirmedPanelLine('intensity_valid', false), validityUnconfirmedPanelLine('rgb_valid', false)]);
    expect(lines.slice(-1)[0]).toBe('rgb_valid: missing-sample flags not yet confirmed across the whole file. The field is not written and the flags are not applied.');
    for (const l of lines) expect(l).not.toMatch(/—/);
  });

  it('the display sample holds no stored Extra Bytes: caption and summary say the field is not written, never written as stored', async () => {
    // What a streamed COPC gives before every node is read: no field settled as flags.
    const spectral = {
      extraBytes: 4,
      extraBytesFields: ['intensity_valid', 'rgb_valid', 'gps_time_valid', 'label'],
      validityUnconfirmed: ['intensity_valid', 'rgb_valid', 'gps_time_valid'],
    };
    const q = await panelWith(spectral, { sourceTotal: () => 900, read: async () => ({ refusal: 'x' }) });
    for (const format of ['las14', 'xyz']) {
      q._format = format;
      q._fullRes = false;
      q.refreshSummary();
      const shown = [q._spectralHint.textContent, ...linesOf(q)].join(' ');
      expect(q._spectralHint.textContent).toContain('4 extra bytes per point (LASF_Spec record 4: intensity_valid, rgb_valid, gps_time_valid, label) are not written');
      expect(linesOf(q)).toContain('gps_time_valid: missing-sample flags not yet confirmed across the whole file. The field is not written and the flags are not applied.');
      expect(shown).not.toContain('written as stored');
    }
    // A LAS 1.4 read from the file keeps the field as stored, and says so.
    q._format = 'las14';
    q._fullRes = true;
    q.refreshSummary();
    expect(linesOf(q)).toContain(validityUnconfirmedPanelLine('rgb_valid', true));
    expect(validityUnconfirmedPanelLine('rgb_valid', true)).toBe('rgb_valid: missing-sample flags not yet confirmed across the whole file. Until they are, values are written as stored and the flags are not applied.');
  });

  it('a full-resolution decode of a sampled local file names no field the sample alone left unconfirmed', async () => {
    // A LAS read by ranges as a strided sample; this file declares gps_time_valid unconfirmed itself.
    const spectral = {
      extraBytes: 3,
      extraBytesFields: ['intensity_valid', 'rgb_valid', 'gps_time_valid'],
      validityUnconfirmed: ['intensity_valid', 'rgb_valid', 'gps_time_valid'],
      validityUnconfirmedBySample: ['intensity_valid', 'rgb_valid'],
    };
    const q = await panelWith(spectral, undefined, true);
    for (const format of ['las14', 'las', 'xyz', 'asc']) {
      q._format = format;
      q._fullRes = false;
      q.refreshSummary();
      expect(linesOf(q).filter((l) => l.includes('not yet confirmed')).length).toBe(3);
      q._fullRes = true;
      q.refreshSummary();
      const left = linesOf(q).filter((l) => l.includes('not yet confirmed'));
      expect(left).toEqual([validityUnconfirmedPanelLine('gps_time_valid', format === 'las14')]);
    }
  });

  it('adds nothing when every field is settled', async () => {
    const lines = await summaryLines(undefined);
    expect(lines.some((l) => l.includes('not yet confirmed'))).toBe(false);
  });
});
