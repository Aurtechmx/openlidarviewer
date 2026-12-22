/**
 * panelChrome.ts — the overlay column's own layout chrome.
 *
 * These helpers own the geometry of the side panel columns: keeping a column
 * clear of the measure toolbar and the dock, the one-tap rail collapse, and
 * wheel ownership over a scrolling panel. None of them touch the Viewer, the
 * scan, or any application state — they read element boxes and write CSS
 * custom properties — so they belong beside the panels rather than in main.ts.
 */
import { el } from './dom';
import { applyClassicScrollbarClass } from './classicScrollbars';
import { storageGet, storageSet } from './safeStorage';
import { appTransientLane, hideWhenFocusLeaves } from './transientLane';

/** Below 1024 px the side rails leave no free centre for an unrequested panel. */
export function narrowStage(): boolean {
  return typeof window !== 'undefined' && window.innerWidth < 1024;
}

/**
 * Keep the left panel column clear of the measure toolbar (v0.4.5 overlap
 * fix). The toolbar (`.olv-measure-bar`) is centred at the same `top: 56px`
 * band the `.olv-left-panels` column anchors to, and activating Measure
 * auto-opens the Measurements panel into that column — so the panel used to
 * paint over the toolbar's left half, hiding the first kind pills. The
 * toolbar's height is dynamic (kind pills wrap at narrow widths, the
 * Finish-polygon button comes and goes, hint text reflows), so a static CSS
 * offset can't be right at every width. Instead a ResizeObserver mirrors
 * the toolbar's REAL height into the `--olv-measure-bar-clear` custom property
 * the column's `top` is computed from; `olv-hidden` is `display: none`, so
 * the observer fires with a zero box when the toolbar hides and the column
 * snaps back up. No-ops (keeping the static layout) where ResizeObserver
 * is unavailable.
 *
 * The push-down only applies when the centred toolbar actually overlaps the
 * column horizontally. On a wide viewport the toolbar clears the far-left
 * column entirely, so pushing the panels down just opens dead space above
 * them; there the column stays at the shared 56px band and its top lines up
 * with the toolbar's. Overlap depends on viewport width (the centred bar
 * slides as the window resizes without its own box changing), so a window
 * resize listener recomputes alongside the ResizeObserver.
 */
export function wireMeasureBarClearance(bar: HTMLElement, column: HTMLElement): () => void {
  const update = (): void => {
    const h = bar.offsetHeight; // 0 while .olv-hidden (display: none)
    if (h <= 0) { column.style.setProperty('--olv-measure-bar-clear', '0px'); return; }
    const b = bar.getBoundingClientRect();
    const c = column.getBoundingClientRect();
    // Only clear vertically when the toolbar and column boxes actually meet
    // horizontally; the 8px slack matches the column's --space-md gap.
    const overlaps = b.left < c.right + 8 && b.right > c.left;
    // 8px = the column's own --space-md gap, so toolbar → first panel reads
    // with the same rhythm as panel → panel.
    column.style.setProperty('--olv-measure-bar-clear', overlaps ? `${h + 8}px` : '0px');
  };
  let observer: ResizeObserver | null = null;
  if (typeof ResizeObserver !== 'undefined') {
    try {
      const ro = new ResizeObserver(update);
      ro.observe(bar);
      ro.observe(column);
      observer = ro;
    } catch {
      /* Static layout fallback — only ancient engines, overlap is cosmetic. */
    }
  }
  const hasWindow = typeof window !== 'undefined';
  if (hasWindow) window.addEventListener('resize', update);
  update();
  // Without this the torn-down column left an observer watching a detached
  // toolbar and a resize handler firing against it forever.
  return () => {
    observer?.disconnect();
    observer = null;
    if (hasWindow) window.removeEventListener('resize', update);
  };
}

/**
 * P11 — the dock (bottom tool bar) is a separate fixed element; the left column
 * must never scroll its last control under it. Mirrors wireMeasureBarClearance:
 * writes the dock's REAL height into `--olv-dock-clear` (= dock height + its 14px
 * bottom offset + an 8px gap) so the column's max-height always ends above the
 * dock. Fallback 80px (the previous static reserve) keeps layout unchanged where
 * ResizeObserver is unavailable.
 */
export function wireDockClearance(dock: HTMLElement, column: HTMLElement): () => void {
  // The column's scroll affordance travels with it, so the composition root
  // wires the rail once rather than remembering two calls that must agree.
  const disposeRail = wireRailScrollAffordance(column, applyClassicScrollbarClass());
  let observer: ResizeObserver | null = null;
  let rootWrite = 0;
  if (typeof ResizeObserver !== 'undefined') {
    try {
      const ro = new ResizeObserver(() => {
        const h = dock.offsetHeight; // 0 while hidden (display: none)
        const clear = h > 0 ? `${h + 14 + 8}px` : '80px';
        column.style.setProperty('--olv-dock-clear', clear);
        // The right rail ends above the dock too (40-inspector.css). Written
        // only on change and outside the observer callback: a same-frame write
        // re-lays-out the stage and trips the ResizeObserver loop guard.
        const root = document.documentElement.style;
        if (root.getPropertyValue('--olv-dock-clear') !== clear) {
          cancelAnimationFrame(rootWrite);
          rootWrite = requestAnimationFrame(() => root.setProperty('--olv-dock-clear', clear));
        }
      });
      ro.observe(dock);
      observer = ro;
    } catch {
      /* Static 80px fallback — only ancient engines. */
    }
  }
  // Disposes both the dock observer and the rail affordance it captured, so a
  // torn-down column leaves neither watching detached nodes.
  return () => {
    observer?.disconnect();
    observer = null;
    if (rootWrite) cancelAnimationFrame(rootWrite);
    disposeRail();
  };
}

/**
 * Make the rail's scrollbar grabbable, but only while it has one.
 *
 * `.olv-left-panels` is the scroll container AND carries `pointer-events: none`
 * so clicks and drags in the gaps between panels reach the canvas underneath.
 * A scrollbar belongs to the scroll container, so `pointer-events: none` makes
 * the scrollbar itself un-hittable: the pointer passes straight through it.
 *
 * On macOS and this project's own test browsers that is invisible, because
 * overlay scrollbars occupy no layout width and are not dragged; the wheel goes
 * to a panel and chains to the column. On Windows the default scrollbar is a
 * classic one that takes 15px of layout and is meant to be dragged, and that
 * drag does nothing. The rail reads as stalled while the wheel still works.
 *
 * Toggling rather than simply setting `pointer-events: auto` keeps the
 * pass-through everywhere it is not paid for: the column only becomes
 * hit-testable while its content actually overflows, which is exactly when a
 * scrollbar exists for the user to reach.
 */
export function wireRailScrollAffordance(
  column: HTMLElement,
  classicScrollbars = true,
): () => void {
  // Overlay-scrollbar platforms have nothing to grab, so the class would cost
  // the canvas its pass-through in the gaps between panels and buy nothing.
  // Passed in rather than read here: platform detection belongs at the point
  // that composes the UI, and this stays testable without a document.
  if (!classicScrollbars) return () => {};
  const sync = (): void => {
    column.classList.toggle('olv-rail-scrollable', column.scrollHeight > column.clientHeight);
  };
  sync();

  const stops: Array<() => void> = [];
  // Each observer is attached on its own. An earlier revision shared one try
  // block, so a MutationObserver that refused to attach discarded a working
  // ResizeObserver and forced the column permanently hit-testable.
  try {
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(sync);
      ro.observe(column);
      stops.push(() => ro.disconnect());
    }
  } catch {
    /* Attachment refused; the other observer may still work. */
  }
  try {
    if (typeof MutationObserver !== 'undefined') {
      // Panels mount and unmount as tools open, which changes overflow without
      // ever resizing the column.
      const mo = new MutationObserver(sync);
      mo.observe(column, { childList: true, subtree: true });
      stops.push(() => mo.disconnect());
    }
  } catch {
    /* As above. */
  }

  // Nothing is watching, so overflow can change without this being re-run.
  // A scrollbar that cannot be grabbed is worse than losing pass-through in
  // the gaps between panels, so the column stays reachable.
  if (stops.length === 0) column.classList.add('olv-rail-scrollable');

  return () => {
    for (const stop of stops) stop();
    stops.length = 0;
  };
}

/**
 * P11 — collapse / expand the whole left rail with one control. The column slides
 * off-screen (transform only) leaving a slim frosted grabber tab to reopen it;
 * state persists in localStorage. Desktop/tablet only — the mobile bottom-sheet
 * owns small screens and the tab is hidden there by CSS.
 */
/**
 * Rail collapse — one grabber that slides a side panel column out of the way,
 * shared by the left rail (the single `.olv-left-panels` container) and the
 * right column (the Inspector plus the streaming/COPC card). Every element in
 * `panels` receives `collapsedClass` on toggle and is measured for centring and
 * the empty-state hide. The grabber only appears when the column holds visible
 * content, is centred on the union of the visible panels, and persists its
 * state in localStorage. Desktop only — on phones the panels live in the bottom
 * sheet and CSS hides the grabber.
 */
export interface RailToggleConfig {
  overlay: HTMLElement;
  panels: HTMLElement[];
  tabClass: string;
  chevron: string;
  collapsedClass: string;
  storageKey: string;
  ariaControls: string;
  /** What the grabber names: "Hide <label>". Default "panel". */
  label?: string;
  /** Start collapsed on a narrow stage when the user has not chosen yet. */
  narrowCollapsed?: boolean;
}
/**
 * What `wireRailToggle` returns. Calling it is the disposer, same contract as
 * wireRailScrollAffordance: it disconnects the ResizeObserver, drops the window
 * resize listener, and removes the grabber this call appended. Without it a
 * torn-down rail left an observer watching detached panels and a resize
 * handler measuring them forever.
 *
 * The two methods are the rail's programmatic seam, so a caller such as Focus
 * mode moves the rail through the same `apply` as the grabber instead of
 * clicking it. `setCollapsed` writes the user's stored preference only when
 * asked to (`persist: true`); a transient layout never overwrites it.
 */
export interface RailToggle {
  (): void;
  isCollapsed(): boolean;
  setCollapsed(collapsed: boolean, opts?: { persist?: boolean }): void;
}

export function wireRailToggle(cfg: RailToggleConfig): RailToggle {
  const tab = el('button', { className: cfg.tabClass, unsafeHtml: cfg.chevron });
  tab.setAttribute('type', 'button');
  tab.setAttribute('aria-controls', cfg.ariaControls);

  const apply = (collapsed: boolean): void => {
    for (const p of cfg.panels) p.classList.toggle(cfg.collapsedClass, collapsed);
    // The tab carries its own collapsed state, so tabs sharing an edge snap independently.
    tab.classList.toggle('is-collapsed', collapsed);
    tab.setAttribute('aria-expanded', String(!collapsed));
    const label = `${collapsed ? 'Show' : 'Hide'} ${cfg.label ?? 'panel'}`;
    tab.setAttribute('aria-label', label);
    tab.title = label;
  };

  const stored = storageGet(cfg.storageKey);
  let collapsed = stored === null ? !!cfg.narrowCollapsed && narrowStage() : stored === '1';
  apply(collapsed);

  // Named so the disposer can detach it. The tab is removed too, but a host
  // that keeps the node around must not keep the handler with it.
  const onClick = (): void => {
    collapsed = !collapsed;
    apply(collapsed);
    storageSet(cfg.storageKey, collapsed ? '1' : '0');
  };
  tab.addEventListener('click', onClick);
  cfg.overlay.append(tab);

  // The grabber only makes sense when the column holds visible panels, and it
  // must sit AGAINST them. Centre it on the union of the visible panels' boxes
  // and hide it while the column is empty — the "Open a scan" state, where the
  // panels are display:none / carry `olv-hidden`. The collapse is transform-
  // only, so the vertical span is unchanged and the centre holds even collapsed.
  // A ResizeObserver keeps it in step; CSS `translateY(-50%)` centres on `top`.
  tab.classList.add('olv-hidden');
  const positionTab = (): void => {
    const boxes = cfg.panels
      .filter((n) => n.offsetHeight > 0 && !n.classList.contains('olv-hidden'))
      .map((n) => n.getBoundingClientRect());
    const empty = boxes.length === 0;
    tab.classList.toggle('olv-hidden', empty);
    if (empty) return;
    const top = Math.min(...boxes.map((b) => b.top));
    const bottom = Math.max(...boxes.map((b) => b.bottom));
    tab.style.top = `${Math.round((top + bottom) / 2)}px`;
  };
  let observer: ResizeObserver | null = null;
  if (typeof ResizeObserver !== 'undefined') {
    try {
      const ro = new ResizeObserver(positionTab);
      for (const p of cfg.panels) ro.observe(p);
      observer = ro;
    } catch {
      /* static fallback — the window listener + initial call still run */
    }
  }
  window.addEventListener('resize', positionTab);
  positionTab();

  const dispose = (): void => {
    observer?.disconnect();
    observer = null;
    window.removeEventListener('resize', positionTab);
    tab.removeEventListener('click', onClick);
    tab.remove();
  };
  return Object.assign(dispose, {
    isCollapsed: () => collapsed,
    setCollapsed: (next: boolean, opts?: { persist?: boolean }): void => {
      collapsed = next;
      apply(collapsed);
      if (opts?.persist) storageSet(cfg.storageKey, collapsed ? '1' : '0');
    },
  });
}

// Inline, literally-embedded chevron SVGs — the sanctioned `unsafeHtml` use (see
// dom.ts). Each points the way its rail moves to collapse; CSS flips it on state.
export const RAIL_CHEVRON_LEFT =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M15 6l-6 6 6 6"/></svg>';
export const RAIL_CHEVRON_RIGHT =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M9 6l6 6-6 6"/></svg>';

/**
 * P9 — contain a scrollable overlay panel's wheel events so a wheel over the
 * panel scrolls only the panel and never bubbles to a handler that could move
 * the camera or scroll the page. Passive: this is normal scrolling, so it never
 * calls `preventDefault` (which would break natural / momentum scrolling).
 */
export function containPanelWheel(panel: HTMLElement): void {
  panel.addEventListener('wheel', (e) => { e.stopPropagation(); }, { passive: true });
}

// ── the app's one toast ────────────────────────────────────────────────────

export interface ToastAction {
  readonly label: string;
  readonly onClick: () => void;
  /**
   * The bright button of the toast. With none named the first action is the
   * bright one. Naming one changes the look only: the buttons keep their
   * order, so the focus order is the caller's.
   */
  readonly primary?: boolean;
}

export interface ToastHost {
  /**
   * Show `message`, replacing whatever the toast showed before. With `action`
   * (one, or a short list) buttons follow the text and the toast stays 8 s
   * instead of 6, since an action needs reading and reaching.
   */
  readonly show: (message: string, action?: ToastAction | readonly ToastAction[]) => void;
  /**
   * Show the guidance for a tool the user just chose. On the phone layout it
   * goes to the front of the transient lane instead of waiting behind passive
   * notices; the cards it passes keep their order and show after it.
   */
  readonly hint: (message: string) => void;
  /**
   * Hide the toast now if it is offering an action (a suggestion such as
   * "Terrain scan ready"); a plain message is left to its timer.
   */
  readonly dismissSuggestion: () => void;
}

/**
 * One `role="status"` toast for the whole app, created on first use inside
 * `host()`. Every call rebuilds the content, so an info toast never leaves a
 * stale action button behind, and restarts the dismiss timer.
 *
 * DropZone.ts builds a second, separate `.olv-toast` for load progress and
 * errors, with its own show/hide/timer scaffolding. Not a missed dedup: that
 * toast hides via `display: none`, which would silence a live region baked
 * into the visible node, so it announces instead through two permanently
 * mounted, visually hidden status/alert regions (see the header comment on
 * tests/e2e/a11yAnnouncements.spec.ts). The two surfaces stay separate
 * implementations because they need different a11y shapes, not because
 * nobody noticed the overlap.
 */
/**
 * The toast sits bottom-centre, which is also where the navigation card
 * floats. Where the two would overlap, lift the toast so its bottom clears the
 * card's top: the card's Pan/Walk/Fly controls stay reachable underneath.
 * The toast only moves: it keeps its bottom-centre place when nothing overlaps.
 */
function liftAboveNavbar(root: HTMLElement): void {
  if (typeof document.querySelector !== 'function' || !root.style) return; // minimal test DOM
  for (const k of ['bottom', 'left', 'right', 'transform', 'maxWidth'] as const) root.style[k] = '';
  root.removeAttribute('data-lifted');
  const nav = document.querySelector('.olv-navbar');
  if (!nav) return;
  const n = nav.getBoundingClientRect();
  const t = root.getBoundingClientRect();
  if (!(n.height > 0 && t.bottom > n.top && t.top < n.bottom && t.left < n.right && t.right > n.left)) return;
  // Lifted, it stays between the rails so it never lands on a rail's controls.
  const l = document.querySelector('.olv-left-panels')?.getBoundingClientRect();
  const r = document.querySelector('.olv-right-rail')?.getBoundingClientRect();
  const w = window.innerWidth;
  root.style.left = `${Math.round(l && l.right > 0 ? l.right + 8 : 16)}px`;
  root.style.right = `${Math.round(r && r.left < w ? w - r.left + 8 : 16)}px`;
  root.style.transform = 'none';
  root.style.maxWidth = 'none';
  root.style.bottom = `${Math.round(window.innerHeight - n.top + 8)}px`;
  // It now lands mid-stage where the colour legend floats (and the legend can
  // mount after the toast), so the legend steps aside until the toast goes:
  // 98-layer-health.css.
  root.setAttribute('data-lifted', '');
}

/** The card of every open modal dialog. 40-inspector.css places the toast by the same selector. */
const OPEN_DIALOG = ':not(.olv-hidden, .olv-bc-hidden) > [aria-modal="true"]';

const openDialogs = (): Element[] =>
  typeof document.querySelectorAll === 'function' ? [...document.querySelectorAll(OPEN_DIALOG)] : [];

/** How long after a message a dialog still counts as opening with it, in milliseconds. */
const OPENS_WITH_MS = 100;

/**
 * Whether an open dialog holds the toast out of sight: a suggestion always, a
 * plain message when it was up before the dialog and has no room beside it. A
 * message raised over a dialog, or with one, is about it and stays (`over`).
 * The style sheet hides the toast over a dialog unless `data-clear` is set.
 */
function heldByDialog(toast: HTMLElement, suggestion: boolean, over: boolean): boolean {
  const dialogs = openDialogs();
  if (dialogs.length === 0) {
    delete toast.dataset.clear;
    return false;
  }
  const t = toast.getBoundingClientRect();
  const held = suggestion || (!over && dialogs.some((dialog) => {
    const d = dialog.getBoundingClientRect();
    return t.left < d.right && t.right > d.left && t.top < d.bottom && t.bottom > d.top;
  }));
  if (held) delete toast.dataset.clear;
  else toast.dataset.clear = '';
  return held;
}

export function createToastHost(host: () => HTMLElement = () => document.body): ToastHost {
  let root: HTMLElement | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let offersAction = false;
  // A hide waiting for keyboard focus to leave the toast.
  let cancelHide: () => void = () => {};
  // A hidden toast is inert: its buttons leave the tab order and Enter cannot
  // run an expired action.
  const hide = (shown: HTMLElement): void => {
    shown.classList.remove('olv-visible');
    appTransientLane().release(shown);
    shown.inert = true;
  };
  return {
    dismissSuggestion() {
      if (!offersAction || root === null || !root.classList.contains('olv-visible')) return;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      cancelHide();
      offersAction = false;
      hide(root);
    },
    show(message, action) {
      present(message, action, false);
    },
    hint(message) {
      present(message, undefined, true);
    },
  };

  function present(message: string, action: ToastAction | readonly ToastAction[] | undefined, first: boolean): void {
    if (timer !== null) clearTimeout(timer);
    cancelHide();
    cancelHide = () => {};
    const actions: readonly ToastAction[] = action === undefined ? [] : 'label' in action ? [action] : action;
    offersAction = actions.length > 0;
    if (root === null) {
      root = el('div', { className: 'olv-lasso-toast' });
      // The toast is the only feedback channel for several flows (tool
      // hints, rejected opens), so assistive tech hears it.
      root.setAttribute('role', 'status');
      root.setAttribute('aria-live', 'polite');
      host().append(root);
    }
    // Not inert before the new text goes in, so the live region announces it.
    root.inert = false;
    const owner = root;
    root.replaceChildren(el('span', { className: 'olv-lasso-toast-msg', text: message }));
    const named = actions.some((a) => a.primary);
    for (const a of actions) {
      const role = !named ? '' : a.primary ? ' is-primary' : ' is-quiet';
      const btn = el('button', { className: `olv-lasso-toast-action${role}`, text: a.label, tip: a.label });
      btn.type = 'button';
      btn.addEventListener('click', () => {
        // An expired toast never runs its action.
        if (owner.inert || !owner.classList.contains('olv-visible')) return;
        btn.blur();
        a.onClick();
      });
      root.append(btn);
    }
    root.classList.add('olv-visible');
    const shown = root;
    const suggestion = actions.length > 0;
    let over = openDialogs().length > 0;
    // One transient card at a time, and the toast's timer starts only once it
    // is on screen (transientLane.ts). On a phone a passive notice waits its
    // turn; on a larger screen the toast takes the front from the first-use
    // hint, which returns after it.
    const lane = appTransientLane();
    const onFront = (): void => {
      if (timer !== null) clearTimeout(timer);
      liftAboveNavbar(shown);
      // Only the time on screen counts: a dialog can hold the toast out of sight.
      heldByDialog(shown, suggestion, over);
      // Stays readable if a dialog opens with it, until the first check below.
      if (!suggestion) shown.dataset.clear = '';
      let left = suggestion ? 8000 : 6000;
      let step = OPENS_WITH_MS;
      const tick = (): void => {
        const open = openDialogs().length > 0;
        over = open && (over || step === OPENS_WITH_MS);
        if (!heldByDialog(shown, suggestion, over)) left -= step;
        if (left > 0) {
          step = step === OPENS_WITH_MS ? 500 - OPENS_WITH_MS : 500;
          timer = setTimeout(tick, step);
          return;
        }
        timer = null;
        cancelHide = hideWhenFocusLeaves(shown, () => hide(shown));
      };
      timer = setTimeout(tick, step);
    };
    // Sent back behind the Project card: the timer stops, so the toast is
    // not dropped while it waits, and restarts when it returns.
    const onBack = (): void => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    };
    lane.claim(shown, onFront, {
      // A tool hint the user asked for takes the front, and so does a message
      // raised over an open dialog; a passive notice waits its turn, and so
      // does a suggestion, which the dialog hides.
      first: first || (over && !suggestion) || !lane.active(),
      allLayouts: true,
      onBack,
    });
    if (suggestion || lane.front() === shown) return;
    // A message waiting behind another card takes the front when a dialog
    // opens with it. Reaching the front earlier replaces this timer.
    timer = setTimeout(() => {
      timer = null;
      over = openDialogs().length > 0;
      if (over) lane.claim(shown, onFront, { first: true, allLayouts: true, onBack });
    }, OPENS_WITH_MS);
  }
}

let sharedToast: ToastHost | null = null;

/**
 * The app's one toast line, created on first use. Every caller that shows a
 * toast goes through it, so only one `.olv-lasso-toast` element ever exists.
 */
export function appToast(): ToastHost {
  sharedToast ??= createToastHost();
  return sharedToast;
}
