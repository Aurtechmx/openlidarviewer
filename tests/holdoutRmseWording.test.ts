import { describe, expect, it } from 'vitest';
import { METRIC_TOOLTIPS } from '../src/terrain/contour/contourCopy';
import { TERRAIN_REPORT_TEXT } from '../src/i18n/deliverables/terrainReport';
import { MAP_SHEET_TEXT } from '../src/i18n/deliverables/mapSheet';

describe('hold-out RMSEz wording', () => {
  it('names the RMSEz row as the random hold-out figure', () => {
    expect(TERRAIN_REPORT_TEXT.lRmsez[0]).toBe('Random hold-out RMSEz');
  });

  it('defines RMSE at held-out scan points, not independent check points', () => {
    for (const text of [METRIC_TOOLTIPS.rmse, TERRAIN_REPORT_TEXT.dRmse[0]]) {
      expect(text).toContain('held-out scan points');
      expect(text).toContain('not independent check points');
      expect(text).not.toContain('error of the surface');
    }
  });

  it('names the sheet RMSEz row as the hold-out figure, like its NVA and VVA rows', () => {
    expect(MAP_SHEET_TEXT.accRmse[0]).toBe('RMSEz (hold-out)');
    for (const row of MAP_SHEET_TEXT.accRmse) expect(row).not.toBe('RMSEz');
  });

  it('titles the sheet block as a check, not an accuracy', () => {
    for (const k of ['accPreview', 'accHoldOut', 'accInternal'] as const) {
      expect(MAP_SHEET_TEXT[k][0]).toMatch(/check/);
      expect(MAP_SHEET_TEXT[k][0]).not.toMatch(/accuracy/i);
    }
  });
});
