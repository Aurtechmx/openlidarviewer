/**
 * editableClipCopy.ts: open the points inside a Keep inside clip of a streamed
 * COPC scan as a loaded scan, so their classes can be edited.
 *
 * The clip is read by the complete reader of the full-resolution export
 * (`streamCropExport.ts`), written as LAS 1.4 and handed to the ordinary open
 * route as a file. That route asks before work is lost and closes the stream
 * only once the copy is on screen, so a refusal, a cancel or a failure at any
 * step leaves the open scan as it was.
 *
 * The copy has to load in full: its points are limited by the device's point
 * budget and by the memory that making and opening it takes.
 *
 * Loaded on first use.
 */
import type { CrsInfo } from '../io/crs';
import type { ResolvedCrs } from '../geo/CoordinateTypes';
import type { ClipBox } from '../render/clip/clipBox';
import type { ConfirmChoice, ConfirmOptions } from '../ui/Modal';
import type { PointCloud } from '../model/PointCloud';
import type { IndexGap } from '../render/streaming/StreamingOctree';
import { withoutBaseCode } from '../convert/baseCode';
import { scanFitsDegrees, type StreamExtent } from '../io/possibleDegrees';
import { memoryCeilingBytes, planLoad } from '../io/loadPlan';
import { estimateBoxPoints } from '../io/copc/copcBoxEstimate';
import { formatByteSize, groupInt } from '../io/formatByteSize';
import { cloudFileOf } from '../io/sourceFiles';
import { sourceCreditsOf } from '../model/sourceCredit';
import { loadConvertEngine, loadLas14Availability, loadModal } from '../lazyChunks';
import { problemWords } from './indexGapReason';
import { cropStreamOf, indexGapText, readStreamCrop, type CropStream, type CropViewer } from './streamCropExport';
import { markMemoryCopySaved, rememberMemoryCopy } from './memoryCopies';
import { whileSceneWhole } from './sceneWhole';

/**
 * The most memory a copy may take, whatever the device reports: the low end of
 * what one browser tab can hold, as for a whole-file E57 decode.
 */
export const EDITABLE_COPY_CEILING_BYTES = 2_000_000_000;

/*
 * Set at least a tenth above the peaks that `npm run benchmark:editable-copy-memory` measured:
 * the growth of a Node process's high-water resident size while a generated
 * scan was read, written as LAS 1.4 and loaded back, so the points read, the
 * file bytes and the loaded scan all count. The highest of three runs, in MB,
 * for records of 30, 38 and 100 bytes: 253, 371 and 724 at 1 million points;
 * 955, 1180 and 2653 at 4 million; 1825, 2288 and 5052 at 8 million. The
 * graphics buffers of a browser are not in these figures.
 */
const COPY_FIXED_BYTES = 100_000_000;
const COPY_BYTES_PER_POINT = 60;
const COPY_BYTES_PER_RECORD_BYTE = 7;

/** Peak memory of making and opening a copy of `points` records of `recordLength` bytes. */
export function editableCopyBytes(points: number, recordLength: number): number {
  return Math.round(COPY_FIXED_BYTES + points * (COPY_BYTES_PER_POINT + COPY_BYTES_PER_RECORD_BYTE * recordLength));
}

/** What the device can take. */
export interface CopyDevice {
  readonly renderBudget: number;
  readonly isMobile: boolean;
  readonly deviceMemoryGB: number | undefined;
  /** Memory limit in place of the one worked out from the device. */
  readonly ceilingBytes?: number;
}

const ceilingOf = (d: CopyDevice): number =>
  d.ceilingBytes ?? Math.min(EDITABLE_COPY_CEILING_BYTES, memoryCeilingBytes(d.deviceMemoryGB, d.isMobile));

/** The most points a copy may hold, and which limit sets it. */
export function editableCopyLimit(recordLength: number, device: CopyDevice): { readonly points: number; readonly by: 'budget' | 'memory' } {
  const perPoint = COPY_BYTES_PER_POINT + COPY_BYTES_PER_RECORD_BYTE * recordLength;
  let byMemory = Math.max(0, Math.floor((ceilingOf(device) - COPY_FIXED_BYTES) / perPoint));
  while (byMemory > 0 && editableCopyBytes(byMemory, recordLength) > ceilingOf(device)) byMemory--;
  return device.renderBudget <= byMemory ? { points: Math.floor(device.renderBudget), by: 'budget' } : { points: byMemory, by: 'memory' };
}

/** What a copy of the clip would take, from the file's node list. */
export interface CopyPlan {
  readonly name: string;
  /** Points the box is expected to keep. */
  readonly estimate: number;
  /** Points of the parts of the file the box reaches. */
  readonly candidates: number;
  /** Peak memory for `estimate` points. */
  readonly bytes: number;
  /** The most points the copy may hold. */
  readonly limit: number;
  readonly ceilingBytes: number;
}

type Refusal = { readonly refusal: string };

const SMALLER = 'Make the clip box smaller.';
const NOT_COPC = 'An editable copy is made from a streamed COPC scan that is open on its own.';
const EMPTY = 'The clip box keeps no points of this scan. Move the clip box over the part you need.';
const UNREAD = (problem: string): string => `Part of the file inside the clip box could not be read, so no copy was made: ${problemWords(problem)}. The open scan is unchanged.`;
const INDEX_GAP = (gap: IndexGap): string => `${indexGapText('no copy was made', gap)} The open scan is unchanged.`;

/** Why `clip` cannot make a copy, or null when it can. */
function clipRefusal(clip: ClipBox | null): string | null {
  const holds = 'An editable copy holds the points inside a clip box.';
  if (!clip?.enabled) return `${holds} Turn on a clip box around the part you need.`;
  return clip.mode === 'keep-inside' ? null : `${holds} Set the clip box to Keep inside.`;
}

/** Judge a clip before anything is read. */
export function planEditableCopy(stream: Pick<CropStream, 'name' | 'renderOrigin' | 'source' | 'octree'>, clip: ClipBox | null, device: CopyDevice): CopyPlan | Refusal {
  const noClip = clipRefusal(clip);
  if (noClip) return { refusal: noClip };
  const nodes = stream.octree?.nodes?.();
  if (!nodes) return { refusal: UNREAD('its nodes are not listed') };
  const gap = stream.octree!.indexGap();
  if (gap) return { refusal: INDEX_GAP(gap) };
  const { header } = stream.source.metadata;
  const o = stream.renderOrigin;
  const world = (v: readonly [number, number, number]): [number, number, number] => [v[0] + o[0], v[1] + o[1], v[2] + o[2]];
  const { box } = clip!;
  const e = estimateBoxPoints(nodes.map((n) => n.record), { min: world(box.min), max: world(box.max) }, { min: header.min, max: header.max });
  if (e.candidates === 0) return { refusal: EMPTY };
  const length = header.pointRecordLength;
  const limit = editableCopyLimit(length, device);
  const ceilingBytes = ceilingOf(device);
  if (e.certain > limit.points) {
    const keeps = `The clip box keeps at least ${groupInt(e.certain)} points.`;
    return {
      refusal: limit.by === 'budget'
        ? `${keeps} An editable copy must load in full, and this device loads at most ${groupInt(limit.points)} points in full. ${SMALLER}`
        : `${keeps} Making and opening an editable copy of them needs about ${formatByteSize(editableCopyBytes(e.certain, length))} of memory, above the limit of ${formatByteSize(ceilingBytes)} on this device. ${SMALLER}`,
    };
  }
  return { name: editableCopyName(stream.name), estimate: e.expected, candidates: e.candidates, bytes: editableCopyBytes(e.expected, length), limit: limit.points, ceilingBytes };
}

/** `survey.copc.laz` gives `survey-clip.las`. */
export function editableCopyName(scanName: string): string {
  return `${scanName.replace(/\.(las|laz)$/i, '').replace(/\.copc$/i, '') || 'scan'}-clip.las`;
}

type Crs = CrsInfo | ResolvedCrs | null;

const sameCrs = (a: Crs, b: Crs): boolean => a === b || ((a?.epsg ?? null) === (b?.epsg ?? null) && (a?.wkt ?? null) === (b?.wkt ?? null));

/** Why the copy of a clip of `stream` cannot be written in `given`, or null when it can. */
async function crsRefusal(given: Crs, stream: object | null): Promise<string | null> {
  const crs = given && withoutBaseCode(given, () => scanFitsDegrees(null, stream as StreamExtent | null));
  if (crs?.epsg == null && !crs?.wkt) {
    return 'An editable copy is a LAS 1.4 file, which needs the coordinate system of the scan, and this scan has none. Set it under Coordinate system and try again.';
  }
  const { las14Availability } = await loadLas14Availability();
  const can = las14Availability({ mode: 'keep', sourceEpsg: crs.epsg ?? null, sourceWkt: crs.wkt ?? null, targetEpsg: null, sourceCrs: crs });
  return can.ok ? null : `An editable copy is a LAS 1.4 file. ${can.message}`;
}

/** The copy as a file, and what the writer reported about it. */
export interface EditableCopy {
  readonly file: File;
  readonly points: number;
  readonly notes: readonly string[];
}

/**
 * Read the clip and write it as a LAS 1.4 file. The header carries no creation
 * date, so one clip of one file always gives the same bytes: a session or a
 * recovery copy made on the copy finds it again when it is made a second time.
 * The points read are dropped when this returns.
 */
export async function buildEditableCopy(
  viewer: CropViewer,
  clip: ClipBox | null,
  crs: Crs,
  maxKept: number,
  signal: AbortSignal,
  onProgress: (text: string) => void,
): Promise<EditableCopy | Refusal> {
  const noCrs = await crsRefusal(crs, viewer.streamingCloud);
  if (noCrs) return { refusal: noCrs };
  const read = await readStreamCrop(viewer, clip, signal, onProgress, {
    maxKept,
    overLimit: `The clip box keeps more than ${groupInt(maxKept)} points, the most an editable copy can hold on this device. ${SMALLER}`,
    empty: EMPTY,
    changed: 'The scan changed while the clip box was read, so no copy was made.',
    unread: UNREAD,
    indexGap: INDEX_GAP,
  });
  if ('refusal' in read) return read;
  const name = editableCopyName(read.cloud.name);
  onProgress(`Writing ${name}…`);
  const { convertCloud, resolveExportDigests } = await loadConvertEngine();
  const digests = await resolveExportDigests({ key: read.cloud, streamed: false }, crs);
  // The writer runs on this thread: let the line above reach the screen first.
  await new Promise((r) => setTimeout(r, 0));
  signal.throwIfAborted();
  const { file, report } = convertCloud(read.cloud, {
    format: 'las14', crsMode: 'keep', resolvedSourceCrs: crs, digests,
    scopeNote: read.scopeNote, scopeBasis: read.scopeBasis, pointBasis: read.pointBasis,
    classesHandEdited: false,
  });
  if (!file) return { refusal: `The copy could not be written. ${report.log.filter((l) => l.level === 'error').map((l) => l.message).join(' ')}`.trim() };
  return {
    file: new File([file.bytes as BlobPart], name, { type: file.mime }),
    points: read.cloud.pointCount,
    notes: report.log.filter((l) => l.level === 'warn').map((l) => l.message),
  };
}

/** What opening a copy needs of the app. */
export interface EditableCopyDeps {
  readonly viewer: CropViewer & { getCloud(id: string): PointCloud | undefined };
  clip(): ClipBox | null;
  /** The coordinate system in use for the scan, a user's own choice included. */
  crs(): Crs;
  device(): CopyDevice;
  isLoading(): boolean;
  setLoading(loading: boolean): void;
  /** The ordinary open route. */
  openFile(file: File): Promise<void>;
  /** The load status and its Cancel control. */
  readonly status: {
    setOpening(text: string, fileName?: string): void;
    setProgress(text: string | null): void;
    setCancelHandler(handler: (() => void) | null): void;
    setCancelled(): void;
    setError(text: string): void;
  };
  toast(message: string, action?: { label: string; onClick: () => void }): void;
  /** Download a file. */
  save(file: File): void;
  confirm?(options: ConfirmOptions): Promise<ConfirmChoice>;
}

/** Download the copy as it was opened. */
export function saveMemoryCopy(file: File, save: (file: File) => void): void {
  save(file);
  markMemoryCopySaved(file);
}

function question(plan: CopyPlan, scan: string): ConfirmOptions {
  return {
    title: 'Open an editable copy?',
    message: [
      `The clip box keeps about ${groupInt(plan.estimate)} points of ${scan}. Making and opening the copy needs about ${formatByteSize(plan.bytes)} of memory; the limit on this device is ${formatByteSize(plan.ceilingBytes)} and ${groupInt(plan.limit)} points.`,
      ...(plan.candidates > plan.limit ? [`If the box keeps more than ${groupInt(plan.limit)} points, the read stops and nothing changes.`] : []),
      `${plan.name} replaces the open scan once it has loaded. Measurements, annotations and saved views belong to the scan being replaced and do not move to the copy.`,
      'The copy exists only in memory until you save it.',
    ].join('\n'),
    confirmLabel: 'Open copy',
    confirmTip: 'Read the points inside the clip box and open them as a loaded scan.',
    cancelLabel: 'Cancel',
    cancelTip: 'Keep the streamed scan open.',
  };
}

/** How an attempt ended. `not-opened`: the open route was cancelled or failed, and said so itself. */
export type EditableCopyOutcome = 'opened' | 'cancelled' | 'refused' | 'failed' | 'not-opened';

/** Ask, read, write and open. Every outcome but `opened` leaves the open scan as it was. */
export async function openEditableCopy(deps: EditableCopyDeps): Promise<EditableCopyOutcome> {
  const refuse = (message: string): 'refused' => { deps.toast(message); return 'refused'; };
  const busy = 'Already loading: cancel the current load first.';
  if (deps.isLoading()) return refuse(busy);
  const target = cropStreamOf(deps.viewer);
  if ('refusal' in target) return refuse(NOT_COPC);
  const { stream } = target;
  const clip = deps.clip();
  const plan = planEditableCopy(stream, clip, deps.device());
  if ('refusal' in plan) return refuse(plan.refusal);
  const crs = deps.crs();
  const noCrs = await crsRefusal(crs, stream);
  if (noCrs) return refuse(noCrs);
  const confirm = deps.confirm ?? (await loadModal()).openConfirmChoice;
  if ((await confirm(question(plan, stream.name))) !== 'confirm') return 'cancelled';
  if (deps.isLoading()) return refuse(busy);
  if (deps.viewer.streamingCloud !== stream) return refuse('The scan changed while the question was open, so no copy was made.');

  const { status } = deps;
  const controller = new AbortController();
  let copy: EditableCopy | Refusal;
  deps.setLoading(true);
  try {
    status.setOpening(`Making ${plan.name}…`);
    status.setCancelHandler(() => controller.abort());
    copy = await whileSceneWhole(() => buildEditableCopy(deps.viewer, clip, crs, plan.limit, controller.signal, (t) => status.setProgress(t)));
    // The scan can be closed, or its coordinate system changed, while the file is written.
    if (!('refusal' in copy) && deps.viewer.streamingCloud !== stream) {
      copy = { refusal: 'The scan changed while the copy was made, so no copy was opened.' };
    } else if (!('refusal' in copy) && !sameCrs(crs, deps.crs())) {
      copy = { refusal: 'The coordinate system of the scan changed while the copy was made, so no copy was opened. Open the copy again.' };
    } else if (!('refusal' in copy) && !loadsInFull(copy, deps.device())) {
      copy = { refusal: `The copy holds ${groupInt(copy.points)} points in ${formatByteSize(copy.file.size)}, which this device cannot load in full. ${SMALLER}` };
    }
  } catch (err) {
    copy = { refusal: `The copy could not be made. ${err instanceof Error ? err.message : String(err)}`.trim() };
  } finally {
    status.setCancelHandler(null);
    if (controller.signal.aborted) status.setCancelled();
    deps.setLoading(false);
  }
  if (controller.signal.aborted) return 'cancelled';
  if ('refusal' in copy) {
    status.setError(copy.refusal);
    return 'failed';
  }
  const { file, points, notes } = copy;
  rememberMemoryCopy(file, stream.name, sourceCreditsOf(stream), clip!.box, stream.source.sourceDigest);
  await deps.openFile(file);
  // The open route reports its own cancel or failure; the copy is open when a layer holds its file.
  const opened = deps.viewer.clouds().some((id) => { const c = deps.viewer.getCloud(id); return c !== undefined && cloudFileOf(c) === file; });
  if (!opened) return 'not-opened';
  deps.toast([`Opened ${groupInt(points)} points as ${file.name}. It exists only in memory until you save it.`, ...notes].join(' '),
    { label: 'Save copy', onClick: () => saveMemoryCopy(file, deps.save) });
  return 'opened';
}

/** Whether the ordinary loader reads every point of the file into one loaded scan on this device. */
function loadsInFull(copy: EditableCopy, device: CopyDevice): boolean {
  const plan = planLoad({
    sourceCount: copy.points, fileBytes: copy.file.size, format: 'las', budget: device.renderBudget,
    isMobile: device.isMobile, deviceMemoryGB: device.deviceMemoryGB,
    attributes: { hasColor: true, hasIntensity: true, hasClassification: true, hasNormals: false, hasLasExtras: true },
  });
  return plan.mode === 'all' && !plan.memoryGuardTriggered && plan.buildThenStream !== true;
}
