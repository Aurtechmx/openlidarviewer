/**
 * surveyAreaSearch.ts: the 3DEP tiles of the public catalogue that meet an
 * area, by its outline and by acquisition date.
 *
 * The catalogue is sent a bounding box, the dates and the collection name. The
 * outline stays here: each tile the catalogue returns is compared with it on
 * this device, by {@link relatePolygons}. A tile that states no usable outline
 * is listed as unconfirmed when its bounding box meets the area.
 *
 * Pure of the DOM. The network is reached only through {@link searchSurveys}.
 */
import { planePolygon, relatePolygons, type PlanePolygon, type PlaneRing } from '../../geo/polygonRelation';
import { PC_COLLECTION_3DEP_COPC, searchAllByBbox, type BboxWGS84, type PcStacItem } from './planetaryComputer';
import { acquiredIn, acquisitionOf, type Acquisition, type DayRange } from './surveyDates';

/** The area searched for. Its outline never leaves this module's callers. */
export interface SurveyArea {
  readonly name: string;
  /** Vertices of the outline, without the closing one. */
  readonly vertices: number;
  /** The outline as longitude and latitude, for drawing it. */
  readonly ring: PlaneRing;
  readonly outline: PlanePolygon;
  /** The box sent to the catalogue: the outline's extent, widened outward to {@link BOX_DECIMALS} decimals. */
  readonly bbox: BboxWGS84;
  /** What qualifies the outline's position, or null. */
  readonly caveat: string | null;
}

/** Why an area cannot be searched for, with a code that stays the same when the sentence changes. */
export interface AreaRefusal {
  readonly code: 'area.missing' | 'budget.exceeded' | 'frame.unsupported' | 'geometry.invalid' | 'source.ambiguous' | 'source.mismatch' | 'source.missing' | 'source.unreadable';
  readonly refusal: string;
}

export interface SurveyQuery {
  readonly area: SurveyArea;
  readonly dates: DayRange;
}

export type TileRelation = 'meets' | 'touches' | 'unconfirmed';

export interface SurveyMatch {
  readonly item: PcStacItem;
  readonly relation: TileRelation;
  /** Why the tile could not be compared; null unless unconfirmed. */
  readonly why: string | null;
  readonly acquired: Acquisition;
}

export interface SurveyCounts {
  readonly meets: number;
  readonly touches: number;
  readonly unconfirmed: number;
  /** Records that could not be read, or that belong to another collection. */
  readonly unreadable: number;
  /** Tiles inside the box sent but clear of the outline. */
  readonly outsideArea: number;
  readonly outsideDates: number;
  /** Listed tiles whose acquisition date is missing or cannot be read. */
  readonly undated: number;
}

export interface SurveySearchResult {
  /** Tiles that meet the area, then those that touch it, then the unconfirmed; newest first in each. */
  readonly matches: readonly SurveyMatch[];
  readonly counts: SurveyCounts;
  /** True only when every page was read and every record on them was readable. */
  readonly complete: boolean;
  readonly problem: string | null;
}

/** Decimals of a degree in the box sent: about a metre. */
export const BOX_DECIMALS = 5;
const STEP = 10 ** -BOX_DECIMALS;

/** The nearest value with {@link BOX_DECIMALS} decimals on the far side of `v`: `way` -1 is down, 1 is up. */
function outward(v: number, way: -1 | 1, limit: number): number {
  let r = Number(v.toFixed(BOX_DECIMALS));
  if (way < 0 ? r > v : r < v) r = Number((r + way * STEP).toFixed(BOX_DECIMALS));
  // "-0" reads as a mistake in the box.
  return (way < 0 ? Math.max(r, limit) : Math.min(r, limit)) + 0;
}

/** An area from an outline in WGS 84 longitude and latitude, or why it cannot be searched for. */
export function surveyArea(name: string, ring: PlaneRing, caveat: string | null = null): SurveyArea | AreaRefusal {
  const no = (why: string, code: AreaRefusal['code'] = 'geometry.invalid'): AreaRefusal => ({ code, refusal: `${name} cannot be searched for: ${why}.` });
  if (ring.some(([lon, lat]) => !(Math.abs(lon) <= 180 && Math.abs(lat) <= 90))) {
    return no('its outline leaves longitude -180 to 180 or latitude -90 to 90');
  }
  if (ring.some(([lon], i) => Math.abs(lon - ring[(i + 1) % ring.length]![0]) >= 180)) {
    return no('its outline crosses 180 degrees of longitude, and an area on both sides of it is not supported', 'frame.unsupported');
  }
  const outline = planePolygon([ring]);
  if ('problem' in outline) return no(outline.problem);
  const [w, s, e, n] = outline.box;
  return { name, vertices: ring.length, ring, outline, caveat, bbox: [outward(w, -1, -180), outward(s, -1, -90), outward(e, 1, 180), outward(n, 1, 90)] };
}

/** What a search sends, as text for the screen: the same values {@link searchSurveys} puts in its requests. */
export function outgoing(q: SurveyQuery): { readonly collection: string; readonly bbox: string; readonly datetime: string | null } {
  return { collection: PC_COLLECTION_3DEP_COPC, bbox: q.area.bbox.join(','), datetime: q.dates.datetime };
}

const rectangle = (w: number, s: number, e: number, n: number): PlaneRing => [[w, s], [e, s], [e, n], [w, n]];

/** Whether the bounding box a tile states meets the outline. */
function boxMeets([w, s, e, n]: BboxWGS84, outline: PlanePolygon): boolean {
  const boxes = w <= e ? [rectangle(w, s, e, n)] : [rectangle(w, s, 180, n), rectangle(-180, s, e, n)];
  return boxes.some((box) => {
    const p = planePolygon([box]);
    // The half of a crossing box that has no width is no polygon and holds nothing.
    return !('problem' in p) && relatePolygons(outline, p) !== 'apart';
  });
}

/** How a tile lies to the outline, or null when it is clear of it. The bounding box decides only for a tile without a usable outline. */
function relationOf(item: PcStacItem, outline: PlanePolygon): { readonly relation: TileRelation; readonly why: string | null } | null {
  const unconfirmed = (why: string) => (boxMeets(item.bbox, outline) ? { relation: 'unconfirmed' as const, why } : null);
  if (item.bbox[0] > item.bbox[2]) return unconfirmed('its extent crosses 180 degrees of longitude');
  if (!item.footprint) return unconfirmed('it states no usable outline');
  let touches = false;
  let problem: string | null = null;
  for (const rings of item.footprint) {
    const part = planePolygon(rings);
    if ('problem' in part) { problem ??= part.problem; continue; }
    const r = relatePolygons(outline, part);
    // One part that meets the area settles it, whatever the others are.
    if (r === 'overlap') return { relation: 'meets', why: null };
    if (r === 'touch') touches = true;
  }
  const unsure = problem === null ? null : unconfirmed(`its outline cannot be used: ${problem}`);
  return unsure ?? (touches ? { relation: 'touches', why: null } : null);
}

/** Tiles compared before other work on the page gets a turn. */
const BATCH = 25;
const pause = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 0); });

/**
 * Ask the catalogue for the box and the dates, then keep the tiles that meet or
 * touch the outline and were acquired in the range. A tile with no readable
 * acquisition date is kept and counted. Throws when the first page fails and
 * when `signal` aborts.
 */
export async function searchSurveys(
  q: SurveyQuery,
  options: { readonly signal: AbortSignal; readonly onPage?: (pages: number, records: number) => void },
  fetcher: typeof fetch = fetch,
): Promise<SurveySearchResult> {
  const { signal, onPage } = options;
  const found = await searchAllByBbox({ bbox: q.area.bbox, limit: 50, signal, ...(q.dates.datetime === null ? {} : { datetime: q.dates.datetime }) }, fetcher, onPage);
  const matches: SurveyMatch[] = [];
  let foreign = 0, outsideArea = 0, outsideDates = 0;
  for (const [i, item] of found.items.entries()) {
    if (i % BATCH === BATCH - 1) await pause();
    signal.throwIfAborted();
    if (item.collection !== undefined && item.collection !== PC_COLLECTION_3DEP_COPC) { foreign++; continue; }
    const acquired = acquisitionOf(item.dates);
    if (acquired.kind === 'stated' && !acquiredIn(acquired, q.dates)) { outsideDates++; continue; }
    const r = relationOf(item, q.area.outline);
    if (r === null) { outsideArea++; continue; }
    matches.push({ item, acquired, ...r });
  }
  const count = (relation: TileRelation): number => matches.filter((m) => m.relation === relation).length;
  const when = (m: SurveyMatch): number => (m.acquired.kind === 'stated' ? m.acquired.to : -Infinity);
  const order: readonly TileRelation[] = ['meets', 'touches', 'unconfirmed'];
  const records = foreign === 1 ? 'record' : 'records';
  return {
    matches: order.flatMap((relation) => matches.filter((m) => m.relation === relation).sort((a, b) => (when(a) === when(b) ? 0 : when(b) - when(a)))),
    counts: {
      meets: count('meets'), touches: count('touches'), unconfirmed: count('unconfirmed'),
      unreadable: found.unreadable + foreign, outsideArea, outsideDates,
      undated: matches.filter((m) => m.acquired.kind !== 'stated').length,
    },
    complete: found.complete && foreign === 0,
    problem: found.problem ?? (foreign > 0 ? `${foreign} ${records} from another collection` : null),
  };
}
