/**
 * workspaceClaim.ts — the Contour Studio "Claim" line, minted from the permit.
 *
 * The review summary's Evidence row and the workspace ladder's Claim line used
 * to derive "Supported / Exploratory / Blocked" from the launch status alone,
 * consulting neither the registry nor the capability verdict. Both now render
 * this object, minted from the same permit the complete package exports under,
 * so the interface says what the file says.
 */

import { permitContextFor, resolveContourExportPermit, type ContourExportFrameFacts, type ContourPermitContext } from './contourExportPermit';
import { BELOW_EVIDENCE_LEVEL } from './exportManifest';
import { NOT_SURVEY_GRADE_NOTE } from '../terrain/export/exportNotes';

export interface WorkspaceClaim {
  /** The words the user reads. */
  readonly label: 'Supported (internal validation only)' | 'Exploratory' | 'Blocked';
  readonly state: 'met' | 'warn' | 'blocked';
  /** The permit's caveats or refusal reasons, verbatim. */
  readonly rationale: readonly string[];
  readonly supported: boolean;
  /**
   * Rationale lines that restate something already on screen: under the label,
   * the evidence-level sentence ("Exploratory" says it); under a shown preview
   * note, the standing suitability note (the note says "not survey-grade").
   * The Studio folds these under one control; they stay in the claim.
   */
  readonly restates?: { readonly label: readonly string[]; readonly note: readonly string[] };
}

function restated(rationale: readonly string[], exploratory: boolean): WorkspaceClaim['restates'] {
  return {
    label: exploratory ? rationale.filter((l) => l === BELOW_EVIDENCE_LEVEL) : [],
    note: rationale.filter((l) => l === NOT_SURVEY_GRADE_NOTE),
  };
}

export function resolveWorkspaceClaim(
  frame: ContourExportFrameFacts,
  evidenceStatusOf?: ContourPermitContext['evidenceStatusOf'],
): WorkspaceClaim {
  const permit = resolveContourExportPermit('complete-package', { ...permitContextFor('complete-package', frame, false), evidenceStatusOf });
  if (!permit.ok) return { label: 'Blocked', state: 'blocked', rationale: permit.reasons, supported: false };
  if (permit.decision.status === 'validated') {
    return { label: 'Supported (internal validation only)', state: 'met', rationale: permit.decision.caveats, supported: true, restates: restated(permit.decision.caveats, false) };
  }
  return { label: 'Exploratory', state: 'warn', rationale: permit.decision.caveats, supported: false, restates: restated(permit.decision.caveats, true) };
}
