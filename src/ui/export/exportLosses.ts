/**
 * exportLosses.ts: the Export panel's side of the "Information loss" block.
 *
 * Fetched when the panel is first shown. It keeps the list a check gave for
 * the request it was read for, builds the policy a conversion runs under, and
 * writes the companion list. The panel owns the request, the boxes that allow
 * a loss and the write itself.
 */

import type { LossPolicy } from '../../convert/lossPolicy';
import { isMaterial } from '../../convert/lossDetails';
import { lossLabel } from '../../convert/lossText';
import { loadedLosses, type LoadedFacts, type LoadedRequest, type LossList } from '../../convert/lossPreflight';
import { approvalFlagOf, LOSS_REPORT_FILENAME, lossReportFile, lossReportJson, type LossReportInput } from '../../convert/lossReport';
import type { ConvertReport } from '../../convert/types';
import { downloadBytes } from '../../io/download';
import { el } from '../dom';
import type { LegacyFlag } from './legacyOptIns';
import { APPROVALS_CLEARED, lossFileList, LossPreflight, LOSS_SECTION_TITLE } from '../lossPreflight';

export interface ExportLossRequest {
  readonly facts: LoadedFacts;
  readonly request: LoadedRequest;
  /** Everything the list depends on, as one string. */
  readonly key: string;
}

export interface ExportLossState extends ExportLossRequest {
  readonly busy: boolean;
  /** Why a check cannot start, or null. */
  readonly blocked: string | null;
}

export class ExportLosses {
  readonly element: HTMLElement;
  private readonly _block: LossPreflight;
  private _checked: { readonly key: string; readonly list: LossList } | null = null;

  constructor(cb: { onChange(): void; onCheck(): void }) {
    this._block = new LossPreflight({
      ...cb,
      checkLabel: 'Check this export for losses',
      checkTip: 'Read the points this export writes and count what it changes. Nothing is written.',
    });
    this.element = el('div', { className: 'olv-export-losses' }, [
      el('div', { className: 'olv-bc-section-label', text: LOSS_SECTION_TITLE }), this._block.element,
    ]);
  }

  /** Draw the list for the request as it stands. */
  show(s: ExportLossState): void {
    this._block.show([{ name: 'This export', ...this._listFor(s) }]);
    this._block.setState(s);
  }

  /** The list a check gave for the request, else the one its facts give. */
  private _listFor(s: ExportLossRequest): LossList {
    return this._checked?.key === s.key ? this._checked.list : loadedLosses(s.facts, s.request);
  }

  /** What a tick depends on beside the request: strict mode and the list in view. */
  approvalState(s: ExportLossRequest): string {
    // The wrapped classes are counted some time after the list is first drawn; the panel compares them itself.
    const list = this._listFor({ ...s, facts: { ...s.facts, wrappedClasses: null } });
    return `${this._block.strict ? 'strict' : ''}${JSON.stringify(list.details)}`;
  }

  /** The policy of an export of the request, held to the list in view. */
  policy(s: ExportLossRequest, assessOnly: boolean): LossPolicy {
    return { strict: this._block.strict, ...(assessOnly ? { assessOnly } : { baseline: this._listFor(s) }) };
  }

  /** The boxes that allow what a report lists: the LAS 1.2 ones, and the words beside the reduced copy box when it is one of them. */
  boxesFor(report: ConvertReport): { readonly flags: readonly LegacyFlag[]; readonly reduced: string | null } {
    const flags: LegacyFlag[] = [];
    const reduced = new Set<string>();
    for (const d of report.losses ?? []) {
      const flag = approvalFlagOf(d);
      if (flag === 'allowSpectralLoss') reduced.add(lossLabel(d.fieldCode));
      else if (flag) flags.push(flag);
    }
    return { flags, reduced: reduced.size > 0 ? `Allows: ${[...reduced].join('; ')}. Unticked, the export is refused.` : null };
  }

  /** Keep the full list a check or a withheld export ended with. */
  keep(key: string, report: ConvertReport, points: number, sha256: string | null): void {
    if (report.losses) this._checked = { key, list: { details: report.losses, basis: 'full', points, sha256 } };
  }

  /** The line a check ends with. */
  checkedLine(report: ConvertReport): string {
    const n = (report.losses ?? []).filter((d) => isMaterial(d) || d.certainty === 'pending').length;
    if (n === 0) return 'Checked. No change that cannot be undone or settled. Nothing was written.';
    return `Checked. ${n} ${n === 1 ? 'change' : 'changes'} cannot be undone or settled. Nothing was written.`;
  }

  say(text: string): void {
    this._block.say(text);
  }

  approvalsCleared(): void {
    this._block.say(APPROVALS_CLEARED);
  }

  /** Whether the companion list is asked for. */
  get save(): boolean {
    return this._block.save;
  }

  /** Save the companion list; returns the words for the status line. */
  saveCompanion(input: LossReportInput): string {
    const json = lossReportJson([lossReportFile(input)], new Date());
    downloadBytes(json.filename, json.bytes, json.mime);
    return ` · ${LOSS_REPORT_FILENAME} saved`;
  }

  /** The final list of a written export, for the warnings under the status. */
  written(report: ConvertReport, points: number): HTMLElement | null {
    if (!report.losses || report.losses.length === 0) return null;
    return lossFileList({ name: 'Information loss', details: report.losses, basis: 'full', points }, false);
  }
}
