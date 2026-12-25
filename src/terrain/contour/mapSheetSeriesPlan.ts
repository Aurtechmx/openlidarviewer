/**
 * mapSheetSeriesPlan.ts: the pages of a report series, worked out before any
 * page is drawn. Pure: no pdf-lib and no DOM.
 *
 * Each chosen item is looked up once and gets one page of its own, a map in
 * plan or a perspective view. Text that does not fit there goes to annex pages
 * after the item pages. A map's scale is the larger of its two ground-to-paper
 * ratios, rounded up as the single map sheet rounds it, so a map is never
 * cropped to keep a scale.
 */
import { conventionalScaleDenominator, type Box } from './mapSheetLayout';

/** Most items in one PDF. */
export const SERIES_MAX_ITEMS = 50;

/** Memory one PDF may take while it is made, when the device states no size of its own. */
export const SERIES_DEFAULT_BUDGET = 512 * 1024 * 1024;

/** A map in plan with a printed scale, or a perspective picture without one. */
export type SeriesDisplay = 'plan' | 'view';

/** What must be known of an item before it can have a page. */
export interface SeriesItemFacts {
  readonly id: string;
  readonly title: string;
  readonly display: SeriesDisplay;
  /** The scan the item belongs to, or null when it has none. */
  readonly source: string | null;
  /** Whether ground distances are known. A map in plan needs it. */
  readonly frame: 'verified' | 'unverified';
  /** Ground width and height of the map, in metres, with its padding; null for a view. */
  readonly extent: { readonly w: number; readonly h: number } | null;
  /** What was read of the scan, as the page states it. */
  readonly coverage: string | null;
}

export type SeriesScalePolicy =
  | { readonly kind: 'each' }
  | { readonly kind: 'common' }
  | { readonly kind: 'fixed'; readonly denominator: number };

type SeriesProblemCode =
  | 'selection.empty' | 'item.missing' | 'item.duplicate' | 'title.missing' | 'source.missing'
  | 'frame.unsupported' | 'extent.missing' | 'coverage.incomplete' | 'scale.invalid' | 'budget.exceeded' | 'text.overflow';

/** Why no series can be made. `id` is empty when it concerns the whole selection. */
export interface SeriesProblem {
  readonly id: string;
  readonly code: SeriesProblemCode;
  readonly message: string;
}

/** What a page must state besides its own content. */
export type SeriesDisclosure = 'evidence' | 'coverage' | 'unscaled' | 'scale-exception' | 'annex';

export interface PlannedSeriesItem {
  readonly id: string;
  readonly title: string;
  readonly display: SeriesDisplay;
  /** N of the printed 1:N; null for a view, which has no scale. */
  readonly denominator: number | null;
  readonly annexPages: number;
  /** The page its text continues on, or null when all of it fits. */
  readonly annexPage: number | null;
  readonly disclosures: readonly SeriesDisclosure[];
}

export interface SeriesPage {
  readonly number: number;
  readonly total: number;
  readonly kind: 'item' | 'annex' | 'method';
  /** Index into `items`; null on a method page. */
  readonly item: number | null;
  readonly part: number;
  readonly of: number;
}

export interface SeriesPlan {
  readonly items: readonly PlannedSeriesItem[];
  readonly pages: readonly SeriesPage[];
  /** Maps that do not fit at the set scale, and the scale each is printed at. */
  readonly exceptions: ReadonlyArray<{ readonly id: string; readonly title: string; readonly denominator: number }>;
  /** The smallest supported scale every map fits at; null with no map. */
  readonly revisedDenominator: number | null;
  readonly estimatedBytes: number;
}

export type SeriesPlanOutcome =
  | { readonly ok: true; readonly plan: SeriesPlan }
  | { readonly ok: false; readonly problems: readonly SeriesProblem[] };

export interface SeriesPlanSpec {
  /** Chosen IDs, in page order. */
  readonly selected: readonly string[];
  /** Everything that can be chosen, as it stood when the choice opened. */
  readonly held: readonly SeriesItemFacts[];
  /** The map window on the page, points. */
  readonly printable: { readonly w: number; readonly h: number };
  readonly policy: SeriesScalePolicy;
  /** Pixels of the largest picture on a page. */
  readonly rasterPx: { readonly w: number; readonly h: number };
  readonly budgetBytes: number;
  /** Annex pages an item's text needs at its scale. */
  readonly annexPagesOf: (id: string, denominator: number | null) => number;
  readonly methodPages: number;
}

const METRES_PER_POINT = 0.0254 / 72;

/** N of the 1:N at which `extent` metres just fit `printable` points: the larger of the two ratios. */
export function requiredDenominator(extent: { readonly w: number; readonly h: number }, printable: { readonly w: number; readonly h: number }): number {
  return Math.max(extent.w / (printable.w * METRES_PER_POINT), extent.h / (printable.h * METRES_PER_POINT));
}

/** `box` with a tenth of its longer side added on every side, and no side shorter than `minSide`. */
export function padExtent(box: Box, minSide: number): Box {
  const w = box.maxX - box.minX, h = box.maxY - box.minY;
  const pad = 0.1 * Math.max(w, h);
  const px = Math.max(pad, (minSide - w) / 2), py = Math.max(pad, (minSide - h) / 2);
  return { minX: box.minX - px, minY: box.minY - py, maxX: box.maxX + px, maxY: box.maxY + py };
}

/** Bytes kept per pixel of a placed picture, once in the document and once in the saved file. */
const KEPT_PER_PX: Readonly<Record<SeriesDisplay, number>> = { plan: 3, view: 2 };
/** Bytes per pixel while one picture is drawn, read back and packed. */
const WORK_PER_PX = 12;
/** The document, its fonts and its line work, per series and per page. */
const FIXED_BYTES = 24 * 1024 * 1024;
const PAGE_BYTES = 512 * 1024;

/** Memory a series of these pages is expected to take at its peak. */
export function estimateSeriesBytes(displays: readonly SeriesDisplay[], px: { readonly w: number; readonly h: number }): number {
  const area = px.w * px.h;
  return FIXED_BYTES + area * WORK_PER_PX + displays.reduce((sum, d) => sum + PAGE_BYTES + area * KEPT_PER_PX[d], 0);
}

function itemProblem(f: SeriesItemFacts): SeriesProblem | null {
  const no = (code: SeriesProblemCode, message: string): SeriesProblem => ({ id: f.id, code, message });
  if (f.title.trim() === '') return no('title.missing', 'An item has no title. Give it one, or leave it out.');
  if (!f.source) return no('source.missing', `"${f.title}" names no open scan.`);
  if (f.display === 'plan' && f.frame !== 'verified') return no('frame.unsupported', `"${f.title}" cannot be drawn to scale: the scan's ground units are not known.`);
  if (f.coverage === null) return no('coverage.incomplete', `What was read of the scan is not recorded for "${f.title}".`);
  if (f.display === 'view') return null;
  const e = f.extent;
  if (!e || !(e.w > 0 && e.h > 0 && Number.isFinite(e.w) && Number.isFinite(e.h))) return no('extent.missing', `"${f.title}" has no extent to map.`);
  return null;
}

/** The pages of a series, or every reason it cannot be made. */
export function planSeries(spec: SeriesPlanSpec): SeriesPlanOutcome {
  const whole = (code: SeriesProblemCode, message: string): SeriesPlanOutcome => ({ ok: false, problems: [{ id: '', code, message }] });
  if (spec.selected.length === 0) return whole('selection.empty', 'Choose at least one item.');
  if (spec.selected.length > SERIES_MAX_ITEMS) {
    return whole('budget.exceeded', `${spec.selected.length} items are chosen. One PDF holds up to ${SERIES_MAX_ITEMS}. Choose ${SERIES_MAX_ITEMS} items or fewer.`);
  }
  if (spec.policy.kind === 'fixed' && !(Number.isFinite(spec.policy.denominator) && spec.policy.denominator >= 1)) {
    return whole('scale.invalid', 'Type the scale as a number of 1 or more, such as 500 for 1:500.');
  }

  const held = new Map(spec.held.map((f) => [f.id, f]));
  const seen = new Set<string>();
  const problems: SeriesProblem[] = [];
  const facts: SeriesItemFacts[] = [];
  for (const id of spec.selected) {
    const f = held.get(id);
    if (!f) { problems.push({ id, code: 'item.missing', message: `The item "${id}" is not in the list. Remove it and choose again.` }); continue; }
    if (seen.has(id)) { problems.push({ id, code: 'item.duplicate', message: `"${f.title}" is chosen twice.` }); continue; }
    seen.add(id);
    const problem = itemProblem(f);
    if (problem) problems.push(problem); else facts.push(f);
  }
  if (problems.length > 0) return { ok: false, problems };

  const estimatedBytes = estimateSeriesBytes(facts.map((f) => f.display), spec.rasterPx);
  if (estimatedBytes > spec.budgetBytes) {
    let n = facts.length;
    while (n > 0 && estimateSeriesBytes(facts.slice(0, n).map((f) => f.display), spec.rasterPx) > spec.budgetBytes) n--;
    const mib = (b: number): string => `${Math.ceil(b / 1048576).toLocaleString('en-US')} MiB`;
    return whole('budget.exceeded', `This series would need about ${mib(estimatedBytes)} of memory, over the ${mib(spec.budgetBytes)} set for this device. `
      + (n > 0 ? `Choose ${n} ${n === 1 ? 'item' : 'items'} or fewer, or a smaller paper.` : 'Choose a smaller paper.'));
  }

  const needed = facts.map((f) => (f.display === 'plan' ? conventionalScaleDenominator(requiredDenominator(f.extent!, spec.printable)) : null));
  const maps = needed.filter((n): n is number => n !== null);
  const revisedDenominator = maps.length > 0 ? Math.max(...maps) : null;
  const { policy } = spec;
  const denominators = needed.map((n) => {
    if (n === null || policy.kind === 'each') return n;
    if (policy.kind === 'common') return revisedDenominator;
    return Math.max(n, policy.denominator);
  });
  const exceptions = policy.kind === 'fixed'
    ? facts.flatMap((f, i) => (needed[i] !== null && needed[i]! > policy.denominator ? [{ id: f.id, title: f.title, denominator: needed[i]! }] : []))
    : [];

  const annex = facts.map((f, i) => spec.annexPagesOf(f.id, denominators[i]!));
  const total = facts.length + annex.reduce((a, n) => a + n, 0) + spec.methodPages;
  const pages: SeriesPage[] = facts.map((_, item) => ({ number: item + 1, total, kind: 'item', item, part: 1, of: 1 }));
  const run = (kind: 'annex' | 'method', item: number | null, of: number): number | null => {
    const first = pages.length + 1;
    for (let part = 1; part <= of; part++) pages.push({ number: pages.length + 1, total, kind, item, part, of });
    return of > 0 ? first : null;
  };
  const items = facts.map((f, i): PlannedSeriesItem => ({
    id: f.id, title: f.title, display: f.display, denominator: denominators[i]!, annexPages: annex[i]!, annexPage: run('annex', i, annex[i]!),
    disclosures: [
      'evidence', 'coverage',
      ...(f.display === 'view' ? ['unscaled' as const] : []),
      ...(exceptions.some((e) => e.id === f.id) ? ['scale-exception' as const] : []),
      ...(annex[i]! > 0 ? ['annex' as const] : []),
    ],
  }));
  run('method', null, spec.methodPages);
  return { ok: true, plan: { items, pages, exceptions, revisedDenominator, estimatedBytes } };
}
