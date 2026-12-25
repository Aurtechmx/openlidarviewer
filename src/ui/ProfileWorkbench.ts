/**
 * ProfileWorkbench.ts
 *
 * The docked Profile Workbench: a plot of the individual returns inside a
 * measured cross-section, with the exact figures for the selected return
 * beside it.
 *
 * NON-MODAL BY CONTRACT. The workbench exists to inspect a cloud that stays on
 * screen, so the scene below it keeps rendering, keeps its pointer input, and
 * keeps its place in the tab order. That rules out every modal device:
 *
 *   - no `aria-modal`, and no `dialog` role — the panel is a labelled region;
 *   - no focus trap, and no focus taken on mount;
 *   - no backdrop and no blur over the scene;
 *   - Escape acts only for a key event that arrived from inside the panel, and
 *     the listener lives on the panel's own root, never on the document, so a
 *     global Escape binding still sees every press from outside.
 *
 * `ResultFocus` remains the modal surface for the compact chart, unchanged.
 *
 * Heights are not computed here. Every one of them — opening, dragged,
 * collapsed, re-derived after a stage resize — comes from
 * `profileWorkbenchDock.ts`, which owns what the numbers are allowed to be.
 *
 * The module reaches the outside world only through the host it is given and
 * `el()`: no `window`, no `localStorage`, no document-level listeners. That is
 * what lets the whole panel be driven by a plain object in a test.
 */

import { returnFocus } from './focusReturn';
import { el, focusIfLost } from './dom';
import { exportRefusalText } from './exportRefusalNote';
import { PROFILE_RAW_SCOPES, type ProfileRawScope } from '../render/measure/profileRawFilter';
import {
  PROFILE_WORKBENCH_DOCK_KEY,
  dockOccupiedHeight,
  maxDockHeight,
  encodeDockPrefs,
  resizeDock,
  restoreDockState,
  toggleDockCollapsed,
  type DockLimits,
  type DockState,
} from './profileWorkbenchDock';

/** Minimal storage seam — a `Storage` is assignable, a plain object is too. */
export interface ProfileWorkbenchStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/**
 * What the workbench needs from whatever is hosting it.
 *
 * Structural on purpose: nothing here names the Viewer, a point cloud, or any
 * render module, so the panel is mounted against a plain object in tests and
 * against the real stage in the app.
 */
export interface ProfileWorkbenchHost {
  /** The element the dock is appended to. */
  container(): HTMLElement;
  /** Height shared between the 3D scene and the dock, in pixels. */
  stageHeight(): number;
  /** Height of the footer that moves under the dock, if any (see `profileWorkbenchStage.ts`). */
  footerHeight?(): number;
  /** Subscribe to stage-size changes. Returns the unsubscribe. */
  onStageResize(cb: () => void): () => void;
  /** The dock's current occupied height, so the host can resize its canvas. */
  notifyDockHeight(dockPx: number): void;
  /** Persisted dock preference. Absent ⇒ the dock opens at its default. */
  storage?: ProfileWorkbenchStorage;
  /** True when the user asked for reduced motion. Absent ⇒ treated as false. */
  prefersReducedMotion?(): boolean;
}

/** One labelled figure about the selected return. */
export interface ProfileWorkbenchDetailRow {
  readonly label: string;
  readonly value: string;
  /** A caveat about the figures, not a figure: shown as a notice, every word of it. */
  readonly note?: boolean;
}

/** The station picks of the panel: a toggle, two step buttons, the station in words and a surface for its marks. */
export interface ProfileWorkbenchStations {
  /** Stacked over the plot, under the hover marks. */
  readonly canvas: HTMLCanvasElement;
  /** Take the controls over. `toggle` is called at once when they are already on. Null gives them back. */
  bind(handlers: { toggle(on: boolean): void; step(by: 1 | -1): void } | null): void;
  /** State the picked station; null shows how to pick one. */
  say(text: string | null): void;
}

export interface ProfileWorkbenchOptions {
  /** Region title. Also the panel's accessible name. */
  readonly title?: string;
  /** The section the plot covers, shown under the title. */
  readonly scope?: string;
  /**
   * Commit a new name for what the panel is plotting.
   *
   * Absent leaves the title a plain caption. When present the title becomes an
   * editable field, and the name it commits goes wherever the host sends it —
   * the panel keeps no name of its own, because a second copy is how the
   * workbench, the Measurements panel and an exported sheet come to disagree.
   */
  readonly onRename?: (name: string) => void;
  /**
   * Build a PDF of what the panel is plotting.
   *
   * Absent means no export control is rendered at all. The panel neither
   * builds the sheet nor knows what goes on it; it reports what the host's
   * promise did, so a failure is visible on the control the user pressed.
   */
  readonly onExportPdf?: () => Promise<void>;
  /**
   * Save a PNG of the section the panel is plotting.
   *
   * A different product from the PDF sheet: a raster of the individual returns
   * off the same splat loop as the plot on screen, not the vector polyline the
   * sheet draws. Absent means no PNG control is rendered. The panel neither
   * composes nor encodes the image; it reports what the host's promise did, so
   * a failure shows on the control the user pressed.
   */
  readonly onExportImage?: () => Promise<void>;
  /**
   * Save the section's returns as CSV with a receipt. Resolves to the line to
   * announce, or null when nothing was saved because the panel closed. A
   * refusal rejects with the reason, which the panel shows. Absent renders no
   * returns control.
   */
  readonly onExportReturns?: (onProgress: (fraction: number) => void) => Promise<string | null>;
  /**
   * Show or hide the 3D outline of the corridor the section sampled from — its
   * sampling support, not an uncertainty band. Absent means no corridor control
   * is rendered (there is no 3D scene to draw into). Off by default.
   */
  readonly onToggleCorridor?: (on: boolean) => void;
  /**
   * Re-draw the raw scatter through a chosen attribute scope (all returns /
   * ground only / exclude vegetation & noise). Absent renders no scope selector.
   */
  readonly onRawScope?: (scope: ProfileRawScope) => void;
  /**
   * Show or hide the ground comparison; resolves to whether it is shown now.
   * Called with false while one is running, to cancel it. Absent renders no
   * control.
   */
  readonly onToggleGroundCompare?: (on: boolean) => Promise<boolean>;
  /**
   * Read this corridor from the open file, or go back to the loaded points;
   * resolves to whether the profile is drawn from the file. Called with
   * false while a read runs, to cancel it. Absent renders no control.
   */
  readonly onToggleFileRead?: (on: boolean) => Promise<boolean>;
  /**
   * Fill the line-of-sight panel, or empty it. Called with the panel's element
   * when it opens and null when it closes. Absent renders no control.
   */
  readonly onToggleSightline?: (slot: HTMLElement | null) => void;
  /** Called when the user closes the panel. */
  readonly onClose?: () => void;
}

/** What the caller drives the mounted panel through. */
export interface ProfileWorkbenchHandle {
  readonly element: HTMLElement;
  readonly canvas: HTMLCanvasElement;
  /**
   * The surface the hover crosshair and the selection box are drawn on,
   * stacked over the plot.
   *
   * OPTIONAL, so a handle built by an older double still satisfies the type.
   * A separate canvas because a section can hold a hundred thousand splats:
   * moving a crosshair by redrawing the plot would put every one of them
   * through `fillRect` on each hover frame.
   */
  readonly overlay?: HTMLCanvasElement;
  /** OPTIONAL, so a handle built by an older double still satisfies the type. */
  readonly stations?: ProfileWorkbenchStations;
  /** Occupied height in pixels, as the dock module derives it. */
  height(): number;
  collapsed(): boolean;
  setCollapsed(collapsed: boolean): void;
  /** Describe the section the plot covers. */
  setScope(text: string): void;
  /**
   * Show, or clear with null, the caution about what the heights were chosen
   * from. Separate from the scope line because it is a consequence rather
   * than a description, and it earns its own space only when it applies.
   */
  setGroundBasis(note: string | null): void;
  /**
   * The name shown in the title, when the title is editable.
   *
   * OPTIONAL, so a handle built by an older double still satisfies the type.
   * Writing here does NOT call `onRename`: this is the host telling the panel
   * what the name now is, not the user asking for it to change.
   */
  setTitle?(text: string): void;
  /** Announce a status politely. `note` marks a caution or a refusal, which is shown as a notice. */
  setStatus(text: string, tone?: 'note'): void;
  /** The selected return's figures, as text. Null clears the selection. */
  setDetail(rows: readonly ProfileWorkbenchDetailRow[] | null): void;
  /**
   * The one-line readout for the return under the pointer. Null clears it.
   *
   * Separate from `setStatus`, which is a polite live region: a line that
   * changes on every hover would have a screen reader announcing the plot
   * continuously while the pointer crosses it.
   */
  setReadout?(text: string | null): void;
  /** Show the ground comparison's control as on or off, when the host turns it off itself. */
  setGroundCompared?(shown: boolean): void;
  /** Show the file read's control as on or off, when the host lets the read go itself. */
  setFileRead?(held: boolean): void;
  /**
   * Say the plot is of a line or corridor that has since changed, with a
   * Re-read section control that runs `onReread`; null takes both down.
   * OPTIONAL, so a handle built by an older double still satisfies the type.
   */
  setStale?(text: string | null, onReread?: () => void): void;
  close(): void;
}

/** Pixels a keyboard nudge moves the splitter. */
const KEY_RESIZE_STEP = 24;

/** The canvas is a picture of the returns; the numbers live in the detail list. */
const CANVAS_DESCRIPTION =
  'Plot of the individual returns across the measured section. Every exact figure is listed in the selected-return details beside it. ' +
  'Left and Right arrows step through the returns by station, Shift jumps ten, Enter centres the 3D view on the selected return, Esc clears the selection. ' +
  'With Station returns on, Page Down and Page Up step through the stations.';

const NO_SELECTION = 'No return selected. Click a return to see its figures, or double-click it to centre the 3D view on it.';

const STATION_HINT = 'No station picked. Click the plot at a station, or use Previous and Next station.';
const STATION_UNREAD = 'A station can be picked once a section has been read.';

/** The export control's resting label, and the two states it passes through. */
const EXPORT_LABEL = 'Export PDF';
const EXPORT_WORKING_LABEL = 'Building\u2026';
const EXPORT_FAILED_LABEL = 'Export failed';

/** The PNG control's resting label, and the two states it passes through. */
const EXPORT_PNG_LABEL = 'Export PNG';
const EXPORT_PNG_WORKING_LABEL = 'Saving\u2026';

/** The returns control's resting label, and the state it passes through. */
const EXPORT_RETURNS_LABEL = 'Export returns';
const EXPORT_RETURNS_WORKING_LABEL = 'Saving\u2026';

const GROUND_LABEL = 'Compare ground methods';
const GROUND_WORKING_LABEL = 'Cancel comparison';
const FILE_READ_LABEL = 'Read from the file (preview)';
const FILE_READ_WORKING_LABEL = 'Cancel reading';

/** A detail value this short is a figure, and a figure stays on one line with its unit. */
const FIGURE_MAX_CHARS = 28;

/** How long a failed export keeps saying so before the control resets. */
const EXPORT_FAILED_MS = 1800;

/**
 * Mount the workbench into the host's container.
 *
 * Opens at the stored height, or this stage's default when nothing usable is
 * stored. The returned handle is the only way to drive it, and `close()`
 * leaves the host as it was found — every listener released, the element gone,
 * and a later mount unaffected.
 */
export function mountProfileWorkbench(
  host: ProfileWorkbenchHost,
  options: ProfileWorkbenchOptions = {},
): ProfileWorkbenchHandle {
  return new ProfileWorkbench(host, options).handle();
}

class ProfileWorkbench {
  private readonly _host: ProfileWorkbenchHost;
  private readonly _options: ProfileWorkbenchOptions;
  private readonly _root: HTMLElement;
  private readonly _splitter: HTMLElement;
  private readonly _scope: HTMLElement;
  private readonly _groundNote: HTMLElement;
  private readonly _title: HTMLElement;
  private readonly _titleInput: HTMLInputElement | null;
  private readonly _exportBtn: HTMLButtonElement | null;
  private readonly _exportImageBtn: HTMLButtonElement | null;
  private readonly _exportReturnsBtn: HTMLButtonElement | null;
  private readonly _corridorBtn: HTMLButtonElement | null;
  private readonly _rawScope: HTMLSelectElement | null;
  private readonly _groundBtn: HTMLButtonElement | null;
  private readonly _fileReadBtn: HTMLButtonElement | null;
  /** The toggles whose work is still running; a press on one of them cancels it. */
  private readonly _running = new Set<HTMLButtonElement>();
  private readonly _status: HTMLElement;
  private readonly _detail: HTMLElement;
  private readonly _readout: HTMLElement;
  private readonly _canvas: HTMLCanvasElement;
  private readonly _overlay: HTMLCanvasElement;
  private readonly _stations: ProfileWorkbenchStations;
  private readonly _collapseBtn: HTMLButtonElement;
  private readonly _closeBtn: HTMLButtonElement;
  private readonly _rereadBtn: HTMLButtonElement;
  private _onReread: (() => void) | null = null;
  private _staleText: string | null = null;
  private readonly _teardown: (() => void)[] = [];
  private _state: DockState;
  private _closed = false;
  /** The control that had focus when the workbench opened; focus returns to it. */
  private readonly _opener: HTMLElement | null =
    typeof document !== 'undefined' && typeof HTMLElement !== 'undefined' && document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
  private _dragFrom: number | null = null;
  /** The last name something outside this panel is known to hold. */
  private _committedName: string;

  constructor(host: ProfileWorkbenchHost, options: ProfileWorkbenchOptions) {
    this._host = host;
    this._options = options;
    const title = options.title ?? 'Profile workbench';
    this._committedName = title;

    // Opening is a request to see the section, so a dock left collapsed (Escape
    // collapses it too) comes back at its stored height, not as a header strip.
    this._state = {
      ...restoreDockState(host.storage ? host.storage.getItem(PROFILE_WORKBENCH_DOCK_KEY) : null, this._limits()),
      collapsed: false,
    };

    // The splitter is a real separator, so the height is reachable without a
    // pointer: the arrow keys move it through the same dock arithmetic a drag
    // uses, and the value it reports is the height the dock actually occupies.
    this._splitter = el('div', { className: 'olv-workbench-splitter' });
    this._splitter.setAttribute('role', 'separator');
    this._splitter.setAttribute('aria-orientation', 'horizontal');
    this._splitter.setAttribute('aria-label', 'Resize the profile workbench');
    this._splitter.setAttribute('tabindex', '0');

    this._scope = el('div', { className: 'olv-workbench-scope olv-lt-fact', text: options.scope ?? '' });
    // `role="note"` rather than an alert: this is standing context about the
    // plot, not an event, so it should be reachable in reading order without
    // interrupting whatever the user is doing.
    this._groundNote = el('div', { className: 'olv-workbench-basis olv-lt-note olv-hidden' });
    this._groundNote.setAttribute('role', 'note');
    this._collapseBtn = el('button', {
      className: 'olv-workbench-btn olv-lt-quiet',
      type: 'button',
      text: 'Collapse',
      tip: 'Shrink the profile workbench to its title bar without closing it.',
    });
    const closeBtn = el('button', {
      className: 'olv-workbench-btn olv-workbench-close olv-lt-quiet',
      type: 'button',
      text: 'Close Profile Workbench',
      ariaLabel: 'Close Profile Workbench',
      tip: 'Close the workbench. Esc inside the panel collapses it, Esc again closes it. The profile stays in Measurements.',
    });
    this._closeBtn = closeBtn;
    // Shown only while the plot is of a line or corridor that has since changed.
    // It is then the panel's one bright button (see _setStale).
    this._rereadBtn = el('button', {
      className: 'olv-workbench-btn olv-workbench-reread olv-lt-go olv-hidden',
      type: 'button',
      text: 'Re-read section',
      tip: 'Read the section again along the line and corridor as they are now.',
    });
    this._on(this._rereadBtn, 'click', () => this._onReread?.());

    // Editable only where the host offered somewhere to commit a name to. A
    // field that took a rename nothing recorded would look like it worked and
    // leave the panel, the Measurements list and the next export disagreeing.
    if (options.onRename) {
      const input = el('input', {
        className: 'olv-workbench-title olv-workbench-title-input',
        title: 'Rename this profile. Enter saves, Esc cancels.',
        ariaLabel: 'Profile name',
      });
      input.value = title;
      // `change`, not `input`: a name is committed when the user is done
      // typing it, and the Measurements panel's own name field commits on the
      // same event. Renaming on every keystroke would push a half-typed name
      // through the controller and out to everything reading it.
      this._on(input, 'change', () => this._commitName(input));
      this._titleInput = input;
      this._title = input;
    } else {
      this._titleInput = null;
      this._title = el('div', { className: 'olv-workbench-title', text: title });
    }

    // No export control where the host has nothing to build a sheet with.
    this._exportBtn = options.onExportPdf
      ? el('button', {
          className: 'olv-workbench-btn olv-workbench-export',
          type: 'button',
          text: EXPORT_LABEL,
          ariaLabel: 'Export this profile as a PDF sheet',
        })
      : null;
    if (this._exportBtn) {
      const btn = this._exportBtn;
      this._on(btn, 'click', () => void this._exportPdf(btn));
      this._paintExport(false);
    }

    // The PNG control is independent of the PDF one: a host may offer the raster
    // section image without the vector sheet, or both, or neither.
    this._exportImageBtn = options.onExportImage
      ? el('button', {
          className: 'olv-workbench-btn olv-lt-quiet',
          type: 'button',
          text: EXPORT_PNG_LABEL,
          ariaLabel: 'Export this section as a PNG image',
        })
      : null;
    if (this._exportImageBtn) {
      const btn = this._exportImageBtn;
      this._on(btn, 'click', () => void this._exportImage(btn));
    }

    this._exportReturnsBtn = options.onExportReturns
      ? el('button', {
          className: 'olv-workbench-btn olv-lt-quiet',
          type: 'button',
          text: EXPORT_RETURNS_LABEL,
          ariaLabel: 'Export every return in this section as CSV with a JSON receipt',
          tip: 'Save every return in this section as CSV with a JSON receipt, in one ZIP.',
        })
      : null;
    if (this._exportReturnsBtn) {
      const btn = this._exportReturnsBtn;
      this._on(btn, 'click', () => void this._exportReturns(btn));
    }

    // A toggle, not an action: it flips the 3D sample-corridor outline on and
    // off. aria-pressed carries the state so it reads as a toggle to assistive
    // tech; off by default, so the scene is unchanged until the user asks.
    this._corridorBtn = options.onToggleCorridor
      ? el('button', {
          className: 'olv-workbench-btn olv-lt-chip',
          type: 'button',
          text: 'Sample corridor',
          ariaLabel: 'Show the 3D outline of the corridor this section sampled from',
        })
      : null;
    if (this._corridorBtn) {
      const btn = this._corridorBtn;
      btn.setAttribute('aria-pressed', 'false');
      this._on(btn, 'click', () => {
        const on = btn.getAttribute('aria-pressed') !== 'true';
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
        btn.classList.toggle('is-active', on);
        options.onToggleCorridor?.(on);
      });
    }

    // The raw-scatter scope selector: which returns the section draws (all /
    // ground / exclude veg & noise). A plain select, so the choice and its
    // current value are one control.
    this._rawScope = options.onRawScope
      ? (el('select', {
          className: 'olv-workbench-select',
          ariaLabel: 'Which returns the section scatter draws',
          tip: 'Choose which returns the section scatter draws: all, ground only, or without vegetation and noise.',
        }) as HTMLSelectElement)
      : null;
    if (this._rawScope) {
      const select = this._rawScope;
      for (const s of PROFILE_RAW_SCOPES) {
        const opt = el('option', { text: s.label }) as HTMLOptionElement;
        opt.value = s.id;
        opt.title = s.desc;
        select.append(opt);
      }
      this._on(select, 'change', () => options.onRawScope?.(select.value as ProfileRawScope));
    }

    this._groundBtn = options.onToggleGroundCompare
      ? el('button', {
          className: 'olv-workbench-btn olv-lt-chip',
          type: 'button',
          text: GROUND_LABEL,
          tip: 'Draw two ground lines along this section: the ground class stored in the file, and a ground line this app computes with SMRF without using those classes.',
        })
      : null;
    if (this._groundBtn) {
      const btn = this._groundBtn;
      btn.setAttribute('aria-pressed', 'false');
      const run = options.onToggleGroundCompare!;
      this._on(btn, 'click', () => void this._toggle(btn, run, [GROUND_LABEL, GROUND_WORKING_LABEL], 'The ground comparison could not be made.'));
    }

    this._fileReadBtn = options.onToggleFileRead
      ? el('button', {
          className: 'olv-workbench-btn olv-lt-chip',
          type: 'button',
          text: FILE_READ_LABEL,
          tip: 'Read every return in this corridor from the COPC file for the chart, stations and exports. It states what was read, not how accurate the points are.',
        })
      : null;
    if (this._fileReadBtn) {
      const btn = this._fileReadBtn;
      btn.setAttribute('aria-pressed', 'false');
      const run = options.onToggleFileRead!;
      this._on(btn, 'click', () => void this._toggle(btn, run, [FILE_READ_LABEL, FILE_READ_WORKING_LABEL], 'The corridor could not be read from the file.'));
    }

    const stations = this._stationControl();
    this._stations = stations.panel;

    const sightline = options.onToggleSightline ? this._sightlineControl(options.onToggleSightline) : null;

    const exportBtns = [this._exportBtn, this._exportImageBtn, this._exportReturnsBtn].filter(
      (b): b is HTMLButtonElement => b !== null,
    );
    // The section's tools wrap as a row of their own. Collapse and Close sit
    // in a second group after them, so they hold the first row at any width
    // and stay in reach while the dock is collapsed to its title bar.
    const actions = [
      this._rereadBtn,
      this._corridorBtn,
      this._rawScope,
      stations.btn,
      this._groundBtn,
      this._fileReadBtn,
      sightline?.btn ?? null,
      ...exportBtns,
    ].filter((b): b is HTMLButtonElement | HTMLSelectElement => b !== null);
    const head = el('div', { className: 'olv-workbench-head' }, [
      el('div', { className: 'olv-workbench-titles' }, [
        this._title,
        this._scope,
        this._groundNote,
      ]),
      el('div', { className: 'olv-workbench-actions' }, actions),
      el('div', { className: 'olv-workbench-panel-actions' }, [this._collapseBtn, closeBtn]),
    ]);

    // Polite, never assertive: a status here reports on a plot the user is
    // already looking at, and must not cut across what a screen reader is
    // saying about the scene.
    this._status = el('div', { className: 'olv-workbench-status' });
    this._status.setAttribute('role', 'status');
    this._status.setAttribute('aria-live', 'polite');

    this._canvas = el('canvas', { className: 'olv-workbench-canvas' });
    // Focusable, like the other plots that take keys; attachSectionPointLink handles them.
    this._canvas.setAttribute('role', 'application');
    this._canvas.setAttribute('tabindex', '0');
    this._canvas.setAttribute('aria-label', CANVAS_DESCRIPTION);

    // Decoration over a picture: the crosshair states nothing the readout and
    // the detail rows do not already state as text, so it is hidden from
    // assistive technology rather than announced as a second image.
    this._overlay = el('canvas', { className: 'olv-workbench-overlay' });
    this._overlay.setAttribute('aria-hidden', 'true');

    this._detail = el('div', { className: 'olv-workbench-detail' });
    this._detail.setAttribute('aria-label', 'Selected return');
    this.setDetail(null);

    // Not a live region. The pointer crosses hundreds of returns in a sweep,
    // and announcing each one would talk over everything else.
    this._readout = el('div', { className: 'olv-workbench-readout' });

    const plot = el('div', { className: 'olv-workbench-plot' }, [this._canvas, this._stations.canvas, this._overlay]);
    const body = el('div', { className: 'olv-workbench-body' }, [
      el('div', { className: 'olv-workbench-plotwrap' }, [plot, this._readout, stations.strip]),
      ...(sightline ? [sightline.slot] : []),
      this._detail,
    ]);

    this._root = el('section', { className: 'olv-workbench' }, [
      this._splitter,
      head,
      this._status,
      body,
    ]);
    // A labelled region, not a dialog: assistive tech can jump to it and out of
    // it again, and nothing about it says the rest of the app is inert.
    this._root.setAttribute('role', 'region');
    this._root.setAttribute('aria-label', title);
    // Motion is opt-in. With no host opinion, or a stated preference against
    // it, the height changes land without a transition.
    if (!this._reducedMotion()) this._root.classList.add('olv-workbench-animate');

    this._on(this._collapseBtn, 'click', () => this.setCollapsed(!this._state.collapsed));
    this._on(closeBtn, 'click', () => this.close());
    this._on(this._root, 'keydown', (ev) => this._onKeyDown(ev as KeyboardEvent));
    this._on(this._splitter, 'keydown', (ev) => this._onSplitterKey(ev as KeyboardEvent));
    this._on(this._splitter, 'pointerdown', (ev) => this._onPointerDown(ev as PointerEvent));
    this._on(this._splitter, 'pointermove', (ev) => this._onPointerMove(ev as PointerEvent));
    this._on(this._splitter, 'pointerup', (ev) => this._onPointerUp(ev as PointerEvent));
    this._on(this._splitter, 'pointercancel', (ev) => this._onPointerUp(ev as PointerEvent));

    // A stage resize re-derives from the SAME stored preference, so shrinking
    // the window and growing it again returns the height the user chose rather
    // than the clamped remnant it passed through.
    const off = host.onStageResize(() => this._apply());
    this._teardown.push(off);

    host.container().append(this._root);
    this._apply();
  }

  handle(): ProfileWorkbenchHandle {
    return {
      element: this._root,
      canvas: this._canvas,
      overlay: this._overlay,
      stations: this._stations,
      height: () => dockOccupiedHeight(this._state, this._limits()),
      collapsed: () => this._state.collapsed,
      setCollapsed: (v: boolean) => this.setCollapsed(v),
      setScope: (t: string) => {
        this._scope.textContent = t;
      },
      setGroundBasis: (note: string | null) => {
        this._groundNote.textContent = note ?? '';
        this._groundNote.classList.toggle('olv-hidden', note == null);
      },
      setTitle: (t: string) => this._showName(t),
      setStatus: (t: string, tone?: 'note') => this._say(t, tone === 'note'),
      setDetail: (rows) => this.setDetail(rows),
      setReadout: (t: string | null) => {
        this._readout.textContent = t ?? '';
      },
      setGroundCompared: (shown: boolean) => this._showState(this._groundBtn, shown),
      setFileRead: (held: boolean) => this._showState(this._fileReadBtn, held),
      setStale: (text: string | null, onReread?: () => void) => this._setStale(text, onReread),
      close: () => this.close(),
    };
  }

  /** Raise or take down the changed-line notice. Said once, not on every refresh. */
  private _setStale(text: string | null, onReread?: () => void): void {
    this._onReread = text ? onReread ?? null : null;
    const reread = !!text && !!onReread;
    this._rereadBtn.classList.toggle('olv-hidden', !reread);
    this._paintExport(reread);
    if (text && text !== this._staleText) this._say(text, true);
    // Back to the line that was read: a notice still showing would now be false.
    if (!text && this._staleText && this._status.textContent === this._staleText) this._say('');
    this._staleText = text;
  }

  /**
   * The panel has one bright button. While Re-read section is offered that is
   * it, and the PDF sheet steps down to a quiet button; otherwise the sheet is
   * the bright one.
   */
  private _paintExport(rereadOffered: boolean): void {
    this._exportBtn?.classList.toggle('olv-lt-beam', !rereadOffered);
    this._exportBtn?.classList.toggle('olv-lt-quiet', rereadOffered);
  }

  /** Write the status line. A caution or a refusal is marked as a notice. */
  private _say(text: string, note = false): void {
    this._status.textContent = text;
    this._status.classList.toggle('is-note', note && text !== '');
  }

  /**
   * Show `name` in the title without committing it.
   *
   * The write is skipped while the field has focus: a host refresh landing
   * mid-edit would otherwise replace the characters the user is still typing
   * with the name they are typing over.
   */
  private _showName(name: string): void {
    if (this._titleInput) {
      if (this._titleInput.ownerDocument?.activeElement === this._titleInput) return;
      this._titleInput.value = name;
      return;
    }
    this._title.textContent = name;
  }

  /**
   * Hand a typed name to the host, and put back what the host kept.
   *
   * A blank or whitespace-only entry is not a name, and the controller that
   * owns the measurement refuses it. The field is restored to the last name it
   * carried rather than left empty, so what the panel shows is always a name
   * something else also holds.
   */
  private _commitName(input: HTMLInputElement): void {
    const next = input.value.trim();
    if (!next) {
      input.value = this._committedName;
      return;
    }
    this._committedName = next;
    input.value = next;
    this._root.setAttribute('aria-label', next);
    this._options.onRename?.(next);
  }

  /**
   * Build the sheet the host offered, and say so on the control.
   *
   * The panel does not know what a profile sheet contains and does not
   * assemble one: the promise it is given is the same export the Measurements
   * panel runs, so the two sheets carry the same provenance because they are
   * the same sheet. A refusal is a sentence the user can act on, so it goes
   * to the status line under the controls and the button is given back. A
   * failure says so on the button, which is what the user pressed.
   */
  private async _exportPdf(btn: HTMLButtonElement): Promise<void> {
    const run = this._options.onExportPdf;
    if (!run || btn.disabled) return;
    btn.disabled = true;
    btn.textContent = EXPORT_WORKING_LABEL;
    try {
      await run();
    } catch (error) {
      const refused = exportRefusalText(error);
      if (refused !== null) {
        if (this._closed) return;
        this._say(refused, true);
        btn.textContent = EXPORT_LABEL;
        btn.disabled = false;
        return;
      }
      console.error('OpenLiDARViewer: profile PDF export failed.', error);
      btn.textContent = EXPORT_FAILED_LABEL;
      setTimeout(() => {
        if (this._closed) return;
        btn.textContent = EXPORT_LABEL;
        btn.disabled = false;
      }, EXPORT_FAILED_MS);
      return;
    }
    if (this._closed) return;
    btn.textContent = EXPORT_LABEL;
    btn.disabled = false;
    focusIfLost(btn);
  }

  /**
   * Save the section PNG the host offered, and say so on the control.
   *
   * Mirrors the PDF path: the panel composes nothing itself, it runs the
   * host's promise and reports the outcome on the button the user pressed. A
   * refusal's sentence goes to the status line; any other failure is logged.
   */
  private async _exportImage(btn: HTMLButtonElement): Promise<void> {
    const run = this._options.onExportImage;
    if (!run || btn.disabled) return;
    btn.disabled = true;
    btn.textContent = EXPORT_PNG_WORKING_LABEL;
    try {
      await run();
    } catch (error) {
      const refused = exportRefusalText(error);
      if (refused !== null) {
        if (this._closed) return;
        this._say(refused, true);
        btn.textContent = EXPORT_PNG_LABEL;
        btn.disabled = false;
        return;
      }
      console.error('OpenLiDARViewer: profile PNG export failed.', error);
      btn.textContent = EXPORT_FAILED_LABEL;
      setTimeout(() => {
        if (this._closed) return;
        btn.textContent = EXPORT_PNG_LABEL;
        btn.disabled = false;
      }, EXPORT_FAILED_MS);
      return;
    }
    if (this._closed) return;
    btn.textContent = EXPORT_PNG_LABEL;
    btn.disabled = false;
  }

  /**
   * Save the returns, and say on the panel what happened. A refusal is a
   * sentence the user can act on, so it goes to the status line as it is.
   */
  private async _exportReturns(btn: HTMLButtonElement): Promise<void> {
    const run = this._options.onExportReturns;
    if (!run || btn.disabled) return;
    btn.disabled = true;
    btn.textContent = EXPORT_RETURNS_WORKING_LABEL;
    let said: string | null = null;
    let failed = false;
    let caught = false;
    try {
      said = await run((fraction) => {
        if (!this._closed) btn.textContent = `${EXPORT_RETURNS_WORKING_LABEL} ${Math.floor(fraction * 100)}%`;
      });
    } catch (error) {
      caught = true;
      failed = !(error instanceof Error && error.name === 'ProfileReturnsRefusal');
      said = failed ? 'The returns could not be exported.' : (error as Error).message;
      if (failed) console.error('OpenLiDARViewer: the profile returns export failed.', error);
    }
    if (this._closed) return;
    if (said !== null) this._say(said, caught);
    if (failed) {
      btn.textContent = EXPORT_FAILED_LABEL;
      await new Promise((r) => setTimeout(r, EXPORT_FAILED_MS));
      if (this._closed) return;
    }
    btn.textContent = EXPORT_RETURNS_LABEL;
    btn.disabled = false;
    focusIfLost(btn);
  }

  /** Run a toggle's work, or turn it off. A press while it runs cancels it. */
  private async _toggle(btn: HTMLButtonElement, run: (on: boolean) => Promise<boolean>, [label, working]: readonly [string, string], failed: string): Promise<void> {
    if (this._running.has(btn)) { void run(false); return; }
    this._running.add(btn);
    btn.textContent = working;
    let shown = false;
    try {
      shown = await run(btn.getAttribute('aria-pressed') !== 'true');
    } catch (error) {
      this._say(failed, true);
      console.error(`OpenLiDARViewer: ${failed}`, error);
    }
    this._running.delete(btn);
    if (this._closed) return;
    btn.textContent = label;
    this._showState(btn, shown);
  }

  /** The line-of-sight toggle and the panel it opens beside the plot. */
  private _sightlineControl(toggle: (slot: HTMLElement | null) => void): { btn: HTMLButtonElement; slot: HTMLElement } {
    const slot = el('div', { className: 'olv-sightline', ariaLabel: 'Line of sight' });
    slot.id = 'olv-workbench-sightline';
    slot.setAttribute('role', 'group');
    slot.hidden = true;
    const btn = el('button', {
      className: 'olv-workbench-btn olv-lt-chip',
      type: 'button',
      text: 'Line of sight (experimental)',
      tip: 'Check whether a straight line between the two ends of this profile clears the terrain grid.',
    });
    btn.setAttribute('aria-expanded', 'false');
    btn.setAttribute('aria-controls', slot.id);
    this._on(btn, 'click', () => {
      const open = slot.hidden !== false;
      slot.hidden = !open;
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      btn.classList.toggle('is-on', open);
      toggle(open ? slot : null);
    });
    return { btn, slot };
  }

  /** The station toggle, and the strip under the plot it opens. */
  private _stationControl(): { btn: HTMLButtonElement; strip: HTMLElement; panel: ProfileWorkbenchStations } {
    const canvas = el('canvas', { className: 'olv-workbench-overlay' });
    canvas.setAttribute('aria-hidden', 'true');
    // Polite: a step of the buttons or the keys is announced as the station it reached.
    const text = el('div', { className: 'olv-workbench-station-text', text: STATION_UNREAD });
    text.setAttribute('role', 'status');
    text.setAttribute('aria-live', 'polite');
    let bound: Parameters<ProfileWorkbenchStations['bind']>[0] = null;
    const stepBtn = (label: string, by: 1 | -1): HTMLButtonElement => {
      const tip = `${label} along the line. ${by < 0 ? 'Page Up' : 'Page Down'} does the same on the focused plot.`;
      const b = el('button', { className: 'olv-workbench-btn olv-lt-quiet', type: 'button', text: label, tip });
      this._on(b, 'click', () => bound?.step(by));
      return b;
    };
    const strip = el('div', { className: 'olv-workbench-stations', ariaLabel: 'Station returns' }, [stepBtn('Previous station', -1), stepBtn('Next station', 1), text]);
    strip.id = 'olv-workbench-stations';
    strip.setAttribute('role', 'group');
    strip.hidden = true;
    const btn = el('button', {
      className: 'olv-workbench-btn olv-lt-chip',
      type: 'button',
      text: 'Station returns',
      tip: 'Pick a station to see the returns its height was made from.',
    });
    btn.setAttribute('aria-expanded', 'false');
    btn.setAttribute('aria-controls', strip.id);
    this._on(btn, 'click', () => {
      const open = strip.hidden !== false;
      strip.hidden = !open;
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      btn.classList.toggle('is-on', open);
      bound?.toggle(open);
    });
    const say = (t: string | null): void => {
      const next = t ?? (bound ? STATION_HINT : STATION_UNREAD);
      if (text.textContent !== next) text.textContent = next; // a redraw is not announced again
    };
    return {
      btn, strip,
      panel: {
        canvas, say,
        bind: (handlers) => {
          bound = handlers;
          say(null);
          if (!strip.hidden) handlers?.toggle(true);
        },
      },
    };
  }

  private _showState(btn: HTMLButtonElement | null, shown: boolean): void {
    btn?.setAttribute('aria-pressed', shown ? 'true' : 'false');
    btn?.classList.toggle('is-active', shown);
  }

  setCollapsed(collapsed: boolean): void {
    if (this._closed || collapsed === this._state.collapsed) return;
    this._state = toggleDockCollapsed(this._state);
    this._persist();
    this._apply();
    this._say(this._state.collapsed ? 'Profile workbench collapsed.' : 'Profile workbench restored.');
  }

  /**
   * Render the selected return's figures.
   *
   * A canvas states nothing an assistive technology can read, so every exact
   * value the plot shows also exists here as text.
   */
  setDetail(rows: readonly ProfileWorkbenchDetailRow[] | null): void {
    if (!rows || rows.length === 0) {
      this._detail.replaceChildren(
        el('div', { className: 'olv-workbench-detail-empty', text: NO_SELECTION }),
      );
      return;
    }
    this._detail.replaceChildren(
      ...rows.map((row) =>
        el('div', { className: `olv-workbench-detail-row${row.note ? ' is-note' : row.value.length <= FIGURE_MAX_CHARS ? ' is-figure' : ''}` }, [
          el('span', { className: 'olv-workbench-detail-key', text: row.label }),
          el('span', { className: 'olv-workbench-detail-value', text: row.value }),
        ]),
      ),
    );
  }

  close(): void {
    if (this._closed) return;
    this._closed = true;
    for (const off of this._teardown.splice(0)) off();
    this._root.remove();
    this._options.onClose?.();
    returnFocus(this._opener, { preventScroll: true });
  }

  private _limits(): DockLimits {
    const footerPx = this._host.footerHeight?.();
    return { stageHeight: this._host.stageHeight(), ...(footerPx ? { footerPx } : {}) };
  }

  private _reducedMotion(): boolean {
    return this._host.prefersReducedMotion ? this._host.prefersReducedMotion() : false;
  }

  private _on(target: HTMLElement, type: string, fn: (ev: Event) => void): void {
    target.addEventListener(type, fn as EventListener);
    this._teardown.push(() => target.removeEventListener(type, fn as EventListener));
  }

  /** Push the current state to the element, the splitter, and the host. */
  private _apply(): void {
    if (this._closed) return;
    const limits = this._limits();
    const height = dockOccupiedHeight(this._state, limits);
    this._root.style.height = `${height}px`;
    this._root.classList.toggle('olv-workbench-collapsed', this._state.collapsed);
    this._collapseBtn.textContent = this._state.collapsed ? 'Expand' : 'Collapse';
    this._collapseBtn.setAttribute('aria-expanded', this._state.collapsed ? 'false' : 'true');
    // Escape collapses an open panel and closes a collapsed one; say so on the control it acts as.
    const escapeActs = this._state.collapsed ? this._closeBtn : this._collapseBtn;
    escapeActs.setAttribute('aria-keyshortcuts', 'Escape');
    (this._state.collapsed ? this._collapseBtn : this._closeBtn).removeAttribute('aria-keyshortcuts');
    this._splitter.setAttribute('aria-valuenow', String(Math.round(height)));
    this._splitter.setAttribute('aria-valuemin', '0');
    this._splitter.setAttribute('aria-valuemax', String(Math.round(maxDockHeight(limits))));
    // The host owns the 3D canvas; it cannot resize what it was not told about.
    this._host.notifyDockHeight(height);
  }

  private _persist(): void {
    this._host.storage?.setItem(PROFILE_WORKBENCH_DOCK_KEY, encodeDockPrefs(this._state));
  }

  /**
   * Escape, and only from inside.
   *
   * The listener is on the panel's root, so a press anywhere else never
   * reaches it; the containment check is the second half of the same rule, for
   * an event routed here by other means. An Escape the panel does act on stops
   * there rather than also closing whatever else is listening.
   */
  private _onKeyDown(ev: KeyboardEvent): void {
    if (ev.key !== 'Escape') return;
    const target = ev.target as Node | null;
    if (!target || !this._root.contains(target)) return;
    ev.stopPropagation();
    // Escape while renaming cancels the rename. The value goes back before the
    // blur, so the blur fires no change and nothing half-typed is committed.
    if (this._titleInput && target === this._titleInput) {
      this._titleInput.value = this._committedName;
      this._titleInput.blur();
      return;
    }
    if (this._state.collapsed) this.close();
    else this.setCollapsed(true);
  }

  private _onSplitterKey(ev: KeyboardEvent): void {
    // A drag upward is a negative screen delta, which is what makes the dock
    // taller; the arrow keys hand `resizeDock` the same sign.
    const dy = ev.key === 'ArrowUp' ? -KEY_RESIZE_STEP : ev.key === 'ArrowDown' ? KEY_RESIZE_STEP : 0;
    if (dy === 0) return;
    ev.preventDefault();
    this._resizeBy(dy);
  }

  private _onPointerDown(ev: PointerEvent): void {
    this._dragFrom = ev.clientY;
    this._root.classList.add('olv-workbench-dragging');
    // Capture on the splitter keeps the drag on this element's own listeners,
    // so the panel never binds a move handler to the document.
    this._splitter.setPointerCapture?.(ev.pointerId);
  }

  private _onPointerMove(ev: PointerEvent): void {
    if (this._dragFrom === null) return;
    const dy = ev.clientY - this._dragFrom;
    if (dy === 0) return;
    this._dragFrom = ev.clientY;
    this._resizeBy(dy);
  }

  private _onPointerUp(ev: PointerEvent): void {
    if (this._dragFrom === null) return;
    this._dragFrom = null;
    this._root.classList.remove('olv-workbench-dragging');
    this._splitter.releasePointerCapture?.(ev.pointerId);
    this._persist();
  }

  /** The one path a height changes by. */
  private _resizeBy(dy: number): void {
    if (this._closed) return;
    this._state = resizeDock(this._state, dy, this._limits());
    this._persist();
    this._apply();
  }
}
