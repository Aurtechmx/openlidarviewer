/**
 * The space report's spacing row is sqrt(1 / areal density), not a measured
 * nearest-neighbour spacing, so its label says where it comes from in every
 * export language. A plain "Mean spacing" read as the same quantity as the
 * Quality check's nearest-neighbour median, which is 2.3x smaller on SL west.
 */
import { describe, it, expect } from 'vitest';
import { SPACE_REPORT_TEXT } from '../src/i18n/deliverables/spaceReport';

describe('space report spacing label', () => {
  it('names the density it is derived from', () => {
    expect(SPACE_REPORT_TEXT.en.spacing).toBe('Spacing from density');
    expect(SPACE_REPORT_TEXT.es.spacing).toBe('Separación según densidad');
    expect(SPACE_REPORT_TEXT.pt.spacing).toBe('Espaçamento pela densidade');
    expect(SPACE_REPORT_TEXT.fr.spacing).toBe("Espacement d'après la densité");
    expect(SPACE_REPORT_TEXT.de.spacing).toBe('Punktabstand aus Dichte');
  });
});
