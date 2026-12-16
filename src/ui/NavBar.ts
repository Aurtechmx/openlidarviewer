import { DisposableGroup } from '../disposableGroup';
import { el } from './dom';
import { storageGet, storageSet } from './safeStorage';
import { appTransientLane, hideWhenFocusLeaves } from './transientLane';
import { seatClear, watchSeat } from './hudSeat';
import { FRAME_ALL, NAVIGATION_PANEL } from './actionNames';
import type { NavMode } from '../render/NavController';
import {
  CAMERA_PRESET_KEY,
  CAMERA_PRESET_LABEL,
  CAMERA_PRESET_ORDER,
  STANDARD_VIEW_ORDER,
  STANDARD_VIEW_LABEL,
  type CameraPresetName,
  type StandardView,
} from '../render/camera/cameraPresets';

export interface NavBarCallbacks {
  /** The user picked a navigation mode. */
  onMode: (mode: NavMode) => void;
  /** The speed multiplier slider changed. */
  onSpeed: (multiplier: number) => void;
  /**
   * The user tapped the centre Reset button — restore the framing-pose
   * tween that opens a freshly-loaded scan (Viewer.frameAll()).
   */
  onReset: () => void;
  /**
   * The user tapped a smart camera preset chip (Top / Iso / Oblique /
   * Planar) — see `src/render/camera/cameraPresets.ts` for the pure
   * geometry. The same handler fires for T / I / O / P keyboard
   * shortcuts in main.ts.
   */
  onCameraPreset: (name: CameraPresetName) => void;
  /**
   * The user tapped one of the six standard axis-aligned views (Top / Bottom /
   * Front / Back / Left / Right) — Viewer.setStandardView(). The ViewCube
   * passes `orientation` too: the same view, turned to around the current
   * pivot at the current distance instead of refitted, so a cube click never
   * resets the zoom.
   */
  onStandardView: (view: StandardView, orientation?: { readonly dir: readonly [number, number, number] }) => void;
  /** The user toggled the orthographic (parallel) projection. */
  onOrthographic: (on: boolean) => void;
  /**
   * The user toggled Plan view — the top-down, parallel-projection,
   * hand-tool-on-the-drag composition. The bar only reports the press; the
   * state lives with the caller (`planViewController.ts`), which reflects it
   * back through {@link NavBar.setPlanActive}.
   */
  onPlanView: () => void;
}

interface NavBarOptions {
  /**
   * Put Frame all in the nav row. For the bare layouts (`?embed=1`,
   * `?ui=minimal`), which mount no dock, so the row is the only place a touch
   * user can reset the view. Off elsewhere: the dock carries Frame all once.
   */
  readonly frameAllButton?: boolean;
}

interface ModeDef {
  mode: NavMode;
  label: string;
  hint: string;
  /**
   * Where the mode sits in the segmented selector, in screen-reader prose
   * ("1 of 4"), folded into the button's `aria-label`.
   */
  spatial: string;
  /** Monoline SVG icon — 24×24 viewBox, `currentColor` stroke. */
  icon: string;
}

const MODES: ModeDef[] = [
  {
    mode: 'orbit',
    label: 'Orbit',
    spatial: '1 of 4',
    hint: 'Inspect from outside: drag to orbit, scroll to zoom, double-click to focus on a point',
    // Curved arrow orbiting a central point.
    icon: `<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
<circle cx="12" cy="12" r="3" fill="currentColor"/>
<path d="M 4.5 12 A 7.5 7.5 0 0 1 19.5 12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>
<path d="M 19.5 12 A 7.5 7.5 0 0 1 8 17.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" opacity="0.45"/>
<path d="M 17 7 L 19.5 12 L 14.5 11.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  },
  {
    mode: 'walk',
    label: 'Walk',
    spatial: '2 of 4',
    hint: 'First-person: WASD on the level, Space/C to change height',
    // Walking figure — simple stick + leg motion.
    icon: `<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
<circle cx="13" cy="4.5" r="2" fill="currentColor"/>
<path d="M 13 6.5 L 13 13" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>
<path d="M 13 13 L 9.5 19.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>
<path d="M 13 13 L 16.5 19.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>
<path d="M 13 9 L 9 11" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>
<path d="M 13 9 L 17.5 8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  },
  {
    mode: 'fly',
    label: 'Fly',
    spatial: '3 of 4',
    hint: 'Free flight: WASD follows where you look',
    // Paper-plane in motion.
    icon: `<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
<path d="M 3 12 L 21 4 L 14 21 L 12 13 L 3 12 Z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/>
<path d="M 12 13 L 21 4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" opacity="0.55"/></svg>`,
  },
];

/**
 * The v0.5.5 hand tool (P1) — the fourth segment of the mode selector.
 * Hidden (with its legend entries) when the `?handPan=off` dev flag disables
 * the tool — see `setPanAvailable`.
 */
const PAN_MODE: ModeDef = {
  mode: 'pan',
  label: 'Pan',
  spatial: '4 of 4',
  hint: 'Pan: grab the scene and drag it; scroll still zooms (G or 4)',
  // An open hand, original artwork in the dockIcons house style
  // (24×24, currentColor, 1.6 px stroke, round caps/joins).
  icon: `<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
<path d="M8.2 12.5V6.4a1.2 1.2 0 0 1 2.4 0"/>
<path d="M10.6 11V4.9a1.2 1.2 0 0 1 2.4 0"/>
<path d="M13 11V5.7a1.2 1.2 0 0 1 2.4 0"/>
<path d="M15.4 11.4V7.3a1.2 1.2 0 0 1 2.4 0v6.2c0 3.9-2.5 6.4-6.1 6.4-2.9 0-4.5-1.4-5.8-3.8l-1.6-3c-.4-.8-.1-1.7.7-2.1.7-.4 1.6-.1 2.1.5l1.1 1.6"/></svg>`,
};

/** One key-cap + caption pair for the controls HUD. */
function legendItem(keys: string[], caption: string): HTMLElement {
  const caps = keys.map((k) => el('kbd', { className: 'olv-key', text: k }));
  return el('span', { className: 'olv-legend-item' }, [
    ...caps,
    el('span', { className: 'olv-legend-text', text: caption }),
  ]);
}


/**
 * Persisted state for the navigation legend.
 *
 * Absent means the user has never chosen, which is the only case that opens
 * the legend for them. Storage failures degrade to "does not persist", so a
 * sandboxed embed still opens with the legend rather than crashing.
 */
const HELP_PINNED_KEY = 'olv.nav.helpPinned';

function hasStoredHelpPinned(): boolean {
  return storageGet(HELP_PINNED_KEY) !== null;
}

function readStoredHelpPinned(): boolean {
  const stored = storageGet(HELP_PINNED_KEY);
  // Closed until the user opens it: on first open the panel sat over the
  // middle of the scan. H, the panel button beside the mode triangle and the
  // palette's "Show navigation panel" open it.
  return stored === '1';
}

/** Gap kept between a bottom toast and the top of the mode row. */
const NAV_TOAST_GAP_PX = 12;

/** Space kept between the framed scan and the top of the mode triangle. */
const NAV_FRAMING_GAP_PX = 12;

/** Storage key for the legend's own open/closed state, independent of the panel. */
const LEGEND_OPEN_KEY = 'olv.nav.legendOpen';

/** The prompt's text while navigating Walk / Fly without the cursor captured. */
const PROMPT_LOOK = 'Click the scan to look around';
const PROMPT_LOOK_SUB = 'WASD to move · Esc or click to release';
/** The prompt while a modal tool owns clicks — the Help guide's own sentence. */
const PROMPT_TOOL = 'Hold Space while a tool is active to orbit or pan, then release to resume.';
/** What the hold-Space hint lifts above: a bottom toast and the first-run hint. */
const PROMPT_CLEAR_OF = ['.olv-lasso-toast.olv-visible', '.olv-touch-hint.olv-visible'];

const TOUCH_HINT_TEXT = 'Drag to orbit · Pinch to zoom · Two fingers to pan';
/** The one-time desktop hint, and the flag that records it was shown. */
const FIRST_USE_HINT_TEXT = 'Drag to orbit · Scroll to zoom · Double-click to focus';
const FIRST_USE_HINT_KEY = 'olv.nav.firstUseHint';
const FIRST_USE_HINT_MS = 12000;

/** How long the touch-gesture hint stays up when nobody touches the scan. */
const TOUCH_HINT_MS = 6500;
/**
 * How long the hint lingers after a gesture it described has been completed.
 * Not zero: the hint vanishing under the finger that just proved it read as a
 * glitch rather than an acknowledgement, and the pause also spans the gap
 * between the two halves of a pinch.
 */
const TOUCH_HINT_YIELD_MS = 600;

/**
 * Whether the key legend is expanded. Defaults to CLOSED.
 *
 * The panel is anchored bottom-centre and stacks upward, so its height is what
 * reaches into the middle of the view — where the scan is. The legend is the
 * tall part of it and it is help, not a control: once someone knows WASD they
 * do not need it on screen over their data for the rest of the session. The
 * Camera and Views rows are controls and stay visible either way.
 */
function readStoredLegendOpen(): boolean {
  return storageGet(LEGEND_OPEN_KEY) === '1';
}

function writeStoredLegendOpen(open: boolean): void {
  storageSet(LEGEND_OPEN_KEY, open ? '1' : '0');
}

function writeStoredHelpPinned(pinned: boolean): void {
  storageSet(HELP_PINNED_KEY, pinned ? '1' : '0');
}

/**
 * The bottom-centre navigation bar: a three-way mode switcher (Orbit / Walk /
 * Fly), a speed slider for walk & fly, a glassy controls HUD, and a centred
 * "click to look" prompt shown until the pointer is locked.
 */
export class NavBar {
  /** The bottom-centre cluster — append to the stage overlay. */
  readonly element: HTMLElement;
  /** The centred "click to look around" prompt — append to the stage overlay. */
  readonly prompt: HTMLElement;
  /**
   * The touch-gesture hint shown on phones in place of the keyboard HUD —
   * append to the stage overlay. Styled visible only on small screens.
   */
  readonly touchHint: HTMLElement;

  private readonly _cb: NavBarCallbacks;
  /** Removals for every listener this panel put outside its own DOM. */
  private readonly _teardown = new DisposableGroup();
  private readonly _hud: HTMLElement;
  /**
   * The dismissible half of the HUD: the movement / mode / meta legend. Held
   * separately from {@link _hud} because the camera and view controls beside it
   * are NOT help. One `olv-hidden` toggle used to cover both, so a user who hid
   * the legend also lost Top, Front, Side, Iso and the orthographic toggle, and
   * the choice persisted, leaving no surface for them in any later session.
   */
  private readonly _legend: HTMLElement;
  /** The legend's show/hide control, whose label follows the current state. */
  private readonly _legendToggle: HTMLButtonElement;
  private readonly _speed: HTMLElement;
  /** The mode triangle's row: the part of the bar that stays up over the scan. */
  private readonly _navRow: HTMLElement;
  /** The button beside the mode selector that shows or hides the panel. */
  private readonly _panelToggle: HTMLButtonElement;
  /** The prompt's two lines, rewritten between the look prompt and the tool tip. */
  private readonly _promptMain: HTMLElement;
  private readonly _promptSub: HTMLElement;
  /** The touch hint's text: the phone gestures, or the one-time desktop hint. */
  private readonly _touchHintText: HTMLElement;
  /** The "More" disclosure (six axis views) and whether it is open. */
  private readonly _moreToggle: HTMLButtonElement;
  private readonly _moreMenu: HTMLElement;
  private _publishNavClear: (() => void) | null = null;
  private _moreOpen = false;
  private readonly _modeButtons = new Map<NavMode, HTMLButtonElement>();
  /** The Pan (hand tool) pad — hidden when `?handPan=off` disables it. */
  private readonly _panBtn!: HTMLButtonElement;
  /**
   * The projection and Plan chips. Both are pressed-state controls that
   * something other than a click can change — plan mode turns the projection on
   * for you, and it drops itself when the projection or the view is changed by
   * hand — so each has a setter that moves the chip without firing a callback.
   */
  private readonly _orthoBtn: HTMLButtonElement;
  private readonly _planBtn: HTMLButtonElement;
  /** Legend chips that only make sense while the hand tool exists. */
  private readonly _panLegendItems: HTMLElement[] = [];

  private _mode: NavMode = 'orbit';
  private _locked = false;
  private _measuring = false;
  /** The active-tool pill is on screen with its Move view button, which already offers Space. */
  private _moveViewOffered = false;
  // v0.3.10 — Default visible. The X close button in the title row
  // and the H keyboard shortcut both flip this; flashHelp() is a no-op
  // when already pinned. Camera presets and the legend stay on screen
  // until the user explicitly dismisses them.
  /**
   * Whether the navigation legend is pinned open.
   *
   * It used to start open on every scan, and `flashHelp()` re-pinned it each
   * time a new one loaded. The legend is a panel of up to 360px over the middle of the
   * view, so the first thing a user saw of their own scan was the help for
   * reading it. It now opens for a first-time user and remembers the choice
   * after that; H, the dock's Help button and the command palette all bring it
   * back.
   */
  private _helpPinned = readStoredHelpPinned();
  private _legendOpen = readStoredLegendOpen();
  private _hintTimer: number | null = null;
  private _touchTimer: number | null = null;
  /** Pending post-gesture hide of the touch hint; see `_yieldTouchHint`. */
  private _touchYieldTimer: number | null = null;
  /** Cancels a timed hide of the touch hint that waits for focus to leave it. */
  private _cancelTouchHide: () => void = () => {};

  constructor(callbacks: NavBarCallbacks, options: NavBarOptions = {}) {
    this._cb = callbacks;

    // ── Mode selector ─────────────────────────────────────────────────────
    // One compact segmented control, Orbit | Walk | Fly | Pan. It replaced the
    // v0.3.6 triangle of round pads, which took 235 × 108 px of the stage's
    // bottom-centre for four choices; a segmented row reads as one choice of
    // four at a fraction of the area, and the labels stay visible.
    const segments = MODES.map((def) => {
      // v0.3.10 a11y patch #376 — the icon SVG is decorative (the
      // visible text label below carries the meaning); marking the
      // wrapper `aria-hidden="true"` keeps screen readers from
      // narrating the SVG markup.
      const iconWrap = el('span', { className: 'olv-mode-icon', unsafeHtml: def.icon });
      iconWrap.setAttribute('aria-hidden', 'true');
      const labelEl = el('span', { className: 'olv-mode-label', text: def.label });
      const button = el('button', {
        className: `olv-mode olv-mode-${def.mode}`,
        title: def.hint,
        // Position in the selector plus the hint, so a screen-reader user
        // does not have to hover to learn what the mode does.
        ariaLabel: `${def.label} mode, ${def.spatial}. ${def.hint}`,
      }, [iconWrap, labelEl]);
      // `aria-pressed` is the canonical attribute for a toggle button
      // — `_render()` flips it whenever the active mode changes so
      // assistive tech announces the new state.
      button.setAttribute('aria-pressed', def.mode === this._mode ? 'true' : 'false');
      button.addEventListener('click', () => {
        button.blur();
        this._cb.onMode(def.mode);
      });
      this._modeButtons.set(def.mode, button);
      return button;
    });
    // Pan (hand tool, v0.5.5 P1) — the fourth segment. Same construction as
    // the others so `_render()` drives its active state through `_modeButtons`.
    {
      const def = PAN_MODE;
      // The extra `olv-mode-pan-icon` class keeps this unsafeHtml call site
      // textually distinct from the MODES loop above — the unsafeHtmlGuard
      // allowlist is one-to-one per reviewed site.
      const iconWrap = el('span', { className: 'olv-mode-icon olv-mode-pan-icon', unsafeHtml: def.icon });
      iconWrap.setAttribute('aria-hidden', 'true');
      const labelEl = el('span', { className: 'olv-mode-label', text: def.label });
      const button = el('button', {
        className: `olv-mode olv-mode-${def.mode}`,
        title: def.hint,
        ariaLabel: `${def.label} mode, ${def.spatial}. ${def.hint}`,
      }, [iconWrap, labelEl]);
      button.setAttribute('aria-pressed', def.mode === this._mode ? 'true' : 'false');
      button.addEventListener('click', () => {
        button.blur();
        this._cb.onMode(def.mode);
      });
      this._modeButtons.set(def.mode, button);
      this._panBtn = button;
      segments.push(button);
    }
    const switcher = el('div', { className: 'olv-modes olv-modes-segmented' }, segments);
    switcher.setAttribute('role', 'group');
    switcher.setAttribute('aria-label', 'Navigation mode: Orbit, Walk, Fly or Pan');

    // ── Speed slider (walk / fly only) ────────────────────────────────────
    const slider = el('input', {
      className: 'olv-slider olv-speed-slider',
      type: 'range',
      title: 'Drag to set how fast Walk and Fly movement is: Shift also sprints',
    });
    slider.min = '0.25';
    slider.max = '4';
    slider.step = '0.25';
    slider.value = '1';
    const readout = el('span', { className: 'olv-speed-readout', text: '1.0×' });
    slider.addEventListener('input', () => {
      readout.textContent = `${slider.valueAsNumber.toFixed(1)}×`;
      this._cb.onSpeed(slider.valueAsNumber);
    });
    this._speed = el('div', { className: 'olv-nav-speed' }, [
      el('span', { className: 'olv-nav-speed-label', text: 'Speed' }),
      slider,
      readout,
    ]);

    // ── Controls HUD ──────────────────────────────────────────────────────
    // Gestalt proximity: 10 shortcut items split into three clusters by
    // role, each cluster a separate flex sub-row.
    //   1. Movement — Move / Look / Faster / Up / Down
    //   2. Modes    — Esc (release cursor), 1/2/3 (mode switch)
    //   3. Meta     — Reset / Focus / Toggle HUD
    // The user reads three intents instead of one wall of ten chips.
    const movementGroup = el('div', { className: 'olv-legend-group' }, [
      legendItem(['W', 'A', 'S', 'D'], 'Move'),
      legendItem(['Mouse'], 'Look'),
      legendItem(['Shift'], 'Faster'),
      legendItem(['Space'], 'Up'),
      legendItem(['C'], 'Down'),
    ]);
    // The Pan chip (its 4 / G bindings) exists only while the hand tool does
    // (`?handPan=off` reverts the legend to the v0.5.4 trio).
    const panChip = legendItem(['4', 'G'], 'Pan');
    this._panLegendItems = [panChip];
    const modesGroup = el('div', { className: 'olv-legend-group' }, [
      legendItem(['Esc'], 'Release cursor'),
      legendItem(['1', '2', '3'], 'Modes'),
      panChip,
    ]);
    const metaGroup = el('div', { className: 'olv-legend-group' }, [
      legendItem(['F'], 'Focus'),
      legendItem(['H'], 'Hide this panel'),
    ]);
    // v0.3.9 Smart camera presets — four buttons (T / I / O / P) that
    // jump the camera to a named pose. Mounted in the HUD so they
    // sit next to the navigation legend (Gestalt proximity: both
    // surfaces are "ways to move the camera around"), and so a user
    // who never touches the keyboard still discovers them.
    const cameraPresetsRow = el('div', { className: 'olv-cam-presets' });
    for (const name of CAMERA_PRESET_ORDER) {
      // An empty key means "no keyboard binding" (Iso lost bare `I` to the
      // Inspect tool in v0.4.4) — skip the key chip and shortcut hint then.
      const key = CAMERA_PRESET_KEY[name];
      const label = CAMERA_PRESET_LABEL[name];
      // The chip shows the preset word; its name is the registry name.
      const viewName = `${label} view`; // cameraPresetTitle, held by actionNames.test.ts
      const btn = el('button', {
        className: 'olv-cam-chip',
        title: key ? `${viewName}. Key: ${key}` : viewName,
        ariaLabel: viewName,
      });
      if (key) {
        btn.setAttribute('aria-keyshortcuts', key);
        btn.append(el('span', { className: 'olv-cam-chip-key', text: key }));
      }
      btn.append(el('span', { className: 'olv-cam-chip-label', text: label }));
      btn.addEventListener('click', () => {
        btn.blur();
        callbacks.onCameraPreset(name);
      });
      cameraPresetsRow.append(btn);
    }
    // Six standard axis-aligned views (Top / Bottom / Front / Back / Left /
    // Right) + an orthographic toggle — the "look straight
    // at a face to measure it flat" controls. Sits under the angled Camera
    // presets (Gestalt proximity: both are "ways to aim the camera"), but in
    // its own labelled row so the two intents stay distinct.
    // Distinct row class (NOT `olv-cam-presets`) so the camera-preset specs'
    // `.olv-cam-presets` locators keep resolving to the single "Camera" row.
    const viewsRow = el('div', { className: 'olv-cam-views' });
    // The six axis views live in the nav row's "More" disclosure, not in this
    // panel: the panel starts closed, and the views must stay one click away
    // with the ViewCube off. The palette lists them too.
    const axisViews = el('div', { className: 'olv-cam-views olv-nav-more-views', ariaLabel: 'Axis views' });
    axisViews.setAttribute('role', 'group');
    for (const view of STANDARD_VIEW_ORDER) {
      const label = STANDARD_VIEW_LABEL[view];
      const btn = el('button', {
        className: 'olv-cam-chip',
        title: `${label} view (axis aligned): look straight at the ${label.toLowerCase()} face`,
        ariaLabel: `${label} view (axis aligned)`, // standardViewTitle, held by actionNames.test.ts
      });
      btn.append(el('span', { className: 'olv-cam-chip-label', text: label }));
      btn.addEventListener('click', () => {
        btn.blur();
        this.setMoreOpen(false);
        callbacks.onStandardView(view);
      });
      axisViews.append(btn);
    }
    // The orthographic toggle — a pressed-state chip (parallel projection on/
    // off). Distinct shape vocabulary (the only toggle in the row) so it reads
    // as a mode, not another one-shot snap.
    const orthoToggle = el('button', {
      className: 'olv-cam-chip olv-ortho-toggle',
      title: 'Orthographic projection: removes perspective so walls and floors read flat. Measurements use the 3D points and are unaffected.',
      ariaLabel: 'Orthographic projection', // registry name, held by actionNames.test.ts
    });
    orthoToggle.setAttribute('aria-pressed', 'false');
    orthoToggle.append(el('span', { className: 'olv-cam-chip-label', text: 'Ortho' }));
    orthoToggle.addEventListener('click', () => {
      orthoToggle.blur();
      const on = orthoToggle.getAttribute('aria-pressed') !== 'true';
      orthoToggle.setAttribute('aria-pressed', on ? 'true' : 'false');
      orthoToggle.classList.toggle('is-on', on);
      callbacks.onOrthographic(on);
    });
    viewsRow.append(orthoToggle);
    this._orthoBtn = orthoToggle;
    // Plan view — one control for the three above. It looks straight down,
    // drops the perspective and puts the primary drag on the hand tool, and it
    // remembers the projection and navigation mode it replaced so turning it
    // off returns the scene the user had. State lives with the caller.
    const planToggle = el('button', {
      className: 'olv-cam-chip olv-plan-toggle',
      title: 'Plan view: look straight down in parallel projection with a drag that pans. Turning it off restores your view.',
      ariaLabel: 'Plan view', // registry name, held by actionNames.test.ts
    });
    planToggle.setAttribute('aria-pressed', 'false');
    planToggle.append(el('span', { className: 'olv-cam-chip-label', text: 'Plan' }));
    planToggle.addEventListener('click', () => {
      planToggle.blur();
      callbacks.onPlanView();
    });
    viewsRow.append(planToggle);
    this._planBtn = planToggle;

    // The toggle stays OUTSIDE the legend it controls. Inside, hiding the
    // legend would take the only way back with it.
    const hudDismiss = el('button', {
      className: 'olv-nav-hud-close',
      text: '×',
      title: 'Hide navigation panel (H)',
      ariaLabel: 'Hide navigation panel',
    }) as HTMLButtonElement;
    hudDismiss.addEventListener('click', () => {
      hudDismiss.blur();
      // Dismisses the PANEL. It used to call toggleHelp(), which now cycles the
      // legend instead — sharing that path made the close button reopen the
      // legend rather than close anything.
      this.dismissPanel();
    });
    this._legendToggle = hudDismiss;
    const hudHeader = el('div', { className: 'olv-nav-hud-header' }, [
      el('div', { className: 'olv-nav-hud-title', text: 'Navigation' }),
      hudDismiss,
    ]);
    this._legend = el('div', { className: 'olv-legend' }, [
      movementGroup,
      modesGroup,
      metaGroup,
    ]);
    // While the user is dragging the scan the panel is in the way of the thing
    // being looked at, so it yields: it fades and stops taking pointer events
    // for the duration of the drag, then comes back. Nothing is dismissed and
    // nothing is written down, because the Camera and Views rows inside it are
    // the only surface in the app for orthographic projection and the standard
    // views. A panel that hid them across sessions would take the controls
    // with it, which is the failure `navViewControlsPersist.test.ts` exists to
    // prevent. Yielding is not dismissing.
    //
    // The listener is on the window and ignores presses that begin inside the
    // navigation bar, so reaching for a control in the panel does not make the
    // panel retreat from the cursor on its way there.
    const yieldWhileDragging = (down: boolean): void => {
      this._hud.classList.toggle('olv-nav-hud-yielding', down);
    };
    // These listen on `window`, outside this component's own DOM, so they
    // outlive the element tree unless something removes them. Held as named
    // handlers and torn down by dispose(): anonymous ones cannot be removed at
    // all, and a NavBar rebuilt by a shell remount would stack another set on
    // every construction.
    //
    // Guarded because the panel is constructed in Node by the tests that hold
    // its DOM shape, where there is no window to listen on.
    if (typeof window !== 'undefined') {
      const onPointerDown = (e: Event): void => {
        const target = e.target as Element | null;
        if (this._moreOpen && target?.closest?.('.olv-nav-more-wrap') == null) this.setMoreOpen(false);
        if (target?.closest?.('.olv-navbar') != null) return;
        yieldWhileDragging(true);
      };
      const onPointerEnd = (): void => {
        // A drag that made the panel yield started on the scan, so it is the
        // orbit / pan the touch hint is describing. Having been demonstrated,
        // the hint stops waiting out its full timer.
        const onScan = this._hud.classList.contains('olv-nav-hud-yielding');
        yieldWhileDragging(false);
        if (onScan) this._yieldTouchHint();
      };
      window.addEventListener('pointerdown', onPointerDown, { capture: true });
      this._teardown.add(() => window.removeEventListener('pointerdown', onPointerDown, { capture: true }));
      for (const end of ['pointerup', 'pointercancel'] as const) {
        window.addEventListener(end, onPointerEnd, { capture: true });
        this._teardown.add(() => window.removeEventListener(end, onPointerEnd, { capture: true }));
      }
    }

    this._hud = el('div', { className: 'olv-nav-hud' }, [
      hudHeader,
      this._legend,
      el('div', { className: 'olv-cam-presets-row' }, [
        el('span', { className: 'olv-cam-presets-label', text: 'Camera' }),
        cameraPresetsRow,
      ]),
      el('div', { className: 'olv-cam-presets-row' }, [
        el('span', { className: 'olv-cam-presets-label', text: 'Views' }),
        viewsRow,
      ]),
    ]);

    this._panelToggle = el('button', {
      className: 'olv-nav-panel-toggle',
      type: 'button',
      text: 'Navigation',
      title: `${NAVIGATION_PANEL} (H)`,
      ariaLabel: NAVIGATION_PANEL,
    });
    this._panelToggle.addEventListener('click', () => {
      this._panelToggle.blur();
      this.toggleNavigationPanel();
    });
    // "More": a disclosure holding the six axis views. Opened only by a click
    // (never by navigation), closed by Escape, an outside press or a choice, and
    // not persisted, so it never comes back open on its own.
    this._moreToggle = el('button', {
      className: 'olv-nav-more',
      type: 'button',
      text: 'More',
      title: 'More views: Top, Bottom, Front, Back, Left and Right',
      ariaLabel: 'More views',
    });
    this._moreToggle.setAttribute('aria-expanded', 'false');
    this._moreToggle.setAttribute('aria-haspopup', 'true');
    this._moreToggle.addEventListener('click', () => this.setMoreOpen(!this._moreOpen));
    this._moreMenu = el('div', { className: 'olv-nav-more-menu olv-hidden' }, [axisViews]);
    this._moreMenu.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      this.setMoreOpen(false);
      this._moreToggle.focus();
    });
    const more = el('div', { className: 'olv-nav-more-wrap' }, [this._moreToggle, this._moreMenu]);
    // Frame all beside the selector, in the bare layouts only (see NavBarOptions).
    const frameAll: HTMLButtonElement[] = [];
    if (options.frameAllButton === true) {
      const btn = el('button', {
        className: 'olv-nav-frame-all',
        type: 'button',
        text: FRAME_ALL,
        title: `${FRAME_ALL} (R): fit the camera to the entire scan`,
        ariaLabel: FRAME_ALL,
      });
      btn.setAttribute('aria-keyshortcuts', 'R');
      btn.addEventListener('click', () => {
        btn.blur();
        this._cb.onReset();
      });
      frameAll.push(btn);
    }
    this._navRow = el('div', { className: 'olv-nav-row' }, [switcher, ...frameAll, more, this._panelToggle, this._speed]);
    this.element = el('div', { className: 'olv-navbar' }, [this._hud, this._navRow]);
    // Layout clearance for the bottom toast lane: how far above the viewport's
    // bottom edge the mode row's top sits, plus a gap, published as
    // --olv-nav-clear so a toast (e.g. "Terrain scan ready… Analyse terrain")
    // is lifted clear of the row instead of sitting on it. 0 while the bar is
    // hidden (empty screen, phones). The observer is released by dispose().
    if (typeof ResizeObserver === 'function' && typeof document !== 'undefined' && document.documentElement) {
      const publish = (): void => {
        const r = this._navRow.getBoundingClientRect();
        const menu = this._moreOpen ? this._moreMenu.getBoundingClientRect() : null; // an open menu sits above the row
        const top = menu && menu.height > 0 ? Math.min(r.top, menu.top) : r.top;
        const clear = r.height > 0 ? Math.max(0, Math.round(window.innerHeight - top + NAV_TOAST_GAP_PX)) : 0;
        document.documentElement.style.setProperty('--olv-nav-clear', `${clear}px`);
      };
      this._publishNavClear = publish;
      const ro = new ResizeObserver(publish);
      ro.observe(this._navRow);
      window.addEventListener('resize', publish);
      // The bar rises in with a transform; re-measure once it has landed.
      this.element.addEventListener('animationend', publish);
      this.element.addEventListener('transitionend', publish);
      this._teardown.add(() => {
        ro.disconnect();
        window.removeEventListener('resize', publish);
        this.element.removeEventListener('animationend', publish);
        this.element.removeEventListener('transitionend', publish);
      });
    }

    this._promptMain = el('span', { text: PROMPT_LOOK });
    // A click releases the cursor as well as taking it (NavController.
    // _handleCanvasClick), which is the only mouse-driven way back to the
    // dock while the pointer is locked. Both ways out are named here.
    this._promptSub = el('span', { className: 'olv-nav-prompt-sub', text: PROMPT_LOOK_SUB });
    this.prompt = el('div', { className: 'olv-nav-prompt' }, [this._promptMain, this._promptSub]);
    // The hold-Space hint and a bottom toast or the first-run hint share one
    // line above the navigation row; the hint lifts above whichever shows.
    const prompt = this.prompt;
    this._teardown.add(watchSeat(prompt, PROMPT_CLEAR_OF, () => {
      if (prompt.classList.contains('olv-nav-prompt-tool')) seatClear(prompt, PROMPT_CLEAR_OF, 'up');
      else prompt.style.removeProperty('--olv-seat');
    }));

    // ── Touch-gesture hint (phones) ───────────────────────────────────────
    const touchDismiss = el('button', {
      className: 'olv-touch-hint-x',
      text: '×',
      ariaLabel: 'Dismiss',
      tip: 'Dismiss this hint.',
    });
    touchDismiss.addEventListener('click', () => this.hideTouchHint());
    this._touchHintText = el('span', { text: TOUCH_HINT_TEXT });
    this.touchHint = el('div', { className: 'olv-touch-hint' }, [this._touchHintText, touchDismiss]);
    // Hidden until shown: an inert hint keeps its Dismiss button out of the tab order.
    this.touchHint.inert = true;

    this._render();
  }

  /**
   * Briefly reveal the touch-gesture hint (phones only — styling keeps it
   * hidden on larger screens), then let it fade away on its own.
   */
  flashTouchHint(): void {
    this.touchHint.classList.remove('olv-first-hint');
    this._cancelTouchHide();
    this._touchHintText.textContent = TOUCH_HINT_TEXT;
    this.touchHint.inert = false;
    this.touchHint.classList.add('olv-visible');
    // One transient card at a time on a phone; the timer starts once shown.
    appTransientLane().claim(this.touchHint, () => {
      if (this._touchTimer !== null) clearTimeout(this._touchTimer);
      this._touchTimer = window.setTimeout(() => this._hideTouchHintWhenIdle(), TOUCH_HINT_MS);
    }, {
      onBack: () => {
        if (this._touchTimer !== null) clearTimeout(this._touchTimer);
        this._touchTimer = null;
      },
    });
  }

  /**
   * The one-time desktop hint after the first scan opens: drag, scroll and
   * double-click, on the touch hint's card and lane. Shown once ever: the
   * flag is stored when it is shown, so neither a dismissal nor the next scan
   * brings it back. It yields after the first drag on the scan like the touch
   * hint, and leaves on its own after a while.
   */
  flashFirstUseHint(): void {
    if (storageGet(FIRST_USE_HINT_KEY) !== null) return;
    storageSet(FIRST_USE_HINT_KEY, '1');
    this._cancelTouchHide();
    this._touchHintText.textContent = FIRST_USE_HINT_TEXT;
    this.touchHint.inert = false;
    this.touchHint.classList.add('olv-first-hint', 'olv-visible');
    appTransientLane().claim(this.touchHint, () => {
      if (this._touchTimer !== null) clearTimeout(this._touchTimer);
      this._touchTimer = window.setTimeout(() => this._hideTouchHintWhenIdle(), FIRST_USE_HINT_MS);
    }, {
      onBack: () => {
        if (this._touchTimer !== null) clearTimeout(this._touchTimer);
        this._touchTimer = null;
      },
      // It shares the bottom of the stage with the app toast on every layout.
      allLayouts: true,
    });
  }

  /**
   * Retire the hint shortly after the gestures it describes have been used. The
   * full timer stays as the fallback for someone who reads it and does nothing;
   * this is the path for someone who reads it and orbits.
   */
  private _yieldTouchHint(): void {
    if (this._touchYieldTimer !== null) return;
    if (!this.touchHint.classList.contains('olv-visible')) return;
    this._touchYieldTimer = window.setTimeout(() => this._hideTouchHintWhenIdle(), TOUCH_HINT_YIELD_MS);
  }

  /** A timed hide: waits while keyboard focus is on the hint's Dismiss button. */
  private _hideTouchHintWhenIdle(): void {
    this._touchTimer = null;
    this._touchYieldTimer = null;
    this._cancelTouchHide();
    this._cancelTouchHide = hideWhenFocusLeaves(this.touchHint, () => this.hideTouchHint());
  }

  /** Dismiss the touch-gesture hint. */
  hideTouchHint(): void {
    this._cancelTouchHide();
    this._cancelTouchHide = () => {};
    if (this._touchTimer !== null) {
      clearTimeout(this._touchTimer);
      this._touchTimer = null;
    }
    if (this._touchYieldTimer !== null) {
      clearTimeout(this._touchYieldTimer);
      this._touchYieldTimer = null;
    }
    // Focus on the hint moves to the navigation card before the hint goes inert.
    const focused = typeof document !== 'undefined' ? document.activeElement : null;
    const hadFocus = !!focused && typeof this.touchHint.contains === 'function' && this.touchHint.contains(focused);
    this.touchHint.classList.remove('olv-visible', 'olv-first-hint');
    appTransientLane().release(this.touchHint);
    this.touchHint.inert = true;
    if (hadFocus) this._focusNavCard();
  }

  /** Focus the first shown button of the navigation card, if any. */
  private _focusNavCard(): void {
    const buttons = this.element.querySelectorAll?.<HTMLButtonElement>('button') ?? [];
    for (const b of buttons) {
      if (typeof b.getClientRects === 'function' && b.getClientRects().length > 0) {
        b.focus();
        return;
      }
    }
  }

  /** Open or close the "More" axis-view disclosure. Never persisted. */
  setMoreOpen(open: boolean): void {
    this._moreOpen = open;
    this._moreMenu.classList.toggle('olv-hidden', !open);
    this._moreToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    // Opening More shows the controls are found; the hint would sit over them.
    if (open && this.touchHint.classList.contains('olv-first-hint')) this.hideTouchHint();
    this._publishNavClear?.();
  }

  /** Whether the "More" disclosure is open. */
  isMoreOpen(): boolean {
    return this._moreOpen;
  }

  /** Reflect the current navigation mode (no callback fired). */
  setMode(mode: NavMode): void {
    this._mode = mode;
    this._render();
  }

  /**
   * Show or hide the hand tool's surfaces — the Pan mode pad and its legend
   * chip. Driven by `viewer.handPanEnabled` (the `?handPan=off` dev flag);
   * with the flag off the NavBar renders exactly the v0.5.4 trio.
   */
  setPanAvailable(available: boolean): void {
    this._panBtn.classList.toggle('olv-hidden', !available);
    for (const item of this._panLegendItems) {
      item.classList.toggle('olv-hidden', !available);
    }
  }

  /**
   * Reflect plan mode without firing the callback. Plan mode can end without a
   * click on this chip — the caller drops it when the user turns the projection
   * off or aims the camera somewhere that is not straight down.
   */
  setPlanActive(on: boolean): void {
    this._planBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    this._planBtn.classList.toggle('is-on', on);
  }

  /**
   * Reflect the projection without firing the callback — plan mode turns it on
   * from outside this bar, and a chip that still reads "off" would be lying
   * about the projection the scene is actually in.
   */
  setOrthographicActive(on: boolean): void {
    this._orthoBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    this._orthoBtn.classList.toggle('is-on', on);
  }

  /** Reflect the pointer-lock state. */
  setLocked(locked: boolean): void {
    this._locked = locked;
    this._render();
  }

  /**
   * Reflect whether the Measure tool is active. While measuring, the
   * "click to look around" prompt is suppressed — clicks pick points.
   */
  setMeasuring(measuring: boolean): void {
    this._measuring = measuring;
    this._render();
  }

  /**
   * Whether the active-tool pill is on screen with Move view. The pill says
   * "Move view · Space" itself, so the hold-Space prompt is not shown under
   * it; where the pill is absent (it has not loaded) the prompt stays.
   */
  setMoveViewOffered(on: boolean): void {
    if (this._moveViewOffered === on) return;
    this._moveViewOffered = on;
    this._render();
  }

  /**
   * Toggle the controls HUD (the `H` key / help action).
   *
   * H and the close button now do different jobs, because the legend and the
   * panel are different things. With the panel up, H cycles the LEGEND open and
   * closed — someone pressing H for the key hints gets them without having to
   * find the panel first. The × dismisses the whole panel, and H brings a
   * dismissed panel back. So H never hides the Camera and Views controls, which
   * is what it used to do when it toggled the panel outright.
   */
  /**
   * Show the panel if it is closed, close it if it is open. The panel button
   * and the palette action call this; H keeps its own cycle through the
   * legend. Either way the choice is stored, as `dismissPanel` stores it.
   */
  toggleNavigationPanel(): void {
    if (this._helpPinned) {
      this.dismissPanel();
      return;
    }
    this._helpPinned = true;
    writeStoredHelpPinned(true);
    this._render();
  }

  dismissPanel(): void {
    this._helpPinned = false;
    writeStoredHelpPinned(false);
    this._render();
  }

  /**
   * Pixels from the bottom of the stage to the top of the mode triangle, plus
   * a small gap: the band the opening fit keeps the scan out of. Zero when
   * the bar does not lay out (phones hide it). Read through offsets, so the
   * rise-in animation's transform does not change it, and measured with the
   * bar's `olv-hidden` lifted for the call, because a scan is framed just
   * before the bar is revealed.
   */
  framingReservePx(): number {
    const bar = this.element;
    const wasHidden = bar.classList.contains('olv-hidden');
    if (wasHidden) bar.classList.remove('olv-hidden');
    const stage = bar.offsetParent instanceof HTMLElement ? bar.offsetParent : null;
    const rowTop = bar.offsetTop + this._navRow.offsetTop;
    const rowH = this._navRow.offsetHeight;
    if (wasHidden) bar.classList.add('olv-hidden');
    if (stage === null || rowH === 0) return 0;
    return Math.max(0, stage.clientHeight - rowTop + NAV_FRAMING_GAP_PX);
  }

  toggleHelp(): void {
    if (this._helpPinned && !this._legendOpen) {
      this._legendOpen = true;
      writeStoredLegendOpen(true);
      this._render();
      return;
    }
    if (this._helpPinned && this._legendOpen) {
      this._legendOpen = false;
      writeStoredLegendOpen(false);
      this._render();
      return;
    }
    this._helpPinned = true;
    writeStoredHelpPinned(true);
    this._render();
  }

  /**
   * Release everything this panel owns outside its own element tree: the
   * window-level pointer listeners and the pending hint timer. A component
   * that registers beyond its root owns its removal, or a rebuilt shell
   * accumulates a live listener set per construction.
   */
  dispose(): void {
    // The timer first. The teardown group rethrows the first error a teardown
    // raised, once the rest have run, so a listener detach that throws would
    // otherwise leave this timer armed on a disposed nav bar.
    if (this._hintTimer !== null) {
      clearTimeout(this._hintTimer);
      this._hintTimer = null;
    }
    this._teardown.dispose();
  }

  /**
   * Re-show the HUD when a scan opens. v0.3.10 — no auto-hide timer.
   * The user dismisses via the X in the title row or the H shortcut;
   * a silent auto-hide would fight the X button (clicking X, then
   * having the HUD come back, then auto-close = surprising).
   */
  flashHelp(): void {
    // Only for someone who has never chosen. Re-pinning on every scan load
    // overrode a dismissal the user had already made, so the panel came back
    // over the view each time they opened a file.
    if (hasStoredHelpPinned()) {
      this._render();
      return;
    }
    this._helpPinned = readStoredHelpPinned();
    if (this._hintTimer !== null) {
      clearTimeout(this._hintTimer);
      this._hintTimer = null;
    }
    this._render();
  }

  /** Apply all derived visibility — single source of truth for the UI state. */
  private _render(): void {
    for (const [mode, button] of this._modeButtons) {
      const active = mode === this._mode;
      button.classList.toggle('olv-mode-active', active);
      // v0.3.10 a11y patch #376 — keep `aria-pressed` in sync with the
      // visible active state so screen readers announce mode changes.
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    // Walk/fly only: pan is OrbitControls-driven like orbit — no WASD speed
    // to set, no pointer lock to prompt for.
    const navigating = this._mode === 'walk' || this._mode === 'fly';
    this._speed.classList.toggle('olv-hidden', !navigating);
    // v0.3.10: HUD visibility now follows `_helpPinned`. The flashHelp
    // call on scan load primes it true so the legend + camera presets
    // are visible by default; pressing H or clicking the X in the
    // title row toggles it off. H, the panel button beside the mode
    // triangle and the command palette reopen it.
    // The close control dismisses the whole panel. That was not safe while the
    // Camera and Views rows lived only here: dismissal is persisted, so hiding
    // them took the only route to orthographic projection and the standard
    // views away for good, which is what `navViewControlsPersist.test.ts`
    // caught. They are in the command palette now, so the panel can close the
    // way a panel is expected to, and H or the panel button reopens it.
    this._hud.classList.toggle('olv-hidden', !this._helpPinned);
    this._panelToggle.setAttribute('aria-pressed', this._helpPinned ? 'true' : 'false');
    // `.olv-nav-hud-collapsed` has been styled since v0.3.10 but nothing ever
    // added it, so the legend was always expanded over the scan. It follows the
    // persisted legend state now.
    this._legend.classList.toggle('olv-hidden', !this._legendOpen);
    this._hud.classList.toggle('olv-nav-hud-collapsed', !this._legendOpen);
    this._legendToggle.textContent = '\u00d7';
    const legendLabel = 'Hide navigation panel';
    this._legendToggle.title = `${legendLabel} (H)`;
    this._legendToggle.setAttribute('aria-label', legendLabel);
    this._legendToggle.setAttribute('aria-expanded', this._helpPinned ? 'true' : 'false');
    // The prompt appears when navigating without the cursor captured. While a
    // modal tool (measure, inspect, annotate) owns clicks it carries the
    // hold-Space tip instead, in a quieter form at the bottom of the stage,
    // unless the active-tool pill is up and offers Move view with Space.
    const look = navigating && !this._locked && !this._measuring;
    this.prompt.classList.toggle('olv-nav-prompt-tool', this._measuring);
    this._promptMain.textContent = this._measuring ? PROMPT_TOOL : PROMPT_LOOK;
    this._promptSub.textContent = this._measuring ? '' : PROMPT_LOOK_SUB;
    this._promptSub.classList.toggle('olv-hidden', this._measuring);
    this.prompt.classList.toggle('olv-visible', look || (this._measuring && !this._moveViewOffered));
  }
}
