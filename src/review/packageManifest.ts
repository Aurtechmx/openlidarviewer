/**
 * packageManifest.ts: the manifest of a review package (`.olvreview`).
 *
 * A review package is a ZIP with `review.json` at its root. The manifest lists
 * every other file in the archive with its type, size and SHA-256, the scans
 * the review was made on, and the findings and saved views a recipient can
 * open. Viewer state travels as an ordinary session file inside the package.
 *
 * Version 2 adds a list of analysis records, each a JSON file of its own, and
 * the replay inputs of one area terrain. A package with neither is written as
 * version 1. In a version 1 manifest an analysis or replay file is refused, and
 * an analysis record list or replay entry is not read.
 *
 * Pure: no DOM, no I/O. {@link parseReviewManifest} checks the manifest against
 * the archive's directory before anything else is read; sizes and digests
 * are checked per file when each is read.
 */
import { remoteIdentity, type RemoteIdentity } from '../io/remoteSourceIdentity';
import { canonicalSource, canonicalSourceIsPartial, isWebAddress } from '../model/sourceCredit';
import { MAX_REMOTE_COPC_URL_LENGTH } from '../io/range/RangeSource';
import { displayEntryName, unsafeEntryName } from '../export/safeText';
import type { ZipDirEntry } from '../io/zipRead';
import { schemaProblem, type ClosedSchema } from '../process/closedSchema';
import { parseReplayEntry, type ReviewReplayEntry } from './replayEntry';

export const REVIEW_PACKAGE_FORMAT = 'olv-review-package';
/** Highest manifest version read. */
export const REVIEW_PACKAGE_VERSION = 2;
/** Version written when the package holds no analysis record and no replay inputs. */
export const REVIEW_PACKAGE_BASE_VERSION = 1;
export const REVIEW_MANIFEST_PATH = 'review.json';
export const REVIEW_PACKAGE_EXTENSION = '.olvreview';
/** Most image layers a package records, as many as the viewer shows at once. */
export const REVIEW_IMAGE_LAYERS_MAX = 4;

const ARTIFACT_TYPES_V1 = ['session', 'report', 'thumbnail', 'attachment', 'comparison', 'source', 'image'] as const;
const ARTIFACT_TYPES_V2 = [...ARTIFACT_TYPES_V1, 'analysis', 'replay'] as const;
export type ReviewArtifactType = (typeof ARTIFACT_TYPES_V2)[number];

/** The form of an analysis record's ID, which also names its file. */
export const ANALYSIS_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const ANALYSIS_RECORD_MAX_BYTES = 1024 * 1024;
const ANALYSIS_RECORDS_MAX = 500;
const FINDING_ID_MAX = 100;
export const REVIEW_MANIFEST_MAX_BYTES = 4 * 1024 * 1024;

/** Check the author's choices before reading any scan, leaving all IDs intact. */
export function reviewSelectionProblem(findings: readonly { readonly id: string; readonly title: string }[], recordCount: number): string | null {
  const long = findings.find((f) => f.id.length > FINDING_ID_MAX);
  if (long) return `“${long.title.slice(0, 80)}” has an ID longer than ${FINDING_ID_MAX} characters. Untick this finding or save the session instead.`;
  if (recordCount > ANALYSIS_RECORDS_MAX) return `You selected ${recordCount} analysis records. Select at most ${ANALYSIS_RECORDS_MAX}, including checkpoint and zone summaries.`;
  return null;
}

export interface ReviewArtifact {
  /** Path inside the archive. */
  readonly path: string;
  readonly type: ReviewArtifactType;
  readonly mediaType: string;
  readonly bytes: number;
  readonly sha256: string;
  /** Name to show the reader, when it differs from the path (an attachment's original file name). */
  readonly name?: string;
}

/** A scan the review was made on. */
export interface ReviewSource {
  readonly id: string;
  /** File name as the author opened it. A label, not an identity. */
  readonly name: string;
  /** Whole-file SHA-256, or null with the reason in `sha256Note`. */
  readonly sha256: string | null;
  readonly sha256Note?: string;
  /** Identity of a remote stream, when the source was opened from a URL. */
  readonly remote?: RemoteIdentity;
  readonly pointCount?: number;
  /** The EPSG code the file declares. A system set in the app is in the session and the report. */
  readonly crs?: string;
  /** Path of the scan inside the archive, when the author included it. */
  readonly path?: string;
  /** Name of the ZIP the author's scan was read from; `name` and `sha256` are of the file inside it. */
  readonly archive?: string;
}

export interface ReviewView {
  readonly id: string;
  readonly title: string;
  readonly sourceIds: readonly string[];
  readonly thumbnail?: string;
  /** Position of the view in the packaged session's saved views, which hold its camera and display settings. */
  readonly sessionView: number | null;
}

/** A linked measurement's figure as the author's viewer stated it, with its unit. */
export interface ReviewMeasurement {
  readonly label: string;
  /** Null when the figure was withheld; the caveats say why. */
  readonly value: number | null;
  readonly unit: string;
  /** 1σ, when the measurement carries one. */
  readonly sigma?: number;
  readonly caveats: readonly string[];
}

export interface ReviewFinding {
  /** The annotation id in the packaged session. */
  readonly id: string;
  readonly title: string;
  /** The annotation's note, as written. */
  readonly note?: string;
  readonly measurement?: ReviewMeasurement;
  readonly sourceId?: string;
  readonly viewId?: string;
  readonly thumbnail?: string;
  readonly attachments: readonly string[];
  /** Names of files attached to the finding that the package does not carry. */
  readonly attachmentsLeftOut?: readonly string[];
}

/** One analysis record of a version 2 package. The record's file repeats every field but `path`. */
export interface ReviewAnalysisEntry {
  readonly id: string;
  readonly kind: string;
  readonly version: number;
  readonly sourceId: string;
  readonly viewId?: string;
  readonly findingId?: string;
  /** `analysis/<id>.json`. */
  readonly path: string;
}

export interface ReviewManifest {
  readonly format: typeof REVIEW_PACKAGE_FORMAT;
  readonly version: number;
  readonly title: string;
  /** ISO timestamp. */
  readonly createdAt: string;
  readonly generator: { readonly app: string; readonly version: string; readonly commit: string };
  /** Author-supplied project details, shown as written. */
  readonly project: Readonly<Record<string, string>>;
  readonly session: string | null;
  readonly reports: readonly string[];
  readonly sources: readonly ReviewSource[];
  readonly views: readonly ReviewView[];
  readonly findings: readonly ReviewFinding[];
  /** A two-epoch comparison, when the author included one. */
  readonly comparison?: ReviewComparison;
  /** The GeoTIFF image layers, bottom first, when the author included them. A package that records one as `imageLayer` reads as a list of one. */
  readonly imageLayers?: readonly ReviewImageLayer[];
  /** Present, with at least one entry, in version 2 only. */
  readonly analysisRecords?: readonly ReviewAnalysisEntry[];
  /** The receipt and points of one area terrain, in version 2 only. */
  readonly replay?: ReviewReplayEntry;
  readonly artifacts: readonly ReviewArtifact[];
}

export interface ReviewComparison {
  /** Path of the comparison summary (JSON). */
  readonly summary: string;
  readonly beforeSourceId: string;
  readonly afterSourceId: string;
  readonly beforeViewId?: string;
  readonly afterViewId?: string;
}

export interface ReviewImageLayer {
  /** Path of the GeoTIFF in the archive. */
  readonly path: string;
  /** The file name as the author opened it. */
  readonly name: string;
  /** 0 to 1, as the author left it. */
  readonly opacity: number;
}

export type ManifestResult = { readonly ok: true; readonly manifest: ReviewManifest } | { readonly ok: false; readonly problems: readonly string[] };

const SHA256 = /^[0-9a-f]{64}$/;
const PROJECT_KEYS = 20;
const TEXT_MAX = 2000;
/** Longest address kept of a remote scan. A URL can be opened up to its own limit, and the kept form writes one character as up to nine (`%E6%B8%AC`). */
const REMOTE_ADDRESS_MAX = 9 * MAX_REMOTE_COPC_URL_LENGTH;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function parseMeasurement(m: unknown): ReviewMeasurement | null {
  if (!isObj(m) || typeof m.label !== 'string' || m.label.length > 300 || typeof m.unit !== 'string' || m.unit.length > 40) return null;
  if (!(m.value === null || (typeof m.value === 'number' && Number.isFinite(m.value)))) return null;
  if (m.sigma !== undefined && !(typeof m.sigma === 'number' && Number.isFinite(m.sigma) && m.sigma >= 0)) return null;
  const caveats = m.caveats === undefined ? [] : m.caveats;
  if (!Array.isArray(caveats) || caveats.length > 20 || !caveats.every((c) => typeof c === 'string' && c.length <= 1000)) return null;
  return { label: m.label, value: m.value as number | null, unit: m.unit, ...(m.sigma !== undefined ? { sigma: m.sigma as number } : {}), caveats: caveats as string[] };
}
/** Most UTF-16 units in the title of a finding or of a view. */
export const REVIEW_TITLE_MAX = 300;
/** The most characters the package dialog takes for a title. */
export const REVIEW_TITLE_FIELD_MAX = 200;
/** Most UTF-16 units in the note of a finding. */
export const REVIEW_NOTE_MAX = 4000;
/** Most UTF-16 units in the display name of a packaged file. */
export const REVIEW_NAME_MAX = 200;

const str = (v: unknown, max = TEXT_MAX): v is string => typeof v === 'string' && v.length <= max;
const strArr = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => str(x));

const ANALYSIS_ENTRY: ClosedSchema = {
  type: 'record',
  optional: ['viewId', 'findingId'],
  fields: {
    id: { type: 'text', pattern: ANALYSIS_ID },
    kind: { type: 'text', pattern: ANALYSIS_ID },
    version: { type: 'number', integer: true, min: 1 },
    sourceId: { type: 'text', max: 100 },
    viewId: { type: 'text', max: 100 },
    findingId: { type: 'text', max: FINDING_ID_MAX },
    path: { type: 'text', max: 500 },
  },
};

/** The record of a remote scan, or what is not valid in it. The fingerprint is absent when the scan has none, as with a 3D Tiles tileset. */
function parseRemote(r: unknown): RemoteIdentity | string {
  if (!isObj(r) || !str(r.address, REMOTE_ADDRESS_MAX) || !isWebAddress(r.address)) return 'web address';
  if (r.headFingerprint !== undefined && (!str(r.headFingerprint) || r.headFingerprint === '')) return 'fingerprint';
  return remoteIdentity(canonicalSource(r.address), r.headFingerprint, str(r.etag) ? r.etag : null, r.addressPartial === true || canonicalSourceIsPartial(r.address))!;
}

/** The analysis entries of a version 2 manifest, each checked against the artifacts, scans, views and findings it names. */
function parseAnalysisEntries(
  raw: unknown,
  known: { readonly artifacts: readonly ReviewArtifact[]; readonly sourceIds: ReadonlySet<string>; readonly viewIds: ReadonlySet<string>; readonly findings: readonly ReviewFinding[] },
  fail: (problem: string) => void,
): ReviewAnalysisEntry[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > ANALYSIS_RECORDS_MAX) {
    fail(`A format 2 package lists 1 to ${ANALYSIS_RECORDS_MAX} analysis records.`);
    return [];
  }
  const files = new Map(known.artifacts.filter((a) => a.type === 'analysis').map((a) => [a.path, a]));
  const findings = new Map(known.findings.map((f) => [f.id, f]));
  const out = new Map<string, ReviewAnalysisEntry>();
  for (const e of raw as unknown[]) {
    const bad = schemaProblem(ANALYSIS_ENTRY, e, 'An analysis record entry');
    if (bad) {
      fail(`${bad}.`);
      continue;
    }
    const entry = e as ReviewAnalysisEntry;
    const what = `The analysis record "${entry.id}"`;
    if (out.has(entry.id)) fail(`${what} is listed twice.`);
    out.set(entry.id, entry);
    const file = files.get(entry.path);
    if (entry.path !== `analysis/${entry.id}.json`) fail(`${what} has another path than its ID gives.`);
    else if (!file) fail(`${what} does not point to a packaged analysis file.`);
    else if (file.mediaType !== 'application/json') fail(`${what} is not a JSON file.`);
    else if (file.bytes > ANALYSIS_RECORD_MAX_BYTES) fail(`${what} is over 1 MiB.`);
    if (!known.sourceIds.has(entry.sourceId)) fail(`${what} names an unknown source.`);
    if (entry.viewId !== undefined && !known.viewIds.has(entry.viewId)) fail(`${what} names an unknown view.`);
    if (entry.findingId !== undefined) {
      const f = findings.get(entry.findingId);
      if (!f) fail(`${what} names an unknown finding.`);
      else if (f.sourceId !== undefined && f.sourceId !== entry.sourceId) fail(`${what} names another source than its finding.`);
    }
  }
  const listed = new Set([...out.values()].map((e) => e.path));
  for (const path of files.keys()) if (!listed.has(path)) fail(`"${path}" is an analysis file that no record lists.`);
  return [...out.values()];
}

/**
 * Check a parsed `review.json` against the archive directory. Returns the
 * typed manifest, or every problem found so the message can name them.
 */
export function parseReviewManifest(raw: unknown, dir: readonly ZipDirEntry[]): ManifestResult {
  const problems: string[] = [];
  const fail = (p: string) => problems.push(p);
  if (!isObj(raw) || raw.format !== REVIEW_PACKAGE_FORMAT) return { ok: false, problems: ['This is not an OLV review package.'] };
  if (typeof raw.version !== 'number' || !Number.isInteger(raw.version)) return { ok: false, problems: ['The package has no format version.'] };
  if (raw.version > REVIEW_PACKAGE_VERSION) {
    return { ok: false, problems: [`The package was made by a newer OLV (format ${raw.version}); this version reads formats ${REVIEW_PACKAGE_BASE_VERSION} to ${REVIEW_PACKAGE_VERSION}.`] };
  }
  if (raw.version < 1) return { ok: false, problems: ['The package format version is not valid.'] };
  const artifactTypes: readonly string[] = raw.version === REVIEW_PACKAGE_BASE_VERSION ? ARTIFACT_TYPES_V1 : ARTIFACT_TYPES_V2;

  if (!str(raw.title, 300)) fail('The package title is missing or longer than 300 characters.');
  if (!str(raw.createdAt, 40) || Number.isNaN(Date.parse(raw.createdAt))) fail('The creation time is missing or not a date.');
  const gen = raw.generator;
  if (!isObj(gen) || !str(gen.app, 100) || !str(gen.version, 40) || !str(gen.commit, 64)) fail('The generator record is missing.');
  const project: Record<string, string> = {};
  if (raw.project !== undefined) {
    if (!isObj(raw.project) || Object.keys(raw.project).length > PROJECT_KEYS) fail('The project details are not valid.');
    else for (const [k, v] of Object.entries(raw.project)) {
      if (str(k, 100) && str(v)) project[k] = v;
      else fail(`The project detail "${k.slice(0, 100)}" is not text.`);
    }
  }

  // Artifacts: every listed file is in the archive with the listed size, and
  // every file in the archive other than the manifest is listed.
  const members = new Map(dir.map((e) => [e.name, e]));
  const artifacts: ReviewArtifact[] = [];
  const listed = new Set<string>();
  if (!Array.isArray(raw.artifacts)) fail('The artifact list is missing.');
  else for (const a of raw.artifacts) {
    if (!isObj(a) || !str(a.path, 500) || !str(a.type, 40) || !str(a.mediaType, 100) || typeof a.bytes !== 'number' || !str(a.sha256, 64)) {
      fail('An artifact record is incomplete.');
      continue;
    }
    if (unsafeEntryName(a.path) || a.path === REVIEW_MANIFEST_PATH) {
      fail(`The artifact path "${displayEntryName(a.path)}" is not allowed.`);
      continue;
    }
    if (!artifactTypes.includes(a.type)) {
      fail(`"${a.path}" has an unknown type.`);
      continue;
    }
    if (!SHA256.test(a.sha256)) fail(`"${a.path}" has no valid SHA-256.`);
    if (listed.has(a.path)) fail(`"${a.path}" is listed twice.`);
    listed.add(a.path);
    const member = members.get(a.path);
    // A size that differs is reported when the file is read, so one changed
    // file fails on its own.
    if (!member) fail(`"${a.path}" is listed but missing from the package.`);
    else if (a.type === 'source' && member.method !== 0) fail(`The scan "${a.path}" must be stored uncompressed in the package.`);
    if (a.name !== undefined && !str(a.name, REVIEW_NAME_MAX)) fail(`"${a.path}" has an invalid display name.`);
    artifacts.push({
      path: a.path,
      type: a.type as ReviewArtifactType,
      mediaType: a.mediaType,
      bytes: a.bytes,
      sha256: a.sha256,
      ...(str(a.name, REVIEW_NAME_MAX) ? { name: a.name } : {}),
    });
  }
  for (const name of members.keys()) {
    if (name !== REVIEW_MANIFEST_PATH && !listed.has(name)) fail(`"${name}" is in the package but not listed.`);
  }
  const typeOf = new Map(artifacts.map((a) => [a.path, a.type]));
  const needs = (path: unknown, type: ReviewArtifactType, what: string): path is string => {
    if (!str(path, 500) || typeOf.get(path) !== type) {
      fail(`${what} does not point to a packaged ${type}.`);
      return false;
    }
    return true;
  };

  let session: string | null = null;
  if (raw.session !== null && raw.session !== undefined && needs(raw.session, 'session', 'The session entry')) session = raw.session;
  const reports: string[] = [];
  if (!strArr(raw.reports)) fail('The report list is missing.');
  else for (const r of raw.reports) if (needs(r, 'report', `Report "${r}"`)) reports.push(r);

  const sources: ReviewSource[] = [];
  const sourceIds = new Set<string>();
  if (!Array.isArray(raw.sources)) fail('The source list is missing.');
  else for (const s of raw.sources) {
    if (!isObj(s) || !str(s.id, 100) || !str(s.name, 500) || !(s.sha256 === null || str(s.sha256, 64))) {
      fail('A source record is incomplete.');
      continue;
    }
    if (sourceIds.has(s.id)) fail(`Source "${s.id}" is listed twice.`);
    sourceIds.add(s.id);
    if (s.sha256 !== null && !SHA256.test(s.sha256)) fail(`Source "${s.name}" has no valid SHA-256.`);
    if (s.sha256 === null && !str(s.sha256Note)) fail(`Source "${s.name}" has no SHA-256 and no reason for it.`);
    if (s.path !== undefined && needs(s.path, 'source', `Source "${s.name}"`) && s.sha256 === null) fail(`The included scan "${s.path}" has no whole-file SHA-256.`);
    const remote = s.remote === undefined ? undefined : parseRemote(s.remote);
    if (typeof remote === 'string') fail(`Source "${s.name}" has no valid ${remote}.`);
    sources.push({
      id: s.id,
      name: s.name,
      sha256: s.sha256,
      ...(str(s.sha256Note) ? { sha256Note: s.sha256Note } : {}),
      ...(typeof remote === 'object' ? { remote } : {}),
      ...(typeof s.pointCount === 'number' && Number.isFinite(s.pointCount) ? { pointCount: s.pointCount } : {}),
      ...(str(s.crs, 200) ? { crs: s.crs } : {}),
      ...(str(s.path, 500) ? { path: s.path } : {}),
      ...(str(s.archive, 500) ? { archive: s.archive } : {}),
    });
  }

  const views: ReviewView[] = [];
  const viewIds = new Set<string>();
  if (!Array.isArray(raw.views)) fail('The view list is missing.');
  else for (const v of raw.views) {
    if (!isObj(v) || !str(v.id, 100) || !str(v.title, REVIEW_TITLE_MAX) || !strArr(v.sourceIds)) {
      fail('A saved view record is incomplete.');
      continue;
    }
    if (viewIds.has(v.id)) fail(`View "${v.id}" is listed twice.`);
    viewIds.add(v.id);
    for (const id of v.sourceIds) if (!sourceIds.has(id)) fail(`View "${v.title}" names an unknown source.`);
    if (v.thumbnail !== undefined) needs(v.thumbnail, 'thumbnail', `The thumbnail of view "${v.title}"`);
    const sv = v.sessionView ?? null;
    if (sv !== null && !(Number.isInteger(sv) && (sv as number) >= 0)) fail(`View "${v.title}" names an invalid session view.`);
    if (sv !== null && session === null) fail(`View "${v.title}" names a session view but the package has no session.`);
    views.push({
      id: v.id,
      title: v.title,
      sourceIds: v.sourceIds,
      ...(str(v.thumbnail, 500) ? { thumbnail: v.thumbnail } : {}),
      sessionView: Number.isInteger(sv) ? (sv as number) : null,
    });
  }

  const findings: ReviewFinding[] = [];
  const findingIds = new Set<string>();
  if (!Array.isArray(raw.findings)) fail('The finding list is missing.');
  else for (const f of raw.findings) {
    if (!isObj(f) || !str(f.id, FINDING_ID_MAX) || !str(f.title, REVIEW_TITLE_MAX)) {
      fail('A finding record is incomplete.');
      continue;
    }
    if (findingIds.has(f.id)) fail(`Finding "${f.id}" is listed twice.`);
    findingIds.add(f.id);
    if (f.sourceId !== undefined && !(str(f.sourceId, 100) && sourceIds.has(f.sourceId))) fail(`Finding "${f.title}" names an unknown source.`);
    if (f.viewId !== undefined && !(str(f.viewId, 100) && viewIds.has(f.viewId))) fail(`Finding "${f.title}" names an unknown view.`);
    if (f.thumbnail !== undefined) needs(f.thumbnail, 'thumbnail', `The thumbnail of finding "${f.title}"`);
    const attachments = f.attachments === undefined ? [] : f.attachments;
    if (!strArr(attachments)) fail(`Finding "${f.title}" has an invalid attachment list.`);
    else for (const a of attachments) needs(a, 'attachment', `Attachment "${a}" of finding "${f.title}"`);
    if (f.note !== undefined && !str(f.note, REVIEW_NOTE_MAX)) fail(`Finding "${f.title}" has an invalid note.`);
    const leftOut = f.attachmentsLeftOut;
    const leftOutOk = Array.isArray(leftOut) && leftOut.length <= 20 && leftOut.every((n) => str(n, 300));
    if (leftOut !== undefined && !leftOutOk) fail(`Finding "${f.title}" has an invalid list of attachments left out.`);
    const measurement = f.measurement === undefined ? undefined : parseMeasurement(f.measurement);
    if (measurement === null) fail(`Finding "${f.title}" has an invalid measurement.`);
    findings.push({
      id: f.id,
      title: f.title,
      ...(str(f.note, REVIEW_NOTE_MAX) ? { note: f.note } : {}),
      ...(measurement ? { measurement } : {}),
      ...(str(f.sourceId, 100) ? { sourceId: f.sourceId } : {}),
      ...(str(f.viewId, 100) ? { viewId: f.viewId } : {}),
      ...(str(f.thumbnail, 500) ? { thumbnail: f.thumbnail } : {}),
      attachments: strArr(attachments) ? attachments : [],
      ...(leftOutOk && (leftOut as string[]).length > 0 ? { attachmentsLeftOut: leftOut as string[] } : {}),
    });
  }

  let comparison: ReviewComparison | undefined;
  if (raw.comparison !== undefined) {
    const c = raw.comparison;
    if (!isObj(c) || !str(c.summary, 500) || !str(c.beforeSourceId, 100) || !str(c.afterSourceId, 100)) {
      fail('The comparison record is incomplete.');
    } else {
      needs(c.summary, 'comparison', 'The comparison summary');
      if (!sourceIds.has(c.beforeSourceId) || !sourceIds.has(c.afterSourceId)) fail('The comparison names an unknown source.');
      if (c.beforeSourceId === c.afterSourceId) fail('The comparison names the same source for both epochs.');
      for (const k of ['beforeViewId', 'afterViewId'] as const) {
        if (c[k] !== undefined && !(str(c[k], 100) && viewIds.has(c[k] as string))) fail('The comparison names an unknown view.');
      }
      comparison = {
        summary: c.summary,
        beforeSourceId: c.beforeSourceId,
        afterSourceId: c.afterSourceId,
        ...(str(c.beforeViewId, 100) ? { beforeViewId: c.beforeViewId } : {}),
        ...(str(c.afterViewId, 100) ? { afterViewId: c.afterViewId } : {}),
      };
    }
  }

  const imageLayers: ReviewImageLayer[] = [];
  const rawImages = raw.imageLayers !== undefined ? raw.imageLayers : raw.imageLayer !== undefined ? [raw.imageLayer] : [];
  if (!Array.isArray(rawImages) || rawImages.length > REVIEW_IMAGE_LAYERS_MAX) fail(`The image layers are not a list of at most ${REVIEW_IMAGE_LAYERS_MAX} records.`);
  else {
    for (const il of rawImages as unknown[]) {
      if (!isObj(il) || !str(il.path, 500) || !str(il.name, 300) || typeof il.opacity !== 'number' || !(il.opacity >= 0 && il.opacity <= 1)) {
        fail('The image layer record is incomplete.');
      } else if (needs(il.path, 'image', 'The image layer')) {
        imageLayers.push({ path: il.path, name: il.name, opacity: il.opacity });
      }
    }
  }

  const second = raw.version !== REVIEW_PACKAGE_BASE_VERSION;
  const replay = second ? parseReplayEntry(raw.replay, { artifacts, sourceIds, stored: (path) => members.get(path)?.method === 0 }, fail) : undefined;
  // A format 2 package holds analysis records, replay inputs, or both.
  const listsRecords = raw.analysisRecords !== undefined || raw.replay === undefined || artifacts.some((a) => a.type === 'analysis');
  const analysisRecords = second && listsRecords ? parseAnalysisEntries(raw.analysisRecords, { artifacts, sourceIds, viewIds, findings }, fail) : [];

  if (problems.length > 0) return { ok: false, problems };
  return {
    ok: true,
    manifest: {
      format: REVIEW_PACKAGE_FORMAT,
      version: raw.version,
      title: raw.title as string,
      createdAt: raw.createdAt as string,
      generator: { app: (gen as Record<string, string>).app!, version: (gen as Record<string, string>).version!, commit: (gen as Record<string, string>).commit! },
      project,
      session,
      reports,
      sources,
      views,
      findings,
      ...(comparison ? { comparison } : {}),
      ...(imageLayers.length > 0 ? { imageLayers } : {}),
      ...(analysisRecords.length > 0 ? { analysisRecords } : {}),
      ...(replay ? { replay } : {}),
      artifacts,
    },
  };
}
