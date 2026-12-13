/**
 * classifyResultCard.ts
 *
 * The card an Auto-classify or Fill unclassified run leaves under its button
 * on the Classes page: the classes it derived with their counts and shares,
 * the one honest line that they are derived and not the file's own, the
 * ground support figure, every caveat and cue in a Details disclosure, and the
 * next steps (show class colours, fix by hand, restore earlier classes).
 *
 * It reads top down: a done dot with the title and a derived marker, then the
 * shares, the support figure and the honest line together in one well, then
 * the one next step as the go pill with the others quiet beside it.
 *
 * A dumb view: the host decides when the card is still true of the scan and
 * hides it otherwise (an undo, a clear, a hand edit or another scan). Every
 * string is set with `textContent`.
 */

import { el } from './dom';
import { trackDot } from './litTrack';
import { asGoPill } from './litGo';
import { noticeLine } from './litDataParts';
import { classColor } from '../render/colorModes';
import { classificationLabel } from '../render/pointInfo';
import {
  AUTO_CLASSIFY_LIMITS,
  DERIVED_CLASSES_LINE,
  DERIVED_SUPPORT_GLOSS,
  FILLED_CLASSES_LINE,
  FILLED_EDITED_CLASSES_LINE,
  derivedSupportText,
  pointCountText,
} from '../render/class/classifyCopy';
import type { ClassifyResultSummary } from '../app/classifyActions';

export interface ClassifyResultCardOptions {
  /** Colour the scene by class. Absent: no such button. */
  readonly onShowClassColours?: () => void;
  /** Whether the scene is already coloured by class, which hides that button. */
  readonly classColoursShown?: () => boolean;
  /** Take the user to the hand-edit controls. */
  readonly onFixByHand: () => void;
  /** Put back the classes held before the run. */
  readonly onRestore: () => void;
  /** Whether there are earlier classes to put back. */
  readonly canRestore: () => boolean;
}

export interface ClassifyResultCard {
  readonly element: HTMLElement;
  /** Show the card for one run's result. */
  show(summary: ClassifyResultSummary): void;
  hide(): void;
  /** The result shown, or null. */
  shown(): ClassifyResultSummary | null;
  /** Re-read which next steps apply (colour mode, restorable classes). */
  refresh(): void;
}

/** "54%", "<1%": a share of the run's points. */
function shareText(count: number, total: number): string {
  if (!(total > 0) || !(count > 0)) return '0%';
  const pct = (count / total) * 100;
  return pct < 1 ? '<1%' : `${Math.round(pct)}%`;
}

export function createClassifyResultCard(opts: ClassifyResultCardOptions): ClassifyResultCard {
  const title = el('div', { className: 'olv-reclass-result-title' });
  title.id = 'olv-reclass-result-title';
  const line = el('p', { className: 'olv-reclass-result-line' });
  const list = el('ul', { className: 'olv-reclass-result-list' });
  const support = el('p', { className: 'olv-reclass-result-support olv-lt-fact' });
  // What kind of classes these are, beside the title, in the Data tab's words.
  const marker = el('span', { className: 'olv-reclass-result-marker olv-lt-fact' });
  const head = el('div', { className: 'olv-reclass-result-head' }, [trackDot('done'), title, marker]);
  const well = el('div', { className: 'olv-reclass-result-well olv-lt-well' }, [list, support, noticeLine(line)]);
  const summaryLabel = el('summary', { className: 'olv-reclass-result-summary', text: 'Details' });
  const detailsBody = el('div', { className: 'olv-reclass-result-body' });
  const details = el('details', { className: 'olv-reclass-result-details' }, [summaryLabel, detailsBody]);
  details.setAttribute('data-testid', 'reclass-result-details');

  const btn = (text: string, testid: string, tip: string): HTMLButtonElement => {
    const b = el('button', { className: 'olv-lt-quiet olv-reclass-result-btn', text, title: tip });
    b.type = 'button';
    b.setAttribute('data-testid', testid);
    return b;
  };
  const coloursBtn = btn('Show class colours', 'reclass-result-colours', 'Colour the scene by the derived classes.');
  const fixBtn = btn('Fix by hand', 'reclass-result-fix', 'Go to the hand-edit controls to correct classes with the lasso.');
  const restoreBtn = btn('Restore earlier classes', 'reclass-result-restore', 'Put back the classes the scan held before this run. Undo takes this back too.');
  // The one next step: see the result. The other two stay quiet.
  coloursBtn.classList.remove('olv-lt-quiet');
  asGoPill(coloursBtn, 'look');
  coloursBtn.addEventListener('click', () => { opts.onShowClassColours?.(); refresh(); });
  fixBtn.addEventListener('click', () => opts.onFixByHand());
  restoreBtn.addEventListener('click', () => opts.onRestore());
  const actions = el('div', { className: 'olv-reclass-actions olv-reclass-result-actions' }, [coloursBtn, fixBtn, restoreBtn]);

  const element = el('section', { className: 'olv-reclass-result olv-hidden' }, [head, well, details, actions]);
  element.setAttribute('aria-labelledby', title.id);
  element.setAttribute('data-testid', 'reclass-result');

  let current: ClassifyResultSummary | null = null;

  function refresh(): void {
    const coloursOffered = !!opts.onShowClassColours && !(opts.classColoursShown?.() ?? false);
    coloursBtn.classList.toggle('olv-hidden', !coloursOffered);
    restoreBtn.classList.toggle('olv-hidden', !opts.canRestore());
  }

  function show(s: ClassifyResultSummary): void {
    current = s;
    title.textContent = s.filled ? 'Filled classes' : 'Derived classes';
    marker.textContent = s.filled ? 'gaps derived' : 'derived';
    // The same line as the legend caption above the card: a fill that kept hand edits says so.
    line.textContent = s.filled ? (s.edited ? FILLED_EDITED_CLASSES_LINE : FILLED_CLASSES_LINE) : DERIVED_CLASSES_LINE;
    list.replaceChildren(...s.counts.map(({ code, count }) => {
      const sw = el('span', { className: 'olv-cl-swatch olv-reclass-result-swatch' });
      const [r, g, b] = classColor(code);
      sw.style.background = `rgb(${r}, ${g}, ${b})`;
      sw.setAttribute('aria-hidden', 'true');
      const name = classificationLabel(code, s.pointFormat);
      return el('li', { className: 'olv-reclass-result-row' }, [
        sw,
        el('span', { className: 'olv-reclass-result-name', text: name, title: name }),
        el('span', { className: 'olv-reclass-result-count', text: count.toLocaleString('en-US') }),
        el('span', { className: 'olv-reclass-result-share', text: shareText(count, s.total) }),
      ]);
    }));
    list.setAttribute('aria-label', s.filled
      ? `${s.total.toLocaleString('en-US')} unclassified ${s.total === 1 ? 'point' : 'points'} filled`
      : `${pointCountText(s.total)} classified`);
    support.textContent = s.support !== null ? `${derivedSupportText(s.support)}.` : '';
    support.classList.toggle('olv-hidden', s.support === null);
    const caveats = s.warnings.length;
    summaryLabel.textContent = caveats > 0 ? `Details (${caveats} caveat${caveats === 1 ? '' : 's'})` : 'Details';
    const body: HTMLElement[] = [];
    if (s.support !== null) body.push(el('p', { text: DERIVED_SUPPORT_GLOSS }));
    if (caveats > 0) body.push(el('ul', { className: 'olv-reclass-result-caveats' }, s.warnings.map((w) => el('li', { text: w }))));
    if (s.notes.length > 0) body.push(el('p', { text: `Cues used: ${s.notes.join('; ')}.` }));
    body.push(el('p', { text: `Auto-classify ${AUTO_CLASSIFY_LIMITS}` }));
    detailsBody.replaceChildren(...body);
    details.open = false;
    refresh();
    element.classList.remove('olv-hidden');
  }

  function hide(): void {
    current = null;
    element.classList.add('olv-hidden');
  }

  return { element, show, hide, shown: () => current, refresh };
}
