import { createSerialGate } from './serialGate';
import { sniffFormat, is3dTilesName } from './sniffFormat';
import type { SourceFormat } from './sniffFormat';
import { PointCloud } from '../model/PointCloud';
import type { ClassMark, CloudMetadata } from '../model/PointCloud';
import type { LoadResult } from './parseBuffer';
import type { InterpretationLevel } from './probe/formatProbes';
import { POINT_BUDGET, parseBuffer } from './parseBuffer';
import { parseLasHeader, lasDecodedAttributes } from './lasHeader';
import {
  planLoad,
  planE57Decode,
  formatPointCount,
  e57TooLargeMessage,
  e57NoPlanMessage,
  NON_STREAMING_FORMATS,
  BOUNDED_DECODE_FORMATS,
  LARGE_NON_LAS_THRESHOLD_BYTES,
  LARGE_STATIC_LAS_THRESHOLD_BYTES,
  memoryCeilingBytes,
  exceedsWholeFileCap,
  wholeFileTooLargeMessage,
} from './loadPlan';
import type { LoadPlan, E57DecodePlan } from './loadPlan';
import type { E57Preflight } from './e57/preflight';
import { formatByteSize } from './formatByteSize';
import type { ProgressUpdate } from './loadProgress';
import type { LoadTelemetry } from './loadTelemetry';
import { formatInfo } from './formatInfo';
import type { SourceMetadata } from './PointCloudSource';
import { buildPreloadSummary } from './preloadSummary';
import { loadScopeForMode } from './loadScope';
import { classifyLoadError, LoadError } from './loadErrors';
import type { LoadErrorCategory } from './loadErrors';
import type { OrganizedRangeSet } from '../model/OrganizedRange';
import type { AcquisitionStationSet } from '../model/AcquisitionStations';
import type { PreviewChunk } from './loadLas';
import { isParseReply } from './parseMessages';

export type { LoadResult, LoaderFn } from './parseBuffer';
export { POINT_BUDGET, MOBILE_POINT_BUDGET, pickLoader, parseBuffer } from './parseBuffer';
export type { LoadStage, ProgressUpdate } from './loadProgress';

/**
 * Bytes read from the head of a file to detect its format and, for LAS/LAZ,
 * to read the public header AND the LASF_Projection VLR(s) that follow it.
 * The LAS public header is at most 375 bytes; a typical CRS VLR adds 54 +
 * 1–3 KB of WKT (the OGC string), and the GeoTIFF tag VLR triple adds
 * another ~1 KB. 16 KB covers every real-world LAS/LAZ header + VLR set
 * with comfortable margin while staying a microsecond-scale read on local
 * files and an inconsequential ~12 KB extra over HTTP for remote files —
 * which spares us a second range request for VLR re-parsing.
 */
const HEAD_SLICE_BYTES = 16384;

/** Thrown when a load is cancelled through its `AbortSignal`. */
// The shell reaches the typed load error through this module, which it already imports.
export { LoadError } from './loadErrors';

export class LoadCancelledError extends Error {
  constructor() {
    super('Load cancelled');
    this.name = 'LoadCancelledError';
  }
}

/** Callbacks a caller can hook into a load. */
export interface LoadCallbacks {
  /** Staged progress while the file is read and decoded. */
  onProgress?: (update: ProgressUpdate) => void;
  /**
   * Multi-line preload summary, emitted once the format has been detected —
   * the format, the source size, the point count where the header reveals one,
   * and how the file will be loaded. Shown for every format, before the decode.
   * The second argument is the same preflight as structured facts, so a caller
   * can show the format and scope without reading them back out of the lines.
   */
  onPreload?: (lines: string[], meta?: SourceMetadata) => void;
  /**
   * Each decoded chunk's positions as the decode runs, so a stand-in can fill
   * in before the resolved result supersedes it. Pooled `.laz` loads only; a
   * caller that shows it must take it down when the result arrives or the
   * load fails.
   */
  onPreviewChunk?: (chunk: PreviewChunk) => void;
}

/** Per-device tuning and lifecycle control for a load. */
export interface LoadOptions {
  /** Point budget; defaults to the desktop budget when omitted. */
  budget?: number;
  /**
   * Points the progressive `.laz` preview may hand back from the worker. The
   * caller that shows the preview is the authority, because it knows both the
   * device's render budget and the ceiling its preview layer holds. Defaults to
   * the point budget, so the preview is never larger than what will be drawn.
   */
  previewBudget?: number;
  /** True on phones — tightens the fast-load thresholds. */
  isMobile?: boolean;
  /** `navigator.deviceMemory` in GB, when the browser reports it. */
  deviceMemoryGB?: number;
  /** Abort signal — abort it to cancel the load (rejects `LoadCancelledError`). */
  signal?: AbortSignal;
  /**
   * The file's first bytes, from offset 0, when the caller has already read
   * them. Preflight sniffs and plans from these instead of slicing the file
   * again; it takes exactly the prefix it would have read, so the plan is the
   * same either way. Absent, preflight reads as before. The loader does not
   * depend on who read them.
   */
  head?: ArrayBuffer;
  /** Default off; see AllocRawPointsOptions. */
  pointSemantics?: boolean;
  /**
   * Open a heavy LAS or LAZ as a sample read by ranges: the out-of-core index
   * could not be built, so the worker reads the file in bounded pieces, keeps a
   * stratified stride of its records and never holds it whole. The whole-file
   * cap does not apply to such a read.
   */
  rangedSample?: boolean;
}

/** The cloud payload transferred back from the parse worker. */
interface CloudPayload {
  positions: Float32Array;
  colors?: Uint8Array;
  intensity?: Uint16Array;
  sourceIntensity?: Float64Array;
  classification?: Uint8Array;
  /** Synthetic / Key-point / Withheld / Overlap, one normalised nibble per point. */
  classificationFlags?: Uint8Array;
  normals?: Float32Array;
  returnNumber?: Uint8Array;
  returnCount?: Uint8Array;
  scanAngle?: Float32Array;
  userData?: Uint8Array;
  scannerChannel?: Uint8Array;
  scanDirection?: Uint8Array;
  edgeOfFlightLine?: Uint8Array;
  attributeInvalid?: Uint8Array;
  pointSourceId?: Uint16Array;
  gpsTime?: Float64Array;
  rgb16?: Uint16Array;
  nir?: Uint16Array;
  extraBytes?: Uint8Array;
  extraBytesRecord?: Uint8Array;
  organizedRange?: OrganizedRangeSet;
  /**
   * Scanner-setup sidecar (OB-INT-02). Plain data, no typed arrays — it
   * crosses this boundary by structured clone, same as `metadata`, never by
   * transfer.
   */
  acquisitionStations?: AcquisitionStationSet;
  origin: [number, number, number];
  sourceFormat: SourceFormat;
  name: string;
  declaredPointCount?: number;
  /** Where the codes came from; plain data, cloned like `metadata`. */
  classMark?: ClassMark;
  metadata?: CloudMetadata;
}

const MALFORMED_REPLY = 'Parse worker sent a malformed reply.';

type WorkerReply =
  | ({ type: 'progress' } & ProgressUpdate)
  | ({ type: 'previewChunk' } & PreviewChunk)
  | { type: 'error'; error: string; category?: LoadErrorCategory; report?: string; userFacing?: boolean }
  | {
      type: 'done';
      cloud: CloudPayload;
      originalPointCount: number;
      downsampled: boolean;
      telemetry: LoadTelemetry;
    };

/**
 * Read a LAS/LAZ public header from an already-loaded head slice and build a
 * budget-aware load plan. Returns `undefined` if the header will not parse —
 * the worker is then left to report a proper load error; the preflight is
 * informational, never load-blocking.
 */
function buildLasPlan(
  headSlice: ArrayBuffer,
  format: 'las' | 'laz',
  fileBytes: number,
  budget: number,
  options: LoadOptions,
): LoadPlan | undefined {
  try {
    const header = parseLasHeader(headSlice);
    return planLoad({
      sourceCount: header.pointCount,
      fileBytes,
      budget,
      isMobile: options.isMobile ?? false,
      deviceMemoryGB: options.deviceMemoryGB,
      attributes: lasDecodedAttributes(header.pointFormat),
      format,
      fileResident: options.rangedSample !== true,
    });
  } catch {
    // Header unreadable from the slice — no plan; the worker will report the
    // error properly once it tries the full decode.
    return undefined;
  }
}

/** What an E57 declares about itself, plus how it will be decoded. */
export interface E57FilePreflight {
  declared: E57Preflight;
  plan: E57DecodePlan;
}

/**
 * Read an E57's declared facts and plan its decode, without decoding a point.
 *
 * The 48-byte header sits in the head slice already read; it names the XML
 * section, which is fetched as a second small slice — a few tens of KB even on
 * a 600 MB file. That is the E57 equivalent of reading a LAS public header, and
 * it is what lets the preload summary state the real point count and the real
 * memory verdict BEFORE the whole file is pulled into memory.
 *
 * The E57 reader is dynamically imported so it stays in its own lazily-fetched
 * chunk; opening a `.las` must not download the E57 parser.
 *
 * Throws when anything about the declaration will not read. `preflightFile`
 * catches that and records the reason: `fileMetadata` stays non-throwing and
 * describes the file as unopenable, while `loadFile` refuses it, because a file
 * identified as E57 with no established memory plan is not a file to start
 * reading (see `e57Refusal`).
 */
async function buildE57Preflight(
  file: File,
  headSlice: ArrayBuffer,
  options: LoadOptions,
): Promise<E57FilePreflight> {
  const { e57XmlPageRunFromHead, preflightE57FromXmlPages } = await import('./e57/preflight');
  const run = e57XmlPageRunFromHead(headSlice, file.size);
  const pages = await file.slice(run.physicalStart, run.physicalEnd).arrayBuffer();
  const declared = preflightE57FromXmlPages(new Uint8Array(pages), run, file.size);
  const plan = planE57Decode({
    sourceCount: declared.recordCount,
    fileBytes: file.size,
    decodeBytesPerRecord: declared.decodeBytesPerRecord,
    structuredGridBytes: declared.structuredGridBytes,
    attributes: declared.attributes,
    isMobile: options.isMobile ?? false,
    deviceMemoryGB: options.deviceMemoryGB,
  });
  return { declared, plan };
}

/**
 * A file's detected format plus, for LAS/LAZ, its budget-aware load plan, for
 * E57 its declared scan facts and decode plan, and for PTS the point count read
 * from its optional header line.
 */
interface FilePreflight {
  format: SourceFormat;
  /** Set when the content probe chose the format: the level it was chosen at. */
  interpretationLevel?: InterpretationLevel;
  plan?: LoadPlan;
  /** E57 only — the declaration and decode plan `buildE57Preflight` produced. */
  e57?: E57FilePreflight;
  /**
   * E57 only. Why `e57` is absent: set exactly when the declaration would not
   * read, so the refusal can name the reason instead of a bare failure.
   */
  e57PreflightError?: string;
  /** Point count from a header that exposes one without a plan (PTS). */
  headerPointCount?: number;
  /**
   * True for a large non-LAS/LAZ file (E57/PLY/PTS/PTX/OBJ/GLB/XYZ…). Those
   * loaders decode the whole point set in memory before downsampling, so a big
   * file means a real RAM spike at decode. LAS/LAZ carries the same signal on
   * its `plan`; this field carries it for the non-LAS formats whose preflight
   * has no plan, so the warning reaches the user for the formats it is about.
   */
  largeNonLasFormat?: boolean;
  /**
   * True for a large NON-COPC static LAS/LAZ. It strides at decode (bounded
   * display) but the whole file is still read into one ArrayBuffer first, so a
   * multi-GB file is a real RAM risk worth a pre-read caution. COPC is routed to
   * the streaming reader upstream and never reaches this preflight.
   */
  largeStaticLas?: boolean;
}

/**
 * A PTS file may open with a lone-integer point count on its first line. Read
 * it from the head slice when present — it lets the preload summary show a
 * count for PTS, the one text format whose header reveals one. Returns
 * `undefined` when the first line is not a bare non-negative integer.
 */
function readPtsHeaderCount(headSlice: ArrayBuffer): number | undefined {
  const prefix = new Uint8Array(headSlice, 0, Math.min(64, headSlice.byteLength));
  const firstLine = new TextDecoder().decode(prefix).split('\n', 1)[0].trim();
  if (!/^\d+$/.test(firstLine)) return undefined;
  const count = Number(firstLine);
  return Number.isSafeInteger(count) ? count : undefined;
}

/**
 * Cheap preflight — read a small head slice, detect the format, and read what
 * the header reveals: a budget-aware load plan for LAS/LAZ, a point count for
 * PTS. No file body is decoded. Throws a typed `LoadError` when the format is
 * unrecognised.
 */
async function preflightFile(
  file: File,
  budget: number,
  options: LoadOptions,
): Promise<FilePreflight> {
  const need = Math.min(file.size, HEAD_SLICE_BYTES);
  const headSlice =
    options.head && options.head.byteLength >= need
      ? options.head.slice(0, need)
      : await file.slice(0, HEAD_SLICE_BYTES).arrayBuffer();
  let sniffed = sniffFormat(headSlice, file.name);
  let level: InterpretationLevel | undefined;
  if (sniffed === 'unknown') {
    if (is3dTilesName(file.name)) {
      throw new LoadError(
        'unsupported-format',
        `A 3D Tiles tileset opens by URL, not as a dropped file: the document ` +
          `names its .pnts tiles by relative path, and a file picked off disk ` +
          `has no directory to resolve them against. Paste the tileset.json URL ` +
          `into the URL field to open it.`,
        undefined,
        { userFacing: true },
      );
    }
    // Nothing the fast sniff knows. The lazily loaded probe registry weighs the
    // content itself, widening the sample off the main thread when the head is
    // not enough, and either names a format or throws the failure report.
    const probe = await import('./probe/formatProbeWorkerClient');
    try {
      const resolved = await probe.resolveUnknownFormat(file, headSlice, options.signal);
      sniffed = resolved.format;
      level = resolved.level;
    } catch (err) {
      if (err instanceof probe.ProbeCancelledError) throw new LoadCancelledError();
      throw err;
    }
  }
  const format: SourceFormat = sniffed;
  const preflight: FilePreflight = level ? { format, interpretationLevel: level } : { format };
  if (format === 'las' || format === 'laz') {
    preflight.plan = buildLasPlan(headSlice, format, file.size, budget, options);
  } else if (format === 'e57') {
    try {
      preflight.e57 = await buildE57Preflight(file, headSlice, options);
    } catch (err) {
      preflight.e57PreflightError = err instanceof Error ? err.message : String(err);
    }
  } else if (format === 'pts') {
    preflight.headerPointCount = readPtsHeaderCount(headSlice);
  }
  // Non-LAS formats have no budget plan, so they never reach `planLoad`'s
  // large-file check. Compute the same signal here so the pre-decode RAM
  // warning actually fires for the formats it describes (E57/PLY/PTS/…).
  if (NON_STREAMING_FORMATS.has(format) && file.size > LARGE_NON_LAS_THRESHOLD_BYTES) {
    preflight.largeNonLasFormat = true;
  }
  // A multi-GB non-COPC LAS/LAZ strides at decode but is still materialised in
  // full first — caution the user toward COPC/EPT before the read.
  if ((format === 'las' || format === 'laz') && file.size > LARGE_STATIC_LAS_THRESHOLD_BYTES) {
    preflight.largeStaticLas = true;
  }
  return preflight;
}

/**
 * The refusal a finished preflight already justifies, or `undefined` when the
 * file may be read.
 *
 * E57 is the one static format whose header states the memory an open needs
 * before the file is read, and `preflightFile` has that verdict in hand two
 * small slices in. Both outcomes below are refusals BEFORE the whole-file read:
 * a plan that does not fit, and a declaration that would not parse. The second
 * is the fail-closed half. An E57 with no plan has no stride and no ceiling
 * check, so reading it is reading unguarded, which is what the guard exists to
 * stop (compare `isLinearUnitKnown()`: a missing value must not read as a
 * known-good one).
 */
function e57Refusal(file: File, preflight: FilePreflight): LoadError | undefined {
  if (preflight.format !== 'e57') return undefined;
  if (!preflight.e57) {
    return new LoadError(
      'malformed-file',
      e57NoPlanMessage(file.name, preflight.e57PreflightError ?? 'no reason recorded'),
    );
  }
  if (!preflight.e57.plan.fits) {
    return new LoadError('memory-constraint', e57TooLargeMessage(file.name, preflight.e57.plan), undefined, { userFacing: true });
  }
  return undefined;
}

/**
 * The refusal an over-ceiling non-streaming format with NO bounded decode
 * justifies, or `undefined` when the file may be read.
 *
 * LAS/LAZ route an over-ceiling file to the out-of-core tile build, and E57 has
 * its own {@link e57Refusal}. Every other non-streaming format (PLY, PCD, PTX,
 * PTS, XYZ, OBJ, GLB/GLTF, PNTS) materialises the whole point set at parse time
 * with no bounded fallback. When the RAW FILE alone already exceeds the device
 * memory ceiling, the fully decoded set cannot possibly fit, so the load is
 * refused BEFORE the whole-file read rather than warned about and then run — a
 * warning that proceeds still takes the tab with it (compare `e57Refusal`: a
 * verdict known before the read must refuse before the read).
 */
function nonStreamingOverCeilingRefusal(
  file: File,
  preflight: FilePreflight,
  options: LoadOptions,
): LoadError | undefined {
  const { format } = preflight;
  if (!NON_STREAMING_FORMATS.has(format) || BOUNDED_DECODE_FORMATS.has(format)) {
    return undefined;
  }
  const ceiling = memoryCeilingBytes(options.deviceMemoryGB, options.isMobile ?? false);
  // Gate on raw file size by design: an ASCII/whole-file parse needs transient
  // memory that exceeds the decoded size, so file size is the conservative bound.
  if (file.size <= ceiling) return undefined;
  return new LoadError(
    'memory-constraint',
    `${formatInfo(format).label} too large for this device: the file is ` +
      `${formatByteSize(file.size)}, already past the ${formatByteSize(ceiling)} this tab ` +
      `can be given, and this format is decoded in full before it can be downsampled, so ` +
      `the open would run the tab out of memory. Convert to COPC/EPT (PDAL or untwine) to ` +
      `stream it instead.`,
    undefined,
    { userFacing: true },
  );
}

/**
 * The refusal for a file over the whole-file cap, or `undefined` when it may be
 * read. This loader reads the file into one ArrayBuffer (or hands a LAZ to a
 * worker that may), so it applies whatever the device reports. An over-cap LAS
 * or LAZ is routed out-of-core before it reaches here.
 */
function wholeFileCapRefusal(file: File, format: SourceFormat): LoadError | undefined {
  if (!exceedsWholeFileCap(file.size)) return undefined;
  return new LoadError('memory-constraint', wholeFileTooLargeMessage(format), undefined, { userFacing: true });
}

/**
 * Assemble the source metadata — the cheap preflight result the UI shows — from
 * a finished preflight. Shared by `fileMetadata` and `loadFile` so both surface
 * exactly the same facts without a second head-slice read.
 */
function buildSourceMetadata(file: File, preflight: FilePreflight): SourceMetadata {
  const { format, plan, headerPointCount } = preflight;
  const meta: SourceMetadata = {
    format,
    label: formatInfo(format).label,
    byteSize: file.size,
  };
  if (plan) {
    meta.estimatedPointCount = plan.sourceCount;
    meta.loadModeSummary =
      plan.mode === 'all' ? 'Standard load' : 'Large-file optimization enabled';
    meta.loadScope = loadScopeForMode(plan.mode);
  } else if (preflight.e57) {
    // E57's declared record total is read from its XML section, so it can state
    // a real count and a real mode up front exactly as LAS does.
    meta.estimatedPointCount = preflight.e57.plan.sourceCount;
    meta.loadModeSummary =
      preflight.e57.plan.mode === 'all' ? 'Standard load' : 'Large-file optimization enabled';
    // A plan that does not fit is a refusal; it gets no scope.
    if (preflight.e57.plan.fits) meta.loadScope = loadScopeForMode(preflight.e57.plan.mode);
  } else if (headerPointCount !== undefined) {
    meta.estimatedPointCount = headerPointCount;
  }
  // Surface the pre-decode RAM caution, strongest signal first.
  //
  // `mayExceedCeiling` outranks the size cautions below it because it is a
  // different claim. Those say "this is big, expect a spike" — the open is
  // still expected to succeed. This one says the budget guard already shrank
  // the plan as far as it can and the estimate is STILL over the device's
  // memory ceiling, because the fixed costs (file bytes + LAZ scratch + WASM
  // heap) exceed it on their own. No reshape of the point budget can fix that,
  // so the honest line is that the open may fail, not that it may be slow.
  // Reporting only the ordinary size note here implied the file fits.
  if (preflight.e57PreflightError !== undefined) {
    // The declaration did not read, so there is no plan to describe and the
    // open will be refused. Stating it here is what the user sees before the
    // refusal, and it costs the same two small slices the plan would have.
    meta.warning =
      `${formatInfo(format).label} declaration unreadable: the file header and XML ` +
      `section did not parse, so the memory an open would need cannot be established ` +
      `and the open will be refused. The file may be corrupt or truncated.`;
  } else if (plan?.mayExceedCeiling) {
    meta.warning =
      `Large ${formatInfo(format).label} (${formatByteSize(file.size)}): the estimated ` +
      `memory needed is above what this device can be expected to give the tab, even at ` +
      `the smallest load setting. The open may fail. Convert to COPC/EPT (PDAL or ` +
      `untwine) to stream it instead.`;
  } else if (preflight.e57 && !preflight.e57.plan.fits) {
    // Read off the file's own declaration, so this is a verdict rather than a
    // size-based guess: the open WILL be refused, and it says why before the
    // user waits for a multi-hundred-megabyte read.
    meta.warning =
      `${formatInfo(format).label} too large for this device: reading it needs about ` +
      `${formatByteSize(preflight.e57.plan.fullDecodeEstimateBytes)} against a ` +
      `${formatByteSize(preflight.e57.plan.ceilingBytes)} budget, and no sample small ` +
      `enough to fit would be worth showing. Convert to COPC/EPT (PDAL or untwine) to ` +
      `stream it instead.`;
  } else if (preflight.e57 && preflight.e57.plan.stride > 1) {
    meta.warning =
      `Large ${formatInfo(format).label} (${formatByteSize(file.size)}): reading every ` +
      `record needs about ${formatByteSize(preflight.e57.plan.fullDecodeEstimateBytes)}, ` +
      `so it will be read as a SAMPLE of one record per ${preflight.e57.plan.stride} ` +
      `(${formatPointCount(preflight.e57.plan.decodedCount)} of ` +
      `${formatPointCount(preflight.e57.plan.sourceCount)} points). Counts and densities ` +
      `will describe the sample. Convert to COPC/EPT (PDAL or untwine) for all of it.`;
  } else if (preflight.largeNonLasFormat || plan?.largeNonLasFormat) {
    // LAS/LAZ carries this one on the plan; non-LAS formats carry it on
    // `preflight.largeNonLasFormat` (set above). Either way the user sees it
    // before the expensive parse, not after a silent OOM.
    meta.warning =
      `Large ${formatInfo(format).label} (${formatByteSize(file.size)}): decodes fully in ` +
      `memory, so loading may spike RAM.`;
  } else if (preflight.largeStaticLas && plan?.rangedRead && plan.mode === 'stride' && plan.stride > 1) {
    // A display sample: read by ranges and strided, never held whole, so the
    // whole-file caution below would describe a read that does not happen.
    meta.warning =
      `Large ${formatInfo(format).label} (${formatByteSize(file.size)}): read as a sample of one ` +
      `record in ${plan.stride} (${formatPointCount(Math.ceil(plan.sourceCount / plan.stride))} of ` +
      `${formatPointCount(plan.sourceCount)} points). Counts describe the sample. ` +
      `Convert to COPC/EPT (PDAL or untwine) to stream all of it.`;
  } else if (preflight.largeStaticLas) {
    meta.warning =
      `Large ${formatInfo(format).label} (${formatByteSize(file.size)}): read fully into ` +
      `memory. For multi-GB data, convert to COPC/EPT (PDAL or untwine) for streaming.`;
  }
  return meta;
}

/**
 * The cheap source-metadata preflight behind `LocalFileSource.metadata()` — the
 * detected format, its label, the file size, and (for formats whose header
 * reveals it) the point count and chosen load mode. Decodes no file body.
 */
export async function fileMetadata(
  file: File,
  options: LoadOptions = {},
): Promise<SourceMetadata> {
  const budget = options.budget ?? POINT_BUDGET;
  const preflight = await preflightFile(file, budget, options);
  return buildSourceMetadata(file, preflight);
}

// --- Persistent parse worker ------------------------------------------------
// One long-lived worker is reused across loads so the laz-perf WASM module
// (memoised inside it) survives between files. It is created lazily on first
// use and re-created if a previous one was dropped after a worker-level error
// or a cancellation.
let sharedWorker: Worker | undefined;

// Serialises shared-worker use across concurrent loadFile() calls. The parse
// worker is single-threaded and its `onmessage` handler is assigned per-load,
// so two overlapping loads on the same worker would clobber each other's
// handler — one would hang and the other resolve with the wrong cloud. Each
// load waits its turn before touching the worker.
const workerGate = createSerialGate();

/**
 * The page's query string, sent with every parse request so the worker reads
 * the same development flags as the thread that typed them. Empty where there
 * is no page (tests, a nested worker).
 */
function pageSearch(): string {
  return typeof window === 'undefined' ? '' : (window.location?.search ?? '');
}

/** Builds the real module worker. Overridable so Node tests can inject a fake. */
type ParseWorkerFactory = () => Worker;
const defaultParseWorkerFactory: ParseWorkerFactory = () =>
  new Worker(new URL('./parseWorker.ts', import.meta.url), { type: 'module' });
let parseWorkerFactory: ParseWorkerFactory = defaultParseWorkerFactory;

function parseWorkerInstance(): Worker {
  sharedWorker ??= parseWorkerFactory();
  return sharedWorker;
}

/**
 * Start the shared parse worker before the first open, so that open does not
 * also wait for the worker script to load and evaluate. Called from the idle
 * pre-warm; idempotent, and a no-op where there are no workers.
 */
export function warmParseWorker(): void {
  if (parseWorkerFactory === defaultParseWorkerFactory && typeof Worker === 'undefined') return;
  parseWorkerInstance();
}

/**
 * Test seam: swap the parse-worker factory so the worker-routed paths
 * (`loadFile`, `decodeFullViaWorker`) can be exercised with a fake worker in
 * Node. Passing `undefined` restores the real module-worker factory. Drops any
 * live shared worker so the next use spins one up from the new factory. Not
 * used in production.
 */
export function __setParseWorkerFactoryForTests(factory?: ParseWorkerFactory): void {
  parseWorkerFactory = factory ?? defaultParseWorkerFactory;
  if (sharedWorker) {
    sharedWorker.terminate();
    sharedWorker = undefined;
  }
}

/**
 * A worker that failed to fetch a code chunk replays that failure for the rest
 * of its life, so the next open gets a new worker. An ordinary file error keeps
 * the shared one.
 */
function dropWorkerOnChunkFailure(worker: Worker, msg: { category?: LoadErrorCategory; error: string }): void {
  if (msg.category === 'resource-load' || classifyLoadError(msg.error) === 'resource-load') dropWorker(worker);
}

/** Drop the shared worker (terminating it) so the next load starts fresh. */
function dropWorker(worker: Worker): void {
  worker.terminate();
  if (sharedWorker === worker) sharedWorker = undefined;
}

/** Chunk size for the abort-aware whole-file read (64 MiB). */
const READ_CHUNK_BYTES = 64 * 1024 * 1024;

/**
 * Read the whole file into one ArrayBuffer in slices, checking `signal` between
 * chunks. `File.arrayBuffer()` is not wired to an abort signal, so on a 3–5 GB
 * static file a cancel could not stop the read until the entire file had been
 * materialised — the exact phase where cancellation matters. Reading by slice
 * makes the cancel window one chunk, not the whole file. A file at or below one
 * chunk takes the single-read path (the cancel window is already tiny and
 * slicing would only add copies).
 *
 * `onBytes`, when given, reports bytes copied so far against the file size: 0
 * before the first read (when the file is not empty), after each chunk, and the
 * full size exactly once on success. Cancellation is checked after every read,
 * before reporting, so a cancelled or failed read never reports completion. The
 * single-read path reports only its start and end.
 */
export async function readWholeFileAbortable(
  file: File,
  signal: AbortSignal | undefined,
  onBytes?: (bytesRead: number, totalBytes: number) => void,
): Promise<ArrayBuffer> {
  const total = file.size;
  if (signal?.aborted) throw new LoadCancelledError();
  if (total > 0) onBytes?.(0, total);
  if (total <= READ_CHUNK_BYTES) {
    if (!onBytes) return file.arrayBuffer();
    const whole = await file.arrayBuffer();
    if (signal?.aborted) throw new LoadCancelledError();
    onBytes(total, total);
    return whole;
  }
  const dest = new Uint8Array(total);
  let offset = 0;
  while (offset < total) {
    if (signal?.aborted) throw new LoadCancelledError();
    const end = Math.min(offset + READ_CHUNK_BYTES, total);
    const chunk = await file.slice(offset, end).arrayBuffer();
    if (onBytes && signal?.aborted) throw new LoadCancelledError();
    dest.set(new Uint8Array(chunk), offset);
    offset = end;
    onBytes?.(offset, total);
  }
  return dest.buffer;
}

/**
 * The `reading-file` stage update for a main-thread read: bytes copied against
 * the file size, with a fraction in [0, 1]. An empty file has no fraction. This
 * is the read only; decoding is reported by its own stages afterwards.
 */
export function readProgress(
  onProgress: (update: ProgressUpdate) => void,
): (bytesRead: number, totalBytes: number) => void {
  return (bytesRead, totalBytes) =>
    onProgress({
      stage: 'reading-file',
      detail: `${formatByteSize(bytesRead)} of ${formatByteSize(totalBytes)}`,
      fraction: totalBytes > 0 ? Math.min(1, Math.max(0, bytesRead / totalBytes)) : undefined,
    });
}

/**
 * Load a dropped File into a PointCloud.
 *
 * The format is detected from a small head slice *before* the whole file is
 * read, so an unsupported file fails fast and never pulls gigabytes into
 * memory. For LAS/LAZ the public header is in that slice, so a preload summary
 * can be shown immediately. The parse + downsample then runs in a Web Worker
 * so a large survey never freezes the UI. The load reports staged progress and
 * can be cancelled mid-flight via `options.signal`. Nothing leaves the browser.
 */
export async function loadFile(
  file: File,
  callbacks: LoadCallbacks = {},
  options: LoadOptions = {},
): Promise<LoadResult> {
  const { onProgress, onPreload, onPreviewChunk } = callbacks;
  const budget = options.budget ?? POINT_BUDGET;
  const signal = options.signal;

  const throwIfCancelled = (): void => {
    if (signal?.aborted) throw new LoadCancelledError();
  };
  throwIfCancelled();
  const startedAt = performance.now();

  // --- Preflight: detect the format and read what its header reveals. ---
  onProgress?.({ stage: 'detecting-format' });
  const preflight = await preflightFile(file, budget, options);
  const { format, plan } = preflight;
  throwIfCancelled();
  // The universal preload summary — shown for every format, before the decode.
  const sourceMeta = buildSourceMetadata(file, preflight);
  onPreload?.(buildPreloadSummary(sourceMeta), sourceMeta);
  const sniffMs = performance.now() - startedAt;

  // --- Refuse here, before a byte of the body is read. ---
  // The E57 memory verdict is knowable from two small slices, and the read
  // below materialises the WHOLE file in one ArrayBuffer. Leaving the refusal
  // to the worker meant a 600 MB file already known not to fit was pulled into
  // memory first, on the device least able to hold it, and only then rejected.
  // E57 goes first: its decode ceiling (two file copies inside 2 GB) refuses
  // every E57 the cap would, so an E57 keeps its own, more specific message.
  // A ranged sample never reads the file whole, so the whole-file cap is not its limit.
  const ranged = plan?.rangedRead === true && (format === 'las' || format === 'laz');
  const refusal =
    e57Refusal(file, preflight) ??
    (ranged ? undefined : wholeFileCapRefusal(file, format)) ??
    nonStreamingOverCeilingRefusal(file, preflight, options);
  if (refusal) throw refusal;

  // --- Now read the whole file — only once the format is known. ---
  // A `.laz` with a plan goes to the worker as the File itself: the worker
  // reads the header and, when its pool engages, each chunk as it decodes it,
  // so neither thread holds the compressed file whole. Every other format is
  // read here and its bytes transferred.
  const sendFile = (format === 'laz' && plan !== undefined) || ranged;
  // The File handed to the worker has no main-thread read to measure, so that
  // stage stays indeterminate. A main-thread read reports the bytes it copied.
  if (sendFile) onProgress?.({ stage: 'reading-file' });
  const readStartedAt = performance.now();
  // Abort-aware: a cancel during a multi-gigabyte read stops within one chunk
  // instead of after the whole file has been materialised.
  const buffer = sendFile ? null : await readWholeFileAbortable(file, signal, onProgress && readProgress(onProgress));
  // No whole-file read happened when the File was sent; the row is omitted
  // rather than reported as zero, and the worker's ranged reads fill in.
  const fileReadMs = sendFile ? undefined : performance.now() - readStartedAt;
  throwIfCancelled();

  // Acquire the worker gate so this load has exclusive use of the shared parse
  // worker; release it in `finally` so a throw anywhere below can't stall the
  // queue. (See `workerGate`.)
  const releaseGate = await workerGate.acquire();
  try {
    throwIfCancelled();
    return await new Promise<LoadResult>((resolve, reject) => {
    const worker = parseWorkerInstance();
    let settled = false;
    let postedAt = 0;
    let transferMs: number | undefined;
    let previewMs: number | undefined;
    let previewPoints = 0;

    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      worker.onmessage = null;
      worker.onerror = null;
      // Remove ourselves from the signal so an aborted load leaves no listener
      // attached (symmetry with `detach`).
      signal?.removeEventListener('abort', onAbort);
      // Terminate the worker mid-decode — no orphan, no leak — and drop it so
      // the next load lazily spawns a fresh one.
      dropWorker(worker);
      reject(new LoadCancelledError());
    };

    const detach = (): void => {
      settled = true;
      worker.onmessage = null;
      worker.onerror = null;
      signal?.removeEventListener('abort', onAbort);
    };

    // A signal aborted between the read and here is honoured immediately.
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort);

    worker.onmessage = (event: MessageEvent): void => {
      if (settled) return;
      const msg = event.data as WorkerReply;
      if (!isParseReply(msg)) {
        detach();
        reject(new Error(MALFORMED_REPLY));
        return;
      }
      if (msg.type === 'progress') {
        // The first reply marks the buffer transfer + worker spin-up cost.
        transferMs ??= performance.now() - postedAt;
        onProgress?.({ stage: msg.stage, detail: msg.detail, fraction: msg.fraction });
        return;
      }
      if (msg.type === 'previewChunk') {
        previewMs ??= performance.now() - startedAt;
        const { positions } = msg;
        previewPoints += positions.length / 3;
        onPreviewChunk?.(msg);
        return;
      }
      detach();
      if (msg.type === 'error') {
        // Rebuild the typed LoadError when the worker carried a category, so
        // the toast shows the precise message rather than a text-classified
        // guess. Falls back to a plain Error for untyped worker failures.
        dropWorkerOnChunkFailure(worker, msg);
        reject(
          msg.category ? new LoadError(msg.category, msg.error, msg.report, { userFacing: msg.userFacing === true }) : new Error(msg.error),
        );
        return;
      }
      const level = preflight.interpretationLevel;
      resolve({
        cloud: new PointCloud(
          level ? { ...msg.cloud, metadata: { ...msg.cloud.metadata, interpretationLevel: level } } : msg.cloud,
        ),
        originalPointCount: msg.originalPointCount,
        downsampled: msg.downsampled,
        telemetry: {
          sniffMs,
          fileReadMs,
          transferMs,
          previewMs,
          parseMs: msg.telemetry.parseMs,
          decodeMs: msg.telemetry.decodeMs,
          downsampleMs: msg.telemetry.downsampleMs,
          totalLoadMs: performance.now() - startedAt,
          fileName: msg.telemetry.fileName,
          fileBytes: msg.telemetry.fileBytes,
          declaredPointCount: msg.telemetry.declaredPointCount,
          pointFormat: msg.telemetry.pointFormat,
          lazChunkCount: msg.telemetry.lazChunkCount,
          decodeStride: msg.telemetry.decodeStride,
          previewBudget: msg.telemetry.previewBudget,
          metadataBytes: msg.telemetry.metadataBytes,
          rangeRequests: msg.telemetry.rangeRequests,
          requestedBytes: msg.telemetry.requestedBytes,
          uniqueBytesRead: msg.telemetry.uniqueBytesRead,
          rereadBytes: msg.telemetry.rereadBytes,
          compressedBytesBeforePreview: msg.telemetry.compressedBytesBeforePreview,
          compressedBytesRead: msg.telemetry.compressedBytesRead,
          previewPoints: previewPoints > 0 ? previewPoints : undefined,
          poolWorkers: msg.telemetry.poolWorkers,
          decodePath: msg.telemetry.decodePath,
          poolFallbackReason: msg.telemetry.poolFallbackReason,
        },
      });
    };

    worker.onerror = (event: ErrorEvent): void => {
      if (settled) return;
      detach();
      // A worker-level error can leave the worker in a bad state — drop it.
      dropWorker(worker);
      reject(new Error(event.message || 'Parse worker failed'));
    };

    // The ArrayBuffer is transferred (not copied) into the worker.
    postedAt = performance.now();
    try {
      // `e57Plan` travels with the request so the worker decodes to the plan
      // this thread built and the preload summary named. The worker global
      // scope has no `matchMedia`, so a worker planning for itself reads a
      // phone as a desktop and can pick a different stride, or none.
      worker.postMessage(
        {
          buffer: buffer ?? undefined,
          file: buffer ? undefined : file,
          format,
          name: file.name,
          budget,
          plan,
          e57Plan: preflight.e57?.plan,
          search: pageSearch(),
          device: { touchFirst: options.isMobile ?? false },
          // The preview sample is sized here, on the page: the worker cannot
          // read the render layer's ceiling and must not guess it.
          previewBudget: Math.max(1, Math.floor(options.previewBudget ?? budget)),
          pointSemantics: options.pointSemantics,
        },
        buffer ? [buffer] : [],
      );
    } catch (err) {
      // A synchronous post failure — a DataCloneError on an unclonable or
      // already-detached buffer. Left unguarded the throw escapes this executor
      // and rejects the caller, but `detach` never runs, so `onAbort` stays on
      // the signal still holding the *shared* worker. A later abort of this
      // signal would then null the handlers of and terminate the worker that
      // whichever load owns it by then is decoding on, hanging that load
      // forever. Settle here like any other failure instead.
      //
      // The worker is deliberately not dropped: a throw here means the message
      // never left the main thread, so the worker never saw it and is still
      // idle and warm — and its laz-perf module staying warm across loads is
      // the whole reason it is long-lived. A worker that actually died fires
      // `onerror`, which drops it there.
      detach();
      reject(err instanceof Error ? err : new Error(String(err)));
    }
    });
  } finally {
    releaseGate();
  }
}

/**
 * Decode a buffer to a FULL-RESOLUTION cloud through the shared parse worker.
 *
 * The converter keeps every point (unlike the viewer, which caps to a render
 * budget), so this posts a plan-less, unbounded-budget request — the same
 * worker `loadFile` uses, so the laz-perf WASM stays warm across a batch.
 * Routing here keeps the loader's synchronous work — the laz-perf
 * decompression loop for LAZ and the attribute-array expansion for every
 * format — off the calling thread, so a full-res re-decode or a batch
 * conversion no longer freezes the UI. Cancellable via `signal`.
 *
 * Throws `LoadError` for an unknown format and `LoadCancelledError` when the
 * signal aborts; other decode failures reject with the worker's error.
 */
export async function decodeFullViaWorker(
  buffer: ArrayBuffer,
  name: string,
  signal?: AbortSignal,
  pointSemantics?: boolean,
): Promise<PointCloud> {
  if (signal?.aborted) throw new LoadCancelledError();
  const sniffed = sniffFormat(buffer, name);
  const format: SourceFormat =
    sniffed === 'unknown'
      ? (await (await import('./probe/formatProbeWorkerClient')).resolveUnknownBuffer(buffer, name)).format
      : sniffed;

  // No worker can be constructed here (Node/SSR) and no fake was injected —
  // decode inline. The browser always has `Worker`, so production always routes
  // off-thread; this fallback only runs where a worker is genuinely unavailable.
  if (parseWorkerFactory === defaultParseWorkerFactory && typeof Worker === 'undefined') {
    const { cloud } = await parseBuffer(
      buffer, format, name, Number.MAX_SAFE_INTEGER, undefined, undefined, undefined, pointSemantics,
    );
    return cloud;
  }

  // Serialise with every other shared-worker user (see `workerGate`); release
  // in `finally` so a throw below can't wedge the queue.
  const releaseGate = await workerGate.acquire();
  try {
    if (signal?.aborted) throw new LoadCancelledError();
    return await new Promise<PointCloud>((resolve, reject) => {
      const worker = parseWorkerInstance();
      let settled = false;

      const onAbort = (): void => {
        if (settled) return;
        settled = true;
        worker.onmessage = null;
        worker.onerror = null;
        signal?.removeEventListener('abort', onAbort);
        // Terminate mid-decode — no orphan — and drop it so the next decode
        // lazily spawns a fresh worker.
        dropWorker(worker);
        reject(new LoadCancelledError());
      };
      const detach = (): void => {
        settled = true;
        worker.onmessage = null;
        worker.onerror = null;
        signal?.removeEventListener('abort', onAbort);
      };

      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener('abort', onAbort);

      worker.onmessage = (event: MessageEvent): void => {
        if (settled) return;
        const msg = event.data as WorkerReply;
        if (!isParseReply(msg)) {
          detach();
          reject(new Error(MALFORMED_REPLY));
          return;
        }
        // A full-res decode surfaces no UI progress — drop the progress frames.
        if (msg.type === 'progress' || msg.type === 'previewChunk') return;
        detach();
        if (msg.type === 'error') {
          dropWorkerOnChunkFailure(worker, msg);
          reject(
            msg.category ? new LoadError(msg.category, msg.error, msg.report, { userFacing: msg.userFacing === true }) : new Error(msg.error),
          );
          return;
        }
        resolve(new PointCloud(msg.cloud));
      };

      worker.onerror = (event: ErrorEvent): void => {
        if (settled) return;
        detach();
        dropWorker(worker);
        reject(new Error(event.message || 'Parse worker failed'));
      };

      // Full resolution: no plan, unbounded budget — every point is kept, and
      // the budget voxel-reduce is a no-op. The source buffer is transferred
      // (not copied) into the worker.
      try {
        worker.postMessage(
          { buffer, format, name, budget: Number.MAX_SAFE_INTEGER, search: pageSearch(), pointSemantics },
          [buffer],
        );
      } catch (err) {
        // Same guard as the load path: a synchronous post failure must run the
        // teardown, or the leaked `onAbort` outlives this decode still holding
        // the shared worker and terminates it under a later one.
        detach();
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  } finally {
    releaseGate();
  }
}
