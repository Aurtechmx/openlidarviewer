/**
 * contourStudioLauncher.ts
 *
 * The Terrain Products launcher surface for Contour Studio (v0.5.9 spec §3/§5).
 * A small, self-contained DOM builder — same recording-DOM-stub-testable style
 * as workflowCardRender — that renders a launch state produced by the pure
 * `evaluateContourStudioLaunchState` core into a calm, noticed launcher card.
 *
 * It renders ONLY what the pure state decided:
 *   - not-analyzed  → returns null (nothing to show; the panel shows its own
 *                     quiet "available after analysis" hint elsewhere);
 *   - unavailable   → disabled card with the blocking reasons, and a link to
 *                     the DEM package in Export when the host can open it
 *                     and the scan has a surface for that package;
 *   - exploratory   → enabled card, exploratory label + reasons + watermark note;
 *   - available     → enabled card, full "Create Contour Deliverable" action.
 *   A run that drew no lines (exploratory or available) says so instead, and
 *   its button opens the Studio, where the DEM sits.
 *
 * Honesty-first: no claim is minted here. The button's label and enabled state,
 * and every reason line, come straight from the launch state. The caller wires
 * `onLaunch` to open the Contour Studio workspace; this file starts no heavy
 * computation and tracks no file paths.
 */

import { staleContourStudioLaunchState, type ContourStudioLaunchState } from '../terrain/contourStudio/contourStudioLaunchState';
import { el } from './dom';

/** Shown under the DEM link when Export could not be opened from here. */
export const DEM_EXPORT_NOT_OPENED = 'Export is not available in this view.';

/** Options for the launcher. `onLaunch` fires only for enabled states. */
export interface ContourStudioLauncherOptions {
  readonly onLaunch?: () => void;
  /**
   * Open the Export tab at the DEM package. The rasters do not depend on
   * contours, so a blocked card offers this as its one way forward; Studio is
   * where the DEM sits otherwise. Omitted ⇒ the blocked card shows no link;
   * the host omits it when the scan has no surface to package. False back
   * means Export did not open: the link says so in place of doing nothing.
   */
  readonly onOpenDemExport?: () => boolean | void;
  /** The disabled action's tip in place of the Blocked one, for a state that is not a block. */
  readonly disabledTip?: string;
}

/**
 * Build the launcher card for a launch state, or `null` when the state is not
 * visible (before analysis). The returned element carries a status class
 * (`is-unavailable` / `is-exploratory` / `is-available`) so the stylesheet can
 * theme it, and never relies on colour alone — the title and reasons carry the
 * meaning in text.
 */
export function renderContourStudioLauncher(
  state: ContourStudioLaunchState,
  opts: ContourStudioLauncherOptions = {},
): HTMLElement | null {
  if (state.status === 'not-analyzed' || !state.visible) return null;

  const noLines = (state.status === 'exploratory' || state.status === 'available') && state.noContourLines === true;
  const card = el('div', { className: `olv-terrain-products olv-contour-launcher is-${state.status}` });
  card.setAttribute('role', 'group');
  card.setAttribute('aria-label', 'Terrain products');

  const button = el('button', { className: 'olv-contour-launcher-action' });
  button.type = 'button';

  if (state.status === 'unavailable') {
    button.textContent = 'Create Contour Deliverable';
    button.title = opts.disabledTip ?? 'Blocked: see the reasons listed above.';
    button.disabled = true;
    button.setAttribute('aria-disabled', 'true');
  } else {
    // exploratory | available both carry an actionLabel + enabled action.
    button.textContent = state.actionLabel;
    button.title = noLines
      ? 'Open Contour Studio. There are no contour lines to export for this surface.'
      : 'Open Contour Studio to generate contour lines for this terrain.';
    button.disabled = false;
    if (opts.onLaunch) {
      button.addEventListener('click', () => opts.onLaunch?.());
    }
  }

  // The action leads; what the deliverable carries folds into one line under
  // it (the title) that opens to the message and the reasons. A blocked state
  // shows them open, with its disabled action after them: they are why.
  const about = el('details', { className: 'olv-contour-launcher-about' }, [
    el('summary', { className: 'olv-contour-launcher-title', text: state.title }),
    el('p', { className: 'olv-contour-launcher-message', text: state.message }),
  ]);
  // Reasons (present on unavailable + exploratory states).
  if (state.status === 'unavailable' || state.status === 'exploratory') {
    if (state.reasons.length > 0) {
      const list = el('ul', { className: 'olv-contour-launcher-reasons' });
      for (const reason of state.reasons) {
        list.append(el('li', { text: reason }));
      }
      about.append(list);
    }
  }
  if (state.status === 'unavailable') about.open = true;
  // One child per call: the node test DOM's append takes a single node.
  card.append(state.status === 'unavailable' ? about : button);
  card.append(state.status === 'unavailable' ? button : about);
  // Blocked contours leave the DEM package valid: one quiet link to it.
  // It reuses the Studio's link-style button (All caveats).
  const openDem = opts.onOpenDemExport;
  if (state.status === 'unavailable' && openDem) {
    const link = el('button', {
      className: 'olv-cs-claim-more olv-contour-launcher-dem',
      text: 'Open the DEM package in Export',
      title: 'The DEM package does not need contours. This opens Export with it selected.',
    });
    link.type = 'button';
    link.addEventListener('click', () => {
      if (openDem() !== false) return;
      link.disabled = true;
      card.append(el('p', { className: 'olv-contour-launcher-message olv-contour-launcher-dem-note', text: DEM_EXPORT_NOT_OPENED }));
    });
    card.append(link);
  }

  return card;
}

/** The out-of-date card each Contours part shows in place of its launcher. */
const staleCards = new WeakMap<HTMLElement, { readonly reason: string; readonly card: HTMLElement }>();

/** The out-of-date card's disabled action tip: the page reads Review, not Blocked. */
export const STALE_CONTOUR_ACTION_TIP = 'Out of date: run Analyse again before exporting contours or the DEM.';

/**
 * While the held result is out of date (`reason` set), hide the Contours
 * part's launcher host, close a Contour Studio left open, and show the
 * out-of-date card just before the host; with `reason` null, bring the
 * launcher back, from which the Studio opens again. A remount only replaces
 * the host's children, so the host stays hidden until the result is current.
 */
export function syncStaleContourLauncher(part: HTMLElement, reason: string | null): void {
  const host = part.querySelector<HTMLElement>('.olv-analyse-contour-launcher');
  const held = staleCards.get(part);
  const active = typeof document === 'undefined' ? null : document.activeElement;
  // Focus in a card about to go moves to its successor: a new card, or the launcher.
  let refocus = !!held && held.reason !== reason && active?.closest?.('.olv-contour-launcher-stale') === held.card;
  if (held && held.reason !== reason) {
    held.card.remove();
    staleCards.delete(part);
  }
  host?.classList.toggle('olv-hidden', reason !== null);
  // Its exports are refused while out of date, so an open Studio is closed.
  const studio = part.querySelector<HTMLElement>('.olv-analyse-contour-deliverable');
  const wasOpen = reason !== null && !!studio && !studio.classList.contains('olv-hidden');
  if (wasOpen) studio?.classList.add('olv-hidden');
  // Focus that was in the closed Studio moves to the card that says why.
  refocus ||= wasOpen && active?.closest?.('.olv-analyse-contour-deliverable') === studio;
  if (reason === null) {
    if (refocus) host?.querySelector<HTMLElement>('.olv-contour-launcher-action')?.focus({ preventScroll: true });
    return;
  }
  if (!host?.parentElement || staleCards.has(part)) return;
  const card = renderContourStudioLauncher(staleContourStudioLaunchState(reason), { disabledTip: STALE_CONTOUR_ACTION_TIP });
  if (!card) return;
  card.classList.add('olv-contour-launcher-stale');
  host.parentElement.insertBefore(card, host);
  staleCards.set(part, { reason, card });
  if (refocus) card.querySelector<HTMLElement>('.olv-contour-launcher-title')?.focus({ preventScroll: true });
}
