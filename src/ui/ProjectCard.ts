import { el, formatCount } from './dom';
import { announcePolite } from './politeAnnounce';
import { truncationText, type Truncation } from '../io/truncation';
import { dracoPositionStepText } from '../io/draco/dracoPositionStepText';
import { STORED_POSITION_STEP_LABEL, storedPositionStepText } from '../io/storedPositionStepText';
import type { CloudMetadata } from '../model/PointCloud';
import { appTransientLane } from './transientLane';

/**
 * Route a message to the app's single polite live region (see
 * politeAnnounce.ts). A no-op where `document.querySelector` doesn't
 * exist, which the DOM stub `tests/projectCardLane.test.ts` builds does
 * not provide.
 */
function announce(message: string): void {
  if (typeof document !== 'undefined' && typeof document.querySelector === 'function') {
    announcePolite(message);
  }
}

/** The live-region text for a freshly opened scan. */
function projectReadyMessage(name: string, shownCount: number, totalCount: number): string {
  const points = shownCount === totalCount
    ? formatCount(totalCount)
    : `${formatCount(shownCount)} / ${formatCount(totalCount)}`;
  return `Project ready: ${name}, ${points} points.`;
}

/** A summary already announced ahead of its card, consumed by the matching `show`. */
let preAnnounced: string | null = null;

/**
 * Announce a scan's summary when it attaches, ahead of its card. The card is
 * raised later, once the load toast has settled away, and by then a newer
 * announcement may hold the live region; the card then leaves it alone.
 */
export function announceProjectReady(name: string, shownCount: number, totalCount: number): void {
  preAnnounced = projectReadyMessage(name, shownCount, totalCount);
  announce(preAnnounced);
}

/** The facts a freshly-opened scan presents in its summary card. */
export interface ProjectInfo {
  name: string;
  format: string;
  /**
   * The level the content probe chose the format at, when it chose it. At
   * PROBABLE the card adds a one-line notice to check the columns and units.
   */
  interpretationLevel?: string;
  /** Set when the file ends before its declared records; the scan is then partial. */
  truncation?: Truncation;
  /** Points shown after downsampling. */
  shownCount: number;
  /** Points decoded from the file (before downsampling). */
  totalCount: number;
  /** Bounding-box extents in {@link sizeUnit}, ordered width, depth, height. */
  width: number;
  depth: number;
  height: number;
  /** 'm' when the CRS resolves a linear unit, else 'source units'. */
  sizeUnit: 'm' | 'source units';
  /** The step the file stores its positions at, in the scan's current unit; null when there is none to state. */
  storedStep?: string | null;
  /** Largest extent in physical metres, or null when the scale is unresolved. */
  maxPhysicalDimM: number | null;
  hasRgb: boolean;
  hasIntensity: boolean;
  hasClassification: boolean;
  /**
   * The scan the card describes, so a CRS change on another scan leaves it
   * alone. Its Draco position step, when it has one, is shown as a row.
   */
  source?: { readonly metadata?: CloudMetadata };
  /**
   * The extents again under the scan's CURRENT frame. Read by
   * {@link ProjectCard.remeasure} when the scan's CRS changes while the card is
   * up, so the Size row follows the frame instead of keeping the one the scan
   * opened in.
   */
  remeasure?: () => ProjectSizeFacts;
  /**
   * Fired once when the card gives the top-centre lane back: its own timer
   * expiring, or the user pressing ×. NOT fired when something else takes the
   * lane by calling {@link ProjectCard.hide} (arming a measurement, closing the
   * scan): there the lane is wanted for that, not for a successor.
   *
   * The lane holds one surface at a time. The recommended-view chip is the
   * successor this exists for: it used to be shown in the same breath as the
   * card and covered it for the card's whole seven seconds.
   */
  onDismiss?: () => void;
}

/** The size facts the Size row reads. */
type ProjectSizeFacts = Pick<ProjectInfo, 'width' | 'depth' | 'height' | 'sizeUnit' | 'maxPhysicalDimM' | 'storedStep'>;

/** How long the card lingers before fading out on its own. */
const DISMISS_MS = 7000;
/** Upper bound on the fade before the lane is handed on regardless. */
const FADE_WAIT_FALLBACK_MS = 400;
/** Opacity at or above which the card still counts as painted over the lane. */
const FADED_OPACITY = 0.05;
/** Gap between fade checks once the fallback has fired. */
const FADE_WAIT_POLL_MS = 60;
/** Longest the successor waits for a fade before taking the lane regardless. */
const FADE_WAIT_CEILING_MS = 2000;

/** A label/value row in the card grid. */
function row(label: string, value: string): HTMLElement {
  return el('div', { className: 'olv-pc-row' }, [
    el('span', { className: 'olv-pc-label', text: label }),
    el('span', { className: 'olv-pc-value', text: value }),
  ]);
}

/** The label/value grid: format, points, size, attributes. */
function summaryGrid(info: ProjectInfo): HTMLElement {
  const attrs = [
    info.hasRgb && 'RGB',
    info.hasIntensity && 'Intensity',
    info.hasClassification && 'Classification',
  ].filter(Boolean) as string[];

  const points = info.shownCount === info.totalCount
    ? formatCount(info.totalCount)
    : `${formatCount(info.shownCount)} / ${formatCount(info.totalCount)}`;

  const step = info.source?.metadata?.dracoPositionStep;
  const declared = info.source?.metadata?.storedPositionStep;
  const stored = info.storedStep ?? (declared ? storedPositionStepText(declared) : null);
  return el('div', { className: 'olv-pc-grid' }, [
    row('Format', info.format.toUpperCase()),
    row('Points', points),
    row('Size', `${info.width.toFixed(1)} × ${info.depth.toFixed(1)} × ${info.height.toFixed(1)} ${info.sizeUnit}`),
    row('Attributes', attrs.length ? attrs.join(', ') : 'positions only'),
    ...(step ? [row('Draco position step', dracoPositionStepText(step))] : []),
    ...(stored ? [row(STORED_POSITION_STEP_LABEL, stored)] : []),
  ]);
}

/**
 * The "Project ready" card — a brief summary of a freshly opened
 * scan. It overlays the viewer (so the scan is visible underneath at once)
 * and fades out on its own after a few seconds, or when dismissed.
 */
export class ProjectCard {
  readonly element: HTMLElement;
  private _timer: number | null = null;
  /** The pending lane successor, dropped by `hide()` and consumed by `_dismiss()`. */
  private _onDismiss: (() => void) | null = null;
  /** What the visible card shows and its grid, so a CRS change can redraw the size. Dropped by `hide()`. */
  private _info: ProjectInfo | null = null;
  private _grid: HTMLElement | null = null;

  constructor() {
    this.element = el('div', { className: 'olv-project-card' });
    // A card that is not showing stays in the layout at opacity 0, so its
    // Dismiss button would still take Tab and focus. Inert keeps it out.
    this.element.inert = true;
  }

  /** Populate and reveal the card for a freshly opened scan. */
  show(info: ProjectInfo): void {
    const notice = info.truncation ? truncationText(info.truncation) : info.interpretationLevel === 'PROBABLE'
      ? `Opened as ${info.format.toUpperCase()} text from its content. Check the columns and units.`
      : null;

    const dismiss = el('button', {
      className: 'olv-pc-dismiss',
      text: '×',
      ariaLabel: 'Dismiss',
      tip: 'Dismiss this project card.',
    });
    dismiss.addEventListener('click', () => this._dismiss());

    this._info = info;
    this._grid = summaryGrid(info);
    this.element.replaceChildren(
      el('div', { className: 'olv-pc-head' }, [
        el('span', { className: 'olv-pc-title', text: 'Project ready' }),
        dismiss,
      ]),
      el('div', { className: 'olv-pc-name', text: info.name }),
      ...(notice ? [el('div', { className: 'olv-pc-notice olv-stats-note', text: notice })] : []),
      this._grid,
      el('div', { className: 'olv-pc-countdown' }),
    );

    this.element.inert = false;
    this.element.classList.add('olv-visible');
    // The card is the only place this summary appears, and it self-dismisses
    // in a few seconds — a screen-reader user gets one chance to hear it, so
    // announce it through the app's shared live region (see politeAnnounce.ts)
    // rather than minting a second one on the card root.
    const message = projectReadyMessage(info.name, info.shownCount, info.totalCount)
      + (notice ? ` ${notice}` : '');
    if (message !== preAnnounced) announce(message);
    preAnnounced = null;
    if (this._timer !== null) clearTimeout(this._timer);
    this._onDismiss = info.onDismiss ?? null;
    // On a phone the card shares one lane with the other transient cards, and
    // the first touch anywhere but the card dismisses it, so what the user does
    // next is not held behind it; its timer starts once shown.
    appTransientLane().claim(this.element, () => {
      if (this._timer !== null) clearTimeout(this._timer);
      this._timer = window.setTimeout(() => this._dismiss(), DISMISS_MS);
      if (!appTransientLane().active() || typeof document === 'undefined') return;
      this._dropGesture();
      const onGesture = (e: Event): void => {
        if (!(e.target instanceof Node && this.element.contains(e.target))) this._dismiss();
      };
      document.addEventListener('pointerdown', onGesture, true);
      this._gesture = onGesture;
    }, { first: true });
  }

  /**
   * The scan's CRS changed while the card is up: redraw the Size
   * row from `info.remeasure` under the new frame. Only the grid is replaced;
   * the card is not announced again and its timer and countdown keep running.
   * A hidden card, or one describing another scan, is left alone (the next
   * `show` measures afresh).
   */
  remeasure(source: object): void {
    const info = this._info;
    const grid = this._grid;
    if (!info?.remeasure || !grid || info.source !== source) return;
    if (!this.element.classList.contains('olv-visible')) return;
    const next = { ...info, ...info.remeasure() };
    const fresh = summaryGrid(next);
    grid.replaceWith(fresh);
    this._info = next;
    this._grid = fresh;
  }

  /** The touch listener that dismisses the card on a phone. */
  private _gesture: ((e: Event) => void) | null = null;

  private _dropGesture(): void {
    if (this._gesture) document.removeEventListener('pointerdown', this._gesture, true);
    this._gesture = null;
  }

  /** Fade the card out and drop any pending lane successor. */
  hide(): void {
    if (this._timer !== null) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    this._onDismiss = null;
    // A hidden card holds no scan, so a closed scan's cloud is not kept alive here.
    this._info = null;
    this._grid = null;
    this.element.classList.remove('olv-visible');
    if (this._gesture) this._dropGesture();
    appTransientLane().release(this.element);
    this.element.inert = true;
  }

  /**
   * Hide, then hand the lane to the successor `show` registered, once the
   * card's fade has ended: a successor painted during the fade shares the lane
   * with a card that is still visible. The timer is the fallback for a card
   * whose transition never reports an end (reduced motion, a detached node).
   */
  private _dismiss(): void {
    const next = this._onDismiss;
    this.hide();
    if (!next) return;
    let handed = false;
    const hand = (): void => {
      if (handed) return;
      handed = true;
      this.element.removeEventListener('transitionend', onEnd);
      next();
    };
    const onEnd = (e: Event): void => {
      if ((e as TransitionEvent).propertyName === 'opacity') hand();
    };
    this.element.addEventListener('transitionend', onEnd);
    // The fallback exists for a browser that reports no transitionend. It used
    // to hand the lane on as soon as it fired, which on a loaded runner arrived
    // while the fade had barely started: the style recalc that begins the
    // transition can land hundreds of milliseconds after the class is set, so
    // the successor was painted over a card still at full opacity. The fallback
    // now checks what the card actually looks like and waits for it to fade,
    // up to a ceiling so a card that never transitions still yields the lane.
    let waited = 0;
    const faded = (): boolean => {
      const view = (this.element.ownerDocument as Document | null)?.defaultView;
      if (!view?.getComputedStyle) return true; // no style engine: nothing to wait for
      return Number(view.getComputedStyle(this.element).opacity) < FADED_OPACITY;
    };
    const check = (): void => {
      if (handed) return;
      if (faded() || waited >= FADE_WAIT_CEILING_MS) {
        hand();
        return;
      }
      waited += FADE_WAIT_POLL_MS;
      window.setTimeout(check, FADE_WAIT_POLL_MS);
    };
    window.setTimeout(check, FADE_WAIT_FALLBACK_MS);
  }
}
