/**
 * tipLayer.ts — the single top-level `[data-tip]` glass tooltip layer.
 *
 * `el({ tip })` (src/ui/dom.ts) still wires `data-tip` plus an
 * `aria-describedby` text node onto the control itself — that accessible
 * description is unchanged. What moved is the VISIBLE tip: instead of a
 * `[data-tip]::after` pseudo-element painted inside the control's own
 * (possibly low) stacking context, one shared element is appended to
 * `document.body` and positioned from the hovered/focused control's
 * `getBoundingClientRect()` (see tipPositioning.ts for the placement math).
 * `document.body`'s stacking context is the root one, so this layer always
 * paints above every panel — no z-index tuning can substitute for that,
 * because z-index only resolves ties *within* a stacking context.
 *
 * On the large-touch layout (LARGE_TOUCH_LAYOUT_QUERY) a touch long-press
 * shows the tip instead, and the release does not activate the control.
 *
 * Shown on real pointer hover (`pointerType === 'mouse'`; `(hover: none)`
 * devices never call `showTip` from a pointer event, matching the old
 * `@media (hover: none)` suppression) and on `:focus-visible` (keyboard
 * focus, not a mouse-driven focus). Hidden on a mouse press on the anchor
 * (until the pointer leaves it), Escape, `pointerleave` /
 * `pointerout` off the anchor, `focusout` off the anchor, `scroll`, and
 * `resize`: a stale position after any of those is worse than no tip. A
 * control removed from the page sends none of these, so while a tip is shown
 * the page is watched for its control going away.
 *
 * A control with only a native `title` (no `data-tip`) gets the same styled
 * tip. On mouse hover its `title` is lifted off for as long as the tip shows
 * (so the browser's own tooltip does not double up) and put back on hide. On
 * keyboard focus the `title` stays: browsers show no native tooltip there,
 * and it is still the control's accessible description.
 */

import { computeTipPosition, type TipPosition } from './tipPositioning';
import { LARGE_TOUCH_LAYOUT_QUERY } from './isMobileDevice';

/** Hold time before a touch press shows the tip (large-touch layout only). */
export const LONG_PRESS_MS = 500;
/** Finger travel (CSS px) that cancels a pending long-press. */
const LONG_PRESS_SLOP = 10;

let layerEl: HTMLElement | null = null;
// Tracked alongside `layerEl` rather than read back via `layerEl.ownerDocument`
// — the minimal test DOM shim's elements carry no such property, and this is
// simpler than teaching the shim one just for this comparison.
let layerDoc: Document | null = null;
let activeAnchor: HTMLElement | null = null;
/** A `title` lifted off `activeAnchor` while its tip shows; restored on hide. */
let liftedTitle: string | null = null;
/**
 * The control last pressed with the mouse. Its tip stays hidden until the
 * pointer leaves it, so that it does not cover what the press opened.
 */
let pressedAnchor: HTMLElement | null = null;

/** Watches for `activeAnchor` leaving the page; live only while a tip is shown. */
let anchorWatch: MutationObserver | null = null;

function watchAnchor(doc: Document): void {
  const Observer = doc.defaultView?.MutationObserver;
  if (anchorWatch || !Observer) return;
  anchorWatch = new Observer(() => {
    if (activeAnchor && !activeAnchor.isConnected) hideTip();
  });
  anchorWatch.observe(doc.body, { childList: true, subtree: true });
}

const TIP_SELECTOR = '[data-tip], [title]';

function tipText(anchor: HTMLElement): string {
  return anchor.dataset.tip || liftedTitle || anchor.getAttribute('title') || '';
}

function restoreTitle(): void {
  if (activeAnchor && liftedTitle !== null && !activeAnchor.hasAttribute('title')) {
    activeAnchor.setAttribute('title', liftedTitle);
  }
  liftedTitle = null;
}

function ensureLayer(doc: Document): HTMLElement {
  if (layerEl && layerDoc === doc) return layerEl;
  const el = doc.createElement('div');
  el.className = 'olv-tip-layer';
  // Purely visual: the control's own `aria-describedby` text node (wired in
  // `el()`) is what assistive tech reads, so this layer is redundant to
  // announce and is hidden from the accessibility tree.
  el.setAttribute('aria-hidden', 'true');
  doc.body.appendChild(el);
  layerEl = el;
  layerDoc = doc;
  return el;
}

function applyPosition(el: HTMLElement, pos: TipPosition): void {
  el.style.top = `${pos.top}px`;
  el.style.left = `${pos.left}px`;
  el.dataset.placement = pos.placement;
  el.style.setProperty('--olv-tip-connector-x', `${pos.connectorX}px`);
}

function reposition(doc: Document): void {
  if (!layerEl || !activeAnchor) return;
  const view = doc.defaultView;
  if (!view) return;
  const anchorRect = activeAnchor.getBoundingClientRect();
  const tipRect = layerEl.getBoundingClientRect();
  const pos = computeTipPosition(
    anchorRect,
    { width: tipRect.width, height: tipRect.height },
    { width: view.innerWidth, height: view.innerHeight },
  );
  applyPosition(layerEl, pos);
}

/** Show the tip of `anchor`. `held`: a long press shows it, and a tap on it closes it. */
function showTip(doc: Document, anchor: HTMLElement, fromPointer: boolean, held = false): void {
  if (anchor !== activeAnchor) restoreTitle();
  const text = tipText(anchor);
  // A held press can outlive its control.
  if (!text || anchor.isConnected === false) return;
  if (fromPointer && !anchor.dataset.tip && liftedTitle === null) {
    liftedTitle = text;
    anchor.removeAttribute('title');
  }
  const layer = ensureLayer(doc);
  layer.textContent = text;
  layer.classList.add('olv-tip-layer--visible');
  layer.classList[held ? 'add' : 'remove']('olv-tip-layer--held');
  activeAnchor = anchor;
  watchAnchor(doc);
  reposition(doc);
}

/** Hide the layer. Exported so Escape-dismiss and other callers can force it
 * shut without reaching into module state. */
export function hideTip(): void {
  restoreTitle();
  activeAnchor = null;
  anchorWatch?.disconnect();
  anchorWatch = null;
  if (!layerEl) return;
  layerEl.classList.remove('olv-tip-layer--visible');
}

/**
 * Hide the tip when its control sits inside `root`, a panel that is going
 * away, and put back a title lifted for it. A panel hidden under a still
 * pointer gets no pointer-exit event in every browser (Firefox sends none),
 * so its tip would stay up over whatever replaced it.
 * A tip on a control outside `root` is left alone.
 */
export function hideTipWithin(root: Node): void {
  if (pressedAnchor && root.contains(pressedAnchor)) pressedAnchor = null;
  if (activeAnchor && root.contains(activeAnchor)) hideTip();
}

function closestTipAnchor(doc: Document, target: EventTarget | null): HTMLElement | null {
  const view = doc.defaultView;
  if (!view || !(target instanceof view.HTMLElement)) return null;
  const found = target.closest<HTMLElement>(TIP_SELECTOR);
  // The active anchor's `title` may be lifted, so `closest` can skip past it
  // to an ancestor; a target still inside it keeps it as the anchor.
  if (activeAnchor && activeAnchor.contains(target) && (!found || found.contains(activeAnchor))) {
    return activeAnchor;
  }
  return found;
}

function prefersNoHover(doc: Document): boolean {
  const view = doc.defaultView;
  return Boolean(view?.matchMedia?.('(hover: none)').matches);
}

/**
 * Wire the delegated listeners that drive the single tip layer. Idempotent
 * per document via the caller's own installed-once guard (see the bottom of
 * this file for the production instance).
 */
export function installTipLayer(doc: Document): void {
  if (typeof doc.addEventListener !== 'function') return; // minimal test DOM shim
  const view = doc.defaultView;

  doc.addEventListener('pointerover', (event) => {
    const pe = event as PointerEvent;
    if (pe.pointerType && pe.pointerType !== 'mouse') return; // touch: no hover tip
    if (prefersNoHover(doc)) return;
    const anchor = closestTipAnchor(doc, event.target);
    if (anchor && anchor !== pressedAnchor) showTip(doc, anchor, true);
  });

  // Large-touch layout: no hover exists, so a tip is reached by long-press.
  // A press held LONG_PRESS_MS without moving shows it; the click that the
  // release would fire is swallowed so reading a tip never activates the
  // control. Phones keep the old behaviour (no touch tips).
  let pressTimer: ReturnType<typeof setTimeout> | null = null;
  let pressAt = { x: 0, y: 0 };
  let swallowClick = false;
  const cancelPress = (): void => {
    if (pressTimer !== null) clearTimeout(pressTimer);
    pressTimer = null;
  };
  doc.addEventListener('pointerdown', (event) => {
    const pe = event as PointerEvent;
    cancelPress();
    swallowClick = false;
    if (pe.pointerType === 'mouse') {
      const target = pe.target as Node | null;
      if (activeAnchor && target && activeAnchor.contains(target)) {
        pressedAnchor = activeAnchor;
        hideTip();
      }
      return;
    }
    if (pe.pointerType !== 'touch') return;
    if (activeAnchor) hideTip();
    if (!view?.matchMedia?.(LARGE_TOUCH_LAYOUT_QUERY).matches) return;
    const anchor = closestTipAnchor(doc, event.target);
    if (!anchor) return;
    pressAt = { x: pe.clientX, y: pe.clientY };
    pressTimer = setTimeout(() => {
      pressTimer = null;
      showTip(doc, anchor, false, true);
      swallowClick = Boolean(activeAnchor);
    }, LONG_PRESS_MS);
  });
  doc.addEventListener('pointermove', (event) => {
    if (pressTimer === null) return;
    const pe = event as PointerEvent;
    if (Math.hypot(pe.clientX - pressAt.x, pe.clientY - pressAt.y) > LONG_PRESS_SLOP) cancelPress();
  });
  doc.addEventListener('pointerup', cancelPress);
  doc.addEventListener('pointercancel', () => {
    cancelPress();
    swallowClick = false;
  });
  // A keyboard activation is never the tail of the long press.
  doc.addEventListener('keydown', () => { swallowClick = false; }, true);
  doc.addEventListener('click', (event) => {
    if (!swallowClick) return;
    swallowClick = false;
    event.preventDefault();
    event.stopPropagation();
  }, true);
  // The long-press menu would cover the tip; the tip is the answer here.
  doc.addEventListener('contextmenu', (event) => {
    if (swallowClick || pressTimer !== null) event.preventDefault();
  });

  doc.addEventListener('pointerout', (event) => {
    const pe = event as PointerEvent;
    if (pressedAnchor) {
      const to = pe.relatedTarget as Node | null;
      if (!to || !pressedAnchor.contains(to)) pressedAnchor = null;
    }
    if (!activeAnchor) return;
    if (pe.pointerType === 'touch') return; // a lifted finger "leaves"; a long-press tip stays until the next tap
    // Duck-typed (`.contains`) rather than `instanceof Node`: the unit-test
    // DOM shim (no jsdom in this repo) has no global `Node`.
    const target = pe.target as (Node & { contains?: (n: Node) => boolean }) | null;
    if (!target) return;
    const leavingAnchor = activeAnchor === target || activeAnchor.contains(target);
    if (!leavingAnchor) return;
    const to = pe.relatedTarget as Node | null;
    if (to && activeAnchor.contains(to)) return; // moved to a child, still inside
    hideTip();
  });

  // Keyboard focus only: a mouse-driven focus is covered by pointerover
  // already, and re-showing on it would just repeat the position work.
  doc.addEventListener('focusin', (event) => {
    const anchor = closestTipAnchor(doc, event.target);
    if (!anchor) return;
    const focusVisible =
      typeof anchor.matches === 'function' ? anchor.matches(':focus-visible') : true;
    if (focusVisible) showTip(doc, anchor, false);
  });

  doc.addEventListener('focusout', (event) => {
    if (activeAnchor && event.target === activeAnchor) hideTip();
  });

  doc.addEventListener('keydown', (event) => {
    if ((event as KeyboardEvent).key === 'Escape') hideTip();
  });

  view?.addEventListener('scroll', () => hideTip(), true);
  view?.addEventListener('resize', () => hideTip());
}

if (
  typeof document !== 'undefined' &&
  typeof document.addEventListener === 'function' &&
  !(document as { __olvTipLayerInstalled?: boolean }).__olvTipLayerInstalled
) {
  (document as { __olvTipLayerInstalled?: boolean }).__olvTipLayerInstalled = true;
  installTipLayer(document);
}
