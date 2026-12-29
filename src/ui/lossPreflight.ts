/**
 * lossPreflight.ts: the "Information loss" block of the batch converter and
 * the Export panel.
 *
 * It shows, per source file, what the chosen output changes, how many points
 * each change touches, whether it needs one of the boxes above, and how to
 * keep the value. It owns the "Stop on information loss" and the
 * "Save conversion-losses.json" boxes and the button that reads the files to
 * count their losses. The rules are in `convert/lossPolicy.ts`; this module
 * only draws lists and holds the two choices.
 */

import { isMaterial, type LossDetail } from '../convert/lossDetails';
import { mergeDetails, STRICT_LOSS_OPT_IN, type LossBasis } from '../convert/lossPolicy';
import { LOSS_COUNT_NOTE, LOSS_REPORT_FILENAME, LOSS_REPORT_OPT_IN } from '../convert/lossReport';
import { countText, lossLabel, LOSS_KIND_WORD, LOSS_NOT_ASSESSED, remedyText } from '../convert/lossText';
import { el, optIn, politeStatus } from './dom';
import { createPressGuard } from './pressGuard';

/** The block's title. */
export const LOSS_SECTION_TITLE = 'Information loss (preview)';
export const STRICT_LOSS_HINT =
  'A file is withheld when a change cannot be undone from the output or cannot be settled. The boxes that allow a loss do not override it.';
export const LOSS_REPORT_HINT =
  `Adds ${LOSS_REPORT_FILENAME} beside the output: every change, its count and the boxes that allowed it. Unticked, no such file is made.`;
/** Announced when a change to the request clears the ticked boxes. */
export const APPROVALS_CLEARED = 'The request changed, so the boxes that allow a loss were unticked.';

/** The list of one source file. */
export interface LossFileList {
  readonly name: string;
  readonly details: readonly LossDetail[];
  readonly basis: LossBasis;
  /** Points the counts are about; null when they are not known. */
  readonly points: number | null;
  /** Why there is no list: the file could not be read or converted. */
  readonly problem?: string;
}

const plural = (n: number, word: string): string => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;

/** Where the counts come from, in one phrase. */
function basisText(list: LossFileList): string {
  const points = list.points === null ? '' : ` (${plural(list.points, 'point')})`;
  if (list.basis === 'full') return `Counted in every point read${points}.`;
  if (list.basis === 'header') return list.points === null ? 'The file has not been read.' : `From the file header${points}.`;
  const open = list.points === null ? ' The counts are settled when the points to write are read.' : '';
  return `From the facts of the loaded scan${points}.${open} A check reads the points and adds what depends on their values.`;
}

/** What the entries that are not settled wait for. */
const OPEN_LEAD: Readonly<Record<LossBasis, string>> = {
  header: 'Known once the file is read', loaded: 'Known after a check', full: 'Could not be settled',
};

/** The label of a detail with the source's own field names. */
function detailLabel(d: LossDetail): string {
  return d.fieldNames && d.fieldNames.length > 0 ? `${lossLabel(d.fieldCode)}: ${d.fieldNames.join(', ')}` : lossLabel(d.fieldCode);
}

/** One line of a list: what happens, to how many, whether it needs a box, and how to keep the value. */
function detailRow(d: LossDetail): HTMLElement {
  const row = el('li', { className: `olv-loss-row ${isMaterial(d) ? 'is-loss' : 'is-reversible'}` });
  row.append(
    el('span', { className: 'olv-loss-kind', text: LOSS_KIND_WORD[d.kind] }),
    el('span', { className: 'olv-loss-what', text: `${detailLabel(d)} · ${countText(d)}` }),
    el('span', { className: 'olv-loss-how', text: `${d.requiresApproval ? 'Refused unless its box is ticked. ' : ''}${remedyText(d.remedy)}` }),
  );
  return row;
}

/** "2 changes that cannot be undone, 1 change that can be undone, 5 not settled". */
export function lossSummary(details: readonly LossDetail[]): string {
  const merged = mergeDetails(details);
  const known = merged.filter((d) => d.certainty === 'known');
  const lost = known.filter(isMaterial).length;
  const kept = known.length - lost;
  const open = merged.length - known.length;
  if (merged.length === 0) return 'no change found';
  return [
    lost > 0 ? `${plural(lost, 'change')} that cannot be undone` : '',
    kept > 0 ? `${plural(kept, 'change')} that can be undone` : '',
    open > 0 ? `${open} not settled` : '',
  ].filter(Boolean).join(', ');
}

/** The list of one file, open when it is the only one. */
export function lossFileList(list: LossFileList, open: boolean): HTMLElement {
  if (list.problem !== undefined) {
    return el('p', { className: 'olv-loss-problem', text: `${list.name}: ${list.problem}` });
  }
  const merged = mergeDetails(list.details);
  const known = merged.filter((d) => d.certainty === 'known').sort((a, b) => Number(isMaterial(b)) - Number(isMaterial(a)));
  const open_ = merged.filter((d) => d.certainty === 'pending');
  const box = el('details', { className: 'olv-loss-file' });
  if (open) box.setAttribute('open', '');
  box.append(
    el('summary', { className: 'olv-loss-file-head', text: `${list.name}: ${lossSummary(list.details)}` }),
    el('p', { className: 'olv-loss-basis', text: basisText(list) }),
  );
  if (known.length > 0) {
    const rows = el('ul', { className: 'olv-loss-rows' });
    for (const d of known) rows.append(detailRow(d));
    box.append(rows);
  }
  if (open_.length > 0) {
    box.append(el('p', {
      className: 'olv-loss-open',
      text: `${OPEN_LEAD[list.basis]}: ${open_.map((d) => detailLabel(d)).join('; ')}.`,
    }));
  }
  return box;
}

export interface LossPreflightCallbacks {
  /** The strict or the save box changed. */
  onChange(): void;
  /** Read the source and list its losses; nothing is written. */
  onCheck(): void;
  /** The button's label and its tooltip. */
  readonly checkLabel: string;
  readonly checkTip: string;
}

export class LossPreflight {
  readonly element: HTMLElement;
  private _strict = false;
  private _save = false;
  private _shown = '';
  /** The lists on screen, each with the state it was drawn in. */
  private _drawn: { readonly name: string; readonly box: HTMLElement; readonly open: boolean }[] = [];
  /** Lists opened or closed by hand, by file name. */
  private readonly _chosen = new Map<string, boolean>();
  private readonly _boxes: readonly HTMLInputElement[];
  private readonly _lists = el('div', { className: 'olv-loss-lists' });
  /** A tile or a file header can bring new lists while a list's header is pressed. */
  private readonly _press = createPressGuard(this._lists);
  private readonly _check: HTMLButtonElement;
  private readonly _reason = el('span', { className: 'olv-loss-reason olv-export-fullres-hint' });
  private readonly _status = politeStatus(el('p', { className: 'olv-loss-status' }));

  constructor(cb: LossPreflightCallbacks) {
    this._check = el('button', { className: 'olv-lt-quiet olv-loss-check', type: 'button', text: cb.checkLabel, tip: cb.checkTip });
    // Unavailable, it stays focusable and says why.
    this._check.addEventListener('click', () => {
      if (this._check.getAttribute('aria-disabled') === 'true') this.say(this._reason.textContent ?? '');
      else cb.onCheck();
    });
    const strict = optIn(STRICT_LOSS_OPT_IN, STRICT_LOSS_HINT, (on) => { this._strict = on; cb.onChange(); });
    const save = optIn(LOSS_REPORT_OPT_IN, LOSS_REPORT_HINT, (on) => { this._save = on; cb.onChange(); });
    this._boxes = [strict.box, save.box];
    this.element = el('div', { className: 'olv-loss' });
    this.element.append(
      this._lists,
      el('p', { className: 'olv-loss-note', text: `${LOSS_COUNT_NOTE} ${LOSS_NOT_ASSESSED.join(' ')}` }),
      this._check, this._reason, strict.row, save.row, this._status,
    );
  }

  /** Refuse every loss, whatever the boxes above allow. */
  get strict(): boolean { return this._strict; }
  /** Save the companion list beside the output. */
  get save(): boolean { return this._save; }

  /** Draw the lists; the same lists again redraw nothing. One opened or closed by hand stays so. */
  show(lists: readonly LossFileList[]): void {
    const key = JSON.stringify(lists);
    if (key === this._shown) return;
    this._shown = key;
    this._press.run(() => this._draw(lists));
  }

  private _draw(lists: readonly LossFileList[]): void {
    for (const d of this._drawn) if ((d.box.getAttribute('open') !== null) !== d.open) this._chosen.set(d.name, !d.open);
    const drawn = lists.map((l) => {
      const open = this._chosen.get(l.name) ?? lists.length === 1;
      return { name: l.name, box: lossFileList(l, open), open: open && l.problem === undefined };
    });
    this._drawn = drawn;
    this._lists.replaceChildren(...drawn.map((d) => d.box));
  }

  /** Lock the block during a run, or give the reason the check cannot start. */
  setState(state: { readonly busy: boolean; readonly blocked: string | null }): void {
    const reason = state.busy ? 'A run is in progress.' : state.blocked;
    this._check.setAttribute('aria-disabled', String(reason !== null));
    this._reason.textContent = reason ?? '';
    for (const box of this._boxes) box.disabled = state.busy;
  }

  /** Say `text` in the block's live status. */
  say(text: string): void {
    this._status.textContent = text;
  }
}
