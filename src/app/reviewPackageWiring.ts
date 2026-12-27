/**
 * reviewPackageWiring.ts: create and open review packages in the running app.
 *
 * Create: the author chooses findings, views and files; the package is built,
 * then shown in the review panel as the recipient will see it, with a
 * Download button. Nothing is written until the author downloads it.
 *
 * Open: the package's files are checked against their recorded SHA-256 and
 * shown at once. A scan opens only after its whole-file SHA-256 matches the
 * package; the packaged session is then restored through the session loader,
 * which keeps its own source checks.
 */
import type { Viewer } from '../render/Viewer';
import type { StreamingPointCloud } from '../render/streaming/StreamingPointCloud';
import type { SessionSourceDeps } from './projectFrame';
import { sha256Hex, type HeldDifference } from './comparePair';
import type { ReportFinding } from '../render/measure/reportManifest';
import type { ReviewMeasurement } from '../review/packageManifest';
import { assembleReviewPackage, IMAGE_LAYER_PACKAGE_MAX_BYTES, type AssembleSource, type ReplayInputs } from '../review/assemblePackage';
import { buildReviewPackage, formatOneCopy } from '../review/buildPackage';
import { readAnalysisRecord, type AnalysisRecord } from '../review/analysisRecords';
import { openReviewPackage, ReviewPackageError, type OpenedReviewPackage } from '../review/openPackage';
import { buildComparisonSection, parseComparisonSummary, type ComparisonSummary } from '../review/packageComparison';
import { parseSession } from '../io/session';
import { sessionHoldings, type SessionHoldings } from '../review/packageContents';
import { heldViewLayers } from '../io/sessionFrame';
import { cloudFileOf, markSourceDigestSettled } from '../io/sourceFiles';
import { archiveNameOf } from '../io/archiveSource';
import { packageCopyLine, packageCopyTexts, unsavedCopyParent } from './memoryCopies';
import { wholeFileSha256, onDigestProgress } from '../export/exportDigests';
import { triggerDownload } from '../io/download';
import { imageThumbnail } from '../model/annotationAttachments';
import { openReviewPackageDialog } from '../ui/reviewPackageDialog';
import { spanDays, type ScanTime } from '../terrain/change/acquisitionOrder';
import { createReviewPanel, type PanelAnalysisRecord, type ReplayCheckName, type ReplayStatus, type ReviewPanel } from '../ui/reviewPanel';
import { openAttachmentBlob } from '../ui/attachmentViewer';
import { REVIEW_PACKAGE_EXTENSION } from '../io/sessionFile';
import { withoutFlightPath, withoutSceneMarks } from './packagePictureHold';
import { heldCheckpointComparison } from './heldCheckpointComparison';
import { checkpointSummaryOffer } from './checkpointSummaryRecord';
import { terrainFindingOffers } from './terrainFindingRecord';
import { heldZoneSummary } from './heldZoneSummary';
import { zoneSummaryOffer } from './zoneSummaryRecord';
import { showSidePanel } from './sidePanelRoom';
import { heldSessionWork, keepSessionFiles, sessionAwaitsScan } from './pendingSessionRestore';
import { loadAreaReceiptCheck, loadPackageReplay, loadReplayInputsOffer } from '../lazyChunks';
import { chunkFailureText, classifyLoadError } from './staleChunkReload';
import type { AnalyseContoursResult } from '../terrain/contour/analyseContours';

export interface ReviewShell {
  readonly viewer: Viewer;
  readonly stableIdFor: (viewerId: string) => string | null;
  readonly sourceIdentity?: SessionSourceDeps;
  /** The active session as .olvsession JSON, or why it cannot be saved. `leftOut` gets one sentence for each thing the session could not hold. */
  readonly sessionJson: (leftOut: (sentence: string) => void) => Promise<string | { readonly refused: string }>;
  /** The scan report as a PDF, handed to `deliver`; the sections that failed. */
  readonly report: (deliver: (blob: Blob, fileName: string) => void) => Promise<readonly string[]>;
  /** One measurement's figure as the report states it, or none. */
  readonly measurementFigure: (measurementId: string) => Promise<readonly ReportFinding[]>;
  readonly heldComparison: () => HeldDifference | null;
  /** The terrain result on screen, or null. */
  readonly terrainResult?: () => AnalyseContoursResult | null;
  readonly handleFile: (file: File) => Promise<unknown>;
  readonly importSession: (file: File) => Promise<boolean>;
  readonly applyView: (index: number) => void;
  /** The place in the saved-view list of the view read from place `index` of a session file, or -1. */
  readonly savedViewFrom: (file: File, index: number) => number;
  /** The image layers: those held, bottom first, and opening one at a given opacity. */
  readonly imageLayer?: {
    readonly held: () => Promise<ReadonlyArray<{ readonly file: File; readonly opacity: number }>>;
    /** Names of the image layers opened from a web address, which a package leaves out. */
    readonly remote?: () => Promise<readonly string[]>;
    readonly open: (file: File, opacity: number) => Promise<void>;
  };
  readonly toast: (message: string) => void;
  readonly setBusy: (text: string | null) => void;
}

/**
 * Checked package files kept in memory while the panel is open. A file larger
 * than `maxEntryBytes`, or one that would take the total past `maxTotalBytes`,
 * is read from the package again when it is needed.
 */
export const REVIEW_PANEL_CACHE = { maxEntryBytes: 16 * 1024 * 1024, maxTotalBytes: 64 * 1024 * 1024 };

let panel: ReviewPanel | null = null;
let panelAbort: AbortController | null = null;

function closePanel(): void {
  panelAbort?.abort();
  panelAbort = null;
  panel?.dispose();
  panel = null;
}

const fileStem = (name: string): string => name.replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'review';

/** `{ archive }` when the scan's file was read from inside a ZIP or tar archive. */
function archiveField(file: File | undefined): { archive?: string } {
  const archive = archiveNameOf(file);
  return archive ? { archive } : {};
}

/** Why the view read from place `index` of `file` cannot be opened. */
function viewNotOpened(title: string, file: File | null, index: number): string {
  const held = heldSessionWork();
  const waiting = held?.views?.find((v) => v.view.importedFrom?.some((o) => o.file === file && o.index === index));
  const names = waiting ? [...new Set(heldViewLayers(waiting).flatMap((id) => held!.layers.find((l) => l.layerId === id)?.sourceName ?? []))].map((n) => `“${n}”`) : [];
  const why = names.length > 0
    ? `It waits for ${names.join(' and ')}${names.length === 1 ? ', which' : ': one of them'} is not open or matches more than one open scan.`
    : 'It is not in the list of saved views.';
  return `The saved view “${title}” was not opened. ${why}`;
}

/** Every open scan as a package source. */
async function sourcesOf(shell: ReviewShell): Promise<AssembleSource[]> {
  const out: AssembleSource[] = [];
  const v = shell.viewer;
  const streamed = v.streamingCloud ?? null;
  const ids = [...v.clouds()];
  for (const id of ids) {
    const cloud = v.getCloud(id);
    if (!cloud) continue;
    const stable = shell.stableIdFor(id) ?? id;
    const d = await shell.sourceIdentity?.digest(stable).catch(() => null);
    out.push({
      id: stable,
      name: cloud.name ?? id,
      sha256: sha256Hex(d?.sha256),
      ...(d && !d.sha256 && d.note ? { sha256Note: d.note } : {}),
      ...(d?.remote ? { remote: d.remote } : {}),
      ...(cloud.sourceDeclaredPointCount ?? cloud.declaredPointCount ? { pointCount: cloud.sourceDeclaredPointCount ?? cloud.declaredPointCount } : {}),
      ...(cloud.metadata?.crs?.epsg ? { crs: `EPSG:${cloud.metadata.crs.epsg}` } : {}),
      ...archiveField(cloudFileOf(cloud)),
      file: cloudFileOf(cloud) ?? null,
    });
  }
  if (streamed) {
    const stable = shell.stableIdFor(streamed.id) ?? streamed.id;
    const d = await shell.sourceIdentity?.digest(null).catch(() => null);
    out.push({
      id: stable,
      name: streamed.name ?? stable,
      sha256: sha256Hex(d?.sha256),
      ...(d && !d.sha256 && d.note ? { sha256Note: d.note } : {}),
      ...(d?.remote ? { remote: d.remote } : {}),
      ...(streamed.sourcePointCount ? { pointCount: streamed.sourcePointCount } : {}),
      ...(streamed.crs()?.epsg ? { crs: `EPSG:${streamed.crs()!.epsg}` } : {}),
      ...archiveField(cloudFileOf(streamed)),
      file: cloudFileOf(streamed) ?? null,
    });
  }
  return out;
}

function toMeasurement(f: ReportFinding | undefined): ReviewMeasurement | null {
  if (!f) return null;
  return {
    label: f.label.slice(0, 300),
    value: f.value === null || Number.isFinite(f.value) ? f.value : null,
    unit: f.unit.slice(0, 40),
    ...(f.sigma !== undefined && Number.isFinite(f.sigma) && f.sigma >= 0 ? { sigma: f.sigma } : {}),
    caveats: (f.caveats ?? []).slice(0, 20).map((c) => c.slice(0, 1000)),
  };
}

const bytesOf = async (b: Blob): Promise<Uint8Array> => new Uint8Array(await b.arrayBuffer());

/** The replay inputs of the area terrain on screen, or null when there is no such terrain. */
async function areaReplayOffer(shell: ReviewShell, sources: readonly AssembleSource[], sourceIdOf: (layerId: string | null) => string | null) {
  const result = shell.terrainResult?.() ?? null;
  if (!result?.drawnArea) return null;
  const { replayInputsOffer } = await loadReplayInputsOffer();
  const scan = (shell.viewer.streamingCloud ?? null) as StreamingPointCloud | null;
  const listed = sources.find((s) => scan !== null && s.id === sourceIdOf(scan.id));
  const offer = replayInputsOffer(
    result,
    scan && listed ? { id: listed.id, headFingerprint: scan.source?.sourceDigest ?? null, sha256: listed.sha256, ...(listed.sha256Note ? { sha256Note: listed.sha256Note } : {}) } : null,
    `OpenLiDARViewer ${__BUILD_IDENTITY__.version}`,
  );
  return offer && { ...offer, current: () => shell.terrainResult?.() === result && shell.viewer.streamingCloud === scan };
}

const TERRAIN_CHANGED = 'the terrain on screen changed';

/** What a read of the replay points gave: the inputs, or why there are none. */
type ReplayRead = { readonly inputs: ReplayInputs } | { readonly why: string };

/** Create: choose, build, preview. */
export async function createReviewPackage(shell: ReviewShell): Promise<void> {
  const sessionLeftOut: string[] = [];
  const json = await shell.sessionJson((sentence) => { sessionLeftOut.push(sentence); });
  if (typeof json !== 'string') {
    shell.toast(json.refused);
    return;
  }
  const session = parseSession(json);
  const sources = await sourcesOf(shell);
  const held = shell.heldComparison();
  const heldPair = held?.comparison && held.before.stableId && held.after.stableId ? held : null;
  const nameOf = (stable: string | null): string => sources.find((s) => s.id === stable)?.name ?? stable ?? '';
  const createdOf = (viewerId: string): string | undefined => shell.viewer.getCloud(viewerId)?.metadata?.captureDate;
  const order = heldPair?.comparison?.acquisitionOrder;
  const recordedOf = (t: ScanTime | undefined) => (t?.ok ? { recorded: { days: spanDays(t.span), loadedOnly: t.span.loadedOnly } } : {});
  const heldImages = (await shell.imageLayer?.held().catch(() => [])) ?? [];
  const heldCheckpoints = heldCheckpointComparison();
  /** The package's ID of a scan open in the viewer, or null when it is not one of the sources. */
  const sourceIdOf = (layerId: string | null): string | null => {
    const stable = layerId ? shell.stableIdFor(layerId) ?? layerId : null;
    return sources.find((s) => s.id === stable)?.id ?? null;
  };
  const checkpoints = heldCheckpoints ? checkpointSummaryOffer(heldCheckpoints, sourceIdOf(heldCheckpoints.layerId)) : null;
  const heldZone = heldZoneSummary();
  const zone = heldZone ? zoneSummaryOffer(heldZone, sourceIdOf(heldZone.layerId)) : null;
  const remoteImages = (await shell.imageLayer?.remote?.().catch(() => [])) ?? [];
  const replayOffer = await areaReplayOffer(shell, sources, sourceIdOf).catch((e: unknown) => {
    // The rest of the package can still be made.
    shell.toast(`The terrain replay inputs cannot be offered: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  });
  const terrainFindings = new Map(terrainFindingOffers(session.annotations, sources.map((s) => s.id)).map((o) => [o.findingId, o]));
  const replayRead: { last: ReplayRead | null } = { last: null };
  /** Reads the points while the dialog is open, so the author can stop it. A stopped read leaves nothing. */
  const readReplay = async (signal: AbortSignal): Promise<void> => {
    replayRead.last = null;
    let got: ReplayRead;
    try {
      // A terrain replaced before or during the read is not the one the author ticked.
      got = replayOffer!.current() ? { inputs: await replayOffer!.inputs(signal) } : { why: TERRAIN_CHANGED };
    } catch (e) {
      got = { why: e instanceof Error ? e.message : String(e) };
    }
    if (!signal.aborted) replayRead.last = got;
  };
  const inMemory = new Set(shell.viewer.clouds().filter((id) => unsavedCopyParent(shell.viewer.getCloud(id)) !== null).map((id) => shell.stableIdFor(id) ?? id));
  const choices = await openReviewPackageDialog({
    ...(checkpoints ? { checkpointSummary: { unavailable: checkpoints.unavailable, strata: checkpoints.strata, lines: checkpoints.lines } } : {}),
    ...(zone ? { zoneSummary: { name: heldZone!.name, unavailable: zone.unavailable, lines: zone.lines } } : {}),
    ...(replayOffer ? { replayInputs: { unavailable: replayOffer.unavailable, rows: replayOffer.rows, bytes: replayOffer.bytes, lines: replayOffer.lines, read: readReplay } } : {}),
    ...(remoteImages.length > 0 ? { remoteImages } : {}),
    ...(heldImages.length > 0 ? { imageLayers: heldImages.map((h) => ({ name: h.file.name, bytes: h.file.size })) } : {}),
    title: sources[0]?.name ? `Review of ${sources[0].name}` : 'Review package',
    findings: session.annotations.map((a) => ({ id: a.id, title: a.title, hasCamera: !!a.cameraState, ...(a.note ? { hasNote: true } : {}), ...(a.attachments?.length ? { attachments: { count: a.attachments.length, bytes: a.attachments.reduce((n, x) => n + x.bytes, 0) } } : {}), ...(terrainFindings.has(a.id) ? { terrainRecord: terrainFindings.get(a.id)! } : {}) })),
    viewNames: session.views.map((v) => v.name),
    sessionHolds: sessionHoldings(session),
    ...(sessionLeftOut.length > 0 ? { sessionLeftOut } : {}),
    scans: sources.map((s) => ({
      name: s.name,
      bytes: s.file?.size ?? null,
      ...(inMemory.has(s.id) ? { note: packageCopyLine(s.name, !!s.file && !!s.sha256) } : {}),
      unavailable: !s.file ? 'Not opened from a local file.' : !s.sha256 ? `No whole-file SHA-256 (${s.sha256Note ?? 'not computed'}).` : null,
    })),
    ...(heldPair
      ? {
          comparison: {
            before: { name: nameOf(heldPair.before.stableId), ...(createdOf(heldPair.before.viewerId) ? { fileCreated: createdOf(heldPair.before.viewerId) } : {}), ...recordedOf(order?.before) },
            after: { name: nameOf(heldPair.after.stableId), ...(createdOf(heldPair.after.viewerId) ? { fileCreated: createdOf(heldPair.after.viewerId) } : {}), ...recordedOf(order?.after) },
          },
        }
      : {}),
  });
  if (!choices) return;

  shell.setBusy('Making the review package…');
  try {
    const notes: string[] = [...sessionLeftOut];
    let report: { name: string; bytes: Uint8Array } | null = null;
    if (choices.includeReport) {
      let pdf: { blob: Blob; name: string } | null = null;
      const failed = await shell.report((blob, name) => { pdf = { blob, name }; });
      const got = pdf as { blob: Blob; name: string } | null;
      if (got) report = { name: got.name, bytes: await bytesOf(got.blob) };
      if (failed.length > 0) shell.toast(`The report was made without these sections: ${failed.join(', ')}.`);
    }
    let overview: Uint8Array | null = null;
    if (choices.includeOverview) {
      // The markers of the ticked findings, numbered as in the packaged session.
      const ticked = new Set(choices.findings.map((f) => f.id));
      const annotations = session.annotations.filter((a) => ticked.has(a.id)).map((a) => a.id);
      // A picture that cannot be made is left out and reported, and the package is still made.
      try {
        const take = () => withoutSceneMarks(() => shell.viewer.snapshot({ annotations, measurements: true, colorbar: true }));
        const { value: png, leftOut } = await (choices.leaveOutFlightPath ? withoutFlightPath(take) : take());
        const jpeg = png ? await imageThumbnail(png, 1600) : null;
        if (jpeg) {
          overview = await bytesOf(jpeg);
          notes.push(...leftOut);
        }
      } catch (e) {
        console.warn('[review package] the picture of the current view could not be made', e);
        overview = null;
      }
      if (!overview) {
        notes.push('The picture of the current view is left out: it could not be made.');
        shell.toast('The picture of the current view could not be made. The package has no picture.');
      }
    }
    const measurements = new Map<string, ReviewMeasurement>();
    for (const f of choices.findings) {
      const a = session.annotations.find((x) => x.id === f.id);
      if (!a?.linkedMeasurementId) continue;
      const m = toMeasurement((await shell.measurementFigure(a.linkedMeasurementId).catch(() => []))[0]);
      if (m) measurements.set(f.id, m);
    }
    let comparison: Parameters<typeof assembleReviewPackage>[0]['comparison'];
    if (choices.includeComparison && heldPair?.comparison) {
      const c = heldPair.comparison;
      const section = await buildComparisonSection({
        before: { sourceId: heldPair.before.stableId!, name: nameOf(heldPair.before.stableId), acquired: choices.acquired.before },
        after: { sourceId: heldPair.after.stableId!, name: nameOf(heldPair.after.stableId), acquired: choices.acquired.after },
        comparison: c.cmp,
        horizontalUnitToMetres: c.horizontalUnitToMetres,
        resultLines: c.resultLines,
        ...(c.stableGround ? { stableGround: c.stableGround } : {}),
        ...(c.acquisitionOrder ? { acquisitionOrder: c.acquisitionOrder } : {}),
        raster: { stem: heldPair.stem, asc: heldPair.asc(), sidecars: heldPair.sidecars ?? [] },
      });
      comparison = { section, beforeSourceId: heldPair.before.stableId!, afterSourceId: heldPair.after.stableId! };
    }
    const imageLayers: Array<{ name: string; bytes: Uint8Array | null; opacity: number }> = [];
    for (const h of heldImages) {
      // The size is checked before the read: a file of several GB may not fit in memory.
      const tooLarge = h.file.size > IMAGE_LAYER_PACKAGE_MAX_BYTES;
      if (tooLarge || choices.includeImageLayer) imageLayers.push({ name: h.file.name, bytes: tooLarge ? null : await bytesOf(h.file), opacity: h.opacity });
    }
    const analysis: AnalysisRecord[] = [];
    if (choices.checkpointSummary && checkpoints) {
      if (heldCheckpointComparison() === heldCheckpoints) analysis.push(checkpoints.record(choices.checkpointSummary.stratumNames));
      else notes.push('The checkpoint summary is left out: the terrain on screen changed, or the checkpoints were compared again.');
    }
    if (choices.zoneSummary && zone) {
      if (heldZoneSummary() === heldZone) analysis.push(zone.record());
      else notes.push('The zone summary is left out: the scan or the terrain on screen changed, or another boundary was analysed.');
    }
    for (const f of choices.findings) if (f.terrainRecord) analysis.push(terrainFindings.get(f.id)!.record());
    let replay: ReplayInputs | null = null;
    if (choices.replayInputs && replayOffer?.unavailable === null) {
      const read = replayRead.last;
      if (read && 'inputs' in read && replayOffer.current()) replay = read.inputs;
      else notes.push(`The terrain replay inputs are left out: ${read && 'why' in read ? read.why : TERRAIN_CHANGED}.`);
    }
    const id = __BUILD_IDENTITY__;
    const assembled = await assembleReviewPackage({
      title: choices.title,
      project: choices.project,
      createdAt: new Date().toISOString(),
      generator: { app: 'OpenLiDARViewer', version: id.version, commit: id.commit },
      sessionJson: json,
      findings: choices.findings,
      sources,
      includeScans: choices.includeScans,
      includeOtherViews: choices.includeOtherViews,
      ...(choices.leaveOutJobDetails ? { leaveOutJobDetails: true } : {}),
      ...(choices.leaveOutFlightPath ? { leaveOutFlightPath: true } : {}),
      report,
      overview,
      attachmentBlob: (ref) => shell.viewer.annotate.attachments.get(ref),
      measurements,
      ...(comparison ? { comparison } : {}),
      ...(imageLayers.length > 0 ? { imageLayers } : {}),
      ...(analysis.length > 0 ? { analysis } : {}),
      ...(replay ? { replay } : {}),
    });
    const built = await buildReviewPackage(assembled.input);
    const fileName = `${fileStem(choices.title)}${REVIEW_PACKAGE_EXTENSION}`;
    const opened = await openReviewPackage(built.blob, fileName);
    const copy = assembled.input.analysisRecords || assembled.input.replay ? formatOneCopy(assembled.input) : null;
    await showPanel(shell, opened, 'preview', [...assembled.notes, ...notes], {
      sessionHolds: assembled.sessionHolds,
      download: () => triggerDownload(built.blob, fileName),
      ...(copy
        ? {
            formatOne: {
              omitted: copy.omitted,
              download: (signal) => {
                void buildReviewPackage(copy.input, { signal }).then(
                  ({ blob }) => { if (!signal.aborted) triggerDownload(blob, `${fileStem(choices.title)}-format-1${REVIEW_PACKAGE_EXTENSION}`); },
                  (e: unknown) => { if (!signal.aborted) shell.toast(`The format 1 copy could not be made: ${e instanceof Error ? e.message : String(e)}`); },
                );
              },
            },
          }
        : {}),
    });
  } catch (e) {
    shell.toast(`The review package could not be made: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    shell.setBusy(null);
  }
}

/** Open: check the package, show it, and open scans on request. */
export async function openReviewPackageFile(file: File, shell: ReviewShell): Promise<void> {
  let opened: OpenedReviewPackage;
  try {
    opened = await openReviewPackage(file, file.name);
  } catch (e) {
    const msg = e instanceof ReviewPackageError ? [e.message, ...e.problems.slice(0, 5)].join(' ') : `This file cannot be opened as a review package: ${e instanceof Error ? e.message : String(e)}`;
    shell.toast(msg);
    return;
  }
  await showPanel(shell, opened, 'review', [], {});
}

/** What only the author's preview has. The signal aborts when the panel closes. */
interface PreviewSaves {
  readonly sessionHolds?: SessionHoldings;
  readonly download?: () => void;
  readonly formatOne?: { readonly omitted: readonly string[]; readonly download: (signal: AbortSignal) => void };
}

async function showPanel(shell: ReviewShell, pkg: OpenedReviewPackage, mode: 'preview' | 'review', notes: readonly string[], { sessionHolds, download, formatOne }: PreviewSaves): Promise<void> {
  closePanel();
  const m = pkg.manifest;
  const abort = new AbortController();
  panelAbort = abort;
  // Check every listed file except scans, which are checked when opened.
  const failedFiles: { path: string; message: string }[] = [];
  // Why the latest read of a file failed, so a re-read that fails says so rather than blaming the digest.
  const readFailure = new Map<string, { reason: 'digest' | 'damaged' | 'missing'; message: string }>();
  const cache = new Map<string, Uint8Array>();
  let cachedBytes = 0;
  // From the packaged session: the scans that were copies held only in memory.
  let unsavedCopies = new Map<string, string>();
  for (const a of m.artifacts) {
    if (a.type === 'source') continue;
    if (abort.signal.aborted) return;
    const r = await pkg.readArtifact(a.path);
    if (abort.signal.aborted) return;
    if (!r.ok) {
      failedFiles.push({ path: a.path, message: r.message });
      readFailure.set(a.path, r);
    }
    else if (r.bytes.byteLength <= REVIEW_PANEL_CACHE.maxEntryBytes && cachedBytes + r.bytes.byteLength <= REVIEW_PANEL_CACHE.maxTotalBytes) {
      cache.set(a.path, r.bytes);
      cachedBytes += r.bytes.byteLength;
    }
    if (r.ok && a.path === m.session) {
      try {
        unsavedCopies = packageCopyTexts(parseSession(new TextDecoder().decode(r.bytes)), m.sources, mode);
      } catch {
        // Restore findings says why a session cannot be read.
      }
    }
  }
  if (abort.signal.aborted) return;
  const failed = new Set(failedFiles.map((f) => f.path));
  // Status writes go to this package's own panel, never to one opened later.
  let view: ReturnType<typeof createReviewPanel> | null = null;
  const read = async (path: string): Promise<Uint8Array | null> => {
    if (failed.has(path)) return null;
    const hit = cache.get(path);
    if (hit) return hit;
    const r = await pkg.readArtifact(path);
    if (r.ok) return r.bytes;
    readFailure.set(path, r);
    return null;
  };
  /** True when the file was read and its bytes differ from the listed digest or size. */
  const digestFailed = (path: string): boolean => (readFailure.get(path)?.reason ?? 'digest') === 'digest';
  const mediaOf = (path: string): string => m.artifacts.find((a) => a.path === path)?.mediaType ?? 'application/octet-stream';
  let comparison: ComparisonSummary | null = null;
  let comparisonUnreadable = false;
  if (m.comparison) {
    const bytes = await read(m.comparison.summary);
    if (abort.signal.aborted) return;
    if (bytes) {
      try {
        comparison = parseComparisonSummary(JSON.parse(new TextDecoder().decode(bytes)));
      } catch {
        comparison = null;
      }
      comparisonUnreadable = comparison === null;
    }
  }
  if (comparisonUnreadable && m.comparison) {
    failedFiles.push({ path: m.comparison.summary, message: 'The comparison summary is not in the expected form.' });
    failed.add(m.comparison.summary);
  }

  const analysis: PanelAnalysisRecord[] = [];
  for (const entry of m.analysisRecords ?? []) {
    const bytes = await read(entry.path);
    if (abort.signal.aborted) return;
    if (!bytes) {
      analysis.push({ entry, record: null, problem: readFailure.get(entry.path)?.message ?? 'The file could not be read.' });
      continue;
    }
    const r = readAnalysisRecord(entry, bytes);
    analysis.push(r.ok ? { entry, record: r.record, problem: null } : { entry, record: null, problem: r.message });
  }

  // One file for every restore, so a view keeps its place in it (`savedViewFrom`).
  let sessionFile: File | null = null;
  let restored = false;
  let restoring: Promise<void> | null = null;
  const restore = (): Promise<void> => (restoring ??= restoreOnce().finally(() => { restoring = null; }));
  const restoreOnce = async (): Promise<void> => {
    if (!m.session || abort.signal.aborted) return;
    const bytes = await read(m.session);
    if (!bytes) {
      const why = digestFailed(m.session)
        ? 'The packaged session does not match its recorded SHA-256, so findings cannot be restored.'
        : `The packaged session could not be read, so findings cannot be restored: ${readFailure.get(m.session)?.message ?? ''}`;
      view?.setRestore('failed', why);
      return;
    }
    if (abort.signal.aborted) return;
    view?.setRestore('restoring');
    sessionFile ??= new File([bytes as BlobPart], `${fileStem(m.title)}.olvsession`, { type: 'application/json' });
    const ok = await shell.importSession(sessionFile).catch(() => false);
    // From here the findings are in the viewer, so their attachments are stored even if this panel closes.
    const waits = !ok && sessionAwaitsScan(sessionFile);
    if (!ok && !waits) {
      if (abort.signal.aborted) return;
      view?.setRestore('failed', 'The findings were not restored. The message on screen says why.');
      return;
    }
    // Attachment bytes travel in the package, not in the session.
    let session: ReturnType<typeof parseSession> | null = null;
    try {
      session = parseSession(new TextDecoder().decode(bytes));
    } catch {
      session = null;
    }
    const store = shell.viewer.annotate.attachments;
    const files: Array<() => void> = [];
    for (const a of session?.annotations ?? []) {
      for (const ref of a.attachments ?? []) {
        const art = m.artifacts.find((x) => x.type === 'attachment' && x.sha256 === ref.sha256);
        const b = art ? await read(art.path) : null;
        if (!b) continue;
        files.push(() => {
          try {
            store.put(ref, new Blob([b as BlobPart], { type: ref.mediaType }));
          } catch {
            // An attachment whose recorded size or type disagrees stays unavailable; the finding still restores.
          }
        });
      }
    }
    const putFiles = (): void => { for (const put of files) put(); };
    if (waits && sessionAwaitsScan(sessionFile)) {
      // Refused on the open scan and kept for its own: the files go in with the findings.
      keepSessionFiles(sessionFile, putFiles);
      if (!abort.signal.aborted) view?.setRestore('failed', 'The findings were not restored. The message on screen says why.');
      return;
    }
    putFiles();
    restored = true;
    if (abort.signal.aborted) return;
    view?.setRestore('restored');
    // A scan opened outside this panel, or a remote one, gets the image with the findings.
    if (shell.viewer.streamingCloud || shell.viewer.clouds().length > 0) await showImageLayer();
  };

  const checkAndOpen = async (sourceId: string, file: File): Promise<void> => {
    const s = m.sources.find((x) => x.id === sourceId);
    if (!s) return;
    const want = sha256Hex(s.sha256);
    if (abort.signal.aborted) return;
    if (!want) {
      await shell.handleFile(file);
      if (restored && (shell.viewer.streamingCloud || shell.viewer.clouds().length > 0)) await showImageLayer();
      view?.setSource(sourceId, { kind: 'unchecked', reason: `the package records no whole-file SHA-256 for ${s.name}.` });
      return;
    }
    view?.setSource(sourceId, { kind: 'checking', fraction: 0 });
    const off = onDigestProgress(file, (fraction) => view?.setSource(sourceId, { kind: 'checking', fraction }));
    let sha: string | null;
    try {
      sha = await wholeFileSha256(file, abort.signal);
    } catch (e) {
      if (abort.signal.aborted) return;
      view?.setSource(sourceId, { kind: 'failed', message: `The file could not be read: ${e instanceof Error ? e.message : String(e)}` });
      return;
    } finally {
      off();
    }
    if (abort.signal.aborted) return;
    if (sha === null) {
      view?.setSource(sourceId, { kind: 'failed', message: 'The file could not be read, so it was not checked against the package.' });
      return;
    }
    if (sha256Hex(sha) !== want) {
      view?.setSource(sourceId, { kind: 'different' });
      return;
    }
    view?.setSource(sourceId, { kind: 'opening' });
    try {
      markSourceDigestSettled(file, want);
      await shell.handleFile(file);
    } catch (e) {
      view?.setSource(sourceId, { kind: 'failed', message: `The file matches the package but did not open: ${e instanceof Error ? e.message : String(e)}` });
      return;
    }
    if (abort.signal.aborted) return;
    const streamed = shell.viewer.streamingCloud;
    const opened = (!!streamed && cloudFileOf(streamed) === file) || shell.viewer.clouds().some((id) => {
      const c = shell.viewer.getCloud(id);
      return !!c && cloudFileOf(c) === file;
    });
    if (!opened) {
      view?.setSource(sourceId, { kind: 'failed', message: 'The file matches the package but did not open. The message on screen says why.' });
      return;
    }
    view?.setSource(sourceId, { kind: 'same' });
    if (!restored) await restore();
    await showImageLayer();
  };

  // The packaged image layers, drawn bottom first once a scan is open so they are placed over it.
  let imageShown = false;
  const showImageLayer = async (): Promise<void> => {
    if (mode !== 'review' || imageShown || !m.imageLayers || !shell.imageLayer || abort.signal.aborted) return;
    imageShown = true;
    for (const il of m.imageLayers) {
      const b = await read(il.path);
      if (abort.signal.aborted) return;
      if (!b) shell.toast(`The image layer ${il.name} does not match its recorded SHA-256 and is not shown.`);
      else await shell.imageLayer.open(new File([b as BlobPart], il.name, { type: 'image/tiff' }), il.opacity);
    }
  };

  /** Repeat the packaged receipt on the scan that is open. */
  const replayOnScan = async (signal: AbortSignal): Promise<ReplayStatus> => {
    const [{ checkReceiptText }, { replayOutcome }] = await Promise.all([loadAreaReceiptCheck(), loadPackageReplay()]);
    const receipt = await read(m.replay!.receipt);
    if (!receipt) return { kind: 'stopped', message: 'The packaged receipt could not be read.' };
    const r = await checkReceiptText(new TextDecoder().decode(receipt), shell.viewer, signal);
    switch (r.kind) {
      case 'cancelled': return r;
      case 'stopped': return { kind: 'stopped', message: 'The open scan changed.' };
      case 'done': return replayOutcome(r);
      default: return { kind: 'stopped', message: r.message };
    }
  };
  /** Compute the packaged terrain from the packaged points. */
  const replayOnPoints = async (signal: AbortSignal): Promise<ReplayStatus> => {
    const { replayPackagedTerrain, replayOutcome } = await loadPackageReplay();
    const r = await replayPackagedTerrain({ manifest: m, read, signal });
    return r.kind === 'done' ? replayOutcome(r) : r;
  };
  let replaying: AbortController | null = null;
  const runReplay = async (check: ReplayCheckName): Promise<void> => {
    if (replaying || abort.signal.aborted) return;
    const run = new AbortController();
    replaying = run;
    const end = (): void => run.abort();
    abort.signal.addEventListener('abort', end, { once: true });
    view?.setReplay(check, { kind: 'running' });
    const status = await (check === 'terrain' ? replayOnPoints : replayOnScan)(run.signal)
      .catch((e: unknown): ReplayStatus => ({ kind: 'stopped', message: classifyLoadError(e) === 'stale-chunk' ? chunkFailureText('The terrain replay') : e instanceof Error ? e.message : String(e) }));
    abort.signal.removeEventListener('abort', end);
    replaying = null;
    if (!abort.signal.aborted) view?.setReplay(check, run.signal.aborted ? { kind: 'cancelled' } : status);
  };

  const urls: string[] = [];
  panel = createReviewPanel({
    manifest: m,
    fileName: pkg.fileName,
    mode,
    failedFiles,
    notes,
    ...(sessionHolds ? { sessionHolds } : {}),
    comparison,
    ...(analysis.length > 0 ? { analysis } : {}),
    ...(unsavedCopies.size > 0 ? { unsavedCopies } : {}),
    ...(m.replay ? { replay: { run: (check: ReplayCheckName) => void runReplay(check), cancel: () => replaying?.abort() } } : {}),
    ...(formatOne ? { formatOne: { omitted: formatOne.omitted, download: () => formatOne.download(abort.signal) } } : {}),
    imageUrl: async (path) => {
      const b = await read(path);
      // A closed panel has revoked its URLs; one made now would never be revoked.
      if (!b || abort.signal.aborted) return null;
      const url = URL.createObjectURL(new Blob([b as BlobPart], { type: mediaOf(path) }));
      urls.push(url);
      return url;
    },
    openArtifact: (path) => {
      void read(path).then((b) => {
        if (abort.signal.aborted) return;
        if (!b) {
          shell.toast(digestFailed(path)
            ? `"${path}" does not match its recorded SHA-256 and is not opened.`
            : `"${path}" could not be read and is not opened: ${readFailure.get(path)?.message ?? ''}`);
          return;
        }
        const a = m.artifacts.find((x) => x.path === path);
        openAttachmentBlob(a?.name ?? path.split('/').pop() ?? path, mediaOf(path), new Blob([b as BlobPart]));
      });
    },
    openIncludedScan: (sourceId) => {
      void pkg.sourceFile(sourceId).then(
        (f) => {
          if (f) void checkAndOpen(sourceId, f);
          else view?.setSource(sourceId, { kind: 'failed', message: 'The scan is not in the package.' });
        },
        (e: unknown) => view?.setSource(sourceId, { kind: 'failed', message: `The scan in the package could not be read: ${e instanceof Error ? e.message : String(e)}` }),
      );
    },
    checkMyCopy: (sourceId, file) => void checkAndOpen(sourceId, file),
    restoreFindings: () => void restore(),
    openSavedView: (viewId, findingId) => {
      const v = m.views.find((x) => x.id === viewId);
      if (!v || v.sessionView === null) return;
      // Views can wait for a scan, move in the list or be deleted, so the packaged place is not the place in the list.
      const at = sessionFile ? shell.savedViewFrom(sessionFile, v.sessionView) : -1;
      if (at < 0) shell.toast(viewNotOpened(v.title, sessionFile, v.sessionView));
      else shell.applyView(at);
      if (findingId) shell.viewer.annotate.select(findingId);
    },
    ...(download ? { download } : {}),
    onClose: () => closePanel(),
  });
  const p = panel;
  view = p;
  abort.signal.addEventListener('abort', () => {
    for (const u of urls) URL.revokeObjectURL(u);
  });
  showSidePanel(p.element);
  if (mode === 'review' && !m.session) p.setRestore('failed', 'The package holds no session, so there are no findings to restore.');
}

