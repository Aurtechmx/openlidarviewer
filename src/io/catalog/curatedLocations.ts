/**
 * curatedLocations.ts
 *
 * Curated public point-cloud datasets. Each URL was reachable on the
 * date its record carries in `verifiedAt`, returning either a parseable
 * `ept.json` manifest or a streamable `.copc.laz` COPC file. The
 * reported sizes / point counts are taken from those checks; the
 * streaming pipeline only fetches the resident set the camera needs,
 * never the full file. No script in this repository re-runs the check:
 * a reachability claim here is the date and nothing more.
 *
 * Why direct URLs instead of a bbox-query catalog
 * ───────────────────────────────────────────────
 * The USGS TNM Products API (the "find LiDAR by address" path) only
 * surfaces legacy non-streamable LAZ — zero `.copc.laz` URLs across
 * every bbox we tested. Rather than ship a feature that always returns
 * "0 COPC tiles," the picker carries a curated list of direct URLs that
 * actually work. Power users can paste their own COPC URL into the
 * dedicated URL field above this picker.
 *
 * Provenance
 * ──────────
 * Every record states, as structured fields rather than prose, who
 * published the data, who mirrors it, under what licence, in what
 * format and native CRS, and which document in this tree those values
 * were transcribed from (`provenanceUrl`). A value the tree does not
 * record is `unknown`. `unknown` is a finding, not a formality: it
 * means nobody has written the answer down here yet, and it must never
 * be replaced by a plausible one. `licenseId` is drawn from a closed
 * vocabulary so a licence can be compared, not merely read.
 *
 * Ordering
 * ────────
 * The list opens with the smaller European COPC tiles (a first-time
 * visitor sees streaming work in seconds) and graduates to the
 * multi-billion-point USGS EPT datasets. The `streamUrl` is either a
 * COPC file (single `.copc.laz`) or an EPT manifest (`.../ept.json`);
 * the streaming pipeline detects the format by URL pattern.
 */

import { acquisitionPeriod, bindSource, canonicalSource, creditLine, shortCredit, type SourceCredit } from '../../model/sourceCredit';
import type { LatLonBbox } from './types';

/**
 * How the stream is served. `copc` is a single range-served `.copc.laz`
 * file, `ept` an Entwine manifest. Read off the URL when the record was
 * written, and asserted against it in the tests, so the two cannot drift.
 */
export type CuratedFormat = 'copc' | 'ept';

/**
 * Licence identities this catalog can carry. A closed vocabulary, so a
 * licence is comparable rather than a sentence to be read: free text like
 * "open data" or "Swiss federal open data" names a family of terms, not a
 * licence, and cannot be checked. `unknown` is the honest value whenever
 * this tree records no identifiable licence for the dataset.
 */
/**
 * Closed vocabulary of licence identities.
 *
 * `swisstopo-free-geodata` is not an SPDX id because the instrument has
 * none: swisstopo publishes its own terms under the Federal Act on
 * Geoinformation rather than adopting a Creative Commons licence. It is
 * named here rather than mapped onto CC-BY, which it resembles but is
 * not.
 */
export const CURATED_LICENSE_IDS = [
  'CC-BY-4.0',
  'public-domain',
  'swisstopo-free-geodata',
  'unknown',
] as const;
export type CuratedLicenseId = (typeof CURATED_LICENSE_IDS)[number];

/**
 * How each licence identity is written for a reader.
 *
 * The ids are machine handles; a credit line shows the licence the way the
 * licensor writes it. Typed against the id union so adding an identity
 * without a label does not compile.
 */
export const CURATED_LICENSE_LABELS: Record<CuratedLicenseId, string> = {
  'CC-BY-4.0': 'CC BY 4.0',
  'public-domain': 'public domain',
  'swisstopo-free-geodata': 'swisstopo terms',
  unknown: 'licence not recorded',
};

/** Sentinel for a field this tree records no value for. */
export const UNKNOWN = 'unknown';

export interface CuratedLocation {
  readonly id: string;
  /** Clean place / dataset name shown in the dropdown. */
  readonly label: string;
  /**
   * Short network-budget tag shown inline in the dropdown — file size
   * for COPC datasets, point count for EPT datasets. Lets the user
   * pick by network commitment without opening the hint.
   */
  readonly sizeLabel: string;
  /** A short hint shown below the dropdown when this option is active. */
  readonly hint: string;
  /** The survey's extent in lon/lat, from the provider's own bounds. Not a footprint. */
  readonly bbox: LatLonBbox;
  /** Display string for status text — what the user "picked". */
  readonly displayName: string;
  /** Direct streaming URL — handed to handleRemoteUrl() on click. */
  readonly streamUrl: string;
  /** Serving format of `streamUrl`. */
  readonly format: CuratedFormat;
  /**
   * EPSG code the source declares for its horizontal frame, or `unknown`
   * when no document in this tree records one. Never inferred from the
   * country: a national programme can publish in more than one frame.
   */
  readonly nativeEpsg: number | typeof UNKNOWN;
  /** Body that produced and published the survey. */
  readonly publisher: string;
  /**
   * Who serves the bytes this URL points at, when that is not the
   * publisher. Republishing in COPC does not change the licence, so the
   * two are recorded separately.
   */
  readonly mirrorProvider: string;
  /** Normalized licence identity, or `unknown`. */
  readonly licenseId: CuratedLicenseId;
  /** Licence text URL, or `unknown`. */
  readonly licenseUrl: string;
  /** Credit line the provider asks for, verbatim, or `unknown`. */
  readonly attribution: string;
  /** The product and tile or survey, as the provider names it. */
  readonly survey: string;
  /** When the data was acquired or the survey's release year, as the provider states it. */
  readonly period: string;
  /**
   * The document in this tree the four fields above were transcribed
   * from. A reader checks the record by opening it; the tests check that
   * it resolves.
   */
  readonly provenanceUrl: string;
  /** ISO date this URL was last recorded as reachable. */
  readonly verifiedAt: string;
}

/**
 * Telemetry category for a curated pick, derived from the record.
 *
 * The picker used to report one hardcoded string, `curated:usgs-ept`, for
 * every selection, so a European COPC tile was counted as a US EPT
 * dataset. A counter that records the wrong category is worse than one
 * that records nothing, because it reads as evidence.
 */
export function curatedUsageCategory(streamUrl: string): string {
  const loc = curatedLocationFor(streamUrl);
  return loc ? `curated:${loc.format}` : 'curated:unlisted';
}

/**
 * Shipped list, sorted smallest-first. Each entry's size and point
 * count are noted in the hint so users can pick by network budget.
 *
 * European national programmes from FLAI Open LiDAR Data
 * (https://github.com/flai-ai/open-lidar-data) are folded into the
 * smallest-first ordering. Each was checked live (CORS preflight + HEAD
 * size + ranged-GET LAS-header parse) on the date in its `verifiedAt`.
 *
 * Licence and publisher live in the records below, one field each, and
 * `provenanceUrl` names the document they were transcribed from. They
 * are deliberately not restated here: a licence written twice is a
 * licence that can disagree with itself.
 *
 * NL AHN4 was dropped: its open-data status could not be verified against
 * an authoritative AHN source, so the catalog no longer asserts it.
 * The object-store bucket is hosted by FLAI in eu-central-1; CORS is open.
 * Bandwidth politeness: nothing preloads — user-initiated clicks only.
 */
export const CURATED_LOCATIONS: readonly CuratedLocation[] = [
  // ── Showcase first — visually striking, professionally useful ──
  // v0.3.8 re-ordering: Switzerland leads because the swisssurface3D
  // tile has high point density, dramatic alpine terrain variation,
  // and reliable streaming behaviour. The previous "smallest first"
  // ordering optimised for download speed at the cost of first
  // impression — most users want to see what the tool can do, not
  // see how fast it loads 1 MB.
  {
    id: 'flai-ch-swisssurface3d-2022',
    label: 'Switzerland: swisssurface3D (2022)',
    sizeLabel: '87.9 MB',
    hint: 'FLAI Open LiDAR Data · swissSURFACE3D · © swisstopo, free geodata terms.',
    bbox: [5.9506, 46.1226, 5.9638, 46.1319],
    displayName: 'swisssurface3D 2022',
    streamUrl:
      'https://open-lidar-data.s3.eu-central-1.amazonaws.com/data/CH/Swiss_federal_authorities/swisssurface3d_2022/copc/2485_1109.copc.laz',
    format: 'copc',
    // CrsRegistry names EPSG:2056 as the frame swissSURFACE3D publishes in.
    nativeEpsg: 2056,
    publisher: 'swisstopo (Swiss Federal Office of Topography)',
    mirrorProvider: 'FLAI Open LiDAR Data',
    // swisstopo's own terms for free geodata and geoservices. Not a
    // Creative Commons licence and it carries no SPDX id, so it is named
    // on its own terms. Use, redistribution and commercial use are
    // permitted where the source is credited.
    licenseId: 'swisstopo-free-geodata',
    licenseUrl: 'https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices',
    attribution: '© swisstopo',
    survey: 'swissSURFACE3D, tile 2485_1109',
    period: '2022',
    provenanceUrl: 'public/credits.html',
    verifiedAt: '2026-10-19',
  },
  {
    id: 'flai-si-clss-2023',
    label: 'Slovenia: GURS CLSS (2023)',
    sizeLabel: '211.8 MB',
    hint: 'FLAI Open LiDAR Data · Slovenian GURS national classified · CC BY 4.0.',
    bbox: [14.1342, 46.0365, 14.1474, 46.0457],
    displayName: 'Slovenia GURS CLSS 2023',
    streamUrl:
      'https://open-lidar-data.s3.eu-central-1.amazonaws.com/data/SI/GURS/CLSS_2023/copc/GKOT_433_100.copc.laz',
    format: 'copc',
    // The FLAI collection catalogue lists EPSG:3794 for GURS CLSS 2023.
    nativeEpsg: 3794,
    publisher: 'GURS',
    mirrorProvider: 'FLAI Open LiDAR Data',
    licenseId: 'CC-BY-4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    attribution: '© GURS',
    survey: 'Surveying and Mapping Authority of the Republic of Slovenia, classified point cloud (CLSS), tile GKOT_433_100',
    period: '2023',
    provenanceUrl: 'public/credits.html',
    verifiedAt: '2026-10-19',
  },
  {
    id: 'los-angeles-2-ca',
    label: 'Channel Islands, CA',
    sizeLabel: '3.6B pts',
    hint: 'USGS CA_LosAngeles_2_B23 · San Miguel and Santa Rosa islands · EPT streamed.',
    bbox: [-120.4658, 33.8923, -119.9653, 34.0784],
    displayName: 'San Miguel and Santa Rosa islands, CA',
    streamUrl: 'https://s3-us-west-2.amazonaws.com/usgs-lidar-public/CA_LosAngeles_2_B23/ept.json',
    format: 'ept',
    nativeEpsg: UNKNOWN,
    publisher: 'United States Geological Survey (3DEP)',
    mirrorProvider: 'AWS Registry of Open Data',
    licenseId: 'public-domain',
    licenseUrl: 'https://www.usgs.gov/information-policies-and-instructions/copyrights-and-credits',
    attribution: 'Data available from U.S. Geological Survey, National Geospatial Program.',
    survey: '3DEP CA_LosAngeles_2_B23',
    period: '2023',
    provenanceUrl: 'public/credits.html',
    verifiedAt: '2026-10-19',
  },
  {
    id: 'san-francisco-ca',
    label: 'San Francisco',
    sizeLabel: '13.1B pts',
    hint: 'Recent B23 SF campaign · EPT streamed.',
    bbox: [-122.5161, 37.6970, -122.3264, 37.8374],
    displayName: 'San Francisco, CA',
    streamUrl: 'https://s3-us-west-2.amazonaws.com/usgs-lidar-public/CA_SanFrancisco_1_B23/ept.json',
    format: 'ept',
    nativeEpsg: UNKNOWN,
    publisher: 'United States Geological Survey (3DEP)',
    mirrorProvider: 'AWS Registry of Open Data',
    licenseId: 'public-domain',
    licenseUrl: 'https://www.usgs.gov/information-policies-and-instructions/copyrights-and-credits',
    attribution: 'Data available from U.S. Geological Survey, National Geospatial Program.',
    survey: '3DEP CA_SanFrancisco_1_B23',
    period: '2023',
    provenanceUrl: 'public/credits.html',
    verifiedAt: '2026-10-19',
  },
  {
    id: 'denver-drcog-co',
    label: 'Boulder and north Front Range',
    sizeLabel: '19.9B pts',
    hint: 'USGS CO_DRCOG_1_2020 · north of Denver · EPT streamed.',
    bbox: [-105.7024, 39.8544, -105.0930, 40.1848],
    displayName: 'Boulder and north Front Range (DRCOG block 1), CO',
    streamUrl: 'https://s3-us-west-2.amazonaws.com/usgs-lidar-public/CO_DRCOG_1_2020/ept.json',
    format: 'ept',
    nativeEpsg: UNKNOWN,
    publisher: 'United States Geological Survey (3DEP)',
    mirrorProvider: 'AWS Registry of Open Data',
    licenseId: 'public-domain',
    licenseUrl: 'https://www.usgs.gov/information-policies-and-instructions/copyrights-and-credits',
    attribution: 'Data available from U.S. Geological Survey, National Geospatial Program.',
    survey: '3DEP CO_DRCOG_1_2020',
    period: '2020',
    provenanceUrl: 'public/credits.html',
    verifiedAt: '2026-10-19',
  },
  {
    id: 'grand-canyon-az',
    label: 'Grand Canyon National Park ★',
    sizeLabel: '22.4B pts',
    hint: 'USGS 2019 survey · ~800 m vertical relief.',
    bbox: [-112.4678, 35.9625, -111.7656, 36.3736],
    displayName: 'Grand Canyon National Park, AZ',
    streamUrl: 'https://s3-us-west-2.amazonaws.com/usgs-lidar-public/AZ_GrandCanyonNP_1_2019/ept.json',
    format: 'ept',
    nativeEpsg: UNKNOWN,
    publisher: 'United States Geological Survey (3DEP)',
    mirrorProvider: 'AWS Registry of Open Data',
    licenseId: 'public-domain',
    licenseUrl: 'https://www.usgs.gov/information-policies-and-instructions/copyrights-and-credits',
    attribution: 'Data available from U.S. Geological Survey, National Geospatial Program.',
    survey: '3DEP AZ_GrandCanyonNP_1_2019',
    period: '2019',
    provenanceUrl: 'public/credits.html',
    verifiedAt: '2026-10-19',
  },
];

/** Look up a curated location by its id. */
export function getCuratedLocation(id: string): CuratedLocation | undefined {
  return CURATED_LOCATIONS.find((c) => c.id === id);
}

/**
 * Bytes behind a record's `sizeLabel`, when that label states a file size.
 *
 * The cellular-data gate needs a number and the label is written for a
 * reader, so one of the two has to be derived from the other. Deriving
 * the number means a corrected label cannot leave a stale threshold
 * behind. Catalogue entries measured in points, not bytes, have no file
 * size to report and return undefined.
 */
export function curatedSizeBytes(loc: CuratedLocation): number | undefined {
  const m = /^([\d.]+)\s*(MB|GB)$/.exec(loc.sizeLabel.trim());
  if (!m) return undefined;
  const scale = m[2] === 'GB' ? 1_000_000_000 : 1_000_000;
  return Math.round(Number(m[1]) * scale);
}

/** The credit an exported file carries for a curated source. */
function curatedExportCredit(loc: CuratedLocation, source: string = loc.streamUrl, tile: string | null = null): SourceCredit {
  const survey = tile === null ? loc.survey : loc.survey.replace(/\btile \S+/, `tile ${tile}`);
  return {
    requiredCredit: loc.attribution,
    provider: loc.publisher,
    survey,
    tile: /\btile (\S+)/.exec(survey)?.[1] ?? null,
    period: loc.period,
    source,
    terms: CURATED_LICENSE_LABELS[loc.licenseId],
    termsUrl: loc.licenseUrl === 'unknown' ? null : loc.licenseUrl,
  };
}

/** An address without its query, for finding the dataset it belongs to. */
function datasetKey(url: string): string | null {
  try { const u = new URL(url); return `${u.origin}${u.pathname}`; } catch { return null; }
}

/** The curated record for an address, whatever query it carries. */
function curatedLocationFor(url: string): CuratedLocation | undefined {
  const key = datasetKey(url);
  return key === null ? undefined : CURATED_LOCATIONS.find((l) => datasetKey(l.streamUrl) === key);
}

/** The folder of a COPC file address, and the file's tile name. */
function copcTileOf(url: string): { folder: string; tile: string } | null {
  const key = datasetKey(url);
  const m = key === null ? null : /^(.*\/)([^/]+)\.copc\.laz$/i.exec(key);
  if (!m) return null;
  let tile = m[2]!;
  try { tile = decodeURIComponent(tile); } catch { /* keep the raw name */ }
  return { folder: m[1]!, tile };
}

/**
 * The curated survey an address belongs to: the record for that address, or
 * for a COPC tile, the record of a curated COPC tile in the same folder on the
 * same host, with the tile name from the address.
 */
function curatedSurveyFor(url: string): { loc: CuratedLocation; tile: string | null } | undefined {
  const exact = curatedLocationFor(url);
  if (exact) return { loc: exact, tile: null };
  const here = copcTileOf(url);
  if (!here) return undefined;
  const loc = CURATED_LOCATIONS.find((l) => l.format === 'copc' && copcTileOf(l.streamUrl)?.folder === here.folder);
  return loc ? { loc, tile: here.tile } : undefined;
}

/** Acquisition periods of the tiles picked from the U.S. search, by address without its query. */
const acquisitions = new Map<string, string>();
export function noteAcquisition(url: string, when: { readonly start: string; readonly end?: string } | undefined): void {
  const key = datasetKey(url), period = acquisitionPeriod(when?.start, when?.end);
  if (key && period) acquisitions.set(key, period);
}

/** Host of the 3DEP tiles the U.S. search opens. */
const PC_3DEP_HOST = /^usgslidar[a-z]*\.blob\.core\.windows\.net$/i;

/** The credit of the public dataset at `url`, or null when no catalog knows the address. */
export function creditForUrl(url: string): SourceCredit | null {
  const found = curatedSurveyFor(url);
  const source = canonicalSource(url);
  if (found) return curatedExportCredit(found.loc, source, found.tile);
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (!PC_3DEP_HOST.test(u.host)) return null;
  const parts = u.pathname.split('/').filter(Boolean).map((p) => { try { return decodeURIComponent(p); } catch { return p; } });
  const last = parts[parts.length - 1] ?? '';
  const tile = (/^(ept|tileset)\.json$/i.test(last) ? parts[parts.length - 2] ?? '' : last).replace(/(\.copc)?\.la[sz]$/i, '');
  return {
    requiredCredit: 'Data available from U.S. Geological Survey, National Geospatial Program.',
    provider: 'U.S. Geological Survey',
    survey: `3DEP tile ${tile}`,
    tile,
    period: acquisitions.get(`${u.origin}${u.pathname}`) ?? null,
    source,
    terms: 'public domain',
    termsUrl: 'https://www.usgs.gov/information-policies-and-instructions/copyrights-and-credits',
  };
}

/** The on-screen credit for a streamed curated source: the export credit line without its address and terms. */
export function curatedCreditText(url: string): string | undefined {
  if (!curatedSurveyFor(url)) return undefined;
  const credit = creditForUrl(url);
  return credit ? shortCredit(creditLine(credit)).replace(/\.$/, '') : undefined;
}

/** Bind a layer opened from an address to that address and its dataset's credit. */
export function bindRemoteSource(layer: object, url: string): void {
  const credit = creditForUrl(url);
  bindSource(layer, url, credit ? [credit] : []);
}

/**
 * The credit line a curated source requires, for a URL being streamed.
 *
 * Several of these licences make crediting the source a condition of use,
 * so the attribution has to reach the screen while the data is on it. A
 * record whose licence this tree does not know still returns its
 * attribution: naming the publisher is right regardless.
 */
export function curatedCreditFor(
  url: string,
): { attribution: string; licenseId: CuratedLicenseId; licenseUrl: string } | undefined {
  const loc = curatedSurveyFor(url)?.loc;
  if (!loc) return undefined;
  return { attribution: loc.attribution, licenseId: loc.licenseId, licenseUrl: loc.licenseUrl };
}
