/**
 * spaceReportPlanDims.test.ts
 *
 * The floor-plan dimension line on the space report measures the extent of
 * the traced walls, which can differ from the report's L x W x H (the
 * minimum-area rectangle of the dense footprint) when walls are traced over
 * part of the scan. The line names what it measures in every export language,
 * so a reader does not take it for the scan's size.
 */
import { describe, expect, it } from 'vitest';
import { SPACE_REPORT_TEXT } from '../src/i18n/deliverables/spaceReport';

describe('the space report floor-plan dimension line', () => {
  it('says in English that it is the extent of the traced walls', () => {
    expect(SPACE_REPORT_TEXT.en.planDimsMetric.startsWith('Extent of traced walls: W {w} m')).toBe(true);
    expect(SPACE_REPORT_TEXT.en.planDimsImperial.startsWith('Extent of traced walls: W {w} {ft}')).toBe(true);
  });

  it('names the traced walls before the figures in every language', () => {
    for (const [lang, cat] of Object.entries(SPACE_REPORT_TEXT)) {
      for (const key of ['planDimsMetric', 'planDimsImperial'] as const) {
        const lead = cat[key].slice(0, cat[key].indexOf('{w}'));
        // A label, a colon, then the width letter: not a bare "W 394.8 m".
        expect(lead, `${lang} ${key}`).toMatch(/^\S.{10,}:\s\S+\s$/);
      }
    }
  });
});
