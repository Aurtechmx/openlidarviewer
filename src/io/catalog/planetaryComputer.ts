/**
 * planetaryComputer.ts
 *
 * Lazy-loaded STAC client for Microsoft Planetary Computer's public
 * `3dep-lidar-copc` catalog. Backs the v0.3.6 "Find LiDAR by location"
 * affordance below the curated dropdown.
 *
 * Inspired by `opengeos/maplibre-gl-usgs-lidar`'s STAC search path —
 * minus its MapLibre + basemap dependencies (we don't need a basemap to
 * search by bbox). The endpoint, query shape and proj-metadata short-
 * circuit are the directly-borrowed ideas.
 *
 * The client is intentionally tiny:
 *
 *   • `searchByBbox` — one fetch against the public STAC `/search`
 *     endpoint, GeoJSON FeatureCollection in, normalised PcStacItem[]
 *     out. Aborts cleanly via the optional `signal`.
 *   • `searchByLatLon` — wraps `searchByBbox` with a small radius so
 *     the UI can take a single point + zoom and get coverage.
 *   • `searchAllByBbox`: every page of a bbox search, up to 20, each item
 *     once, with whether all of it was read. The point search and the area
 *     search (`surveyAreaSearch.ts`) both read through it.
 *   • `pcStacItemToCrsHint`: extracts the asset or item EPSG code so
 *     the streaming pipeline can preset the CRS *before* the LAS VLR
 *     probe, cutting ~500-700 ms off CRS-resolved time for PC sources.
 *
 * Pure — no DOM, no three.js. Tests live in `tests/planetaryComputer.test.ts`.
 *
 * Privacy contract — the endpoint is a public, unauthenticated STAC API
 * hosted by Microsoft Planetary Computer. Requests are made on the
 * user's behalf: a bbox-scoped search of the public catalog, with dates when
 * the user gave any, and its next pages on the same server, and, when a
 * result is opened, a GET to the SAS `/sign` endpoint carrying that
 * asset's blob URL (`signAssetUrl`). No API key, no personal identifier. The user gates the request explicitly by
 * typing a location or choosing an area and pressing Search; `?notelemetry=1` suppresses the
 * surface entirely. No PII leaves the device.
 */

import { acquisitionOf, type StatedDates } from './surveyDates';

/**
 * Public STAC search endpoint. Free, no auth, CORS-enabled. Documented
 * at https://planetarycomputer.microsoft.com/docs/concepts/sas/.
 */
export const PLANETARY_COMPUTER_STAC = 'https://planetarycomputer.microsoft.com/api/stac/v1';
/**
 * SAS-signing endpoint. The STAC catalog returns bare Azure Blob URLs
 * that respond with HTTP 409 to direct range requests; Azure requires
 * a short-lived SAS token appended to the query string. The PC SAS API
 * mints one on demand from a public, unauthenticated endpoint and the
 * resulting URL is valid for ~1 hour — long enough for the streaming
 * pipeline to fetch every tile of a large COPC.
 *
 * Usage: GET `{PLANETARY_COMPUTER_SAS}/sign?href=<raw blob URL>`.
 * Response: `{ href: "<signed URL>", "msft:expiry": "<ISO timestamp>" }`.
 */
export const PLANETARY_COMPUTER_SAS = 'https://planetarycomputer.microsoft.com/api/sas/v1';
/** Collection id for USGS 3DEP LiDAR in COPC format. */
export const PC_COLLECTION_3DEP_COPC = '3dep-lidar-copc';

/**
 * One closed ring of lon/lat positions. Longitudes run continuously along the
 * ring: an item whose extent crosses 180° may hold values past ±180 so that no
 * edge jumps across it; otherwise each edge is the straight line its two
 * vertices state, however wide.
 */
export type FootprintRing = ReadonlyArray<readonly [number, number]>;
/** A polygon's exterior ring, then its holes. */
type FootprintPolygon = readonly FootprintRing[];

/**
 * `[west, south, east, north]` per the GeoJSON/STAC convention. West greater
 * than east means the box crosses 180° longitude (RFC 7946 §5.2).
 */
export type BboxWGS84 = readonly [number, number, number, number];

/**
 * One normalised STAC item — what the UI catalog row + streaming
 * dispatcher actually need. A superset of the maplibre-gl-usgs-lidar
 * plugin's shape; extra fields (`epsg`, `pointCount`) drive the CRS
 * short-circuit and the size budget hint.
 */
export interface PcStacItem {
  /** STAC item id (typically `<collection>-<date>-<tileid>`). */
  readonly id: string;
  /**
   * The format-specific source. For 3dep-lidar-copc this is always
   * `'copc'`; the field exists so the same shape will work the day we
   * add an EPT-backed STAC collection.
   */
  readonly source: 'copc' | 'ept';
  /** Asset URL (signed for read; works without an API key). */
  readonly assetUrl: string;
  /** WGS84 bbox of the asset's coverage, `[west, south, east, north]`. */
  readonly bbox: BboxWGS84;
  /** The survey's polygons in lon/lat, when the item states readable ones. */
  readonly footprint?: readonly FootprintPolygon[];
  /**
   * EPSG code the selected asset declares (`proj:code` or legacy `proj:epsg`),
   * falling back to the item's own declaration. Absent when neither declares
   * one, or when a declaration is malformed, names another authority, or
   * contradicts itself. Feeds the CRS short-circuit.
   */
  readonly epsg?: number;
  /** The capture as UTC instants in ISO form. Absent when the item states none, or one that cannot be read. */
  readonly datetime?: { readonly start: string; readonly end?: string };
  /** The collection the item says it is in. */
  readonly collection?: string;
  /** Every date the item states, as written; `datetime` above is read from these. */
  readonly dates?: StatedDates;
  /** Optional human-readable title (falls back to the id). */
  readonly title?: string;
  /** The point count, when the STAC item declares a whole number of points. */
  readonly pointCount?: number;
}

/** Parameters accepted by `searchByBbox` and `searchAllByBbox`. */
export interface PcSearchByBboxParams {
  readonly bbox: BboxWGS84;
  /** Max items to return (clamped 1..50). Default 12. */
  readonly limit?: number;
  /** Optional STAC item-datetime filter, e.g. `'2020-01-01/..'`. */
  readonly datetime?: string;
  /** Allow the caller to cancel an in-flight request. */
  readonly signal?: AbortSignal;
}

/** Parameters accepted by `searchByLatLon`. */
export interface PcSearchByLatLonParams {
  readonly lat: number;
  readonly lon: number;
  /** Half-side of the search square in degrees. Default 0.05° (~5.5 km). */
  readonly radiusDeg?: number;
  readonly limit?: number;
  readonly datetime?: string;
  readonly signal?: AbortSignal;
}

/** A descriptive error subclass so callers can `instanceof` it. */
export class PlanetaryComputerError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'PlanetaryComputerError';
    this.status = status;
  }
}

/**
 * Search the 3DEP LiDAR COPC catalog by WGS84 bbox. Throws on network
 * failure, non-2xx response, or unexpected payload shape — the UI layer
 * catches and surfaces a friendly message (the same path the URL field
 * already uses).
 *
 * The fetch path is the standard `fetch` API; the bbox is encoded into
 * the URL so any HTTP cache (CDN or service worker) can deduplicate.
 */
export async function searchByBbox(
  params: PcSearchByBboxParams,
  fetcher: typeof fetch = fetch,
): Promise<readonly PcStacItem[]> {
  return (await fetchPage(firstRequest(params), fetcher, params.signal)).items;
}

/** Pages read for one search before it stops and reports itself unfinished. */
export const MAX_SEARCH_PAGES = 20;

/** What a paged search found, and why it stopped early when it did. */
export interface PcSearchResult {
  readonly items: readonly PcStacItem[];
  /** True only when every page was read and every record on them was readable. */
  readonly complete: boolean;
  /** Why the search may be missing tiles; null when complete. */
  readonly problem: string | null;
}

/**
 * Every page of a search, following the provider's next links, each item once
 * by its collection and id. `onPage` is told the pages and items read so far.
 * Throws when the first page fails; a later failure keeps what was read and
 * says so. Throws on cancellation at any page.
 */
export async function searchAllByBbox(
  params: PcSearchByBboxParams,
  fetcher: typeof fetch = fetch,
  onPage?: (pages: number, items: number) => void,
): Promise<PcSearchResult & { readonly unreadable: number }> {
  const { signal } = params;
  const items = new Map<string, PcStacItem>();
  const seen = new Set<string>();
  let unreadable = 0;
  let problem: string | null = null;
  let request: PageRequest = firstRequest(params);
  for (let pages = 0; ; ) {
    if (signal?.aborted) throw signal.reason ?? new DOMException('Search cancelled', 'AbortError');
    const key = `${request.method} ${request.url} ${request.method === 'POST' ? JSON.stringify(request.body) : ''}`;
    if (seen.has(key)) { problem = 'the next-page link repeats a page'; break; }
    seen.add(key);
    let page: ResultPage;
    try {
      page = await fetchPage(request, fetcher, signal);
    } catch (err) {
      if (pages === 0 || signal?.aborted || (err as { name?: string })?.name === 'AbortError') throw err;
      problem = `page ${pages + 1} could not be read (${err instanceof Error ? err.message : String(err)})`;
      break;
    }
    pages++;
    unreadable += page.unreadable;
    for (const item of page.items) {
      const id = JSON.stringify([item.collection ?? PC_COLLECTION_3DEP_COPC, item.id]);
      if (!items.has(id)) items.set(id, item);
    }
    if (signal?.aborted) throw signal.reason ?? new DOMException('Search cancelled', 'AbortError');
    onPage?.(pages, items.size);
    const next = nextRequest(page.links, request);
    if (next === null) break;
    if (typeof next === 'string') { problem = next; break; }
    if (pages >= MAX_SEARCH_PAGES) { problem = `the search stopped after ${MAX_SEARCH_PAGES} pages`; break; }
    request = next;
  }
  if (problem === null && unreadable > 0) problem = `${unreadable} record${unreadable === 1 ? '' : 's'} could not be read`;
  return { items: [...items.values()], complete: problem === null, problem, unreadable };
}

interface PageRequest {
  readonly method: 'GET' | 'POST';
  readonly url: string;
  /** The search in body form: sent on a POST page, and what `merge` merges into. */
  readonly body: Readonly<Record<string, unknown>>;
  readonly first: boolean;
}

interface ResultPage {
  readonly items: readonly PcStacItem[];
  readonly unreadable: number;
  readonly links: unknown;
}

function firstRequest(params: PcSearchByBboxParams): PageRequest {
  const limit = clampInt(params.limit ?? 12, 1, 50);
  validateBbox(params.bbox);
  const url = new URL(`${PLANETARY_COMPUTER_STAC}/search`);
  url.searchParams.set('collections', PC_COLLECTION_3DEP_COPC);
  url.searchParams.set('bbox', params.bbox.join(','));
  url.searchParams.set('limit', String(limit));
  if (params.datetime) url.searchParams.set('datetime', params.datetime);
  const body = {
    collections: [PC_COLLECTION_3DEP_COPC], bbox: [...params.bbox], limit,
    ...(params.datetime ? { datetime: params.datetime } : {}),
  };
  return { method: 'GET', url: url.toString(), body, first: true };
}

/** The next page's request, null on the last page, or why the stated link cannot be followed. */
function nextRequest(links: unknown, from: PageRequest): PageRequest | null | string {
  if (links === undefined || links === null) return null;
  if (!Array.isArray(links)) return 'the page links could not be read';
  const link: unknown = links.find((l) => isRecord(l) && l.rel === 'next');
  if (!isRecord(link)) return null;
  if (typeof link.href !== 'string' || link.href === '') return 'the next-page link has no address';
  let url: URL;
  try { url = new URL(link.href, from.url); } catch { return 'the next-page link has no valid address'; }
  if (url.origin !== new URL(PLANETARY_COMPUTER_STAC).origin) return 'the next-page link points to another server';
  const method = typeof link.method === 'string' ? link.method.toUpperCase() : 'GET';
  if (method !== 'GET' && method !== 'POST') return 'the next-page link uses an unsupported method';
  const stated = isRecord(link.body) ? link.body : {};
  const body = link.merge === true ? { ...from.body, ...stated } : stated;
  return { method, url: url.toString(), body: method === 'POST' ? body : from.body, first: false };
}

async function fetchPage(request: PageRequest, fetcher: typeof fetch, signal?: AbortSignal): Promise<ResultPage> {
  let response: Response;
  try {
    response = await fetcher(request.url, {
      method: request.method,
      headers: { Accept: 'application/json', ...(request.method === 'POST' ? { 'Content-Type': 'application/json' } : {}) },
      ...(request.method === 'POST' ? { body: JSON.stringify(request.body) } : {}),
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      // A next link is checked for its origin; a redirect could leave it.
      ...(request.first ? {} : { redirect: 'error' as const }),
      signal,
    });
  } catch (err) {
    if ((err as { name?: string })?.name === 'AbortError') throw err;
    const message = err instanceof Error ? err.message : 'fetch failed';
    throw new PlanetaryComputerError(`STAC request failed: ${message}`);
  }

  if (!response.ok) {
    throw new PlanetaryComputerError(
      `STAC search returned HTTP ${response.status}`,
      response.status,
    );
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch (err) {
    if ((err as { name?: string })?.name === 'AbortError') throw err;
    throw new PlanetaryComputerError(
      `STAC search returned invalid JSON: ${(err as Error).message}`,
    );
  }

  if (!isRecord(payload) || payload.type !== 'FeatureCollection' || !Array.isArray(payload.features)) {
    throw new PlanetaryComputerError(MALFORMED_COLLECTION);
  }
  const items = parseFeatureCollection(payload);
  return { items, unreadable: payload.features.length - items.length, links: payload.links };
}

/** A reply that is not a result list, as opposed to a list with nothing in it. */
const MALFORMED_COLLECTION = 'STAC search returned a malformed collection';

/**
 * Search by a single lat/lon point plus a small radius. Convenience for
 * the UI's "type a place" affordance — the user enters one location and
 * we surface every PC item within a few km.
 */
export function searchByLatLon(
  params: PcSearchByLatLonParams,
  fetcher: typeof fetch = fetch,
): Promise<readonly PcStacItem[]> {
  const r = Number.isFinite(params.radiusDeg) && (params.radiusDeg ?? 0) > 0
    ? (params.radiusDeg as number)
    : 0.05;
  return searchByBbox(
    {
      bbox: aroundPoint(params.lat, params.lon, r),
      limit: params.limit,
      datetime: params.datetime,
      signal: params.signal,
    },
    fetcher,
  );
}

/** Half-side of the square sent for one point, in degrees (about 0.1 m). */
const POINT_HALF_DEG = 1e-6;

/** Edge tolerance in degrees (about 0.1 mm). */
const EDGE_DEG = 1e-9;
const KM_PER_DEG = 111.32;

/** A longitude difference brought into [-180, 180]. */
function wrapDeg(d: number): number {
  return d - 360 * Math.round(d / 360);
}

/**
 * How far, in degrees of longitude, `lon` lies outside the extent's west-east
 * span; 0 inside. Handles a span that crosses 180°.
 */
function lonOutside(lon: number, west: number, east: number): number {
  const width = east >= west ? east - west : east - west + 360;
  const rel = ((lon - west) % 360 + 360) % 360;
  if (rel <= width || Math.abs(rel - 360) <= EDGE_DEG) return 0;
  return Math.min(rel - width, 360 - rel);
}

/** Squared distance from the origin to a segment. */
function segmentDistance2(ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
  return (ax + t * dx) ** 2 + (ay + t * dy) ** 2;
}

function ringDistance2(ring: FootprintRing, lat: number, lon: number, kx: number, ky: number): number {
  let best = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[j]!, b = ring[i]!;
    // Each edge is kept in one piece as the ring states it. A long edge can sit
    // closer to the point a whole turn away, so the copies one turn either side
    // are measured too and the nearest counts, whatever the winding.
    const ax = wrapDeg(a[0] - lon), bx = ax + (b[0] - a[0]);
    const ay = (a[1] - lat) * ky, by = (b[1] - lat) * ky;
    for (const turn of [0, -360, 360]) {
      best = Math.min(best, segmentDistance2((ax + turn) * kx, ay, (bx + turn) * kx, by));
    }
  }
  return best;
}

function inRing(ring: FootprintRing, lat: number, rawLon: number): boolean {
  // The ring's longitudes are continuous (see FootprintRing), so the point is
  // moved by whole turns into the span the ring occupies.
  let minX = Infinity;
  for (const v of ring) if (v[0] < minX) minX = v[0];
  const lon = minX + (((rawLon - minX) % 360) + 360) % 360;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i]![0], yi = ring[i]![1], xj = ring[j]![0], yj = ring[j]![1];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Inside the exterior and outside every hole, with every edge counted as inside. */
function inPolygon(polygon: FootprintPolygon, lat: number, lon: number): boolean {
  if (polygon.some((ring) => ringDistance2(ring, lat, lon, 1, 1) <= EDGE_DEG * EDGE_DEG)) return true;
  const [exterior, ...holes] = polygon;
  return inRing(exterior!, lat, lon) && !holes.some((h) => inRing(h, lat, lon));
}

/** How an item covers a point: by its stated geometry, by its extent alone, or not at all. */
type PcCoverage = 'geometry' | 'extent' | 'none';

export function itemCoverage(item: PcStacItem, lat: number, lon: number): PcCoverage {
  // Nothing outside the stated extent is covered, whatever the geometry says.
  if (!inBbox(item.bbox, lat, lon)) return 'none';
  if (item.footprint) return item.footprint.some((p) => inPolygon(p, lat, lon)) ? 'geometry' : 'none';
  return 'extent';
}

function inBbox(b: BboxWGS84, lat: number, lon: number): boolean {
  return lonOutside(lon, b[0], b[2]) <= EDGE_DEG && lat >= b[1] - EDGE_DEG && lat <= b[3] + EDGE_DEG;
}

/** Whether the item's stated geometry covers the point. An extent alone does not confirm it. */
export function itemCovers(item: PcStacItem, lat: number, lon: number): boolean {
  return itemCoverage(item, lat, lon) === 'geometry';
}

/** Distance in km from the point to the item's geometry, or to its extent when it states none; 0 inside. */
export function itemDistanceKm(item: PcStacItem, lat: number, lon: number): number {
  if (itemCoverage(item, lat, lon) !== 'none') return 0;
  const kx = KM_PER_DEG * Math.cos((lat * Math.PI) / 180);
  const dx = lonOutside(lon, item.bbox[0], item.bbox[2]) * kx;
  const dy = Math.max(item.bbox[1] - lat, 0, lat - item.bbox[3]) * KM_PER_DEG;
  const toExtent = Math.hypot(dx, dy);
  if (item.footprint) {
    let best = Infinity;
    for (const polygon of item.footprint) for (const ring of polygon) best = Math.min(best, ringDistance2(ring, lat, lon, kx, KM_PER_DEG));
    // A point inside the geometry but outside the extent is not covered; it is
    // as far as the extent.
    return Math.max(Math.sqrt(best), toExtent);
  }
  return toExtent;
}

/** Nearby items listed after sorting. */
const NEARBY_SHOWN = 12;

/** A square around the point, wrapped at 180° (west > east) when it reaches past it. */
function aroundPoint(lat: number, lon: number, r: number): BboxWGS84 {
  const s = Math.max(-90, lat - r), n = Math.min(90, lat + r);
  if (r >= 180) return [-180, s, 180, n];
  let w = lon - r, e = lon + r;
  if (w < -180) w += 360;
  if (e > 180) e -= 360;
  return [w, s, e, n];
}

/**
 * The items whose geometry holds the point, newest survey first, then the ones
 * that state no readable geometry and hold it in their extent only.
 */
export async function searchCovering(
  params: { readonly lat: number; readonly lon: number; readonly signal?: AbortSignal },
  fetcher: typeof fetch = fetch,
): Promise<PcSearchResult> {
  const { lat, lon, signal } = params;
  const { unreadable: _, ...found } = await searchAllByBbox({ bbox: aroundPoint(lat, lon, POINT_HALF_DEG), limit: 50, signal }, fetcher);
  const newest = (a: PcStacItem, b: PcStacItem): number => (b.datetime?.start ?? '').localeCompare(a.datetime?.start ?? '');
  const by = (c: PcCoverage): PcStacItem[] => found.items.filter((i) => itemCoverage(i, lat, lon) === c).sort(newest);
  return { ...found, items: [...by('geometry'), ...by('extent')] };
}

/** Items around the point that do not cover it, nearest first. `total` counts them before the list was cut. */
export async function searchNearby(
  params: { readonly lat: number; readonly lon: number; readonly signal?: AbortSignal },
  fetcher: typeof fetch = fetch,
): Promise<PcSearchResult & { readonly total: number }> {
  const { lat, lon, signal } = params;
  const { unreadable: _, ...found } = await searchAllByBbox({ bbox: aroundPoint(lat, lon, 0.05), limit: 50, signal }, fetcher);
  const items = found.items
    .filter((i) => itemCoverage(i, lat, lon) === 'none')
    .map((item) => ({ item, km: itemDistanceKm(item, lat, lon) }))
    .sort((a, b) => a.km - b.km)
    .map((e) => e.item);
  return { ...found, items: items.slice(0, NEARBY_SHOWN), total: items.length };
}

/**
 * Extract the CRS hint a STAC item carries (`proj:code` or `proj:epsg`)
 * so the streaming pipeline can preset the CRS before its own LAS VLR
 * probe completes. Returns null when the item doesn't declare an EPSG.
 */
export function pcStacItemToCrsHint(
  item: PcStacItem,
): { epsg: number; source: 'planetary-computer-stac' } | null {
  if (!item.epsg || !Number.isFinite(item.epsg)) return null;
  return { epsg: item.epsg, source: 'planetary-computer-stac' };
}

/**
 * Exchange a raw PC asset URL for a short-lived SAS-signed URL. Required
 * before any range request — the Azure Blob host returns HTTP 409 when
 * the SAS token is absent. The signing endpoint is public and CORS-
 * enabled; no API key is needed.
 *
 * The signed URL is valid for ~1 hour. A streaming session that lasts
 * longer than that would need to re-sign, but a single COPC open
 * completes in well under that window in practice.
 *
 * Throws `PlanetaryComputerError` on any signing failure so the catalog
 * UI can surface a one-line friendly message.
 */
export async function signAssetUrl(
  rawHref: string,
  fetcher: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<string> {
  if (typeof rawHref !== 'string' || rawHref.length === 0) {
    throw new PlanetaryComputerError('signAssetUrl: empty href');
  }
  // The /sign endpoint is idempotent — if the user passes an already-
  // signed URL, the API returns it back unchanged. Cheap to call defensively.
  const url = new URL(`${PLANETARY_COMPUTER_SAS}/sign`);
  url.searchParams.set('href', rawHref);

  let response: Response;
  try {
    response = await fetcher(url.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json' },
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal,
    });
  } catch (err) {
    if ((err as { name?: string })?.name === 'AbortError') throw err;
    const message = err instanceof Error ? err.message : 'fetch failed';
    throw new PlanetaryComputerError(`SAS sign request failed: ${message}`);
  }

  if (!response.ok) {
    throw new PlanetaryComputerError(
      `SAS sign returned HTTP ${response.status}`,
      response.status,
    );
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch (err) {
    throw new PlanetaryComputerError(
      `SAS sign returned invalid JSON: ${(err as Error).message}`,
    );
  }

  if (!isRecord(payload) || typeof payload.href !== 'string') {
    throw new PlanetaryComputerError(
      'SAS sign response missing "href" field',
    );
  }
  return payload.href;
}

// ─────────────────────────────────────────────────────────────────────────────
// Parser internals
// ─────────────────────────────────────────────────────────────────────────────

interface RawStacFeatureCollection {
  type?: string;
  features?: readonly RawStacFeature[];
}

interface RawStacFeature {
  type?: string;
  id?: string | number;
  collection?: unknown;
  bbox?: readonly number[];
  geometry?: unknown;
  properties?: Record<string, unknown>;
  assets?: Record<string, { href?: string; type?: string; [key: string]: unknown }>;
}

/**
 * Parse and normalise a STAC `FeatureCollection` payload — drop any
 * feature missing the fields the catalog UI + streaming dispatcher
 * actually need. Defensive: bad fields skip the row rather than throw
 * (the user gets fewer results, not a hard failure).
 */
export function parseFeatureCollection(payload: unknown): readonly PcStacItem[] {
  if (!isRecord(payload)) return [];
  const fc = payload as RawStacFeatureCollection;
  if (fc.type !== 'FeatureCollection' || !Array.isArray(fc.features)) return [];
  const items: PcStacItem[] = [];
  for (const f of fc.features) {
    const item = parseFeature(f);
    if (item) items.push(item);
  }
  return items;
}

function parseFeature(f: RawStacFeature): PcStacItem | null {
  if (!f || typeof f !== 'object') return null;
  const id = typeof f.id === 'string' || typeof f.id === 'number' ? String(f.id) : null;
  if (!id) return null;
  const bbox = asBbox(f.bbox);
  if (!bbox) return null;
  const assets = f.assets ?? {};
  const dataAsset =
    assets.data
    ?? assets.copc
    ?? assets.laz
    // PC sometimes keys the COPC under the file extension as the only
    // asset; pick the first href ending in `.copc.laz` as a fallback.
    ?? Object.values(assets).find(
      (a) => typeof a?.href === 'string' && /\.copc\.la[sz]$/i.test(a.href),
    );
  if (!dataAsset?.href) return null;

  const props = f.properties ?? {};
  const epsg = assetEpsg(dataAsset, props);
  const title = typeof props.title === 'string' ? props.title : undefined;
  const pointCount = parsePointCount(props['pc:count']);
  const footprint = parseFootprint(f.geometry, bbox);
  const dates = statedDates(props);
  const datetime = captureOf(dates);

  return {
    id,
    source: 'copc',
    assetUrl: dataAsset.href,
    bbox,
    epsg: epsg ?? undefined,
    title,
    pointCount: pointCount ?? undefined,
    datetime,
    ...(footprint ? { footprint } : {}),
    ...(typeof f.collection === 'string' ? { collection: f.collection } : {}),
    ...(dates ? { dates } : {}),
  };
}

/**
 * How far a footprint vertex may lie outside the item's stated extent: a tenth
 * of the extent's width or height, and never more than 0.01°. Rounding stays
 * inside it; a footprint beside a small tile does not.
 */
const FOOTPRINT_EXTENT_SLACK_DEG = 0.01;
const FOOTPRINT_EXTENT_SLACK_SHARE = 0.1;

/**
 * The polygons of a GeoJSON Polygon or MultiPolygon, or null when there is
 * none that can be trusted. Every vertex must be a pair of finite numbers
 * inside the item's extent, and every ring closed with a nonzero area;
 * otherwise coverage falls back to the extent alone.
 *
 * When the extent crosses 180°, each ring is unwrapped so that every edge goes
 * the short way round and no edge jumps across 180°. Otherwise each edge is
 * kept as stated, as GeoJSON defines it, so a wide ring is not turned inside
 * out.
 */
function parseFootprint(g: unknown, bbox: BboxWGS84): PcStacItem['footprint'] | null {
  const crosses = bbox[0] > bbox[2];
  const width = crosses ? bbox[2] - bbox[0] + 360 : bbox[2] - bbox[0];
  const slackX = Math.min(FOOTPRINT_EXTENT_SLACK_DEG, width * FOOTPRINT_EXTENT_SLACK_SHARE);
  const slackY = Math.min(FOOTPRINT_EXTENT_SLACK_DEG, (bbox[3] - bbox[1]) * FOOTPRINT_EXTENT_SLACK_SHARE);
  if (!isRecord(g) || !Array.isArray(g.coordinates)) return null;
  const polygons: unknown[] = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
  const out: FootprintRing[][] = [];
  for (const polygon of polygons) {
    if (!Array.isArray(polygon) || polygon.length === 0) return null;
    const rings: FootprintRing[] = [];
    for (const ring of polygon as unknown[]) {
      if (!Array.isArray(ring) || ring.length < 4) return null;
      const pts: Array<[number, number]> = [];
      for (const c of ring as unknown[]) {
        if (!Array.isArray(c) || typeof c[0] !== 'number' || typeof c[1] !== 'number') return null;
        const [x, y] = c as [number, number];
        if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
        if (lonOutside(x, bbox[0], bbox[2]) > slackX) return null;
        if (y < bbox[1] - slackY || y > bbox[3] + slackY) return null;
        pts.push([x, y]);
      }
      const first = pts[0]!, last = pts[pts.length - 1]!;
      if (first[0] !== last[0] || first[1] !== last[1]) return null;
      if (crosses) for (let i = 1; i < pts.length; i++) pts[i]![0] = pts[i - 1]![0] + wrapDeg(pts[i]![0] - pts[i - 1]![0]);
      if (!(Math.abs(ringArea(pts)) > 1e-14)) return null;
      rings.push(pts);
    }
    out.push(rings);
  }
  return out.length > 0 ? out : null;
}

/** Signed shoelace area of a closed ring in square degrees, its longitudes taken as continuous. */
function ringArea(ring: FootprintRing): number {
  let sum = 0;
  for (let i = 1; i < ring.length; i++) sum += ring[i - 1]![0] * ring[i]![1] - ring[i]![0] * ring[i - 1]![1];
  return sum / 2;
}

function asBbox(v: unknown): BboxWGS84 | null {
  // STAC bbox is a 4-tuple (2D) or a 6-tuple (3D with elevation min/max).
  // Every member must already be a finite number: a null or a string is not
  // coerced, so damaged metadata gives no extent rather than a wrong one.
  if (!Array.isArray(v) || (v.length !== 4 && v.length !== 6)) return null;
  if (!v.every((x) => typeof x === 'number' && Number.isFinite(x))) return null;
  const nums = v as number[];
  const w = nums[0]!;
  const s = nums[1]!;
  const e = nums[v.length === 6 ? 3 : 2]!;
  const n = nums[v.length === 6 ? 4 : 3]!;
  // West greater than east crosses 180° (RFC 7946 §5.2); equal is a flat box.
  if (w === e || s >= n) return null;
  if (w < -180 || w > 180 || e < -180 || e > 180 || s < -90 || n > 90) return null;
  return [w, s, e, n];
}

/**
 * What one STAC object (an Asset or an Item's properties) says about its CRS
 * through the projection extension: nothing, an EPSG code, or a statement
 * that cannot be read as one code.
 */
type ProjDeclaration = { readonly kind: 'none' } | { readonly kind: 'epsg'; readonly epsg: number } | { readonly kind: 'unresolved' };

const EPSG_CODE = /^EPSG:([1-9]\d{0,5})$/;
const DIGITS = /^[1-9]\d{0,5}$/;

/**
 * Read `proj:code` ("EPSG:26913") and legacy `proj:epsg` (an integer) from one
 * object. A field that is present but malformed, or a code from another
 * authority, is unresolved; so are two fields that name different codes. A
 * null field states that there is no EPSG code and is ignored when the other
 * field names one.
 */
function projDeclaration(o: Record<string, unknown>): ProjDeclaration {
  const hasCode = Object.hasOwn(o, 'proj:code');
  const hasEpsg = Object.hasOwn(o, 'proj:epsg');
  if (!hasCode && !hasEpsg) return { kind: 'none' };
  const codes: number[] = [];
  const rawCode = o['proj:code'];
  if (hasCode && rawCode !== null) {
    const m = typeof rawCode === 'string' ? EPSG_CODE.exec(rawCode.trim()) : null;
    if (!m) return { kind: 'unresolved' };
    codes.push(Number(m[1]));
  }
  const rawEpsg = o['proj:epsg'];
  if (hasEpsg && rawEpsg !== null) {
    if (typeof rawEpsg === 'number' && Number.isSafeInteger(rawEpsg) && rawEpsg > 0) codes.push(rawEpsg);
    else if (typeof rawEpsg === 'string' && DIGITS.test(rawEpsg.trim())) codes.push(Number(rawEpsg.trim()));
    else return { kind: 'unresolved' };
  }
  if (codes.length === 0) return { kind: 'unresolved' };
  if (codes.some((c) => c !== codes[0])) return { kind: 'unresolved' };
  return { kind: 'epsg', epsg: codes[0] };
}

/**
 * The EPSG code for the selected asset: the Asset's own declaration when it
 * makes one, otherwise the Item's. An unreadable or contradictory declaration
 * at the level that decides leaves the code unresolved.
 */
function assetEpsg(asset: Record<string, unknown>, props: Record<string, unknown>): number | null {
  const own = projDeclaration(asset);
  const decided = own.kind === 'none' ? projDeclaration(props) : own;
  return decided.kind === 'epsg' ? decided.epsg : null;
}

function parsePointCount(v: unknown): number | null {
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : null;
}

/** The stated capture by the rules of the area search, or undefined when there is none that can be read. */
function captureOf(dates: StatedDates | undefined): PcStacItem['datetime'] {
  const a = acquisitionOf(dates);
  if (a.kind !== 'stated') return undefined;
  const iso = (ms: number): string => new Date(ms).toISOString().replace('.000Z', 'Z');
  return a.from === a.to ? { start: iso(a.from) } : { start: iso(a.from), end: iso(a.to) };
}

/** The item's dates as written. A date that is not text is given as its JSON, so it is not taken for a missing one. */
function statedDates(props: Record<string, unknown>): StatedDates | undefined {
  const members = { datetime: 'datetime', start: 'start_datetime', end: 'end_datetime', created: 'created', updated: 'updated' } as const;
  const out: { -readonly [K in keyof StatedDates]: StatedDates[K] } = {};
  for (const [name, member] of Object.entries(members) as Array<[keyof typeof members, string]>) {
    const v = props[member];
    if (v !== undefined && v !== null) out[name] = typeof v === 'string' ? v : JSON.stringify(v);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.floor(value)));
}

function validateBbox(bbox: BboxWGS84): void {
  const [w, s, e, n] = bbox;
  if (!Number.isFinite(w) || !Number.isFinite(s) || !Number.isFinite(e) || !Number.isFinite(n)) {
    throw new PlanetaryComputerError('bbox must have four finite numbers');
  }
  // West greater than east is a box that crosses 180° (RFC 7946 §5.2).
  if (w === e || s >= n) {
    throw new PlanetaryComputerError('bbox must satisfy west != east and south < north');
  }
  if (w < -180 || w > 180 || e < -180 || e > 180 || s < -90 || n > 90) {
    throw new PlanetaryComputerError('bbox must lie within WGS84 bounds');
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}
