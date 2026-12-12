/**
 * reclassifyOutcome.ts
 *
 * The sentence the lasso reclassify tool says after a commit.
 *
 * A class edit can end in four different ways and three of them used to share
 * one line, "no points inside the lasso": the lasso really was empty; the
 * points were there but a class / elevation / intensity filter or the clip box
 * hid them, so the edit deliberately left them alone; or every point inside
 * already carried the target class. Reported identically, a refusal the user
 * can act on looked like a tool that does not work. This turns the counts the
 * Viewer already returns into the specific sentence for the case that happened.
 *
 * Pure string building: no DOM, no Viewer, unit-testable in Node.
 */

import type { ClassEditResult } from '../render/measure/classificationEditor';
import { AUTO_CLASSIFY_NAME } from '../render/class/classifyCopy';

/**
 * Describe what a lasso reclassify did, or why it did nothing.
 *
 * `selectedCount` / `hiddenByFilters` are the screen-lasso path's own counts
 * (see {@link ClassEditResult}); an older result that carries neither still
 * falls back to the plain empty-lasso line rather than inventing a reason.
 */
export function reclassifyOutcome(
  result: ClassEditResult,
  targetClass: number,
  /** True when the target class was hidden and the edit revealed it. */
  revealedTarget = false,
  /** The scan's colour mode; under any other than classification the edit does not show. */
  colourMode?: string,
  /** The source class the edit was limited to ("Only change"), if any. */
  onlyFrom?: number,
): string {
  if (result.noClassification) return `Reclassify · this scan has no classes to edit. Run ${AUTO_CLASSIFY_NAME} first.`;
  const changed = result.changedCount;
  const hidden = result.hiddenByFilters ?? 0;
  const skipped = onlyFrom === undefined ? 0 : result.skippedBySource ?? 0;
  if (changed > 0) {
    const revealed = revealedTarget
      ? ` Class ${targetClass} was hidden by the class filter; showing it so the edit is visible.`
      : '';
    const heldBack = hidden > 0
      ? ` ${pointsText(hidden)} inside the lasso ${hidden === 1 ? 'was' : 'were'} hidden by a filter or the clip box and kept ${hidden === 1 ? 'its' : 'their'} class.`
      : '';
    const colour = colourMode !== undefined && colourMode !== 'classification'
      ? ' Set Colour by to Class to see the change.'
      : '';
    const kept = skipped > 0
      ? ` ${pointsText(skipped)} inside the lasso ${skipped === 1 ? 'was' : 'were'} not class ${onlyFrom} and kept ${skipped === 1 ? 'its' : 'their'} class.`
      : '';
    return `Reclassified ${pointsText(changed)} → class ${targetClass}.${revealed}${heldBack}${kept}${colour}`;
  }
  if (hidden > 0) {
    return (
      `Reclassify · ${pointsText(hidden)} inside the lasso ${hidden === 1 ? 'is' : 'are'} hidden right now, ` +
      'so they were left alone. Clear the class, elevation or intensity filter ' +
      '(or the clip box) and draw again.'
    );
  }
  if (skipped > 0) {
    return `Reclassify · none of the ${pointsText(skipped)} inside the lasso ${skipped === 1 ? 'is' : 'are'} class ${onlyFrom}, so nothing changed. Set Only change to Any class to change them.`;
  }
  if ((result.selectedCount ?? 0) > 0) {
    return `Reclassify · every point inside the lasso is already class ${targetClass}.`;
  }
  return 'Reclassify · no points inside the lasso.';
}

/** "1 point" or "1,234 points", the exact count. */
function pointsText(n: number): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? 'point' : 'points'}`;
}
