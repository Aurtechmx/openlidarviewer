/**
 * assemblePackage.ts: turn the author's choices into the input for
 * `buildReviewPackage`.
 *
 * The packaged session is the Save session file with two changes: only the
 * chosen findings' annotations stay, and its saved views are the ones the
 * chosen findings open, plus any new views made for them (every saved view
 * when the author asks). The job details and the flight path are left out when
 * the author unticks them. Saved views and files left out are named, with the
 * reason, in `notes`.
 *
 * Pure: no DOM, no viewer.
 */
import { parseSession, sessionReopenProblem } from '../io/session';
import type { AttachmentRef } from '../model/annotationAttachments';
import type { RemoteIdentity } from '../io/remoteSourceIdentity';
import { dropTerrainFindings, type PackageFile, type PackageScan, type ReviewPackageInput } from './buildPackage';
import { REVIEW_NAME_MAX, REVIEW_NOTE_MAX, REVIEW_TITLE_MAX, type ReviewAnalysisEntry, type ReviewComparison, type ReviewManifest, type ReviewMeasurement, type ReviewView } from './packageManifest';
import { findingSourceId } from './findingSource';
import { planAttachmentFiles, attachmentSlug } from './packageAttachments';
import { planPackageViews, shortened, type FindingViewChoice } from './packageViews';
import type { ComparisonSection } from './packageComparison';
import { analysisRecordFile, type AnalysisRecord } from './analysisRecords';
import { ANALYSIS_KIND_LABEL } from './analysisText';
import { listed, sessionHoldings, type SessionHoldings } from './packageContents';
import type { ReviewReplayEntry } from './replayEntry';

/** The receipt and points of an area terrain, so it can be built again without the scan. */
export interface ReplayInputs {
  readonly entry: ReviewReplayEntry;
  readonly files: readonly PackageFile[];
}

export interface AssembleSource {
  /** The scan's stable layer id, or the record id of a large LAS or LAZ streamed from disk; annotations name their scan by it. */
  readonly id: string;
  readonly name: string;
  readonly sha256: string | null;
  readonly sha256Note?: string;
  readonly remote?: RemoteIdentity;
  readonly pointCount?: number;
  readonly crs?: string;
  /** Name of the ZIP the scan was read from, when it was opened from inside one. */
  readonly archive?: string;
  /** The local file, when the scan was opened from one. */
  readonly file: File | null;
}

export interface AssembleInput {
  readonly title: string;
  readonly project: Readonly<Record<string, string>>;
  readonly createdAt: string;
  readonly generator: ReviewManifest['generator'];
  /** The Save session file. */
  readonly sessionJson: string;
  readonly findings: ReadonlyArray<{ readonly id: string; readonly choice: FindingViewChoice }>;
  readonly sources: readonly AssembleSource[];
  readonly includeScans: boolean;
  /** Keep every saved view of the session, not only the ones the chosen findings open. */
  readonly includeOtherViews?: boolean;
  /** Leave the job details (project, client, location, date, status) out of the session. */
  readonly leaveOutJobDetails?: boolean;
  /** Leave the flight path out of the session. */
  readonly leaveOutFlightPath?: boolean;
  readonly report: { readonly name: string; readonly bytes: Uint8Array } | null;
  /** A JPEG of the view when the package was made. */
  readonly overview: Uint8Array | null;
  readonly attachmentBlob: (ref: AttachmentRef) => Blob | undefined;
  /** Each finding's linked measurement figure, by finding id. */
  readonly measurements?: ReadonlyMap<string, ReviewMeasurement>;
  readonly comparison?: { readonly section: ComparisonSection; readonly beforeSourceId: string; readonly afterSourceId: string };
  /**
   * The GeoTIFF image layers' files, read in full, and their opacity, bottom
   * first. `bytes` is null for a file over `IMAGE_LAYER_PACKAGE_MAX_BYTES`,
   * which is not read and is named in the notes.
   */
  readonly imageLayers?: ReadonlyArray<{ readonly name: string; readonly bytes: Uint8Array | null; readonly opacity: number }>;
  /** Structured records the author ticked. One that names a finding gets the view that finding opens. */
  readonly analysis?: readonly AnalysisRecord[];
  /** Present when the author ticked the terrain replay inputs. */
  readonly replay?: ReplayInputs;
  readonly signal?: AbortSignal;
}

export interface AssembledPackage {
  readonly input: ReviewPackageInput;
  /** What was left out, each with its reason. */
  readonly notes: readonly string[];
  /** What the packaged session holds beyond what every session does. */
  readonly sessionHolds: SessionHoldings;
}

export const PACKAGED_SESSION_PATH = 'session/review.olvsession';
export const OVERVIEW_PATH = 'views/overview.jpg';
/** Most characters of a title in the refusal that names its finding. */
const FINDING_NAMED_CHARS = 40;
/** Most left-out saved views named in the note; the rest are counted. */
const VIEWS_LEFT_OUT_NAMED = 10;

/** The note for saved views the packaged session leaves out, or null when none is. */
export function viewsLeftOutNote(names: readonly string[]): string | null {
  if (names.length === 0) return null;
  if (names.length === 1) return `The saved view “${names[0]}” is left out: no ticked finding opens it.`;
  const shown = names.slice(0, VIEWS_LEFT_OUT_NAMED).map((n) => `“${n}”`);
  const more = names.length - shown.length;
  return `${names.length} saved views are left out: no ticked finding opens them (${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}).`;
}

/** Largest image layer a package carries. Maker and reader hold the whole file in memory. */
export const IMAGE_LAYER_PACKAGE_MAX_BYTES = 512 * 1024 * 1024;

function scanPath(name: string, taken: Set<string>): string {
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) : '';
  const stem = attachmentSlug(dot > 0 ? name.slice(0, dot) : name);
  let path = `sources/${stem}${ext ? `.${ext}` : ''}`;
  for (let n = 2; taken.has(path); n++) path = `sources/${stem}-${n}${ext ? `.${ext}` : ''}`;
  taken.add(path);
  return path;
}

export async function assembleReviewPackage(a: AssembleInput): Promise<AssembledPackage> {
  const notes: string[] = [];
  const session = parseSession(a.sessionJson);
  const byId = new Map(session.annotations.map((x) => [x.id, x]));
  const chosen = a.findings.map((f) => {
    const ann = byId.get(f.id);
    if (!ann) throw new Error(`The finding "${f.id}" is not in the saved session.`);
    // The package reader refuses a longer title, and a cut title would not match the annotation.
    if (ann.title.length > REVIEW_TITLE_MAX) {
      throw new Error(`The finding “${shortened(ann.title, FINDING_NAMED_CHARS + 1)}” has a title of ${ann.title.length} characters, and a review package holds at most ${REVIEW_TITLE_MAX}. Shorten the title, or untick the finding.`);
    }
    const noteChars = ann.note?.length ?? 0;
    if (noteChars > REVIEW_NOTE_MAX) {
      throw new Error(`The finding “${shortened(ann.title, FINDING_NAMED_CHARS + 1)}” has a note of ${noteChars.toLocaleString('en-US')} characters, and a review package holds at most ${REVIEW_NOTE_MAX.toLocaleString('en-US')}. Shorten the note, or untick the finding.`);
    }
    return ann;
  });

  const plan = await planAttachmentFiles(chosen, a.attachmentBlob, a.signal);
  for (const m of plan.missing) {
    notes.push(`${m.name} on “${m.findingTitle}” is left out: ${m.reason === 'changed' ? 'its bytes differ from the file that was attached' : 'its bytes are not held in this session'}.`);
  }

  const sourceIds = a.sources.map((s) => s.id);
  const known = new Set(sourceIds);
  for (const ann of chosen) {
    if (sourceIds.length === 0 || findingSourceId(ann, sourceIds) !== null) continue;
    const why = ann.owner ? 'the scan it was made on is not among the packaged scans' : `the package holds ${sourceIds.length} scans and the annotation does not record which one it is on`;
    notes.push(`“${ann.title}” names no scan: ${why}.`);
  }

  const planned = planPackageViews(
    session,
    a.findings.map((f) => {
      const sourceId = findingSourceId(byId.get(f.id)!, sourceIds);
      const leftOut = plan.missing.filter((m) => m.findingId === f.id).map((m) => m.name);
      return { id: f.id, ...(sourceId ? { sourceId } : {}), choice: f.choice, attachments: plan.byFinding.get(f.id) ?? [], ...(leftOut.length > 0 ? { attachmentsLeftOut: leftOut } : {}) };
    }),
    sourceIds,
    [],
    { keepAllViews: a.includeOtherViews === true },
  );
  const leftOutViews = viewsLeftOutNote(planned.viewsLeftOut);
  if (leftOutViews) notes.push(leftOutViews);
  for (const w of planned.withoutView) notes.push(`“${byId.get(w.id)!.title}” has no saved view: ${w.reason}`);

  const raw = JSON.parse(a.sessionJson) as Record<string, unknown>;
  raw.views = planned.session.views;
  // Only the chosen findings travel: an unticked annotation stays with the author.
  const keep = new Set(a.findings.map((f) => f.id));
  if (Array.isArray(raw.annotations)) raw.annotations = raw.annotations.filter((x) => typeof x === 'object' && x !== null && keep.has((x as { id?: unknown }).id as string));
  // The terrain data of a note travels only with the record the author ticked.
  const withRecord = new Set((a.analysis ?? []).filter((r) => r.kind === 'terrain-finding' && known.has(r.sourceId)).map((r) => r.findingId));
  dropTerrainFindings(raw, (id) => !withRecord.has(id));
  const all = sessionHoldings(session);
  const noJob = a.leaveOutJobDetails === true && all.jobDetails.length > 0;
  const noPath = a.leaveOutFlightPath === true && all.flightPath !== null;
  if (noJob) {
    delete raw.job;
    notes.push(`The job details are left out: ${listed(all.jobDetails)}.`);
  }
  if (noPath) {
    delete raw.flightPath;
    notes.push(`The flight path ${all.flightPath!.name} is left out of the session${a.overview ? ' and of the picture' : ''}.`);
  }
  const sessionText = JSON.stringify(raw);
  const problem = sessionReopenProblem(sessionText);
  if (problem) throw new Error(`The packaged session would not reopen: ${problem}`);

  const files: PackageFile[] = [
    { path: PACKAGED_SESSION_PATH, type: 'session', mediaType: 'application/json', bytes: new TextEncoder().encode(sessionText) },
  ];
  if (a.report) files.push({ path: `report/${attachmentSlug(a.report.name.replace(/\.pdf$/i, ''))}.pdf`, type: 'report', mediaType: 'application/pdf', bytes: a.report.bytes, name: shortened(a.report.name, REVIEW_NAME_MAX) });
  const views: ReviewView[] = [...planned.views];
  if (a.overview) {
    files.push({ path: OVERVIEW_PATH, type: 'thumbnail', mediaType: 'image/jpeg', bytes: a.overview });
    views.unshift({ id: 'overview', title: 'View when the package was made', sourceIds, thumbnail: OVERVIEW_PATH, sessionView: null });
  }
  files.push(...plan.files);

  let comparison: ReviewComparison | undefined;
  if (a.comparison) {
    const { section, beforeSourceId, afterSourceId } = a.comparison;
    if (known.has(beforeSourceId) && known.has(afterSourceId) && beforeSourceId !== afterSourceId) {
      files.push(...section.files);
      comparison = { summary: section.summaryPath, beforeSourceId, afterSourceId };
    } else {
      notes.push('The comparison is left out: its two scans are not both among the packaged sources.');
    }
  }

  const imageLayers: Array<{ path: string; name: string; opacity: number }> = [];
  for (const il of a.imageLayers ?? []) {
    if (il.bytes === null || il.bytes.length > IMAGE_LAYER_PACKAGE_MAX_BYTES) {
      notes.push(`The image layer ${il.name} is left out: it is over 512 MiB.`);
      continue;
    }
    const stem = `image/${attachmentSlug(il.name.replace(/\.tiff?$/i, ''))}`;
    let path = `${stem}.tif`;
    for (let n = 2; imageLayers.some((x) => x.path === path); n++) path = `${stem}-${n}.tif`;
    files.push({ path, type: 'image', mediaType: 'image/tiff', bytes: il.bytes, name: shortened(il.name, REVIEW_NAME_MAX) });
    imageLayers.push({ path, name: il.name, opacity: Math.min(1, Math.max(0, il.opacity)) });
  }

  const analysisRecords: ReviewAnalysisEntry[] = [];
  for (const r of a.analysis ?? []) {
    const finding = r.findingId === undefined ? null : planned.findings.find((f) => f.id === r.findingId);
    const noFinding = finding === undefined ? 'finding' : null;
    const missing = known.has(r.sourceId) ? noFinding : 'scan';
    if (missing) {
      notes.push(`The ${ANALYSIS_KIND_LABEL[r.kind].toLowerCase()} ${r.id} is left out: its ${missing} is not in the package.`);
      continue;
    }
    const { entry, file } = analysisRecordFile(finding?.viewId ? { ...r, viewId: finding.viewId } : r);
    files.push(file);
    analysisRecords.push(entry);
  }

  const replay = a.replay && known.has(a.replay.entry.sourceId) ? a.replay : null;
  if (replay) files.push(...replay.files);
  else if (a.replay) notes.push('The terrain replay inputs are left out: their scan is not in the package.');

  const scans: PackageScan[] = [];
  const taken = new Set<string>();
  const sources = a.sources.map((s) => ({
    id: s.id,
    name: s.name,
    sha256: s.sha256,
    ...(s.sha256 ? {} : { sha256Note: s.sha256Note ?? 'not computed' }),
    ...(s.remote ? { remote: s.remote } : {}),
    ...(s.pointCount !== undefined ? { pointCount: s.pointCount } : {}),
    ...(s.crs ? { crs: s.crs } : {}),
    ...(s.archive ? { archive: s.archive } : {}),
  }));
  if (a.includeScans) {
    for (const s of a.sources) {
      if (!s.file) {
        const address = s.remote ? `, so the package refers to its address${s.remote.addressPartial ? ' without the query string or sign-in' : ''}` : '';
        const unconfirmed = s.remote && !s.remote.headFingerprint ? ' Nothing in the package can confirm that a scan opened from that address is the same data.' : '';
        notes.push(`${s.name} is not included: it was not opened from a local file${address}.${unconfirmed}`);
      } else if (!s.sha256) notes.push(`${s.name} is not included: it has no whole-file SHA-256 (${s.sha256Note ?? 'not computed'}).`);
      else scans.push({ sourceId: s.id, path: scanPath(s.name, taken), file: s.file, sha256: s.sha256 });
    }
  }

  return {
    input: {
      title: a.title,
      createdAt: a.createdAt,
      generator: a.generator,
      project: a.project,
      files,
      scans,
      sources,
      views,
      findings: planned.findings.map((f) => {
        const note = byId.get(f.id)!.note;
        const measurement = a.measurements?.get(f.id);
        return { ...f, ...(note ? { note } : {}), ...(measurement ? { measurement } : {}) };
      }),
      ...(comparison ? { comparison } : {}),
      ...(imageLayers.length > 0 ? { imageLayers } : {}),
      ...(analysisRecords.length > 0 ? { analysisRecords } : {}),
      ...(replay ? { replay: replay.entry } : {}),
    },
    notes,
    sessionHolds: { ...all, ...(noJob ? { jobDetails: [] } : {}), ...(noPath ? { flightPath: null } : {}) },
  };
}
