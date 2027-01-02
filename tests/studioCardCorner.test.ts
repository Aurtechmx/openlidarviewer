/**
 * studioCardCorner.test.ts
 *
 * The Studio scan-report card is composed in the bottom-left corner. The
 * colour bar and its notes hold the right edge of the capture, and a card in
 * the bottom-right covered the notes on any image shorter than about 1000 px.
 * It describes the scans in the picture.
 */
import { expect, test, vi } from 'vitest';

const corners: string[] = [];
const cards: ScanReportData[] = [];
vi.mock('../src/export/ScanReportRenderer', async (orig) => {
  const real = await orig<typeof import('../src/export/ScanReportRenderer')>();
  return {
    ...real,
    composeScanReportOntoBlob: vi.fn(async (blob: Blob, data: ScanReportData, corner: string) => {
      corners.push(corner);
      cards.push(data);
      return blob;
    }),
  };
});

import { runStudioExport } from '../src/export/BaseExportMode';
import type { ScanReportData } from '../src/export/ScanReportRenderer';
import type { ExportContext, ExportSceneAdapter } from '../src/export/types';

const cardAdapter = (own: object = {}): ExportSceneAdapter => ({
  setExportColorMode: () => {},
  currentColorMode: () => 'elevation',
  snapshotColorModes: () => ({ staticModes: new Map(), streamingMode: null }),
  restoreColorModes: () => {},
  excludeUnsupported: () => [],
  restoreVisibility: () => {},
  hasRgb: () => false,
  hasIntensity: () => false,
  hasClassification: () => false,
  hasNormals: () => false,
  worldUpAxis: () => 2 as const,
  localBoundsAabb: () => [0, 0, 0, 10, 10, 5],
  dataBoundsAabb: () => [0, 0, 0, 10, 10, 5],
  snapshot: async () => new Blob([new Uint8Array([0])], { type: 'image/png' }),
  sourceName: () => 'room',
  sourcePointCount: () => 1000,
  residentPointCount: () => 1000,
  crsLabel: () => null,
  ...own,
} as unknown as ExportSceneAdapter);

test('the card goes bottom-left, clear of the colour bar notes on the right', async () => {
  const adapter = cardAdapter();
  const context = { adapter, canvas: { width: 800, height: 600 } } as unknown as ExportContext;
  await runStudioExport(context, 'height-map', 'Height Map', 'elevation', {});
  expect(corners).toEqual(['bottom-left']);
});

test('the card counts and names the scans in the picture, without one left out for want of the channel', async () => {
  let leftOut = false;
  const adapter = cardAdapter({
    excludeUnsupported: () => { leftOut = true; return ['a']; },
    restoreVisibility: () => { leftOut = false; },
    sourceName: () => (leftOut ? 'b-south.las' : 'a-north.las + 1 more'),
    sourcePointCount: () => (leftOut ? 400 : 1000),
    residentPointCount: () => (leftOut ? 400 : 1000),
  });
  cards.length = 0;
  // The file name is read in this hook.
  const atCapture: boolean[] = [];
  const onCapture = (): void => { atCapture.push(leftOut); };
  await runStudioExport({ adapter, canvas: { width: 800, height: 600 }, onCapture } as unknown as ExportContext, 'intensity', 'Intensity', 'intensity', {});
  expect(atCapture).toEqual([true]);
  expect(leftOut).toBe(false);
  expect(cards.map((c) => c.scanName)).toEqual(['b-south.las']);
  expect(cards[0]!.rows.find((r) => r.label === 'Points')?.value).toBe('400');
});
