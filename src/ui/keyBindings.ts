/**
 * keyBindings.ts
 *
 * ONE declarative table for the app's global keyboard shortcuts, plus the single
 * `window` keydown dispatcher that runs it. Before this module the shortcuts
 * lived in five separate `window.addEventListener('keydown', …)` blocks in
 * main.ts and one more in shortcuts.ts (`bindShortcuts`), so which handler won a
 * shared key was decided by *registration order* — a fragile, invisible
 * contract (the `?` sheet only beat the `?` help overlay because it happened to
 * register earlier and call `preventDefault`). Here precedence is DATA: every
 * binding carries an explicit `priority`, the dispatcher runs them in ascending
 * priority, and the first that consumes the event wins. Lower priority fires
 * earlier, so it reproduces the old registration order exactly.
 *
 * The dispatcher owns only ROUTING. The actual behaviour (measure undo/redo,
 * tool toggles, camera presets, …) stays in the existing viewer methods and
 * handlers, reached through the injected `KeyBindingDeps` — nothing is
 * reimplemented here.
 *
 * Component listeners that need keyup / held-state / e.repeat (NavController's
 * WASD+arrows, Viewer's tool-mode Escape, LassoVolumeTool's draw-abort) are NOT
 * migrated; they stay where they are. They appear here only as `reservedOnly`
 * entries so a future collision lint knows those keys are taken. `reservedOnly`
 * entries are NEVER dispatched.
 *
 * Browser-bound only in `installKeyDispatch`; the table + helpers are pure.
 */

import { isEditableTarget, isTypingTarget, measureKeyAction } from './shortcuts';
import { CAMERA_PRESET_KEY } from '../render/camera/cameraPresets';
// The global Undo and Redo handlers' bodies, re-exported here so the shell
// reaches them through the module that already defines `GlobalActionHandlers`.
export { undoLastEdit, redoLastEdit, deleteSelectedAnnotation, type EditHistoryDeps } from '../app/editHistoryActions';

/** A key-event shape a `KeyMatch` is tested against. */
type KeyEventLike = Pick<
  KeyboardEvent,
  'key' | 'code' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'
>;

/**
 * A structural key predicate. Every listed field must hold for a match.
 *
 * - `key` / `code` — one value or an alternation. `key` is matched EXACTLY
 *   (case-sensitive), so an entry that must survive Caps Lock / Shift lists both
 *   cases (`['z', 'Z']`), exactly as the hand-written handlers did.
 * - `ctrlOrMeta` — `true` requires Ctrl or Cmd; `false` requires neither.
 * - `bareOnly` — reject if Ctrl / Cmd / Alt is held. Shift is still allowed
 *   (this is the `if (e.ctrlKey || e.metaKey || e.altKey) return;` guard the old
 *   bare-key handler used, so Shift+/ = `?` and Shift+A = `A` still pass).
 * - `shift` / `alt` — `true` requires the modifier, `false` forbids it,
 *   `'any'` / omitted leaves it unconstrained.
 */
export interface KeyMatch {
  key?: string | string[];
  code?: string;
  ctrlOrMeta?: boolean;
  shift?: boolean | 'any';
  alt?: boolean;
  bareOnly?: boolean;
}

/** Per-event focus state the dispatcher computes ONCE and hands every binding. */
export interface KeyDispatchState {
  /** `isTypingTarget()` — activeElement-based; the guard `bindShortcuts` used. */
  isTyping: boolean;
  /** `isEditableTarget(e.target)` — ancestor-walk; the guard main.ts:753 used. */
  isEditable: boolean;
}

/** The context passed to `when` / `run`: injected deps plus the per-event state. */
export type KeyContext<Deps> = Deps & KeyDispatchState;

/** One declarative shortcut. */
export interface KeyBinding<Deps> {
  /** Stable id (used by the collision lint and by tests). */
  id: string;
  /** Structural key predicate. */
  match: KeyMatch;
  /** Extra gate beyond `match` (mode/focus). Omitted = always eligible. */
  when?: (ctx: KeyContext<Deps>, e: KeyboardEvent) => boolean;
  /** Ascending precedence: lower runs first. */
  priority: number;
  /** Perform the action. Return `true` when the event is consumed. */
  run: (ctx: KeyContext<Deps>, e: KeyboardEvent) => boolean;
  /** Call `preventDefault()` when consumed. Defaults to `true`. */
  preventDefault?: boolean;
  /** Human-readable key label for help surfaces. */
  displayKeys?: string;
  /** Scope tag for the collision lint; two same-signature bindings whose tags
   *  are non-disjoint are a collision. */
  contextTag?: string;
  /** Documented-but-not-dispatched: a key owned by a component listener. */
  reservedOnly?: boolean;
  /**
   * The registry action(s) this key fires, when it fires one. Metadata only:
   * dispatch stays here, and the consistency test checks that each named
   * action exists and advertises the same keys. A binding that is not an
   * action (a component-owned key, the palette) names none and carries
   * {@link help} instead.
   */
  actionIds?: readonly string[];
  /** One line for Help when the key is not an action. */
  help?: string;
  /**
   * Runs while a modal dialog is open. Every other binding is skipped then,
   * and the key is left to the dialog (typing, Tab, buttons).
   */
  allowInDialog?: boolean;
}

/** Options for the dispatcher. */
export interface KeyDispatchOptions {
  /** Whether a modal dialog is open. Omitted = never. */
  readonly dialogOpen?: () => boolean;
}

/** A key as Help and the sheet describe it, projected from the table. */
export interface ShortcutDescriptor {
  readonly id: string;
  readonly displayKeys: string;
  readonly actionIds: readonly string[];
  readonly help: string | undefined;
  readonly reservedOnly: boolean;
}

/** Test a `KeyMatch` against an event. */
export function matchesKey(m: KeyMatch, e: KeyEventLike): boolean {
  if (m.code !== undefined && e.code !== m.code) return false;
  if (m.key !== undefined) {
    const keys = Array.isArray(m.key) ? m.key : [m.key];
    if (!keys.includes(e.key)) return false;
  }
  const mod = e.ctrlKey || e.metaKey;
  if (m.ctrlOrMeta === true && !mod) return false;
  if (m.ctrlOrMeta === false && mod) return false;
  if (m.bareOnly && (e.ctrlKey || e.metaKey || e.altKey)) return false;
  if (m.shift === true && !e.shiftKey) return false;
  if (m.shift === false && e.shiftKey) return false;
  if (m.alt === true && !e.altKey) return false;
  if (m.alt === false && e.altKey) return false;
  return true;
}

/**
 * Install the ONE non-capture `window` keydown dispatcher.
 *
 * Per event it: (1) bails if another listener already consumed the key
 * (`e.defaultPrevented`); (2) computes typing/editable focus state once;
 * (3) walks the bindings in ascending `priority`, skipping `reservedOnly`
 * ones, and runs the first whose `match` + `when` pass. If `run` returns
 * `true` the walk stops (the event is consumed) and, unless
 * `preventDefault === false`, `e.preventDefault()` is called. A `run` that
 * returns `false` leaves the event live for the next binding — this is what
 * lets a mid-measurement chord fall through to the global undo, exactly as the
 * separate listeners did via `defaultPrevented`.
 *
 * Returns a disposer.
 */
export function installKeyDispatch<Deps>(
  bindings: ReadonlyArray<KeyBinding<Deps>>,
  deps: Deps,
  options: KeyDispatchOptions = {},
): () => void {
  const onKeyDown = createKeyDispatcher(bindings, deps, options);
  window.addEventListener('keydown', onKeyDown);
  return () => window.removeEventListener('keydown', onKeyDown);
}

/**
 * Build the keydown handler `installKeyDispatch` attaches — split out so the
 * routing can be unit-tested without a DOM. It implements the whole precedence
 * contract; `installKeyDispatch` only owns the `window` listener lifecycle.
 */
export function createKeyDispatcher<Deps>(
  bindings: ReadonlyArray<KeyBinding<Deps>>,
  deps: Deps,
  options: KeyDispatchOptions = {},
): (e: KeyboardEvent) => void {
  const ordered = bindings
    .filter((b) => !b.reservedOnly)
    .slice()
    .sort((a, b) => a.priority - b.priority);

  return (e: KeyboardEvent): void => {
    if (e.defaultPrevented) return;
    // An open dialog owns the keyboard: only bindings marked for dialogs run,
    // and the rest of the keys keep their native behaviour inside the dialog.
    const inDialog = options.dialogOpen?.() === true;
    const state: KeyDispatchState = {
      isTyping: isTypingTarget(),
      isEditable: isEditableTarget(e.target),
    };
    const ctx = { ...(deps as object), ...state } as KeyContext<Deps>;
    for (const b of ordered) {
      if (inDialog && b.allowInDialog !== true) continue;
      if (!matchesKey(b.match, e)) continue;
      if (b.when && !b.when(ctx, e)) continue;
      const consumed = b.run(ctx, e);
      if (consumed) {
        if (b.preventDefault !== false) e.preventDefault();
        return;
      }
    }
    // Outside a text field the browser's own undo, redo and Backspace move
    // focus out of the dialog (WebKit) or leave the page; hold them.
    if (inDialog && !state.isEditable && isNativeEditKey(e)) e.preventDefault();
  };
}

/** Backspace, or undo / redo with Ctrl or Cmd. */
function isNativeEditKey(e: KeyboardEvent): boolean {
  if (e.key === 'Backspace') return true;
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return false;
  const k = e.key.toLowerCase();
  return k === 'z' || k === 'y';
}

/** A canonical, order-independent signature for a `KeyMatch`. */
function keySignature(m: KeyMatch): string {
  let keys: string[];
  if (m.key === undefined) keys = [];
  else if (Array.isArray(m.key)) keys = [...m.key];
  else keys = [m.key];
  keys.sort((a, b) => a.localeCompare(b));
  return JSON.stringify({
    key: keys,
    code: m.code ?? null,
    ctrlOrMeta: m.ctrlOrMeta ?? null,
    shift: m.shift ?? null,
    alt: m.alt ?? null,
    bareOnly: m.bareOnly ?? false,
  });
}

/** A reported collision: two bindings that could fire on one key event. */
export interface KeyCollision {
  a: string;
  b: string;
  signature: string;
  contextTag?: string;
}

/** The individual `key` tokens a match can fire on (empty for a code-only or
 *  externally-matched entry). */
function matchKeys(m: KeyMatch): string[] {
  if (m.key === undefined) return [];
  return Array.isArray(m.key) ? m.key : [m.key];
}

/**
 * Whether two matches can be satisfied by the SAME key event: they must share
 * a concrete key token (or the same `code`) AND their modifier constraints must
 * be jointly satisfiable. Case variants are distinct tokens on purpose — `z`
 * and `Z` are different events (Shift differs), so a `['z']` binding and a
 * `['Z']` binding do not overlap, while the table's `['z','Z']` entries do.
 */
function slotsOverlap(a: KeyMatch, b: KeyMatch): boolean {
  const aKeys = new Set(matchKeys(a));
  const shareKey = matchKeys(b).some((k) => aKeys.has(k));
  const shareCode = a.code !== undefined && b.code !== undefined && a.code === b.code;
  if (!shareKey && !shareCode) return false;
  return modsCompatible(a, b);
}

/** Reject only modifier pairs that can never co-occur on one event. */
function modsCompatible(a: KeyMatch, b: KeyMatch): boolean {
  if (a.ctrlOrMeta === true && b.ctrlOrMeta === false) return false;
  if (a.ctrlOrMeta === false && b.ctrlOrMeta === true) return false;
  // `bareOnly` forbids Ctrl / Cmd / Alt, so it cannot meet a peer that requires one.
  if (a.bareOnly && (b.ctrlOrMeta === true || b.alt === true)) return false;
  if (b.bareOnly && (a.ctrlOrMeta === true || a.alt === true)) return false;
  if (a.shift === true && b.shift === false) return false;
  if (a.shift === false && b.shift === true) return false;
  if (a.alt === true && b.alt === false) return false;
  if (a.alt === false && b.alt === true) return false;
  return true;
}

/**
 * Context tags that layer onto the ONE global keydown surface this dispatcher
 * owns: a `global` binding stays live while `tool-active` / `measure` mode is
 * on, so those scopes are NON-disjoint with `global` (and with each other).
 * Every other tag names a separate component listener's surface
 * (`camera-nav`, `tool-mode`, `lasso-draw`), which is disjoint from these — an
 * event handled there is not handled here.
 */
const DISPATCH_SURFACE_TAGS = new Set(['global', 'tool-active', 'measure']);

/** Two context scopes are disjoint when they can never both own an event. */
function tagsDisjoint(a?: string, b?: string): boolean {
  if (a === undefined || b === undefined) return false; // untagged = any scope
  if (a === b) return false;
  if (DISPATCH_SURFACE_TAGS.has(a) && DISPATCH_SURFACE_TAGS.has(b)) return false;
  return true;
}

/**
 * Flag pairs of bindings that could fire on the same key event in a
 * non-disjoint context. `reservedOnly` entries are OCCUPIED SLOTS: a dispatched
 * binding that lands on a reserved (component-owned) key in a shared scope is
 * flagged, even though reserved entries are never dispatched. Two reserved
 * entries are not compared against each other (neither runs here). Pure — the
 * collision-lint test consumes this.
 */
export function findKeyCollisions<Deps>(
  bindings: ReadonlyArray<KeyBinding<Deps>>,
): KeyCollision[] {
  const collisions: KeyCollision[] = [];
  for (let i = 0; i < bindings.length; i++) {
    for (let j = i + 1; j < bindings.length; j++) {
      const a = bindings[i];
      const b = bindings[j];
      if (a.reservedOnly && b.reservedOnly) continue;
      if (!slotsOverlap(a.match, b.match)) continue;
      if (tagsDisjoint(a.contextTag, b.contextTag)) continue;
      collisions.push({
        a: a.id,
        b: b.id,
        signature: keySignature(a.match),
        contextTag: a.contextTag ?? b.contextTag,
      });
    }
  }
  return collisions;
}

/** The full app's global-action handlers (was `ShortcutHandlers`). Supplied
 *  lazily: `null` until the full (non-embed) app wires them after the viewer
 *  loads, so in embed mode these keys stay unbound exactly as before. */
export interface GlobalActionHandlers {
  onAnnotate: () => void;
  onMeasure: () => void;
  onInspect: () => void;
  /** The live probe on or off (desktop); absent where the probe is not offered. */
  onProbe?: () => void;
  onSaveView: () => void;
  onDeleteSelection: () => void;
  onToggleHelp: () => void;
  onUndo: () => void;
  onRedo: () => void;
}

/** Everything the table's `run` bodies reach into. Injected so the table stays
 *  decoupled from main.ts and unit-testable with spies. */
export interface KeyBindingDeps {
  // Space re-orient (priority 100)
  isToolActive: () => boolean;
  setToolPaused: (paused: boolean) => void;
  // Measure polygon keys (110)
  isMeasureMode: () => boolean;
  isDrafting: () => boolean;
  measureFinish: () => void;
  measureUndoPoint: () => void;
  // Universal Escape (120). Returns true when Escape was spent on something
  // the location bar's Back must not also act on (Focus mode's exit).
  onEscape: () => boolean | void;
  /** A volume or reclassify lasso is armed: Esc then exits it from a focused class picker too. */
  lassoArmed?: () => boolean;
  // Lasso toggle — L (200)
  toggleLasso: () => void;
  // Camera presets — T / O / P (210)
  setCameraPreset: (preset: 'top' | 'oblique' | 'planar') => boolean | undefined;
  toast: (message: string) => void;
  // Command palette — Cmd/Ctrl+K (300)
  openCommandPalette: () => void;
  // Shortcut sheet — ? (400)
  toggleShortcutSheet: () => void;
  // Workflow recorder chord (500) — inert unless the flag is on
  workflowRecorderEnabled: boolean;
  matchesWorkflowShortcut: (e: KeyboardEvent) => boolean;
  toggleWorkflowRecord: () => void;
  // Reference plane — B (220)
  toggleReferencePlane: () => void;
  // Global actions (600+) — null until the full app wires them
  globalActions: () => GlobalActionHandlers | null;
  /** Walk or Fly, where WASD moves the camera, so bare A is a strafe, not Annotate. */
  isKeyMoveMode?: () => boolean;
  /** The viewer's tool mode ('none', 'annotate', 'lasso', ...). Delete removes the
   *  selected annotation only with no tool, the probe, or Annotate. */
  toolMode?: () => string;
}

/** Elements whose own Space press means something (press, toggle, type, scroll). */
const SPACE_OWNERS = 'button, a, summary, input, select, textarea, [role], [tabindex], [contenteditable]';

/**
 * Whether a Space press on `target` may hold the camera: the 3-D canvas or a
 * plain workspace target (the page body), never a control or anything inside one.
 */
export function spaceHoldTarget(target: EventTarget | null): boolean {
  const t = target as (Element & { isContentEditable?: boolean }) | null;
  if (!t || typeof t.closest !== 'function') return true;
  if (t.tagName === 'CANVAS') return true;
  if (t.isContentEditable === true) return false;
  return t.closest(SPACE_OWNERS) === null;
}

/** Set while a Space press has paused the active tool, until its release. */
let spacePausedTool = false;

/**
 * End a Space hold on release. Returns true only when the matching press
 * paused the tool, so a Space released on a button resumes nothing.
 */
export function endSpaceHold(): boolean {
  const paused = spacePausedTool;
  spacePausedTool = false;
  return paused;
}

/** A focused control that accepts no typed text: a select, checkbox or radio. */
function takesNoText(target: EventTarget | null): boolean {
  const t = target as { tagName?: string; type?: string } | null;
  if (t?.tagName === 'SELECT') return true;
  return t?.tagName === 'INPUT' && (t.type === 'checkbox' || t.type === 'radio');
}

/** The inline focus guard main.ts:872 / :901 / :1860 used: the event target
 *  itself is an INPUT/TEXTAREA, or is (inside) a contenteditable. Kept distinct
 *  from `isEditable` / `isTyping` because the task requires the exact original
 *  guard at each site (no unification). */
function targetIsField(e: KeyboardEvent): boolean {
  const t = e.target as (HTMLElement & { isContentEditable?: boolean }) | null;
  const tag = t?.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t?.isContentEditable === true;
}

/**
 * Build the declarative binding table. Priorities encode the exact pre-refactor
 * precedence: 100/110/120 = the main.ts:753 Space/measure/Escape listener;
 * 200/210 = the main.ts:872 L / T-O-P listener; 300 = Cmd+K; 400 = the `?`
 * sheet owns `?` (the overlay has no key binding: it opens from the dock);
 * 500 = the flag-gated workflow chord; 600+ = the former `bindShortcuts`.
 */
export function buildViewerKeyBindings(
  deps: KeyBindingDeps,
): KeyBinding<KeyBindingDeps>[] {
  const bindings: KeyBinding<KeyBindingDeps>[] = [
    // ── main.ts:753 group (isEditableTarget guard on all three) ──────────
    {
      id: 'space-reorient',
      help: 'Hold while a tool is active to orbit or pan, then release to resume. Move view on the tool pill does the same without a key.',
      match: { code: 'Space' },
      priority: 100,
      contextTag: 'tool-active',
      displayKeys: 'Space (hold)',
      // The armed lasso pauses too: its pill has Move view, as the modal tools' pills do.
      // Only on the canvas or the bare workspace: Space on a focused button,
      // link, field or widget keeps its own meaning (Save saves once).
      when: (ctx, e) => !ctx.isEditable && spaceHoldTarget(e.target)
        && (ctx.isToolActive() || deps.toolMode?.() === 'lasso'),
      run: (_ctx, e) => {
        // Always consumes while a tool is active — even on auto-repeat — so the
        // page never scrolls; only the leading press pauses the tool.
        if (!e.repeat) {
          deps.setToolPaused(true);
          spacePausedTool = true;
        }
        return true;
      },
    },
    {
      id: 'measure-polygon-keys',
      help: 'While measuring: finish the shape, undo the last point, or with none placed the last save or vertex move.',
      match: { key: ['Enter', 'Backspace', 'z', 'Z', 'y', 'Y'] },
      priority: 110,
      contextTag: 'measure',
      displayKeys: 'Enter / Backspace / ⌘Z',
      when: (ctx) => !ctx.isEditable && ctx.isMeasureMode(),
      run: (_ctx, e) => {
        const action = measureKeyAction(e, deps.isDrafting());
        if (!action) return false; // Enter with nothing drafted falls through
        if (action === 'finish') deps.measureFinish();
        else if (action === 'redo') deps.toast('Nothing to redo in this measurement.');
        else deps.measureUndoPoint();
        return true;
      },
    },
    {
      id: 'escape-exit-tool',
      help: 'Cancel the active tool or draft.',
      match: { key: 'Escape' },
      priority: 120,
      contextTag: 'global',
      displayKeys: 'Esc',
      allowInDialog: true,
      // The original handler never called preventDefault on Escape.
      preventDefault: false,
      // A focused select, checkbox or radio would otherwise trap Esc while the
      // lasso is armed (picking the target class or ticking Keep drawing leaves
      // focus there). They take no text. Text fields keep it.
      when: (ctx, e) => !ctx.isEditable || (takesNoText(e.target) && deps.lassoArmed?.() === true),
      run: (_ctx, e) => {
        if (deps.onEscape() === true) e.preventDefault();
        return true;
      },
    },
    // ── main.ts:872 group (targetIsField guard) ──────────────────────────
    {
      id: 'lasso-toggle',
      actionIds: ['tool.lasso-volume'],
      match: { key: ['l', 'L'] },
      priority: 200,
      contextTag: 'global',
      displayKeys: 'L',
      // The original L branch did NOT call preventDefault.
      preventDefault: false,
      when: (_ctx, e) => !targetIsField(e),
      run: (_ctx, e) => {
        if (!e.repeat) deps.toggleLasso(); // a held key toggles once
        return true;
      },
    },
    {
      id: 'reference-plane',
      actionIds: ['view.reference-plane'],
      match: { key: ['b', 'B'], bareOnly: true },
      priority: 220,
      contextTag: 'global',
      displayKeys: 'B',
      when: (_ctx, e) => !targetIsField(e),
      run: () => {
        deps.toggleReferencePlane();
        return true;
      },
    },
    {
      id: 'camera-presets',
      actionIds: ['camera.top', 'camera.oblique', 'camera.planar'],
      match: { key: ['t', 'T', 'o', 'O', 'p', 'P'], bareOnly: true, shift: false },
      priority: 210,
      contextTag: 'global',
      // Derived from cameraPresets so the chip cannot drift from the keys the
      // presets actually advertise (single source: CAMERA_PRESET_KEY).
      displayKeys: `${CAMERA_PRESET_KEY.top} / ${CAMERA_PRESET_KEY.oblique} / ${CAMERA_PRESET_KEY.planar}`,
      when: (_ctx, e) => !targetIsField(e),
      run: (_ctx, e) => {
        const k = e.key.toLowerCase();
        let preset: 'top' | 'oblique' | 'planar' = 'planar';
        if (k === 't') preset = 'top';
        else if (k === 'o') preset = 'oblique';
        const fired = deps.setCameraPreset(preset);
        if (fired) {
          deps.toast(`Camera · ${preset[0].toUpperCase()}${preset.slice(1)} view.`);
        }
        return true; // always consumed (original preventDefault'd regardless)
      },
    },
    // ── main.ts:1849 — command palette ───────────────────────────────────
    {
      id: 'command-palette',
      help: 'Open the command palette.',
      match: { key: ['k', 'K'], ctrlOrMeta: true },
      priority: 300,
      contextTag: 'global',
      displayKeys: '⌘K / Ctrl+K',
      // Toggles: closes the open palette, and never opens over another dialog.
      allowInDialog: true,
      run: () => {
        deps.openCommandPalette();
        return true;
      },
    },
    // ── shortcut sheet: the one owner of bare `?` ─────────────────────────
    {
      id: 'shortcut-sheet',
      actionIds: ['help.shortcuts'],
      match: { key: '?', bareOnly: true },
      priority: 400,
      contextTag: 'global',
      displayKeys: '?',
      // Toggles: closes the open sheet, and never opens over another dialog.
      allowInDialog: true,
      when: (_ctx, e) => !targetIsField(e),
      run: () => {
        deps.toggleShortcutSheet();
        return true;
      },
    },
    // ── main.ts:1898 — workflow recorder chord (flag-gated, inert today) ──
    {
      id: 'workflow-recorder',
      actionIds: ['workflow.start'],
      match: {}, // matcher lives in matchesWorkflowShortcut (config-driven)
      priority: 500,
      contextTag: 'global',
      // The exact chip the workflow-start action advertised before this became
      // the single source; kept verbatim so the registry chip is unchanged.
      displayKeys: 'Cmd-Shift-U',
      when: (_ctx, e) => {
        if (!deps.workflowRecorderEnabled) return false;
        const active = typeof document === 'undefined' ? null : document.activeElement;
        if (active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) return false;
        return deps.matchesWorkflowShortcut(e);
      },
      run: () => {
        deps.toggleWorkflowRecord();
        return true;
      },
    },
    // ── shortcuts.ts bindShortcuts — attached LAST today (isTyping guard) ─
    {
      id: 'undo-redo-z',
      help: 'Undo the last annotation or classification edit; add Shift to redo.',
      match: { key: ['z', 'Z'], ctrlOrMeta: true },
      priority: 600,
      contextTag: 'global',
      displayKeys: '⌘Z / ⌘⇧Z',
      when: (ctx) => !ctx.isTyping,
      run: (_ctx, e) => {
        const h = deps.globalActions();
        if (!h) return false;
        if (e.shiftKey) h.onRedo();
        else h.onUndo();
        return true;
      },
    },
    {
      id: 'redo-y',
      help: 'Redo the last undone edit.',
      match: { key: ['y', 'Y'], ctrlOrMeta: true },
      priority: 601,
      contextTag: 'global',
      displayKeys: '⌘Y / Ctrl+Y',
      when: (ctx) => !ctx.isTyping,
      run: () => {
        const h = deps.globalActions();
        if (!h) return false;
        h.onRedo();
        return true;
      },
    },
    {
      id: 'tool-annotate',
      actionIds: ['tool.annotate'],
      match: { key: ['a', 'A'], bareOnly: true },
      priority: 610,
      contextTag: 'global',
      displayKeys: 'A',
      // In Walk or Fly the camera owns A (strafe left), so the key goes to it,
      // except to turn Annotate off (navigation is frozen while it is on).
      when: (ctx) => !ctx.isTyping && (deps.isKeyMoveMode?.() !== true || deps.toolMode?.() === 'annotate'),
      run: (_ctx, e) => {
        const h = deps.globalActions();
        if (!h) return false;
        if (!e.repeat) h.onAnnotate(); // a held key toggles once
        return true;
      },
    },
    {
      id: 'tool-measure',
      actionIds: ['tool.measure'],
      match: { key: ['m', 'M'], bareOnly: true },
      priority: 611,
      contextTag: 'global',
      displayKeys: 'M',
      when: (ctx) => !ctx.isTyping,
      run: (_ctx, e) => {
        const h = deps.globalActions();
        if (!h) return false;
        if (!e.repeat) h.onMeasure();
        return true;
      },
    },
    {
      id: 'tool-inspect',
      actionIds: ['tool.inspect'],
      match: { key: ['i', 'I'], bareOnly: true },
      priority: 612,
      contextTag: 'global',
      displayKeys: 'I',
      when: (ctx) => !ctx.isTyping,
      run: (_ctx, e) => {
        const h = deps.globalActions();
        if (!h) return false;
        if (!e.repeat) h.onInspect();
        return true;
      },
    },
    {
      id: 'save-view',
      actionIds: ['view.save-state'],
      match: { key: ['v', 'V'], bareOnly: true },
      priority: 613,
      contextTag: 'global',
      displayKeys: 'V',
      when: (ctx) => !ctx.isTyping,
      run: (_ctx, e) => {
        const h = deps.globalActions();
        if (!h) return false;
        if (!e.repeat) h.onSaveView(); // a held key saves one view
        return true;
      },
    },
    {
      id: 'tool-probe',
      help: 'Turn the live probe on or off: hover the scan to read each point, click one to pin it in Inspect.',
      match: { key: ['e', 'E'], bareOnly: true },
      priority: 614,
      contextTag: 'global',
      displayKeys: 'E',
      when: (ctx) => !ctx.isTyping,
      run: (_ctx, e) => {
        const h = deps.globalActions();
        if (!h?.onProbe) return false;
        if (!e.repeat) h.onProbe(); // a held key toggles once
        return true;
      },
    },
    {
      id: 'delete-selection',
      help: 'Remove the selected annotation.',
      match: { key: ['Delete', 'Backspace'], bareOnly: true },
      priority: 615,
      contextTag: 'global',
      displayKeys: 'Delete / Backspace',
      // Another tool open (Measure, Inspect, Lasso, Slice) keeps the annotation: the user cannot see or undo it from there.
      when: (ctx) => !ctx.isTyping && ['none', 'probe', 'annotate'].includes(deps.toolMode?.() ?? (ctx.isToolActive() ? 'tool' : 'none')),
      run: () => {
        const h = deps.globalActions();
        if (!h) return false;
        h.onDeleteSelection();
        return true;
      },
    },
    // ── reservedOnly: keys owned by component listeners (NEVER dispatched).
    //    Present so a future collision lint knows they are taken. ──────────
    {
      id: 'reserved-nav-controller',
      help: 'Navigation: 1 to 4 pick the mode, R frames the scan, F focuses the centre, H shows or hides the navigation panel, G toggles Pan, WASD and the arrows move.',
      // Real `key` values (not `e.code` strings), so the collision lint reads
      // them as occupied slots and can catch a dispatched binding placed on a
      // nav key in a shared scope. Both cases are listed because the lint
      // treats `w` and `W` as distinct events.
      match: {
        key: [
          '1', '2', '3', '4',
          'r', 'R', 'f', 'F', 'h', 'H', 'g', 'G',
          'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
          'w', 'W', 'a', 'A', 's', 'S', 'd', 'D', 'c', 'C',
        ],
      },
      priority: 10_000,
      contextTag: 'camera-nav',
      displayKeys: '1–4 / R F H G / WASD / Arrows',
      reservedOnly: true,
      when: () => false,
      run: () => false,
    },
    {
      id: 'reserved-inspect-copy',
      help: 'While Inspect holds a point: copy the point card, unless text is selected.',
      match: { key: ['c', 'C'], ctrlOrMeta: true },
      priority: 10_002,
      contextTag: 'tool-mode',
      displayKeys: '⌘C / Ctrl+C',
      reservedOnly: true,
      when: () => false,
      run: () => false,
    },
    {
      id: 'reserved-viewer-escape',
      help: 'Leaves a viewer tool mode.',
      match: { code: 'Escape' },
      priority: 10_001,
      contextTag: 'tool-mode',
      displayKeys: 'Esc',
      reservedOnly: true,
      when: () => false,
      run: () => false,
    },
    {
      id: 'reserved-lasso-draw',
      help: 'Cancels a lasso being drawn.',
      match: { key: 'Escape' },
      priority: 10_002,
      contextTag: 'lasso-draw',
      displayKeys: 'Esc',
      reservedOnly: true,
      when: () => false,
      run: () => false,
    },
  ];
  return bindings;
}

/**
 * No-op deps used only to instantiate the table for its STATIC metadata (ids,
 * `displayKeys`). `run` / `when` are never invoked here, so the stubs never
 * fire — this reads the shape of the table, not its behaviour.
 */
const DISPLAY_META_DEPS: KeyBindingDeps = {
  isToolActive: () => false,
  setToolPaused: () => {},
  isMeasureMode: () => false,
  isDrafting: () => false,
  measureFinish: () => {},
  measureUndoPoint: () => {},
  onEscape: () => {},
  toggleLasso: () => {},
  setCameraPreset: () => undefined,
  toast: () => {},
  openCommandPalette: () => {},
  toggleShortcutSheet: () => {},
  workflowRecorderEnabled: false,
  matchesWorkflowShortcut: () => false,
  toggleWorkflowRecord: () => {},
  toggleReferencePlane: () => {},
  globalActions: () => null,
};

/** id → `displayKeys`, built ONCE from the table so display surfaces (the
 *  command-palette / shortcut-sheet registry) can derive their key chips from
 *  the same source that dispatches the keys. */
const KEY_DISPLAY_BY_ID: ReadonlyMap<string, string> = new Map(
  buildViewerKeyBindings(DISPLAY_META_DEPS)
    .filter((b) => b.displayKeys !== undefined)
    .map((b) => [b.id, b.displayKeys as string]),
);

/**
 * What already owns a key event, for a chord the recorder settings are offered:
 * the same table and matcher as the dispatcher, so Shift and Alt variants count
 * and the check cannot drift. Null when the key is free.
 */
export function workflowChordConflict(e: KeyEventLike): string | null {
  for (const b of buildViewerKeyBindings(DISPLAY_META_DEPS)) {
    if (b.id === 'workflow-recorder' || !b.match || !matchesKey(b.match, e)) continue;
    return b.help ?? 'Another command uses it.';
  }
  return null;
}

/** The help chip a binding advertises, or `undefined` for an unknown id. */
export function keyDisplayFor(id: string): string | undefined {
  return KEY_DISPLAY_BY_ID.get(id);
}

/** Every binding as a {@link ShortcutDescriptor}, in table order: what Help and the sheet may list. */
export function shortcutDescriptors(): readonly ShortcutDescriptor[] {
  return buildViewerKeyBindings(DISPLAY_META_DEPS).map((b) => ({
    id: b.id,
    displayKeys: b.displayKeys ?? '',
    actionIds: b.actionIds ?? [],
    help: b.help,
    reservedOnly: b.reservedOnly === true,
  }));
}
