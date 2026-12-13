/**
 * One wording for the derived support figure and one name per classify
 * action, used by every surface: the toasts, the legend caption, the Dataset
 * Story, the palette and the button. The figure is always said to be a
 * heuristic and not accuracy, it names what it measures (the ground), and no
 * surface calls it a confidence. The progress line names the step it is on.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  AUTO_CLASSIFY_NAME, CLASSIFY_PHASES, DERIVED_CLASSES_LINE, FILLED_CLASSES_LINE, FILL_UNCLASSIFIED_NAME,
  RESTORED_CLASSES_LINE, SESSION_KEEP_LINE, classifyPhaseText, derivedSupportText,
} from '../src/render/class/classifyCopy';

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

describe('classify copy', () => {
  it('states the support figure as a ground measure with its caveat', () => {
    expect(derivedSupportText(0.314)).toBe('Ground support 0.31 (heuristic, not accuracy)');
  });

  it('names the two actions once', () => {
    expect(AUTO_CLASSIFY_NAME).toBe('Auto-classify scan');
    expect(FILL_UNCLASSIFIED_NAME).toBe('Fill unclassified points');
  });

  it('says plainly that derived classes are not the file\'s own and are not survey-grade', () => {
    for (const line of [DERIVED_CLASSES_LINE, FILLED_CLASSES_LINE]) {
      expect(line).toMatch(/Auto-classify/);
      expect(line).toMatch(/Not survey-grade/);
      expect(line).not.toMatch(/—/);
    }
    expect(DERIVED_CLASSES_LINE).toMatch(/not the producer's classes/);
    // True for classes read back from a file that records them as derived.
    expect(DERIVED_CLASSES_LINE).not.toMatch(/not from the file/);
    expect(FILLED_CLASSES_LINE).toMatch(/file's own/);
    expect(SESSION_KEEP_LINE).toBe('Save session stores these classes when they fit in the file. Exporting as LAS also keeps them.');
    expect(RESTORED_CLASSES_LINE).toMatch(/Restored from a session file/);
    expect(RESTORED_CLASSES_LINE).toMatch(/caveats .* are not kept/);
  });

  it('numbers the four classifier steps in the order the classifier runs them', () => {
    expect(CLASSIFY_PHASES).toEqual(['Building ground surface', 'Filtering ground', 'Height above ground', 'Classifying']);
    expect(classifyPhaseText('Building ground surface')).toBe('Step 1 of 4: building ground surface');
    expect(classifyPhaseText('Classifying')).toBe('Step 4 of 4: classifying');
    // A phase the list does not know is named as it is, never given a made-up number.
    expect(classifyPhaseText('Despiking')).toBe('Despiking');
  });

  it('every surface that shows the figure uses the shared wording', () => {
    for (const p of ['src/ui/ClassLegendPanel.ts', 'src/intelligence/scanStory.ts']) {
      const src = read(p);
      expect(src, p).toContain('derivedSupportText(');
      expect(src, p).not.toMatch(/[Ss]upport \$\{/);
    }
  });

  it('the palette and the button take their names from the shared constants', () => {
    const palette = read('src/app/actions/toolActions.ts');
    expect(palette).not.toMatch(/\(derive\)/);
    expect(palette).toMatch(/title: AUTO_CLASSIFY_NAME/);
    expect(palette).toMatch(/title: FILL_UNCLASSIFIED_NAME/);
    expect(read('src/ui/reclassifyUi.ts')).not.toMatch(/'Auto-classify scan'/);
  });
});
