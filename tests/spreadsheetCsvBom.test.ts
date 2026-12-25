/**
 * spreadsheetCsvBom.test.ts
 *
 * The CSVs meant for people and spreadsheets (measurements, profile stations,
 * checkpoint results, session log) are written as UTF-8 with a byte-order
 * mark, so a spreadsheet reads µ, °, ñ and accented names as written. The
 * mark is added when the file is written: the CSV text the builders return
 * has none. Files the app reads back (checkpoint lists, delimited point
 * files) still read with a mark at the start.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';

const downloads = vi.hoisted(() => [] as Array<{ blob: Blob; name: string }>);
vi.mock('../src/io/download', async () => ({
  spreadsheetCsvBlob: (await import('../src/io/spreadsheetCsv')).spreadsheetCsvBlob,
  triggerDownload: (blob: Blob, name: string) => downloads.push({ blob, name }),
}));

import { spreadsheetCsvBlob, UTF8_BOM } from '../src/io/spreadsheetCsv';
import { MeasurePanel } from '../src/ui/MeasurePanel';
import type { MeasurementSummary } from '../src/render/measure/MeasureController';
import type { ProfileChartSample } from '../src/render/measure/types';
import { readCheckpointTable } from '../src/validation/checkpointCsv';
import { readTextLines } from '../src/io/textChunkReader';
import { FakeEl, installFakeDom } from './support/measurePanelDom';

const BOM_BYTES = [0xef, 0xbb, 0xbf];
const head = async (blob: Blob, n = 3): Promise<number[]> => [...new Uint8Array(await blob.arrayBuffer()).subarray(0, n)];

describe('spreadsheetCsvBlob', () => {
  it('writes EF BB BF before the UTF-8 text, and the text itself unchanged', async () => {
    const text = 'name,value\nSeñal µ°,1\n';
    const blob = spreadsheetCsvBlob(text);
    expect(blob.type).toBe('text/csv');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    expect([...bytes.subarray(0, 3)]).toEqual(BOM_BYTES);
    expect([...bytes.subarray(3)]).toEqual([...new TextEncoder().encode(text)]);
    expect(UTF8_BOM).toBe('﻿');
    // A UTF-8 reader drops the mark: the text read back is the text written.
    expect(await blob.text()).toBe(text);
  });
});

describe('the profile station CSV', () => {
  beforeAll(() => {
    installFakeDom();
    (globalThis as { HTMLElement?: unknown }).HTMLElement = FakeEl;
  });

  it('starts with the byte-order mark', async () => {
    const profileChart: ProfileChartSample[] = [];
    for (let i = 0; i < 4; i++) profileChart.push({ distance: i * 10, height: 100 + i, count: 12 });
    const s: MeasurementSummary = { id: 'p1', kind: 'profile', name: 'Sección A', value: '30.00 m', profileChart };
    const panel = new MeasurePanel({ onDelete: () => {}, onRename: () => {}, onExport: () => {}, onImport: () => {}, getUnitSystem: () => 'metric' });
    panel.update([s]);
    downloads.length = 0;
    (panel as unknown as { _exportProfileCsv(s: MeasurementSummary): void })._exportProfileCsv(s);
    expect(downloads).toHaveLength(1);
    expect(downloads[0]!.name).toMatch(/\.csv$/);
    expect(await head(downloads[0]!.blob)).toEqual(BOM_BYTES);
    expect((await downloads[0]!.blob.text()).charCodeAt(0)).not.toBe(0xfeff);
    expect(await downloads[0]!.blob.text()).toMatch(/^station,/);
    // Sampled from the loaded part of a stream, the file says so.
    (panel as unknown as { _exportProfileCsv(s: MeasurementSummary): void })._exportProfileCsv({ ...s, profileChartResidentOnly: true });
    expect(await downloads[1]!.blob.text()).toMatch(/^# Sampled from streaming-resident points only\./);
  });
});

describe('the measurement CSV export', () => {
  it('main writes the measurement CSV through the spreadsheet writer', () => {
    const main = readFileSync(resolve(__dirname, '../src/main.ts'), 'utf8');
    expect(main).toMatch(/downloadCsv: downloadSpreadsheetCsv,/);
  });
});

describe('files the app reads back still read with a mark at the start', () => {
  it('a checkpoint results CSV with a mark re-opens as a checkpoint table', async () => {
    const csv = 'line,id,x,y,surveyed_z\n1,cp1,300015,4700005,51.1\n2,cp2,300020,4700005,51.2\n3,cp3,300025,4700005,51.3\n';
    const file = spreadsheetCsvBlob(csv);
    for (const text of [await file.text(), UTF8_BOM + csv]) {
      const t = readCheckpointTable(text);
      expect('refusal' in t).toBe(false);
      if ('refusal' in t) return;
      expect(t.header[0]).toBe('line');
      expect(t.rows).toHaveLength(3);
    }
  });

  it('a profile CSV with a mark re-opens as delimited text with a clean header', async () => {
    const csv = 'distance_m,height_m,count\n0,100,12\n10,101,12\n';
    const lines: string[] = [];
    readTextLines(await spreadsheetCsvBlob(csv).arrayBuffer(), (l) => lines.push(l));
    expect(lines[0]).toBe('distance_m,height_m,count');
    expect(lines).toHaveLength(3);
  });
});
