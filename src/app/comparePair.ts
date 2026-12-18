/**
 * Before/after pair selection and run guarding for the two-epoch elevation
 * comparison. The comparison math lives in `terrain/change`; this module only
 * decides WHICH two loaded clouds are compared and whether a finished run may
 * still publish its result.
 */
import type { EpochComparison } from '../terrain/change/compareDtms';
import type { StableGroundCheck } from '../terrain/change/stableGround';
import type { AcquisitionOrder } from '../terrain/change/acquisitionOrder';

export interface CompareChoice {
  readonly id: string;
  readonly name: string;
  /** Whole-file SHA-256 of the scan's source (hex), once it has been computed. */
  readonly sha256?: string | null;
}

/** Lower-case hex of a SHA-256, with any `sha256:` prefix removed; null when it is not one. */
export function sha256Hex(digest: string | null | undefined): string | null {
  const hex = (digest ?? '').replace(/^sha256:/i, '').toLowerCase();
  return /^[0-9a-f]{64}$/.test(hex) ? hex : null;
}

/** The shortest prefix length (8 or more) that tells every distinct digest apart. */
export function distinctPrefixLength(hexes: readonly string[], min = 8): number {
  const unique = [...new Set(hexes)];
  for (let n = min; n < 64; n++) if (new Set(unique.map((h) => h.slice(0, n))).size === unique.length) return n;
  return 64;
}

export const fileBase = (name: string): string => name.split(/[\\/]/).pop() ?? name;

/**
 * Picker labels for the loaded clouds. A file name shared by two or more clouds
 * gets a suffix: a prefix of its whole-file SHA-256, lengthened until the
 * same-named clouds differ, or, while a digest is pending (or two clouds hold
 * the same bytes), its place among them in load order, e.g. "tile.las (2)".
 */
export function compareChoiceLabels(choices: readonly CompareChoice[]): Map<string, string> {
  const groups = new Map<string, CompareChoice[]>();
  for (const c of choices) groups.set(fileBase(c.name), [...(groups.get(fileBase(c.name)) ?? []), c]);
  const labels = new Map<string, string>();
  for (const group of groups.values()) {
    if (group.length < 2) { labels.set(group[0].id, group[0].name); continue; }
    const hexes = group.map((c) => sha256Hex(c.sha256));
    const unique = hexes.filter((h): h is string => h !== null && hexes.indexOf(h) === hexes.lastIndexOf(h));
    const n = distinctPrefixLength(unique);
    group.forEach((c, i) => {
      const h = hexes[i];
      labels.set(c.id, `${c.name} (${h && unique.includes(h) ? `sha256 ${h.slice(0, n)}` : i + 1})`);
    });
  }
  return labels;
}

export interface ComparePairSelection {
  readonly before: string | null;
  readonly after: string | null;
}

export type ComparePairResolution =
  | { readonly ok: true; readonly beforeId: string; readonly afterId: string }
  | { readonly ok: false; readonly message: string };

export const COMPARE_NEEDS_TWO =
  'Compare needs two clouds, a before and an after. Load another scan of the same area, then choose Compare elevation again.';
export const COMPARE_SAME_CLOUD =
  'Before and After are the same cloud. Choose a different cloud for one of them.';

/**
 * Resolve the pair to compare. A selection that names a cloud no longer loaded
 * falls back to load order (first = before, second = after), so two clouds with
 * no explicit choice compare exactly as before.
 */
const NO_SELECTION: ComparePairSelection = { before: null, after: null };

export function resolveComparePair(
  ids: readonly string[],
  selection: ComparePairSelection = NO_SELECTION,
): ComparePairResolution {
  if (ids.length < 2) return { ok: false, message: COMPARE_NEEDS_TWO };
  const pick = (id: string | null, fallback: string): string =>
    id !== null && ids.includes(id) ? id : fallback;
  const beforeId = pick(selection.before, ids[0]);
  const afterId = pick(selection.after, ids[1]);
  if (beforeId === afterId) return { ok: false, message: COMPARE_SAME_CLOUD };
  return { ok: true, beforeId, afterId };
}

/**
 * Each run takes a token and a snapshot of the two layers it read. A run may
 * publish only while its token is the latest and both layers are still the
 * same loaded objects, so an older run never overwrites a newer one and a run
 * whose layer was removed or replaced is dropped.
 */
export class CompareRunGuard<T> {
  private _token = 0;

  begin(ids: readonly [string, string], lookup: (id: string) => T | undefined): () => boolean {
    const token = ++this._token;
    const snapshot = ids.map((id) => lookup(id));
    return () =>
      token === this._token &&
      ids.every((id, i) => snapshot[i] !== undefined && lookup(id) === snapshot[i]);
  }

  /** The token of the most recent run. */
  get token(): number {
    return this._token;
  }

  /** Retire any run in flight (its result will be dropped). */
  invalidate(): void {
    this._token++;
  }
}

export type CompareRunStart =
  | { readonly ok: true; readonly beforeId: string; readonly afterId: string; readonly current: () => boolean }
  | { readonly ok: false; readonly message: string };

/**
 * Resolve the pair, then open a guarded run over it. A refused pair also
 * retires any run in flight. When a run is dropped while it is still the
 * latest (its own cloud was removed or replaced), `onOrphaned` runs once so
 * the caller can clear the run's status line; a run replaced by a newer one
 * leaves the status to that run.
 */
export function beginCompareRun<T>(
  guard: CompareRunGuard<T>,
  ids: readonly string[],
  selection: ComparePairSelection,
  lookup: (id: string) => T | undefined,
  onOrphaned: () => void = () => {},
): CompareRunStart {
  const pair = resolveComparePair(ids, selection);
  if (!pair.ok) {
    guard.invalidate();
    return pair;
  }
  const live = guard.begin([pair.beforeId, pair.afterId], lookup);
  const token = guard.token;
  let orphanHandled = false;
  const current = (): boolean => {
    if (live()) return true;
    if (!orphanHandled && guard.token === token) {
      orphanHandled = true;
      onOrphaned();
    }
    return false;
  };
  return { ...pair, current };
}

export interface ComparePairPicker {
  readonly element: HTMLElement;
  setChoices(choices: readonly CompareChoice[]): void;
  selection(): ComparePairSelection;
  /** Called when the user changes the Before or After selection. */
  onChange(cb: () => void): void;
}

/** One scan a finished comparison was computed from. */
export interface CompareParticipant {
  /** Viewer id the scan had when compared. */
  readonly viewerId: string;
  /** Stable layer id, or null when none was bound. */
  readonly stableId: string | null;
  /** The loaded layer object, so a replaced scan in the same slot does not match. */
  readonly layer: unknown;
  /** The layer's resolved CRS and class-edit state when compared; absent when the host states none. */
  readonly inputKey?: string;
}

/**
 * True while a finished comparison still describes the pair the panel names:
 * the selection resolves to the same two viewer ids, and both are still the
 * same loaded layers with the same stable ids and the same inputs. Anything
 * else (a pair change, a participant closed or replaced, its CRS reassigned or
 * its classes edited) makes the result stale.
 */
export function compareResultCurrent(
  held: { readonly before: CompareParticipant; readonly after: CompareParticipant },
  ids: readonly string[],
  selection: ComparePairSelection,
  lookup: (id: string) => unknown,
  stableIdFor: (id: string) => string | null,
  inputKeyFor?: (id: string) => string,
): boolean {
  const pair = resolveComparePair(ids, selection);
  if (!pair.ok || pair.beforeId !== held.before.viewerId || pair.afterId !== held.after.viewerId) return false;
  return [held.before, held.after].every(
    (p) => ids.includes(p.viewerId) && lookup(p.viewerId) === p.layer && stableIdFor(p.viewerId) === p.stableId && inputKeyFor?.(p.viewerId) === p.inputKey,
  );
}

/** Before and After selectors over the loaded clouds. Text is set with textContent only. */
export function createComparePairPicker(doc: Document = document): ComparePairPicker {
  const root = doc.createElement('div');
  root.className = 'olv-compare-pair';
  root.style.display = 'none';
  const make = (label: string, cls: string): HTMLSelectElement => {
    const wrap = doc.createElement('label');
    wrap.className = 'olv-compare-pair-field';
    const text = doc.createElement('span');
    text.textContent = label;
    const select = doc.createElement('select');
    select.className = cls;
    wrap.append(text, select);
    root.append(wrap);
    return select;
  };
  const before = make('Before', 'olv-compare-before');
  const after = make('After', 'olv-compare-after');
  const listeners: (() => void)[] = [];
  for (const s of [before, after]) s.addEventListener('change', () => listeners.forEach((cb) => cb()));

  const fill = (select: HTMLSelectElement, choices: readonly CompareChoice[], keep: string, fallback: string): void => {
    const labels = compareChoiceLabels(choices);
    select.replaceChildren(
      ...choices.map((c) => {
        const o = doc.createElement('option');
        o.value = c.id;
        o.textContent = labels.get(c.id) ?? c.name;
        return o;
      }),
    );
    select.value = choices.some((c) => c.id === keep) ? keep : fallback;
  };

  return {
    element: root,
    setChoices(choices) {
      root.style.display = choices.length >= 2 ? '' : 'none';
      if (choices.length < 2) {
        before.replaceChildren();
        after.replaceChildren();
        return;
      }
      fill(before, choices, before.value, choices[0].id);
      fill(after, choices, after.value, choices[1].id);
    },
    selection() {
      return { before: before.value || null, after: after.value || null };
    },
    onChange(cb) {
      listeners.push(cb);
    },
  };
}

/** A finished difference raster, bound to the two scans it was computed from. */
export interface HeldDifference {
  readonly stem: string;
  readonly asc: () => string;
  /** Companion files downloaded with the grid, as filename suffix + text. */
  readonly sidecars?: readonly { readonly suffix: string; readonly text: string }[];
  readonly before: CompareParticipant;
  readonly after: CompareParticipant;
  /** The run's result, for a review package's comparison section. */
  readonly comparison?: {
    readonly cmp: EpochComparison;
    readonly horizontalUnitToMetres: number;
    readonly resultLines: readonly string[];
    /** The diagnostic stable-ground check, when the run had a Keep-inside clip box. */
    readonly stableGround?: StableGroundCheck;
    /** Each scan's recording dates from its point times, and whether Before was recorded first. */
    readonly acquisitionOrder?: AcquisitionOrder;
  };
}

export interface CompareDifferenceDeps {
  readonly slot: { lastDifference: HeldDifference | null };
  readonly ids: () => readonly string[];
  readonly selection: () => ComparePairSelection;
  readonly lookup: (id: string) => unknown;
  readonly stableIdFor: (id: string) => string | null;
  /** See {@link CompareParticipant.inputKey}. */
  readonly inputKeyFor?: (id: string) => string;
  readonly setDifferenceAvailable: (on: boolean) => void;
  readonly setCompareResult: (lines: readonly string[]) => void;
  /** Retire the run in flight, so a run on a pair no longer named never publishes. */
  readonly retireRun?: () => void;
}

/** Shown in place of a comparison whose scans' coordinate system or classes changed. */
export const COMPARE_INPUTS_CHANGED = 'The comparison was cleared: the coordinate system or the classes of a compared scan changed. Compare again.';

/**
 * Binds the shown comparison and its difference raster to the pair they were
 * computed from, and drops both (the download button and the result text too)
 * once the panel names another pair or a participating scan is closed or
 * replaced. Restoring the pair does not bring them back.
 */
export function createCompareDifference(deps: CompareDifferenceDeps) {
  const participant = (viewerId: string, layer: unknown): CompareParticipant => ({ viewerId, stableId: deps.stableIdFor(viewerId), layer, inputKey: deps.inputKeyFor?.(viewerId) });
  // The pair whose result the panel shows, from the start of its run.
  let shown: { before: CompareParticipant; after: CompareParticipant } | null = null;
  return {
    /** A run starts on this pair: forget any earlier difference. */
    begin(ids: readonly [string, string], before: unknown, after: unknown): void {
      deps.slot.lastDifference = null;
      shown = { before: participant(ids[0], before), after: participant(ids[1], after) };
    },
    /** The run's difference raster is ready to download. */
    hold(file: Omit<HeldDifference, 'before' | 'after'>): void {
      if (shown) deps.slot.lastDifference = { ...file, ...shown };
    },
    /** Whether the shown result was computed on this scan. */
    involves(viewerId: string): boolean {
      return !!shown && (shown.before.viewerId === viewerId || shown.after.viewerId === viewerId);
    },
    /** The held difference while it is current; a stale one is dropped first. */
    current(): HeldDifference | null {
      this.dropStale();
      return deps.slot.lastDifference;
    },
    dropStale(): void {
      if (!shown || compareResultCurrent(shown, deps.ids(), deps.selection(), deps.lookup, deps.stableIdFor, deps.inputKeyFor)) return;
      // The pair is still there and named: what the comparison read of it changed.
      const inputsChanged = compareResultCurrent(shown, deps.ids(), deps.selection(), deps.lookup, deps.stableIdFor, (id) => [shown!.before, shown!.after].find((p) => p.viewerId === id)?.inputKey ?? '');
      shown = null;
      deps.retireRun?.();
      deps.slot.lastDifference = null;
      deps.setDifferenceAvailable(false);
      deps.setCompareResult(inputsChanged ? [COMPARE_INPUTS_CHANGED] : []);
    },
    /** Download the held difference as an ESRI ASCII grid. */
    download(downloadText: (filename: string, text: string) => void): void {
      const held = this.current();
      if (!held) return;
      downloadText(`${held.stem}.asc`, held.asc());
      for (const side of held.sidecars ?? []) downloadText(`${held.stem}${side.suffix}`, side.text);
    },
  };
}
