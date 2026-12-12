/**
 * MeasureResultCard.ts: the compact readout of the latest completed
 * measurement, kept next to the viewport so the result is beside the action.
 *
 * One instance. Its buttons are built once and wired once; `show` only changes
 * their text and visibility, so showing a second result never stacks a second
 * set of listeners. A new result is announced through the application's one
 * polite live region, with its caveat, rather than a region of its own that a
 * hidden card would silence. It formats nothing: the model carries the text.
 *
 * At most one action is bright, and it is the result's next step: a profile
 * opens in the Profile Workbench, a box drawn with Draw clipping box becomes
 * the clip. Every other action is a quiet text button, and Delete is amber.
 */

import { el } from './dom';
import { goMark } from './litGo';
import { announcePolite } from './politeAnnounce';
import type { ResultModel } from '../app/measureResultModel';

export interface MeasureResultCardHandlers {
  onCopy: (model: ResultModel) => void;
  onOpenDetails: (id: string) => void;
  onUseAsClip: (id: string) => void;
  onDismiss: () => void;
  /** Delete the measurement, as the Measurements list's × does. */
  onDelete: (id: string) => void;
  /** Open a profile in the Profile Workbench. Without it the card has no such action. */
  onOpenWorkbench?: (id: string) => void;
  /** Whether the Profile Workbench can open now (it cannot in the phone layout). Default: it can. */
  canOpenWorkbench?: () => boolean;
}

const QUIET = 'olv-lt-quiet';
const BRIGHT = 'olv-lt-go';

export class MeasureResultCard {
  readonly element: HTMLElement;
  private readonly _handlers: MeasureResultCardHandlers;
  private readonly _label: HTMLElement;
  private readonly _value: HTMLElement;
  private readonly _note: HTMLElement;
  private readonly _caveat: HTMLElement;
  private readonly _workbench: HTMLButtonElement;
  private readonly _copy: HTMLButtonElement;
  private readonly _open: HTMLButtonElement;
  private readonly _clip: HTMLButtonElement;
  private readonly _clipMark: HTMLElement;
  private readonly _clipText: HTMLElement;
  private readonly _delete: HTMLButtonElement;
  private _model: ResultModel | null = null;
  private _clipLabel = 'Use as clipping region';

  constructor(handlers: MeasureResultCardHandlers) {
    this._handlers = handlers;
    this._label = el('span', { className: 'olv-result-label' });
    this._value = el('span', { className: 'olv-result-value' });
    this._note = el('span', { className: 'olv-result-note olv-hidden' });
    this._caveat = el('span', { className: 'olv-result-caveat olv-hidden' });
    const dismiss = el('button', {
      className: 'olv-result-dismiss', type: 'button', text: '×',
      title: 'Dismiss this result', ariaLabel: 'Dismiss result',
    });
    this._workbench = el('button', { className: `olv-result-btn olv-result-workbench ${BRIGHT} olv-hidden`, type: 'button', title: 'Open this profile in the Profile Workbench' }, [goMark('arrow'), el('span', { text: 'Open in Profile Workbench' })]);
    this._copy = el('button', { className: `olv-result-btn ${QUIET}`, type: 'button', text: 'Copy result', title: 'Copy this result, with its caveat, to the clipboard' });
    this._open = el('button', { className: `olv-result-btn ${QUIET}`, type: 'button', text: 'Open details', title: 'Show this measurement in the Measure page' });
    this._clipMark = goMark('arrow');
    this._clipMark.hidden = true;
    this._clipText = el('span', { text: this._clipLabel });
    this._clip = el('button', { className: `olv-result-btn olv-result-clip ${QUIET} olv-hidden`, type: 'button', title: 'Clip the scan to this box. The measurement is left as drawn.' }, [this._clipMark, this._clipText]);
    this._delete = el('button', { className: `olv-result-btn olv-result-delete ${QUIET} is-risk`, type: 'button', text: 'Delete', title: 'Delete this measurement. Undo is offered for 8 seconds.' });

    this._workbench.addEventListener('click', () => { if (this._model) handlers.onOpenWorkbench?.(this._model.id); });
    this._copy.addEventListener('click', () => { if (this._model) handlers.onCopy(this._model); });
    this._open.addEventListener('click', () => { if (this._model) handlers.onOpenDetails(this._model.id); });
    this._clip.addEventListener('click', () => { if (this._model) handlers.onUseAsClip(this._model.id); });
    this._delete.addEventListener('click', () => { if (this._model) handlers.onDelete(this._model.id); });
    dismiss.addEventListener('click', () => handlers.onDismiss());

    this.element = el('section', { className: 'olv-result-card olv-hidden' }, [
      el('div', { className: 'olv-result-head' }, [this._label, dismiss]),
      this._value,
      this._note,
      this._caveat,
      el('div', { className: 'olv-result-actions' }, [this._workbench, this._copy, this._open, this._clip, this._delete]),
    ]);
    this.element.setAttribute('role', 'group');
    this.element.setAttribute('aria-label', 'Latest measurement result');
  }

  /** The measurement the card is showing, or null when hidden. */
  get shownId(): string | null {
    return this._model ? this._model.id : null;
  }

  /**
   * Show or refresh the card. `clipLabel` names the clip action for this
   * result ("Isolate this box" after Draw clipping box, else the row's wording).
   * `clipIsNext` says the box was drawn to be the clip, so that action is the
   * card's bright one.
   */
  show(model: ResultModel, clipLabel = 'Use as clipping region', clipIsNext = false): void {
    const changed = this._model?.id !== model.id || this._model.value !== model.value || this._model.caveat !== model.caveat;
    this._model = model;
    this._clipLabel = clipLabel;
    this._label.textContent = model.name;
    this._value.textContent = model.value;
    this._value.classList.toggle('is-missing', model.status === 'no-value');
    this._value.classList.toggle('is-withheld', model.status === 'not-presentable');
    const note = model.note ?? null;
    this._note.textContent = note ?? '';
    this._note.classList.toggle('olv-hidden', note === null);
    this._caveat.textContent = model.caveat ?? '';
    this._caveat.classList.toggle('olv-hidden', model.caveat === null);
    this._copy.disabled = model.copyText === null;
    // The Workbench is offered only where it opens: not in the phone layout, where the list's own button says why.
    const workbench = model.canWorkbench === true && !!this._handlers.onOpenWorkbench && (this._handlers.canOpenWorkbench?.() ?? true);
    this._workbench.classList.toggle('olv-hidden', !workbench);
    this._workbench.setAttribute('aria-label', `Open in Profile Workbench: ${model.name}`);
    const clipBright = model.canClip && clipIsNext && !workbench;
    this._clipText.textContent = clipLabel;
    this._clipMark.hidden = !clipBright;
    this._clip.classList.toggle(BRIGHT, clipBright);
    this._clip.classList.toggle(QUIET, !clipBright);
    this._clip.classList.toggle('olv-hidden', !model.canClip);
    this._clip.setAttribute('aria-label', `${clipLabel}: ${model.name}`);
    this._delete.setAttribute('aria-label', `Delete ${model.name}`);
    this.element.classList.remove('olv-hidden');
    // "{name}: {value}. {caveat}" once per new result, through the shared region.
    if (changed) announcePolite(`${model.name}: ${model.value}${note ? `, ${note}` : ''}.${model.caveat ? ' ' + model.caveat : ''}`);
  }

  hide(): void {
    this._model = null;
    this.element.classList.add('olv-hidden');
  }
}
