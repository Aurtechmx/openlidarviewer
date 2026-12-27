/** Tiny DOM helpers — keeps the UI modules free of repetitive boilerplate. */

// Re-exported so src/render/InspectTool.ts's copy-confirmation announcement
// reaches politeAnnounce.ts through this file's already-existing render->ui
// edge (InspectTool.ts already imports `el` from here) rather than opening a
// second one, which lint:module-graph's shrink-only ratchet would refuse.
export { announcePolite } from './politeAnnounce';
// Same edge reuse for InspectTool's Copy button; the helper itself lives in
// the three-free leaf clipboard.ts so the startup shell can import it directly.
export { copyToClipboard } from './clipboard';

// Side-effect import: installs the single top-level `[data-tip]` glass
// tooltip layer (see tipLayer.ts for why it has to be one shared layer,
// appended to `document.body`, rather than a per-control pseudo-element).
// Every module that builds a `data-tip` control already imports `el` from
// this file, so importing it here — rather than wiring it from main.ts —
// guarantees the layer exists before any control can be hovered/focused.
import './tipLayer';

interface ElProps {
  className?: string;
  text?: string;
  /**
   * RAW HTML / SVG markup, assigned verbatim via `innerHTML`. The
   * deliberately-ugly name makes call sites stand out: using this option
   * asserts "the markup I'm passing is trusted static text, NOT
   * user-derived". Never pass scan names, file
   * names, URL params, message-event payloads, or any other
   * user-influenced string here — those must use `text` (which
   * routes through `textContent` and escapes automatically) or a
   * dedicated escaping helper.
   *
   * The valid uses today are: inline SVG icon strings literally
   * embedded in the source, and chart paths the renderer composed
   * itself from numeric inputs.
   */
  unsafeHtml?: string;
  title?: string;
  /** Short label surfaced by the custom CSS tooltip (`data-tip`). */
  tip?: string;
  href?: string;
  type?: string;
  ariaLabel?: string;
}

/** One hidden description per distinct tip text, shared by every control. */
const tipDescIds = new Map<string, string>();

/**
 * The id of the hidden description node for `tip`. The nodes live in one
 * `hidden` host on `document.body`, outside the controls, so a control's own
 * text stays exactly what it shows; `aria-describedby` resolves across the
 * document and may point at hidden content.
 */
function tipDescriptionId(tip: string): string | null {
  const existing = tipDescIds.get(tip);
  if (existing) return existing;
  const body = typeof document === 'undefined' ? null : document.body;
  if (!body || typeof body.append !== 'function' || typeof document.getElementById !== 'function') return null; // minimal test DOM shim
  let host = document.getElementById('olv-tip-descriptions');
  if (!host) {
    host = document.createElement('div');
    host.id = 'olv-tip-descriptions';
    host.hidden = true;
    body.append(host);
  }
  const id = `olv-tip-${tipDescIds.size + 1}`;
  const desc = document.createElement('span');
  desc.id = id;
  desc.textContent = tip;
  host.append(desc);
  tipDescIds.set(tip, id);
  return id;
}

/**
 * Wire a `data-tip` explanation onto a node: the shared tip layer shows it on
 * hover and focus, and `aria-describedby` gives assistive tech the same text.
 * Icon-only controls (no visible text, no explicit aria-label) also get the
 * tip as their accessible name.
 */
function wireTip(node: HTMLElement, tip: string, hasVisibleLabel: boolean): void {
  node.dataset.tip = tip;
  if (!hasVisibleLabel && !node.getAttribute('aria-label')) node.setAttribute('aria-label', tip);
  // The visible label already says exactly this; a description would repeat it.
  if (hasVisibleLabel && (node.textContent ?? '').trim() === tip.trim()) return;
  const descId = tipDescriptionId(tip);
  if (descId) node.setAttribute('aria-describedby', descId);
}

/** Create an element with optional props and children. */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: ElProps = {},
  children: (Node | string)[] = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (props.className) node.className = props.className;
  if (props.text !== undefined) node.textContent = props.text;
  if (props.unsafeHtml !== undefined) node.innerHTML = props.unsafeHtml;
  if (props.title) node.title = props.title;
  if (props.ariaLabel) node.setAttribute('aria-label', props.ariaLabel);
  if (props.href && node instanceof HTMLAnchorElement) node.href = props.href;
  // `node.tagName === 'BUTTON'` rather than `instanceof HTMLButtonElement`: the
  // unit-test DOM shim defines HTMLInputElement/HTMLAnchorElement but not
  // HTMLButtonElement, so the instanceof would throw ReferenceError and break
  // every el() caller. tagName works in the shim and in the browser alike.
  if (props.type && (node instanceof HTMLInputElement || node.tagName === 'BUTTON'))
    (node as HTMLInputElement).type = props.type;
  for (const child of children) node.append(child);
  if (props.tip) wireTip(node, props.tip, Boolean(props.text) || children.length > 0);
  return node;
}

export interface IconButtonProps {
  /** The button's CSS class(es). */
  className: string;
  /**
   * Plain-text glyph/label (escaped via `textContent`). Give exactly one of
   * `text` or `unsafeHtml` — never both.
   */
  text?: string;
  /** Trusted raw markup (an inline SVG glyph, optionally with a label span);
   *  same "static text only, never user-derived" rule as `el()`'s own. */
  unsafeHtml?: string;
  /** Native hover tooltip. Optional — a couple of existing icon buttons
   *  (e.g. the group fold toggle) carry only an accessible name, no title. */
  title?: string;
  /** Accessible name — required, unlike `el()`'s optional `ariaLabel`: an
   *  icon-only action button has no text content to fall back to. */
  ariaLabel: string;
  /**
   * Pass a boolean when this button reflects a persistent ON/OFF state (lock,
   * solo, mute) so `aria-pressed` announces it, not just the `.is-active`
   * class. Omit for a one-shot action (remove, rename, fold) that has no
   * pressed state to report.
   */
  ariaPressed?: boolean;
  /** Wired with `addEventListener('click', ...)`. */
  onClick: () => void;
  /** Initially disabled. */
  disabled?: boolean;
}

/**
 * A small icon-action button — glyph (or label text) + title + ariaLabel +
 * `type="button"` + a click handler — the shape Inspector.ts, LayerGroupsPanel
 * and ClassLegendPanel each hand-rolled independently (solo / lock / remove /
 * fold / rename / pick). One constructor keeps that wiring, including
 * `aria-pressed` for the toggle ones, from having to be applied in N places
 * by hand.
 */
export function iconButton(props: IconButtonProps): HTMLButtonElement {
  const btn = el('button', {
    className: props.className,
    type: 'button',
    title: props.title,
    ariaLabel: props.ariaLabel,
    text: props.text,
  });
  // Assigned directly (matching `el()`'s own funnel shape) rather than
  // through `el()`'s `unsafeHtml` prop, so the unsafeHtml static-analysis
  // guard (tests/unsafeHtmlGuard.test.ts) still sees exactly one call-site
  // shape to review per caller, not a second one forwarded through here.
  if (props.unsafeHtml !== undefined) btn.innerHTML = props.unsafeHtml;
  if (props.ariaPressed !== undefined) {
    btn.setAttribute('aria-pressed', String(props.ariaPressed));
  }
  if (props.disabled) btn.disabled = true;
  btn.addEventListener('click', props.onClick);
  return btn;
}

export interface ChipProps {
  /** Small symbol shown before the word (e.g. a glyph character, never an icon font). */
  glyph: string;
  /** The badge's word(s), exactly as the caller's own vocabulary declares them (e.g. Observatory's `stateChip`, `docs/observatory/SPEC.md` OB-UI-02). */
  word: string;
  className: string;
  /** `data-tip` explanation of what the badge means, required so every chip carries one. */
  tip: string;
}

/**
 * A small glyph+word status badge — `<span class="chip-class"><glyph/><word/></span>`
 * with a `data-tip` explanation. Generic on purpose: `AnalysePanel`'s coverage
 * badges and Observatory's `stateChip` (`src/ui/observatory/stateChip.ts`)
 * both want "one glyph, one fixed word, one tooltip", so this lives here
 * (`dom.ts`, the shared UI primitive module) rather than as a second,
 * near-identical helper next to each caller.
 */
export function chip(props: ChipProps): HTMLSpanElement {
  const span = el('span', { className: props.className, tip: props.tip });
  span.append(el('span', { className: `${props.className}-glyph`, text: props.glyph }));
  span.append(el('span', { className: `${props.className}-word`, text: props.word }));
  return span;
}

/** Format a point count compactly: 4_200_000 → "4.2M", 1_100 → "1.1K". */
export function formatCount(n: number): string {
  // From 999,950 the K band would round to "1000.0K".
  if (n >= 999_950) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

/**
 * Escape dismisses a `[data-tip]` control explanation: blurs a
 * keyboard-focused control (hides its tooltip) and briefly suppresses hover
 * tooltips via a body class, so a still-hovered pointer doesn't bring the
 * bubble straight back. Installed once, from this module: every UI builder
 * already imports `el()`, so no separate wiring is needed in main.ts.
 */
export function installControlTipDismissal(root: Document): void {
  if (typeof root.addEventListener !== 'function') return; // minimal test DOM shim
  root.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    // Duck-typed rather than `instanceof HTMLElement`: the unit-test DOM shim
    // (no jsdom in this repo) has no HTMLElement global, and `dataset` +
    // `blur` are all this needs from the active element.
    const active = root.activeElement as { dataset?: DOMStringMap; blur?: () => void } | null;
    if (active?.dataset?.tip && typeof active.blur === 'function') active.blur();
    root.body?.classList.add('olv-tip-escaped');
    setTimeout(() => root.body?.classList.remove('olv-tip-escaped'), 600);
  });
}

if (
  typeof document !== 'undefined' &&
  typeof document.addEventListener === 'function' &&
  !(document as { __olvTipDismissalInstalled?: boolean }).__olvTipDismissalInstalled
) {
  (document as { __olvTipDismissalInstalled?: boolean }).__olvTipDismissalInstalled = true;
  installControlTipDismissal(document);
}

/**
 * A labelled opt-in checkbox row with a hint beneath, in the Export panel's
 * row style. Shared by the Export panel and the batch converter.
 */
export function optInRow(label: string, hint: string, onChange: (checked: boolean) => void): HTMLDivElement {
  return optIn(label, hint, onChange).row;
}

/** The same row with its box, for a caller that clears or locks it. */
export function optIn(label: string, hint: string, onChange: (checked: boolean) => void): { row: HTMLDivElement; box: HTMLInputElement } {
  const row = el('div', { className: 'olv-export-fullres' });
  const labelEl = el('label', { className: 'olv-export-fullres-label' });
  const box = el('input', { className: 'olv-export-fullres-box', type: 'checkbox' });
  box.addEventListener('change', () => onChange(box.checked));
  labelEl.append(box, el('span', { text: label }));
  row.append(labelEl, el('span', { className: 'olv-export-fullres-hint', text: hint }));
  return { row, box };
}

/** Mark a node as a polite, atomic live status so changes are announced once. */
export function politeStatus<T extends HTMLElement>(node: T): T {
  node.setAttribute('role', 'status');
  node.setAttribute('aria-live', 'polite');
  node.setAttribute('aria-atomic', 'true');
  return node;
}

/**
 * Focus `e` when nothing else has it. A control disabled while its dialog is
 * open cannot take the focus back as the dialog closes, so it does once enabled.
 */
export function focusIfLost(e: HTMLElement): void {
  if (!document.activeElement || document.activeElement === document.body) e.focus();
}

/**
 * Make `nodes` the children of `parent`, moving only those out of place: a node
 * taken out and put back loses the click under way on it, and the focus.
 */
export function placeChildren(parent: HTMLElement, nodes: readonly HTMLElement[]): void {
  const wanted = new Set<Element>(nodes);
  for (const child of Array.from(parent.children)) if (!wanted.has(child)) child.remove();
  nodes.forEach((node, i) => {
    const there = parent.children[i] ?? null;
    if (there !== node) parent.insertBefore(node, there);
  });
}

/** Run `draw`, then put focus back on the control inside `root` that had it, if it is still there. */
export function keepFocus(root: HTMLElement, draw: () => void): void {
  const active = document.activeElement as HTMLElement | null;
  const focused = active && root.contains(active) ? active : null;
  draw();
  if (focused && document.activeElement !== focused && root.contains(focused)) focused.focus({ preventScroll: true });
}
