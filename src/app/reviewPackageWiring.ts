/**
 * reviewPackageWiring.ts: create and open review packages in the running app.
 *
 * Create: the author chooses findings, views and files; the package is built,
 * then shown in the review panel as the recipient will see it, with a
 * Download button. Nothing is written until the author downloads it.
 *
 * Open: the package's files are checked against their recorded SHA-256 and
 * shown at once. A scan whose whole-file SHA-256 the package records opens only
 * from a file that matches it; the packaged session is then restored through
 * the session loader, which keeps its own source checks. A copy of a scan
 * recorded without one opens unchecked, and the panel says so.
 */
import type { Viewer } from '../render/Viewer';
import type { StreamingPointCloud } from '../render/streaming/StreamingPointCloud';
import type { SessionSourceDeps } from './projectFrame';
import { sha256Hex, type HeldDifference } from './comparePair';
import type { ReportFinding } from '../render/measure/reportManifest';
import type { Measurement } from '../render/measure/types';
import { REVIEW_TITLE_FIELD_MAX, type ReviewMeasurement } from '../review/packageManifest';
import { shortened } from '../review/packageViews';
import { findingSourceId } from '../review/findingSource';
import { assembleReviewPackage, IMAGE_LAYER_PACKAGE_MAX_BYTES, type AssembleSource, type ReplayInputs } from '../review/assemblePackage';
import { buildReviewPackage, formatOneCopy } from '../review/buildPackage';
import { readAnalysisRecord, type AnalysisRecord } from '../review/analysisRecords';
import { openReviewPackage, ReviewPackageError, type OpenedReviewPackage } from '../review/openPackage';
import { buildComparisonSection, parseComparisonSummary, type ComparisonSummary } from '../review/packageComparison';
import { parseSession } from '../io/session';
import { sessionHoldings, uncheckedCopyText, type SessionHoldings } from '../review/packageContents';
import { heldViewLayers } from '../io/sessionFrame';
import { streamRecordOf } from '../io/previewRecord';
import { cloudFileOf, markSourceDigestSettled } from '../io/sourceFiles';
import { archiveNameOf } from '../io/archiveSource';
import { packageCopyLine, packageCopyTexts, unsavedCopyParent } from './memoryCopies';
import { ownerIdsOf } from './measurementOwnership';
import { wholeFileSha256, onDigestProgress } from '../export/exportDigests';
import { supportVerdict } from '../export/supportVerdict';
import { triggerDownload } from '../io/download';
import { AttachmentRefusal, imageThumbnail } from '../model/annotationAttachments';
import { openReviewPackageDialog } from '../ui/reviewPackageDialog';
import { spanDays, type ScanTime } from '../terrain/change/acquisitionOrder';
import { createReviewPanel, type PanelAnalysisRecord, type ReplayCheckName, type ReplayStatus, type ReviewPanel } from '../ui/reviewPanel';
import { openAttachmentBlob } from '../ui/attachmentViewer';
import { REVIEW_PACKAGE_EXTENSION } from '../io/sessionFile';
import { flightPathRevision, withPackageFlightPath, withoutSceneMarks } from './packagePictureHold';
import { heldCheckpointComparison } from './heldCheckpointComparison';
import { checkpointSummaryOffer } from './checkpointSummaryRecord';
import { terrainFindingOffers } from './terrainFindingRecord';
import { heldZoneSummary } from './heldZoneSummary';
import { zoneSummaryOffer } from './zoneSummaryRecord';
import { showSidePanel } from './sidePanelRoom';
import { heldSessionWork } from './pendingSessionRestore';
import { whenSessionApplied } from './sessionApplied';
import { loadAreaReceiptCheck, loadMeasurementExportActions, loadPackageReplay, loadReplayInputsOffer } from '../lazyChunks';
import { chunkFailureText, classifyLoadError } from './staleChunkReload';
import type { AnalyseContoursResult } from '../terrain/contour/analyseContours';

/** The module that works out a measured figure. */
type FigureModule = Awaited<ReturnType<typeof loadMeasurementExportActions>>;

export interface ReviewShell {
  readonly viewer: Viewer;
  /** Viewer ID of the scan the report describes: the active one, or a stream on screen by itself. */
  readonly activeScanId?: () => string | null;
  readonly stableIdFor: (viewerId: string) => string | null;
  /** The coordinate system in effect for the active scan. */
  readonly crsCurrent?: () => object | null;
  readonly sourceIdentity?: SessionSourceDeps;
  /** The active session as .olvsession JSON, or why it cannot be saved. `leftOut` gets one sentence for each thing the session could not hold. */
  readonly sessionJson: (leftOut: (sentence: string) => void) => Promise<string | { readonly refused: string }>;
  /** The scan report as a PDF, handed to `deliver` with the scan it describes; the sections that failed. */
  readonly report: (deliver: (blob: Blob, fileName: string, scan?: object) => void, onCapture?: () => void) => Promise<readonly string[]>;
  /** One measurement's figure as the report states it, or none. The measurement is read in this call, with the loaded module. */
  readonly measurementFigure: (measurementId: string, refuse: (why: string) => void, actions: FigureModule) => Promise<readonly ReportFinding[]>;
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

/**
 * The package's ID of the open stream. A large LAS or LAZ goes by its layer
 * record, which its notes and measurements name: its viewer ID holds the file
 * name and can be longer than a package allows.
 */
const streamSourceId = (shell: ReviewShell, stream: { readonly id: string }): string =>
  streamRecordOf(stream)?.layerId ?? shell.stableIdFor(stream.id) ?? stream.id;

/** Every open scan as a package source. */
async function sourcesOf(shell: ReviewShell): Promise<AssembleSource[]> {
  const out: AssembleSource[] = [];
  const v = shell.viewer;
  const streamed = v.streamingCloud ?? null;
  const ids = [...v.clouds()];
  // Asked for first: with null the digest is that of the stream open at the call.
  const streamedDigest = streamed ? await shell.sourceIdentity?.digest(null).catch(() => null) : null;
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
    const id = streamSourceId(shell, streamed);
    const d = streamedDigest;
    out.push({
      id,
      name: streamed.name ?? id,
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

/**
 * Why an open scan cannot go in the package, or null when it can. When the
 * package cannot confirm its data, this also says how the recipient opens it.
 * Of a scan held only `inMemory` the recipient has no copy but the one sent.
 */
function notIncluded(s: AssembleSource, inMemory: boolean): string | null {
  if (s.file) return s.sha256 ? null : `No whole-file SHA-256 (${s.sha256Note ?? 'not computed'}). ${uncheckedCopyText(inMemory ? 'the file you send' : undefined)}`;
  const r = s.remote;
  if (!r || r.headFingerprint) return 'Not opened from a local file.';
  const full = r.addressPartial ? ', and needs the full URL from you, because the package leaves out its query string or sign-in' : '';
  return `Not opened from a local file. The recipient opens it from ${r.address}${full}. Nothing in the package can confirm that it is the same data.`;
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

/** The measured figure of a finding, or why it has none. */
type Figure = { readonly value: ReviewMeasurement } | { readonly why: string };
type SessionFinding = ReturnType<typeof parseSession>['annotations'][number];

/** The figures of the findings with a linked measurement, by finding. The measurements are all read in this call, before its first wait. */
async function figuresOf(shell: ReviewShell, actions: FigureModule | null, findings: readonly SessionFinding[]): Promise<Map<string, Figure>> {
  const figures = new Map<string, Figure>();
  await Promise.all(findings.map(async ({ id, linkedMeasurementId }) => {
    if (!linkedMeasurementId) return;
    let why = 'it could not be read';
    const read = actions ? await shell.measurementFigure(linkedMeasurementId, (reason) => { why = reason; }, actions).catch(() => []) : [];
    const value = toMeasurement(read[0]);
    figures.set(id, value ? { value } : { why });
  }));
  return figures;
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
const WORK_CHANGED = 'measurements or annotations changed while the package was being made';
const FIGURES_CHANGED = 'the coordinate system, or the units, figures or support grades of the measurements changed while the package was being made';
const SCAN_CHANGED = 'a scan was opened, closed or made active while the package was being made';
const PICTURE = 'picture of the current view';
const REPORT = 'scan report';

/** The message of an error, with the first problems of a package that is not valid. */
const packageErrorText = (e: unknown): string =>
  e instanceof ReviewPackageError ? [e.message, ...e.problems.slice(0, 5)].join(' ') : e instanceof Error ? e.message : String(e);

/** What a read of the replay points gave: the inputs, or why there are none. */
type ReplayRead = { readonly inputs: ReplayInputs } | { readonly why: string };

/** The scans a linked measurement was made on, as a caveat; null when that is the scan of its finding. */
function measuredElsewhere(m: Measurement | undefined, findingScan: string | null, nameOf: (id: string) => string): string | null {
  const ids = [...new Set(m ? ownerIdsOf(m) : [])];
  return ids.length === 0 || (ids.length === 1 && ids[0] === findingScan) ? null : `Measured on ${ids.map(nameOf).join(' and ')}.`;
}

let preparing = false;

/** One package at a time: hashing a large file before the dialog opens can take a while. */
export async function createReviewPackage(shell: ReviewShell): Promise<void> {
  if (preparing) {
    shell.toast('A review package is being prepared.');
    return;
  }
  preparing = true;
  try {
    await makeReviewPackage(shell);
  } catch (e) {
    // The writer below says its own failures. This one is a failure before the dialog opened.
    shell.toast(classifyLoadError(e) === 'stale-chunk'
      ? chunkFailureText('The review package tool')
      : `The review package could not be prepared. ${packageErrorText(e)}`);
  } finally {
    preparing = false;
  }
}

/** What the app itself records on work: its grade, its scan and what a figure was read from. */
const RECORDED = ['trust', 'owner', 'pickLayers', 'profileProvenance', 'profileChartResidentOnly', 'volumeResidentOnly'];
/** The figures the app reads from the points. */
const FIGURES = ['profileChart', 'profileWithheld', 'profileMethod', 'profileCoverageNote', 'profileFileRead', 'volume', 'derivedUpAxis', 'derivedWithheld'];

/**
 * Tells why the work in the scene changed since this call, or null while it is
 * the same. Compared by value, since a vertex is moved in place.
 */
function workWatch(shell: ReviewShell): () => string | null {
  const { viewer } = shell;
  const without = (keys: readonly string[]): string => JSON.stringify(
    [viewer.measure?.getMeasurements?.(), viewer.annotate?.getAnnotations?.()],
    (key, value: unknown) => (keys.includes(key) ? undefined : value),
  );
  const edits = (): string => without([...RECORDED, ...FIGURES]);
  const figures = (): string => {
    const m = viewer.measure;
    return without(RECORDED) + JSON.stringify([shell.crsCurrent?.(), m?.unitSystem, m?.unitToMetres, m?.verticalUnitToMetres, m?.crsKnown, m?.geographicCrs, m?.verticalRefused, m?.verticalUnitInvalid]);
  };
  // The report and the findings print the grade and caption of each measurement, not the reasons behind them.
  const support = (): Map<string, string | null> => new Map((viewer.measure?.getMeasurements?.() ?? []).map((m) => [m.id, supportVerdict(m)]));
  const graded = support();
  /** Whether a measurement has another grade. Work of a closed scan loses its grade, and the report leaves it out. */
  const regraded = (): boolean => {
    const open = new Set([...viewer.clouds(), ...(viewer.streamingCloud ? [viewer.streamingCloud.id] : [])].flatMap((id) => [id, shell.stableIdFor(id) ?? id]));
    const at = support();
    return (viewer.measure?.getMeasurements?.() ?? []).some((m) => at.get(m.id) !== graded.get(m.id) && ownerIdsOf(m).every((id) => open.has(id)));
  };
  const [work, read] = [edits(), figures()];
  return () => (edits() !== work ? WORK_CHANGED : figures() !== read || regraded() ? FIGURES_CHANGED : null);
}

async function makeReviewPackage(shell: ReviewShell): Promise<void> {
  const sessionLeftOut: string[] = [];
  // Loaded before the session is read, so that no wait lies between the session and the figures.
  const actions = await loadMeasurementExportActions().catch(() => null);
  // Read before the session, so a path that arrives while it is read counts as another path.
  const pathRevision = flightPathRevision();
  const json = await shell.sessionJson((sentence) => { sessionLeftOut.push(sentence); });
  if (typeof json !== 'string') {
    shell.toast(json.refused);
    return;
  }
  const session = parseSession(json);
  // The dialog, the report and the picture must all describe the same work.
  // Stable layer IDs can survive a reload, so also retain the actual cloud.
  const scanToReport = (): object | null => shell.viewer.getCloud(shell.activeScanId?.() ?? '') ?? shell.viewer.streamingCloud;
  const reportedScan = scanToReport();
  const reportedId = shell.activeScanId?.() ?? null;
  const originalStream = shell.viewer.streamingCloud;
  const workChange = workWatch(shell);
  // The session holds the class codes and the terrain result of this moment. The
  // report reads those of the active scan, the picture those of every scan.
  const terrain = shell.terrainResult?.() ?? null;
  const codeChanges = (id: string): number => shell.viewer.classCodeChanges?.(id) ?? 0;
  const stableKey = (id: string): string => shell.stableIdFor(id) ?? id;
  const classEdits = new Map(shell.viewer.clouds().map((id) => [stableKey(id), codeChanges(id)] as const));
  const changeFor = (what: string): string | null => {
    const changed = shell.viewer.clouds().some((id) =>
      (what === PICTURE || id === reportedId) && codeChanges(id) !== (classEdits.get(stableKey(id)) ?? 0));
    if (changed) return 'the classification changed while the package was being made';
    return (shell.terrainResult?.() ?? null) !== terrain ? `${TERRAIN_CHANGED} while the package was being made` : workChange();
  };
  // Read with the session, as the package states it: a measurement can be edited at every wait from here on.
  const [figures, sources] = await Promise.all([figuresOf(shell, actions, session.annotations), sourcesOf(shell)]);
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
    if (!layerId) return null;
    const stream = shell.viewer.streamingCloud;
    const id = stream?.id === layerId ? streamSourceId(shell, stream) : shell.stableIdFor(layerId) ?? layerId;
    return sources.find((s) => s.id === id)?.id ?? null;
  };
  // The dialog does not hold back a scan that was loading when it opened.
  const activeSource = (): string | null => sourceIdOf(shell.activeScanId?.() ?? null);
  const reported = sourceIdOf(reportedId);
  /** The package's IDs of the scans that are open, null for one it does not list. */
  const openSources = (): (string | null)[] => [...shell.viewer.clouds(), ...(shell.viewer.streamingCloud ? [shell.viewer.streamingCloud.id] : [])].map(sourceIdOf);
  /** Whether a scan was opened or made active. A report made after that can be of another scan. */
  const scanChanged = (): boolean => activeSource() !== reported || openSources().includes(null)
    || (!!reportedId && scanToReport() !== reportedScan)
    || (!!shell.viewer.streamingCloud && originalStream !== shell.viewer.streamingCloud);
  /** The same, or a scan of the package was closed, which a picture would then not show. */
  const sceneChanged = (): boolean => {
    const open = openSources();
    return scanChanged() || sources.some((s) => !open.includes(s.id));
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
    title: sources[0]?.name ? shortened(`Review of ${sources[0].name}`, REVIEW_TITLE_FIELD_MAX) : 'Review package',
    findings: session.annotations.map((a) => ({ id: a.id, title: a.title, hasCamera: !!a.cameraState, ...(a.note ? { hasNote: true } : {}), ...(a.attachments?.length ? { attachments: { count: a.attachments.length, bytes: a.attachments.reduce((n, x) => n + x.bytes, 0) } } : {}), ...(terrainFindings.has(a.id) ? { terrainRecord: terrainFindings.get(a.id)! } : {}) })),
    viewNames: session.views.map((v) => v.name),
    sessionHolds: sessionHoldings(session),
    ...(sessionLeftOut.length > 0 ? { sessionLeftOut } : {}),
    scans: sources.map((s) => ({
      name: s.name,
      bytes: s.file?.size ?? null,
      ...(inMemory.has(s.id) ? { note: packageCopyLine(s.name, !!s.file && !!s.sha256) } : {}),
      unavailable: notIncluded(s, inMemory.has(s.id)),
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
    // What had changed when the report or the picture read the work. An edit can be undone before either is finished.
    const seenChange = new Map<string, string>();
    const noteChange = (what: string): void => {
      const change = changeFor(what);
      if (change !== null) seenChange.set(what, change);
    };
    /** Notes that `what` is left out because the open scans or the active scan changed. Returns the sentences for a message. */
    const leaveOut = (...what: string[]): string[] => {
      // A scan that opens or closes can move or remove work, so the scan is the reason given first.
      const reason = (w: string): string => (sceneChanged() ? null : seenChange.get(w) ?? changeFor(w)) ?? SCAN_CHANGED;
      const lines = what.map((w) => `The ${w} is left out: ${reason(w)}.`);
      notes.push(...lines);
      return lines;
    };
    const say = (lines: readonly string[]): void => { if (lines.length > 0) shell.toast(lines.join(' ')); };
    let report: { name: string; bytes: Uint8Array } | null = null;
    // A scan can open, close or become active at each wait.
    const reportWanted = choices.includeReport && !changeFor(REPORT) && !scanChanged();
    let pictureWanted = choices.includeOverview && !changeFor(PICTURE) && !sceneChanged();
    say(leaveOut(...(choices.includeReport && !reportWanted ? [REPORT] : []), ...(choices.includeOverview && !pictureWanted ? [PICTURE] : [])));
    if (reportWanted) {
      const asked = scanToReport();
      let pdf: { blob: Blob; name: string; scan?: object } | null = null;
      // With its scan closed the report can fail. It is then left out, and the package is still made.
      const failed = await shell.report((blob, name, scan) => { pdf = { blob, name, scan }; }, () => noteChange(REPORT)).catch((e: unknown) => {
        if (scanToReport() === asked) throw e;
        return [];
      });
      const got = pdf as { blob: Blob; name: string; scan?: object } | null;
      const lines: string[] = [];
      if (seenChange.has(REPORT) || changeFor(REPORT) !== null || (got ? got.scan && got.scan !== asked : scanToReport() !== asked)) lines.push(...leaveOut(REPORT));
      else {
        if (got) report = { name: got.name, bytes: await bytesOf(got.blob) };
        if (failed.length > 0) lines.push(`The report was made without these sections: ${failed.join(', ')}.`);
      }
      if (pictureWanted && (sceneChanged() || changeFor(PICTURE) !== null)) {
        lines.push(...leaveOut(PICTURE));
        pictureWanted = false;
      }
      say(lines);
    }
    let overview: Uint8Array | null = null;
    if (pictureWanted) {
      // The markers of the ticked findings, numbered as in the packaged session.
      const ticked = new Set(choices.findings.map((f) => f.id));
      const annotations = session.annotations.filter((a) => ticked.has(a.id)).map((a) => a.id);
      let changedMeanwhile = false;
      // A picture that cannot be made is left out and reported, and the package is still made.
      try {
        const take = () => withoutSceneMarks(() => shell.viewer.snapshot({ annotations, measurements: true, colorbar: true, onOverlays: () => noteChange(PICTURE) }));
        const allowedPath = session.flightPath && !choices.leaveOutFlightPath ? pathRevision : null;
        const { value: png, leftOut } = await withPackageFlightPath(allowedPath, take);
        const pathChanged = allowedPath !== null && flightPathRevision() !== allowedPath;
        changedMeanwhile = seenChange.has(PICTURE) || sceneChanged() || changeFor(PICTURE) !== null;
        const jpeg = png && !changedMeanwhile ? await imageThumbnail(png, 1600) : null;
        if (jpeg) {
          overview = await bytesOf(jpeg);
          notes.push(...leftOut);
          if (pathChanged) notes.push('The flight path changed during preparation. The picture may omit the saved path.');
        }
      } catch (e) {
        console.warn('[review package] the picture of the current view could not be made', e);
        overview = null;
      }
      if (changedMeanwhile) say(leaveOut(PICTURE));
      else if (!overview) {
        notes.push('The picture of the current view is left out: it could not be made.');
        shell.toast('The picture of the current view could not be made. The package has no picture.');
      }
    }
    const measurements = new Map<string, ReviewMeasurement>();
    for (const f of choices.findings) {
      const a = session.annotations.find((x) => x.id === f.id);
      const figure = figures.get(f.id);
      if (!a || !figure) continue;
      if ('why' in figure) {
        notes.push(`“${a.title}” has no measured figure: ${figure.why}.`);
        continue;
      }
      const m = figure.value;
      const elsewhere = measuredElsewhere(session.measurements.find((x) => x.id === a.linkedMeasurementId), findingSourceId(a, sources.map((s) => s.id)), nameOf);
      measurements.set(f.id, elsewhere ? { ...m, caveats: [elsewhere.slice(0, 1000), ...m.caveats].slice(0, 20) } : m);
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
    for (const name of remoteImages) notes.push(`The image layer ${name} is left out: it was opened from a web address.`);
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
    shell.toast(`The review package could not be made: ${packageErrorText(e)}`);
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
    shell.toast(e instanceof ReviewPackageError ? packageErrorText(e) : `This file cannot be opened as a review package: ${packageErrorText(e)}`);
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
    const session = sessionFile;
    if (await shell.importSession(session).catch(() => false)) return findingsRestored(bytes);
    // The session can still be applied later, by Apply anyway in its message or when its own scan opens.
    whenSessionApplied(session, () => void findingsRestored(bytes));
    if (!abort.signal.aborted) view?.setRestore('failed', 'The findings were not restored. The message on screen says why.');
  };
  /** The findings are in the viewer: their attachments are stored, even if this panel has closed, and the panel says so. */
  const findingsRestored = async (bytes: Uint8Array): Promise<void> => {
    // Attachment bytes travel in the package, not in the session.
    let session: ReturnType<typeof parseSession> | null = null;
    try {
      session = parseSession(new TextDecoder().decode(bytes));
    } catch {
      session = null;
    }
    const store = shell.viewer.annotate.attachments;
    for (const a of session?.annotations ?? []) {
      for (const ref of a.attachments ?? []) {
        const art = m.artifacts.find((x) => x.type === 'attachment' && x.sha256 === ref.sha256);
        const b = art ? await read(art.path) : null;
        if (!b) continue;
        try {
          store.put(ref, new Blob([b as BlobPart], { type: ref.mediaType }));
        } catch {
          // An attachment whose recorded size disagrees stays unavailable; the finding still restores. Its type is checked when it is opened.
        }
      }
    }
    restored = true;
    if (abort.signal.aborted) return;
    view?.setRestore('restored');
    // A scan opened outside this panel, or a remote one, gets the image with the findings.
    if (shell.viewer.streamingCloud || shell.viewer.clouds().length > 0) await showImageLayer();
  };

  const openScans = (): object[] => [shell.viewer.streamingCloud, ...shell.viewer.clouds().map((id) => shell.viewer.getCloud(id))].filter((c) => !!c);
  /**
   * Load `file`. Null once a scan of it is open, else the end of a sentence
   * that says it did not open. The loader shows its own errors and returns, so
   * the answer is read from the open scans. An unchecked file can be an archive
   * whose scan holds its own File, so then a scan that was not open before
   * counts too.
   */
  const load = async (file: File, unchecked: boolean): Promise<string | null> => {
    const before = new Set(openScans());
    try {
      await shell.handleFile(file);
    } catch (e) {
      return `did not open: ${e instanceof Error ? e.message : String(e)}`;
    }
    const opened = openScans().some((c) => cloudFileOf(c) === file || (unchecked && !before.has(c)));
    return opened ? null : 'did not open. The message on screen says why, unless the load was cancelled.';
  };

  const checkAndOpen = async (sourceId: string, file: File): Promise<void> => {
    const s = m.sources.find((x) => x.id === sourceId);
    if (!s) return;
    const want = sha256Hex(s.sha256);
    if (abort.signal.aborted) return;
    if (!want) {
      view?.setSource(sourceId, { kind: 'opening' });
      const why = await load(file, true);
      if (abort.signal.aborted) return;
      view?.setSource(sourceId, why === null ? { kind: 'unchecked', reason: `the package records no whole-file SHA-256 for ${s.name}.` } : { kind: 'failed', message: `The file ${why}` });
      if (why === null && restored) await showImageLayer();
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
    markSourceDigestSettled(file, want);
    const why = await load(file, false);
    if (abort.signal.aborted) return;
    if (why !== null) {
      view?.setSource(sourceId, { kind: 'failed', message: `The file matches the package but ${why}` });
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
        try {
          openAttachmentBlob(a?.name ?? path.split('/').pop() ?? path, mediaOf(path), new Blob([b as BlobPart]), b);
        } catch (e) {
          if (!(e instanceof AttachmentRefusal)) throw e;
          shell.toast(e.message);
        }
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

