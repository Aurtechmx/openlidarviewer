/**
 * ClassLegendPanel.ts
 *
 * The Classification legend — one row per ASPRS class actually present in the
 * loaded scan (a positive point count), each carrying the renderer's class
 * colour swatch, the ASPRS name, the class's loaded point count, and a
 * visibility checkbox. A per-row "Solo" affordance isolates a single class; a "Show all"
 * button clears any filter; and a persistent banner appears only while a filter
 * is active so the user always knows the view is partial.
 *
 * DISPLAY ONLY. The panel owns a `ClassVisibility` and reports every change
 * back through `onChange` — the host (main.ts) applies the mask to the GPU and
 * re-renders the legend. The panel never touches three.js, the GPU, or the
 * analysis pipeline. Counts are the LOADED (display-sample) points per class,
 * set once in `setClasses` from the resident buffer: hiding or Solo'ing a
 * class, or an elevation / intensity filter, does not recompute them, and they
 * are never full-cloud totals.
 *
 * A dumb view in the same vocabulary as MeasurePanel / AnalysePanel: a
 * `readonly element`, an `el(...)`-built DOM, collapsible head, and
 * `mount()/show()/hide()`.
 */

import { createPressGuard, type PressGuard } from './pressGuard';
import { el, iconButton } from './dom';
import { editableCopyOffer, unsavedCopyControl, type EditableCopyControl, type EditableCopyHost } from './editableCopyControls';
import { announcePolite } from './politeAnnounce';
import { ClassVisibility } from '../render/class/classVisibility';

/**
 * Route a message to the app's single polite live region (see
 * politeAnnounce.ts). A no-op where `document.querySelector` doesn't exist —
 * the unit-test DOM stubs this panel is built against cover only the element
 * surface the panel itself touches, not a full document.
 */
function announce(message: string): void {
  if (typeof document !== 'undefined' && typeof document.querySelector === 'function') {
    announcePolite(message);
  }
}

/**
 * "Solo" / isolate glyph: three stacked layers with the top one solid and the
 * lower two faint, reading as "show only this layer". The word "Solo" rides
 * with it: it is the button's text for assistive tech, and on touch, where no
 * hover reveals the glyph or a title, it shows in the glyph's place (there is
 * no universal icon for solo, so the word carries the meaning).
 */
const ICON_SOLO =
  '<svg viewBox="0 0 24 24" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" ' +
  'fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M12 3 20 7 12 11 4 7Z" fill="currentColor" stroke="none"/>' +
  '<path d="M4 11l8 4 8-4" stroke-opacity="0.4"/>' +
  '<path d="M4 15l8 4 8-4" stroke-opacity="0.4"/></svg>';
import {
  classColor,
  setColorblindSafeClasses,
  colorblindSafeClasses,
} from '../render/colorModes';
import { CLASS_ORIGIN_UNKNOWN_NOTE, CLEARED_CLASS_NOTE } from '../export/clearedClassNote';
import { classificationLabel } from '../render/pointInfo';
import {
  AUTO_CLASSIFY_NAME,
  DERIVED_CLASSES_LINE,
  FRAME_STALE_CLASSES_LINE,
  EMPTY_CLASSES_LINE,
  EMPTY_CLASSES_TITLE,
  FILLED_CLASSES_LINE,
  FILLED_EDITED_CLASSES_LINE,
  FILL_UNCLASSIFIED_NAME,
  RESTORED_CLASSES_LINE,
  RESTORED_FILLED_CLASSES_LINE,
  SESSION_KEEP_LINE,
  derivedSupportText,
} from '../render/class/classifyCopy';
import { classShareBasis, heldPointsOf, STREAMED_SHARE_NOTE, type ClassSample, type HeldPoints } from '../model/classShareBasis';

/** Shown under class 1 when it holds more than half the counted points. */
export const UNCLASSIFIED_MAJORITY_HINT =
  'Most returns in this file are unclassified. Canopy and structures are usually here.';

/** A change the panel reports back to the host after a user interaction. */
export type ClassLegendChange = (visibility: ClassVisibility) => void;

/**
 * The basis of the per-class counts: how many points are loaded, and how many
 * the source file declares. `declared > loaded` means the counts describe a
 * display sample rather than the whole scan, unless the file is truncated and
 * every point read is loaded.
 */
export interface ClassCountSample {
  /** Points actually held in memory and counted. */
  readonly loaded: number;
  /** The source header's own total, when the format declares one. */
  readonly declared?: number;
  /** The points read, when the file is truncated: all it holds, whatever its header declares. */
  readonly read?: number;
  /** Class counts of the decoded records before the voxel pass, for shares. */
  readonly shares?: ClassSample;
  /** classDigest of the held codes the counts were taken from. */
  readonly heldDigest?: number;
  /** The scan the codes belong to, so a derive caption stays with its own scan. */
  readonly scan?: string;
  /**
   * The point data record format the scan's file declares, which names its
   * class codes. Absent when the source declares none (PLY, E57, XYZ, EPT).
   */
  readonly pointFormat?: number;
}

/** Fired after the user toggles the colourblind-safe class palette. */
export type ClassPaletteChange = (colorblindSafe: boolean) => void;

/**
 * Where the shown classes came from: the file, a whole-scan derive, a fill of
 * the gaps, a clear, or codes of unknown origin (an earlier OpenLiDARViewer
 * build changed them without recording how).
 */
export type ClassesProvenance = 'source' | 'derived' | 'filled' | 'filledEdited' | 'cleared' | 'unknown';

/** The whole-scan classify runs the legend can start (its hint, the Data tab). */
export interface ClassifyEntryActions {
  autoClassify(): void;
  fillUnclassified(): void;
}

/** The classify run the legend offers for the shown classes. */
export interface ClassifyEntryOffer {
  readonly kind: 'auto' | 'fill';
  readonly label: string;
  run(): void;
}

/** A derive run's caption: what the codes are, its support figure and caveats. */
interface DerivedCaption {
  readonly filled: boolean;
  /** With `filled`: the classes the fill kept held hand edits. */
  readonly edited?: boolean;
  readonly support?: number;
  readonly warnings: readonly string[];
}

export class ClassLegendPanel {
  /** The panel element — append to the left-panels column (see main.ts). */
  readonly element: HTMLElement;

  /** Per-class "shown" point counts; only codes with count > 0 get a row. */
  private _counts = new Map<number, number>();

  /** The visibility state the panel owns and the host applies to the GPU. */
  private _visibility = new ClassVisibility();

  /** Whether the loaded cloud carries a classification channel at all. */
  private _hasChannel = false;

  /** Host callback fired after any user-driven visibility change. */
  private _onChange: ClassLegendChange | null = null;

  /** Host callback fired after the colourblind-safe palette is toggled. */
  private _onPaletteChange: ClassPaletteChange | null = null;

  /** The colourblind-safe palette checkbox. */
  private readonly _cvToggle!: HTMLInputElement;

  /** The scrolling list of class rows. */
  private readonly _list: HTMLElement;
  private readonly _listPress: PressGuard;
  /** Each row's count text, for an update that keeps the rows. */
  private readonly _countSpans = new Map<number, HTMLElement>();
  private _renderedShape = '';

  /** The "Filtered — showing N of M classes" banner (hidden when unfiltered). */
  private readonly _banner: HTMLElement;

  /** The "Derived (heuristic)" provenance caption (hidden unless derived). */
  private readonly _provenance: HTMLElement;

  /** True when the shown classification was OLV-derived, not producer-carried. */
  private _derived = false;
  private _prov: ClassesProvenance = 'source';
  private _actions: ClassifyEntryActions | null = null;
  /** The host's reading of whether the shown classes hold hand edits made in the app. */
  private _handEdited: (() => boolean) | null = null;

  /**
   * The one counts-basis caption: "unique decoded nodes" while streaming, "the
   * loaded display sample" when the loader strided the cloud, both in one line
   * when both hold, and "the points read" for a truncated file held whole.
   * Hidden otherwise.
   */
  private readonly _countsNote: HTMLElement;
  private readonly _streamingEditNote: HTMLElement;
  private _streaming = false;
  /** Slot of the editable copy controls, empty until a host is wired. */
  private readonly _copySlot = el('div', { className: 'olv-copy-slot' });
  private _copyControls: readonly EditableCopyControl[] = [];
  /** What the held points are of the file: a display sample, every point read from a truncated file, or the whole file. */
  private _held: HeldPoints = 'whole';
  /** Pre-reduction class counts; shares use them while the counts are unedited. */
  private _shareSample: ClassSample | undefined;
  private _heldDigest: number | undefined;
  private _scan: string | undefined;
  /**
   * The derive run's full caption (support and top warning), by scan and the
   * digest of the codes it described, so a scan that becomes active again
   * shows the caption its run wrote rather than the plain one. The scan is
   * part of the key because two scans can hold identical codes, and one run's
   * support figure says nothing about the other scan.
   */
  private readonly _derivedCaptions = new Map<string, DerivedCaption>();
  /**
   * Whether the held codes are still the source file's. Derived or cleared
   * codes never take the load's histogram, even when they match the loaded
   * codes, which is the rule the Scan Report reads (cloudClassShareBasis).
   */
  private _sourceCodes = true;

  /** Caption for a classification run that produced nothing (hidden when empty). */
  private readonly _unavailableNote: HTMLElement;
  /** The frame-stale caption over derived classes (see {@link refreshFrameStale}). */
  private readonly _frameStaleNote: HTMLElement;
  private _frameStale: (() => boolean) | null = null;

  /** The "Show all" reset button. */
  private readonly _showAllBtn: HTMLButtonElement;

  /** The empty / disabled state shown when there's no classification channel. */
  private readonly _empty: HTMLElement;
  /** What Auto-classify can do, under the empty-state heading; only when it can run. */
  private readonly _emptyLine: HTMLElement;
  /** Show all and the palette option; hidden when there are no class rows to act on. */
  private readonly _footer: HTMLElement;

  private _pointFormat?: number;

  /**
   * The name of a class code under the format of the scan the legend shows:
   * exact when its source declares a format, both readings of an ambiguous
   * code when it does not. For the class filter stamp on copies and exports.
   */
  readonly nameOf = (code: number): string => classificationLabel(code, this._pointFormat);

  /** Last banner text announced, so an unrelated re-render (palette toggle,
   *  a late-merged class) doesn't repeat an announcement nothing changed. */
  private _bannerAnnounced: string | null = null;

  constructor() {
    // Collapsible head — same pattern as the Measurements / Analyse panels.
    const title = el('div', {
      className: 'olv-cl-title olv-panel-title',
      text: 'Classes',
    });
    const collapseBtn = el('button', {
      className: 'olv-collapse-toggle',
      type: 'button',
      ariaLabel: 'Collapse Classes panel',
      title: 'Collapse this panel',
    });
    collapseBtn.append(el('span', { className: 'olv-chevron', text: '▾' }));
    collapseBtn.setAttribute('aria-expanded', 'true');
    const head = el('div', { className: 'olv-panel-head' }, [title, collapseBtn]);
    const toggleCollapsed = (): void => {
      const collapsed = this.element.classList.toggle('olv-collapsed');
      collapseBtn.setAttribute('aria-expanded', String(!collapsed));
      collapseBtn.setAttribute('aria-label', collapsed ? 'Expand Classes panel' : 'Collapse Classes panel');
    };
    collapseBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleCollapsed();
    });
    head.addEventListener('click', (e) => {
      if (e.target === head || e.target === title) toggleCollapsed();
    });

    // Honest "derived" caption — shown only when the classification was
    // produced by the viewer's heuristic classifier, so the legend never
    // reads as a producer's authoritative classification. Hidden by default.
    this._provenance = el('div', { className: 'olv-cl-derived olv-hidden' });
    this._provenance.setAttribute('role', 'note');

    // Counts-basis caption. For a COPC/EPT scan the per-class counts are a
    // RUNNING TALLY over the UNIQUE nodes decoded so far (the host's session
    // ledger folds each node id in once), so they exceed the currently-resident
    // point count and are not full-source totals. For a cloud the loader
    // strided, they describe the display sample, not the survey. Naming that
    // denominator is the point: a reviewer must not read "Building 7,833" as an
    // authoritative whole-cloud figure. One line carries whichever applies
    // (see `_syncCountsNote`); it shares the caption CSS with the "Derived
    // (heuristic)" caption (olv-cl-derived), which stays its own element.
    this._countsNote = el('div', {
      className: 'olv-cl-samplenote olv-cl-streamnote olv-hidden',
    });
    this._countsNote.setAttribute('role', 'note');
    this._streamingEditNote = el('div', {
      className: 'olv-cl-streamnote olv-cl-editnote olv-hidden',
      text: 'Edit classes needs a fully loaded scan, so it is not offered while streaming. To edit classes, open a LAS copy of the data.',
    });
    this._streamingEditNote.setAttribute('role', 'note');

    // "Classification unavailable" caption. A failed or refused derive is a
    // fact about the scan the user must still be able to read a minute later,
    // so it lives here rather than only in a toast that fades. Shares the
    // caption CSS, with its own class so tests and styling can target it.
    // Visual captions only — NOT live regions. Both toggle via the
    // `olv-hidden` (display:none) class, and a role="status"/aria-live on a
    // node that is display:none in the same tick it gains its text does not
    // announce reliably (the same shape of bug the DropZone toast was
    // rebuilt to avoid — see politeAnnounce.ts). Their text changes are
    // announced through the app's one shared live region instead, via
    // `announce()` below.
    this._unavailableNote = el('div', { className: 'olv-cl-unavailable olv-hidden' });
    this._frameStaleNote = el('div', { className: 'olv-cl-unavailable olv-cl-frame-stale olv-hidden' });

    this._banner = el('div', { className: 'olv-cl-banner olv-hidden' });

    this._list = el('div', { className: 'olv-cl-list' });
    this._listPress = createPressGuard(this._list);

    this._showAllBtn = el('button', {
      className: 'olv-chip olv-cl-showall',
      text: 'Show all',
      title: 'Make every class visible again',
    });
    this._showAllBtn.addEventListener('click', () => {
      this._showAllBtn.blur();
      this._visibility.showAll();
      this._render();
      this._emit();
    });

    // No class channel: a heading, then what Auto-classify can do. The
    // Auto-classify section mounts right under it (the footer is hidden).
    this._emptyLine = el('p', { className: 'olv-cl-empty-line olv-hidden', text: EMPTY_CLASSES_LINE });
    this._empty = el('div', { className: 'olv-cl-empty' }, [
      el('p', { className: 'olv-cl-empty-title', text: EMPTY_CLASSES_TITLE }),
      this._emptyLine,
    ]);

    // Colourblind-safe palette toggle. The class WORD and the count stay on
    // every row, so colour is supplementary — but the default ASPRS palette
    // puts green vegetation beside red buildings, the classic red/green trap.
    // This swaps to the Okabe-Ito categorical palette that survives every
    // common colour-vision-deficiency type.
    this._cvToggle = el('input', { type: 'checkbox', className: 'olv-cl-cvd-input' });
    this._cvToggle.checked = colorblindSafeClasses();
    this._cvToggle.addEventListener('change', () => {
      const on = this._cvToggle.checked;
      setColorblindSafeClasses(on);
      this._render(); // repaint the legend swatches from the new palette
      this._onPaletteChange?.(on);
    });
    const cvLabel = el('label', { className: 'olv-cl-cvd' }, [
      this._cvToggle,
      el('span', { text: 'Colourblind-safe colours' }),
    ]);
    cvLabel.title = 'Recolour the classes with a colourblind-safe (Okabe-Ito) palette';
    this._footer = el('div', { className: 'olv-cl-footer' }, [this._showAllBtn, cvLabel]);

    this.element = el('aside', { className: 'olv-class-panel olv-hidden' }, [
      head,
      this._provenance,
      this._frameStaleNote,
      this._countsNote,
      this._streamingEditNote,
      this._copySlot,
      this._unavailableNote,
      this._banner,
      this._list,
      this._empty,
      this._footer,
    ]);
  }

  /** Append the panel to a host container. */
  mount(parent: HTMLElement): void {
    parent.append(this.element);
  }

  /** Reveal the panel. */
  show(): void {
    this.element.classList.remove('olv-hidden');
  }

  /** Hide the panel. */
  hide(): void {
    this.element.classList.add('olv-hidden');
  }

  /** Register the host callback fired after every user-driven change. */
  onChange(cb: ClassLegendChange): void {
    this._onChange = cb;
  }

  /** Register the host callback fired after the palette toggle changes. */
  onPaletteChange(cb: ClassPaletteChange): void {
    this._onPaletteChange = cb;
  }

  /**
   * Apply a persisted colourblind-safe preference on startup. Flips the shared
   * palette, syncs the checkbox, and repaints the swatches — without firing
   * `onPaletteChange` (the host applies the initial recolour itself on load).
   */
  setColorblindSafe(on: boolean): void {
    setColorblindSafeClasses(on);
    this._cvToggle.checked = on;
    this._render();
  }

  /** The visibility state the host applies to the GPU mask. */
  getVisibility(): ClassVisibility {
    return this._visibility;
  }

  /**
   * Restore a saved class-filter (the hidden ASPRS codes) — used on session
   * import so a shared `.olvsession` reproduces "ground only" / "vegetation
   * hidden" exactly. Re-renders the per-class rows and emits `onChange` so the
   * host re-applies the GPU mask. An empty list clears the filter.
   */
  applyFilter(hiddenCodes: readonly number[]): void {
    this._visibility.setHidden(hiddenCodes);
    this._render();
    this._onChange?.(this._visibility);
  }

  /**
   * Show a class that is currently hidden, and report whether it had been.
   *
   * A lasso reclassify only edits points the user can see, so the target class
   * may itself be filtered out — the edit then lands and its result vanishes in
   * the same frame, which reads as a tool that did nothing. Revealing the
   * target is how the edit stays visible. Emits `onChange` so the host reapplies
   * the GPU mask, exactly as {@link applyFilter} does.
   */
  revealClass(code: number): boolean {
    if (this._visibility.isVisible(code)) return false;
    this._visibility.setVisible(code, true);
    this._render();
    this._onChange?.(this._visibility);
    return true;
  }

  /**
   * Reset the panel for a freshly loaded scan: a brand-new visibility state
   * (everything shown) and the given per-class "shown" counts. Pass an empty
   * map (or omit) when the cloud carries no classification channel — the panel
   * then renders its empty state. This does NOT emit `onChange`; the host
   * applies the (all-visible) mask itself on load.
   */
  setClasses(
    counts: Map<number, number>,
    sample?: ClassCountSample,
    pointFormat?: number,
  ): void {
    // Class names depend on the record format: code 12 is Overlap Points under
    // formats 0 to 5 and reserved from 6. The format comes with the scan's
    // sample facts, or directly for a stream. A source that declares none
    // (EPT's -1 included) reports both readings rather than picking one.
    const format = pointFormat ?? sample?.pointFormat;
    this._pointFormat = format !== undefined && format >= 0 ? format : undefined;
    this._counts = new Map(counts);
    this._hasChannel = this._presentCodes().length > 0;
    this._visibility = new ClassVisibility();
    // A fresh classification set is authoritative by default; the derive flow
    // re-flags it after this call. Reset so a derived caption never lingers
    // onto a subsequently-loaded file-classified scan.
    this.setDerivedProvenance(false);
    this.setStreamingMode(false);
    this.setSampledMode(sample);
    this._render();
  }

  /** Whether the shown classification was OLV-derived (heuristic), not from the
   *  producer. Read by the capability model so derived ground is not trusted. */
  classificationIsDerived(): boolean {
    return this._derived;
  }

  /** Where the shown classes came from, for surfaces that must label derived classes. */
  classesProvenance(): ClassesProvenance {
    return this._prov;
  }

  /**
   * Wire the whole-scan classify runs the legend can offer: the next step
   * under the unclassified-majority hint, and the Data tab's Auto-classify.
   * The host owns the runs; null takes the offers away.
   */
  setClassifyActions(actions: ClassifyEntryActions | null): void {
    this._actions = actions;
    this._render();
  }

  /**
   * Wire the host's reading of whether the shown classes hold hand edits made
   * in the app (the class edit history, or a file or session that records
   * them). The Data tab states it beside the class count. Null: never edited.
   */
  setHandEditedQuery(fn: (() => boolean) | null): void {
    this._handEdited = fn;
  }

  /** Wire the editable copy: its button on a streamed scan, its note while the copy is unsaved. */
  setEditableCopy(host: EditableCopyHost): void {
    this._copyControls = [editableCopyOffer(host), unsavedCopyControl(host, () => { this.element.tabIndex = -1; this.element.focus({ preventScroll: true }); })];
    this._copySlot.replaceChildren(...this._copyControls.map((c) => c.element));
  }

  /** Bring the editable copy controls in line with the open scan and the clip box. */
  refreshEditableCopy(): void {
    for (const c of this._copyControls) c.refresh();
  }

  /**
   * Wire the host's reading of whether the active scan's derived classes were
   * derived under a coordinate system that has since changed. Null: never.
   */
  setFrameStaleQuery(fn: (() => boolean) | null): void {
    this._frameStale = fn;
    this.refreshFrameStale();
  }

  /** Whether the shown classes are derived and out of date for the frame now in force. */
  classesFrameStale(): boolean {
    if (!this._derived || !this._frameStale) return false;
    try {
      return this._frameStale() === true;
    } catch {
      return false;
    }
  }

  /** Show or hide the out-of-date caption. A new Classify run clears it. */
  refreshFrameStale(): void {
    const stale = this.classesFrameStale();
    if ((this._frameStaleNote.textContent !== '') === stale) return;
    this._frameStaleNote.textContent = stale ? FRAME_STALE_CLASSES_LINE : '';
    this._frameStaleNote.classList.toggle('olv-hidden', !stale);
  }

  /** Whether the shown classes hold hand edits made in the app. False while streaming. */
  classesHandEdited(): boolean {
    if (this._streaming || !this._handEdited) return false;
    try {
      return this._handEdited() === true;
    } catch {
      return false;
    }
  }

  /**
   * The run to offer for the shown classes: Auto-classify scan where the file
   * has no classes of its own (none, only 0 and 1, or cleared), Fill
   * unclassified points where it has its own and some gaps, else none. Never
   * on derived classes or a streaming scan. The run makes the full check.
   */
  classifyOffer(): ClassifyEntryOffer | null {
    const actions = this._actions;
    if (!actions || this._streaming || this._derived) return null;
    const auto: ClassifyEntryOffer = { kind: 'auto', label: AUTO_CLASSIFY_NAME, run: () => actions.autoClassify() };
    // Codes of unknown origin are not known to be the file producer's: a fill could not say it kept them.
    if (this._prov === 'cleared' || this._prov === 'unknown') return auto;
    const codes = this._presentCodes();
    if (!codes.some((c) => c >= 2)) return auto;
    if (codes.some((c) => c === 0 || c === 1)) return { kind: 'fill', label: FILL_UNCLASSIFIED_NAME, run: () => actions.fillUnclassified() };
    return null;
  }

  /**
   * Show or hide the derived caption. The host calls this with `true` right
   * after applying a derived classification, so the legend honestly reads as
   * derived rather than as the file's own.
   *
   * Optional `info` adds the run's support figure and every caveat, so the
   * user sees not just THAT it is derived but how much to trust it, and says
   * whether the run was a fill that kept the file's own classes. Omit `info`
   * for the plain caption.
   */
  setDerivedProvenance(
    on: boolean,
    info?: { confidencePct?: number | null; warnings?: readonly string[]; filled?: boolean; edited?: boolean },
  ): void {
    const caption: DerivedCaption | null = on
      ? {
        filled: !!info?.filled,
        ...(info?.filled && info.edited ? { edited: true } : {}),
        ...(typeof info?.confidencePct === 'number' ? { support: info.confidencePct / 100 } : {}),
        warnings: [...(info?.warnings ?? [])],
      }
      : null;
    if (caption && info) {
      const key = this._captionKey();
      if (key !== undefined) this._derivedCaptions.set(key, caption);
    }
    this._applyProvenance(caption ? (caption.filled ? (caption.edited ? 'filledEdited' : 'filled') : 'derived') : 'source', caption);
    this._sourceCodes = !on;
  }

  /**
   * Bring the provenance caption in step with the cloud after a whole-scan
   * edit or its undo/redo: plain "Derived" when the codes became derived (a
   * richer derive caption already shown is kept), the cleared line when the
   * source classes were cleared, hidden for the source's own classes.
   * `filled` is a derive that kept the file's own classes (Fill unclassified).
   * `mark` is read only for derived codes a session put back: they get the
   * stored support figure and a line saying the run's caveats were not kept.
   */
  syncProvenance(state: string, mark?: { readonly support?: number; readonly restored?: boolean }): void {
    const derived = state === 'derived' || state === 'filled' || state === 'filledEdited';
    const next: ClassesProvenance = derived ? (state as ClassesProvenance) : state === 'cleared' || state === 'unknown' ? state : 'source';
    const key = this._captionKey();
    if (derived && mark?.restored) {
      const caption: DerivedCaption = { filled: next !== 'derived', ...(next === 'filledEdited' ? { edited: true } : {}), ...(mark.support !== undefined ? { support: mark.support } : {}), warnings: [next === 'derived' ? RESTORED_CLASSES_LINE : RESTORED_FILLED_CLASSES_LINE] };
      if (key !== undefined) this._derivedCaptions.set(key, caption);
      this._applyProvenance(next, caption);
    } else if (!(derived && this._prov === next)) {
      const cached = derived && key !== undefined ? this._derivedCaptions.get(key) : undefined;
      // The edited mark follows the codes (an undo or redo moves it), not the cached run.
      const edited = next === 'filledEdited' ? { edited: true } : {};
      this._applyProvenance(next, derived ? (cached ? { ...cached, edited: next === 'filledEdited' } : { filled: next !== 'derived', ...edited, warnings: [] }) : null);
    }
    this._sourceCodes = state === 'source' || state === 'unknown';
  }

  /** Set where the classes came from, paint its caption, and redraw the rows the hint depends on. */
  private _applyProvenance(state: ClassesProvenance, caption: DerivedCaption | null): void {
    const before = this._prov;
    this._prov = state;
    this._derived = state === 'derived' || state === 'filled' || state === 'filledEdited';
    // A classification landed, so any standing "unavailable" caption from an
    // earlier refused run no longer describes this scan.
    if (this._derived) this.setUnavailableNotice(null);
    const lines: string[] = [];
    if (state === 'cleared') lines.push(`Classification: ${CLEARED_CLASS_NOTE}.`);
    else if (state === 'unknown') lines.push(CLASS_ORIGIN_UNKNOWN_NOTE);
    else if (caption) {
      lines.push(caption.filled ? (caption.edited ? FILLED_EDITED_CLASSES_LINE : FILLED_CLASSES_LINE) : DERIVED_CLASSES_LINE);
      if (caption.support !== undefined) lines.push(`${derivedSupportText(caption.support)}.`);
      lines.push(...caption.warnings, SESSION_KEEP_LINE);
    }
    this._provenance.replaceChildren(...lines.map((text) => el('span', { className: 'olv-cl-derived-line', text })));
    this._provenance.classList.toggle('olv-hidden', lines.length === 0);
    if (state !== before) this._render();
    this.refreshFrameStale();
  }

  /**
   * Show a persistent caption explaining that no classification was produced
   * (the classifier worker failed and the cloud was too large to rescue on the
   * main thread), or clear it with null. Independent of the derived-provenance
   * caption: nothing was derived, so that one stays as it was.
   */
  setUnavailableNotice(message: string | null): void {
    this._unavailableNote.textContent = message ?? '';
    this._unavailableNote.classList.toggle('olv-hidden', !message);
    // Repeated on purpose: a refused request repeated is exactly the case a
    // user needs told twice (see politeAnnounce.ts).
    if (message) announce(message);
  }

  /**
   * Show or hide the "Counts from unique decoded nodes" caption. The host calls
   * this with `true` for a streaming COPC/EPT scan, so the per-class counts (a
   * running tally over the unique nodes the session decoded) never read as
   * full-source totals.
   */
  setStreamingMode(on: boolean): void {
    const changed = this._streaming !== on;
    this._streaming = on;
    this._streamingEditNote.classList.toggle('olv-hidden', !on);
    this.refreshEditableCopy();
    this._syncCountsNote();
    // The empty-state line and the hint's next step are not offered while streaming.
    if (changed) this._render();
  }

  /**
   * Show or hide the "loaded display sample" caption from the loaded-versus-
   * declared point counts. The caption appears only when the source declares
   * MORE points than are loaded (the loader strided the cloud for display), so
   * the counts are honestly scoped to the sample. A fully resident scan — no
   * declared total, or a declared total the load matched — shows nothing, so
   * the caveat keeps its meaning where it does apply. A truncated file holding
   * every point read is no sample: its caption names the points read.
   */
  setSampledMode(sample?: ClassCountSample): void {
    this._held = sample ? heldPointsOf(sample.loaded, sample.declared, sample.read) : 'whole';
    this._shareSample = sample?.shares;
    this._heldDigest = sample?.heldDigest;
    this._scan = sample?.scan;
    this._syncCountsNote();
    for (const [code, span] of this._countSpans) span.title = this._countTitle(this._counts.get(code) ?? 0);
  }

  /** The count's tooltip: loaded points, or the display sample only when the counts are one. */
  private _countTitle(n: number): string {
    const text = n.toLocaleString('en-US');
    return this._held === 'sample' ? `${text} points in the loaded display sample` : `${text} loaded points`;
  }

  /**
   * Paint the one counts-basis caption from the streaming flag and what the
   * held points are of the file. Each statement that applies is written whole,
   * with its own denominator; when both apply, both sentences share the line.
   */
  private _syncCountsNote(): void {
    const streaming = this._streaming;
    const held = this._held;
    this._countsNote.classList.toggle('olv-hidden', !streaming && held === 'whole');
    const parts: string[] = [];
    if (streaming) parts.push('Counts from unique decoded nodes seen so far, not full-source totals.');
    if (held === 'sample') parts.push('Counts, Solo and hide act on the loaded display sample: not the full cloud.');
    if (held === 'read') parts.push('The file is truncated: counts are of the points read, not the whole file.');
    this._countsNote.textContent = parts.join(' ');
  }

  /** The derive-caption key for the held codes, or undefined when they are unknown. */
  private _captionKey(): string | undefined {
    return this._heldDigest === undefined ? undefined : `${this._scan ?? ''}\u0000${this._heldDigest}`;
  }

  /** Whether the counts describe a display sample, not the whole file. */
  isSampled(): boolean {
    return this._held === 'sample';
  }

  /**
   * Fold freshly-arrived per-class counts into the running totals — the
   * streaming node-ready path. A class first seen in a deeper node appears as a
   * new row; it stays at the visibility the current state already assigns it
   * (`true` by default, but left hidden if the user has isolated another
   * class), so a late arrival never silently re-reveals points the user hid.
   * Does NOT emit `onChange` — visibility is unchanged, only the rows refresh.
   */
  mergeClasses(counts: Map<number, number>): void {
    for (const [code, n] of counts) {
      this._counts.set(code, (this._counts.get(code) ?? 0) + n);
    }
    if (this._presentCodes().length > 0) this._hasChannel = true;
    // Same rows, new counts: the nodes survive, so a press and focus do too.
    if (this._rowShape() === this._renderedShape) {
      // Write only the counts that moved: each write is a DOM change the page's observers wake for.
      for (const [code, span] of this._countSpans) {
        const n = this._counts.get(code) ?? 0;
        const text = n.toLocaleString('en-US');
        if (span.textContent !== text) { span.textContent = text; span.title = this._countTitle(n); }
      }
      return;
    }
    this._listPress.run(() => this._render());
  }

  /** What decides which rows the list holds: the codes, the unclassified hint and its next step. */
  private _rowShape(): string {
    return `${this._presentCodes().join(',')}|${this._majorityUnclassified()}|${this._hasChannel}|${this.classifyOffer()?.kind ?? ''}`;
  }

  /**
   * Codes 0 (never classified) and 1 (unclassified) holding more than half the
   * counted points of the file's own classes: the "nothing is classified yet"
   * case. Derived and cleared codes are not the file's, so they never qualify.
   */
  private _majorityUnclassified(): boolean {
    if (this._prov !== 'source') return false;
    let total = 0;
    for (const [, n] of this._counts) total += n;
    const unclassified = (this._counts.get(0) ?? 0) + (this._counts.get(1) ?? 0);
    return total > 0 && unclassified * 2 > total;
  }

  /**
   * Replace the per-class counts after an IN-PLACE class edit (lasso / polygon
   * reclassify, class swap, and their undo/redo). The counts the panel showed
   * describe a classification that no longer exists.
   *
   * Unlike {@link setClasses} this keeps the visibility state, the derived /
   * streaming / sampled captions and the sample basis: the user's own edit is
   * no reason to clear the class filter they set before it, and the counts are
   * still scoped to the same loaded sample. Unlike {@link mergeClasses} it
   * replaces rather than accumulates, because an edit MOVES points between
   * classes instead of adding new ones. Does NOT emit `onChange`: visibility
   * is untouched.
   */
  replaceCounts(counts: Map<number, number>, heldDigest?: number, scan?: string): void {
    this._counts = new Map(counts);
    this._heldDigest = heldDigest;
    // The edited scan keys the run's caption: a redo after the legend emptied
    // (undo of a first Auto-classify) finds the caption the run wrote.
    if (scan !== undefined) this._scan = scan;
    if (this._presentCodes().length > 0) this._hasChannel = true;
    this._render();
  }

  /** Whether the panel currently has any class rows to show. */
  hasClasses(): boolean {
    return this._hasChannel;
  }

  /** The loaded scan the legend was filled for, by id; undefined for a stream, and with no scan open. */
  layerShown(): string | undefined {
    return this._scan;
  }

  /**
   * Present class codes (count > 0), ascending — the public view of the
   * legend's class roster. Used to derive a `ClassScope` for exported /
   * copied surfaces (the scope needs the total number of present classes,
   * which only the legend tracks for streaming scans). Mirrors the internal
   * {@link _presentCodes}.
   */
  presentCodes(): number[] {
    return this._presentCodes();
  }

  /**
   * Read-only roster for compact surfaces: each present class with its name,
   * share of the counted points (0 to 100) and legend colour. Same counts and
   * names the legend rows use; nothing here changes a class or its visibility.
   */
  classSummary(): { code: number; name: string; share: number; color: [number, number, number] }[] {
    const codes = this._presentCodes();
    // Shares come from the pre-reduction counts while the classes are unedited,
    // else from the loaded points (classShareBasis.ts); the rows stay the loaded codes.
    const basis = classShareBasis(this._counts, this._held, this._shareBasisSample(), this._heldDigest);
    return codes.map((code) => ({
      code,
      name: classificationLabel(code, this._pointFormat),
      share: basis.total > 0 ? ((basis.counts.get(code) ?? 0) / basis.total) * 100 : 0,
      color: classColor(code) as [number, number, number],
    }));
  }

  /**
   * What the shares in {@link classSummary} are of, as a caption; null when the
   * whole file is loaded. A streamed scan's shares are over the decoded nodes,
   * which change with the view, so they never read as the file's composition.
   */
  shareNote(): string | null {
    if (this._streaming) return STREAMED_SHARE_NOTE;
    const phrase = classShareBasis(this._counts, this._held, this._shareBasisSample(), this._heldDigest).phrase;
    return phrase ? `Shares of ${phrase}.` : null;
  }

  /** The load's histogram while the held codes are the source's, else none. */
  private _shareBasisSample(): ClassSample | undefined {
    return this._sourceCodes ? this._shareSample : undefined;
  }

  /** Present class codes (count > 0), ascending. */
  private _presentCodes(): number[] {
    const codes: number[] = [];
    for (const [code, n] of this._counts) {
      if (n > 0) codes.push(code);
    }
    return codes.sort((a, b) => a - b);
  }

  /** Notify the host that the visibility state changed. */
  private _emit(): void {
    this._onChange?.(this._visibility);
  }

  /** Rebuild the list, banner, and empty state from the current model. */
  private _render(): void {
    this.refreshFrameStale();
    this.refreshEditableCopy();
    this._listPress.cancel();
    this._countSpans.clear();
    this._renderedShape = this._rowShape();
    const codes = this._presentCodes();

    // Empty / disabled state: no classification channel on this cloud. The
    // footer acts on class rows, so it goes too; the line says what
    // Auto-classify can do only where it can run.
    this._emptyLine.classList.toggle('olv-hidden', !this._actions || this._streaming);
    this._footer.classList.toggle('olv-hidden', codes.length === 0);
    if (codes.length === 0) {
      this._list.replaceChildren();
      this._list.classList.add('olv-hidden');
      this._empty.classList.remove('olv-hidden');
      this._banner.classList.add('olv-hidden');
      this._showAllBtn.disabled = true;
      return;
    }
    this._empty.classList.add('olv-hidden');
    this._list.classList.remove('olv-hidden');

    // Solo only means something when there's more than one class to isolate
    // FROM — with a single class, "Solo" would just flip the panel into a
    // filtered state with no visible change, so it's disabled.
    const soloUseful = codes.length > 1;
    // The class shown on its own, whose Solo reads as pressed.
    const visible = codes.filter((c) => this._visibility.isVisible(c));
    const soloed = soloUseful && visible.length === 1 ? visible[0] : undefined;
    // Codes 0 and 1 dominating the file is the common "nothing is classified
    // yet" case; say where the missing canopy and buildings actually are, under
    // the last of the two, and offer the run that would find them.
    const hintAfter = (this._counts.get(1) ?? 0) > 0 ? 1 : 0;
    const majorityUnclassified = this._majorityUnclassified();
    const offer = this.classifyOffer();
    const children: HTMLElement[] = [];
    for (const code of codes) {
      children.push(this._row(code, soloUseful, code === soloed));
      if (code === hintAfter && majorityUnclassified) {
        children.push(el('p', { className: 'olv-cl-row-hint', text: UNCLASSIFIED_MAJORITY_HINT }));
        if (offer) {
          const act = el('button', {
            className: 'olv-cl-hint-action',
            type: 'button',
            text: offer.kind === 'auto' ? 'Auto-classify these points' : FILL_UNCLASSIFIED_NAME,
            title: offer.kind === 'auto'
              ? 'Estimate ground, vegetation and buildings for this scan. The result is labelled derived.'
              : "Classify only the unclassified points, and keep the file's own classes.",
          });
          act.addEventListener('click', () => offer.run());
          children.push(act);
        }
      }
    }
    this._list.replaceChildren(...children);

    // Persistent banner — only while a filter is active.
    if (this._visibility.isFiltered()) {
      const shown = codes.filter((c) => this._visibility.isVisible(c)).length;
      const text = `Filtered: showing ${shown} of ${codes.length} classes`;
      this._banner.textContent = text;
      this._banner.classList.remove('olv-hidden');
      if (text !== this._bannerAnnounced) {
        announce(text);
        this._bannerAnnounced = text;
      }
    } else {
      this._banner.classList.add('olv-hidden');
      this._bannerAnnounced = null;
    }

    this._showAllBtn.disabled = !this._visibility.isFiltered();
  }

  /** Build one class row: swatch · name · count · solo · checkbox. */
  private _row(code: number, soloUseful = true, soloed = false): HTMLElement {
    const on = this._visibility.isVisible(code);
    const name = classificationLabel(code, this._pointFormat);

    const swatch = el('span', { className: 'olv-cl-swatch' });
    const [r, g, b] = classColor(code);
    swatch.style.background = `rgb(${r}, ${g}, ${b})`;

    const label = el('span', { className: 'olv-cl-name', text: name, title: name });

    const n = this._counts.get(code) ?? 0;
    const count = el('span', {
      className: 'olv-cl-count',
      text: n.toLocaleString('en-US'),
      title: this._countTitle(n),
    });
    this._countSpans.set(code, count);

    // Solo — isolate this one class. ClassVisibility.isolate hides every other
    // code, so any later-arriving class stays hidden until the user shows all.
    // On the soloed class it reads as pressed, and a second press shows all.
    const solo = iconButton({
      className: 'olv-cl-solo olv-cl-solo-ico',
      unsafeHtml: ICON_SOLO + '<span class="olv-cl-solo-label">Solo</span>',
      title: !soloUseful ? 'Only one class, so there is nothing to isolate it from' : soloed ? 'Show all classes again' : `Show only ${name}`,
      // A toggle keeps one name; aria-pressed says whether it is on.
      ariaLabel: `Show only ${name}`,
      ariaPressed: soloed,
      disabled: !soloUseful,
      onClick: () => {
        solo.blur();
        if (soloed) this._visibility.showAll();
        else this._visibility.isolate(code);
        this._render();
        this._emit();
      },
    });

    const check = el('input', {
      className: 'olv-cl-check',
      type: 'checkbox',
      ariaLabel: `Show ${name}`,
    }) as HTMLInputElement;
    check.checked = on;
    check.addEventListener('change', () => {
      this._visibility.setVisible(code, check.checked);
      this._render();
      this._emit();
    });

    // One label holds the checkbox, swatch and name, so a press on the name
    // toggles the class too. Solo stays outside it: it is its own control.
    const row = el('div', { className: `olv-cl-row${on ? '' : ' is-hidden'}` }, [
      el('label', { className: 'olv-cl-toggle' }, [el('span', { className: 'olv-check-hit' }, [check]), swatch, label]),
      count,
      solo,
    ]);
    return row;
  }
}
