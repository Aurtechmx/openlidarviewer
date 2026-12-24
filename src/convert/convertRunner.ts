/**
 * convertRunner.ts — drive a batch of files through the converter.
 *
 * Decoding is injected (`DecodeFn`) so this stays testable without the real
 * loaders and so the UI can route decoding through a worker later. Each file
 * is isolated: a decode or conversion failure produces a failed report and the
 * batch continues. Output filenames are de-duplicated so a "download all"
 * archive never silently overwrites a same-named result.
 *
 * Pure orchestration — no DOM. Yields between files (await) so a UI can paint
 * progress.
 */

import { fullDecodeRefusal } from '../export/fullDecodeRefusal';
import { declaredCrsOrigin } from '../science/crsOrigin';
import { exportDigests } from '../science/exportDigestRecord';
import type { PointCloud } from '../model/PointCloud';
import { convertCloudForDownload } from './convertCloud';
import type { LossBaseline } from './lossPolicy';
import type { ConvertOptions, ConvertedFile, ConvertReport } from './types';
import { formatByteSize } from '../io/formatByteSize';
import { sha256OfBytes } from '../io/heavy/sha256OfBytes';
import { MAX_WHOLE_FILE_BYTES } from '../io/loadPlan';

/** A file handle a batch input reads from — the subset {@link guardedBatchInput} needs. */
export interface BatchFileSource {
  readonly name: string;
  readonly size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
  /** Part of the file, for its header; absent on a source that can only be read whole. */
  slice?(start: number, end: number): { arrayBuffer(): Promise<ArrayBuffer> };
}

/** The message an over-ceiling single file is refused with. */
export function oversizeBatchFileMessage(
  name: string,
  sizeBytes: number,
  ceilingBytes: number,
): string {
  return (
    `${name} is ${formatByteSize(sizeBytes)}, larger than the ${formatByteSize(ceilingBytes)} ` +
    `a single file can be read into memory here. Convert it with PDAL or untwine, or split ` +
    `it, before adding it.`
  );
}

/**
 * Build a {@link BatchInput} whose byte read is gated by a hard per-file memory
 * ceiling. A file larger than the ceiling is refused BEFORE its ArrayBuffer is
 * materialised: reading a multi-gigabyte file into one ArrayBuffer takes the
 * tab down, so the reader rejects up front and {@link runBatch} records a
 * per-file error instead of crashing the page. Pure and DOM-free.
 */
export function guardedBatchInput(file: BatchFileSource, ceilingBytes: number): BatchInput {
  // The whole-file cap holds whatever the device-derived ceiling says.
  const limit = Math.min(ceilingBytes, MAX_WHOLE_FILE_BYTES);
  return {
    name: file.name,
    sizeBytes: file.size,
    bytes: () =>
      file.size > limit
        ? Promise.reject(new RangeError(oversizeBatchFileMessage(file.name, file.size, limit)))
        : file.arrayBuffer(),
    head: async (bytes) => (file.slice ? file.slice(0, bytes).arrayBuffer() : null),
  };
}

/**
 * One file to convert: a name, its size (for display without a read), and a
 * LAZY byte provider. The provider is awaited one file at a time inside
 * {@link runBatch} so the batch never holds every file's ArrayBuffer in memory
 * at once — selecting ten 2 GB files no longer materialises 20 GB up front.
 */
export interface BatchInput {
  readonly name: string;
  /** Source size in bytes — shown in the list without reading the file. */
  readonly sizeBytes: number;
  /** Read the file's bytes. Called once, only when this file's turn comes. */
  readonly bytes: () => Promise<ArrayBuffer>;
  /** Read the first `bytes` bytes only, or null when the source cannot. */
  readonly head?: (bytes: number) => Promise<ArrayBuffer | null>;
}

/** Decode a file's bytes into a full-resolution PointCloud. An optional signal
 *  cancels a decode routed through a worker (see {@link runBatch}). */
export type DecodeFn = (
  buffer: ArrayBuffer,
  name: string,
  signal?: AbortSignal,
) => Promise<PointCloud>;

/**
 * A step applied to each written file before it is named, such as the LAZ
 * compression (`lazWriteWorkerClient.ts`). It may take over `file.bytes`.
 */
export type PostWriteFn = (file: ConvertedFile) => Promise<ConvertedFile>;

/** Result for one input. */
export interface BatchItemResult {
  readonly source: string;
  readonly report: ConvertReport;
  readonly file: ConvertedFile | null;
  /** A `.prj` CRS sidecar for ASCII outputs, when the converter returned one. */
  readonly sidecar?: ConvertedFile;
  /** SHA-256 of the source bytes the result was made from; absent when they could not be read. */
  readonly sha256?: string;
  /** Points read from the source; absent when the file could not be read. */
  readonly sourcePoints?: number;
}

/** The information-loss checks of one run (`lossPolicy.ts`). */
export interface BatchLossRun {
  /** Withhold every file that would lose something. */
  readonly strict?: boolean;
  /** Read every file and list its losses; write none. */
  readonly assessOnly?: boolean;
  /** The list shown before for each input, in queue order; null where none was. */
  readonly baselines?: ReadonlyArray<LossBaseline | null>;
}

/**
 * Progress phases reported per file. `review`: the file was withheld for the
 * losses it would have. `checked`: its losses were listed, as asked.
 */
export type BatchPhase = 'decoding' | 'converting' | 'done' | 'review' | 'checked' | 'error';

/** Where a file that was read ends: written, checked only, held back for approval, or failed. */
function endPhase(written: boolean, report: ConvertReport): BatchPhase {
  if (written) return 'done';
  if (report.checked) return 'checked';
  return report.withheld ? 'review' : 'error';
}

export interface BatchProgress {
  readonly index: number;
  readonly total: number;
  readonly source: string;
  readonly phase: BatchPhase;
}

/** Append " (n)" before the extension to make `name` unique within `seen`. */
export function dedupeName(name: string, seen: Set<string>): string {
  // Compared in NFC and lower case: a ZIP unpacked on a case-insensitive file system
  // would otherwise overwrite "A.las" with "a.las".
  const key = (n: string): string => n.normalize('NFC').toLowerCase();
  if (!seen.has(key(name))) {
    seen.add(key(name));
    return name;
  }
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  let i = 2;
  let candidate = `${stem} (${i})${ext}`;
  while (seen.has(key(candidate))) {
    i++;
    candidate = `${stem} (${i})${ext}`;
  }
  seen.add(key(candidate));
  return candidate;
}

/**
 * Convert every input. Resolves with one result per input (in order). Never
 * rejects: a failure is captured in that item's report, and an `onProgress`
 * that throws is ignored. The input list is copied on entry, so a caller that
 * changes its own array during the run changes nothing here.
 *
 * `signal` cancels the batch: it's forwarded to each decode (a worker-routed
 * decode aborts mid-flight) and checked before every file, so an aborted batch
 * stops before starting the next one rather than only between files.
 *
 * `postWrite`, when given, runs on each written file (the LAZ compression); a
 * file it fails on is reported as not written.
 *
 * `losses`, when given, lists what each file loses in its report and can
 * withhold a file before its output is made. A withheld file does not stop the
 * batch, and the files written before it are kept.
 */
export async function runBatch(
  inputs: ReadonlyArray<BatchInput>,
  options: ConvertOptions,
  decode: DecodeFn,
  onProgress?: (p: BatchProgress) => void,
  signal?: AbortSignal,
  postWrite?: PostWriteFn,
  losses?: BatchLossRun,
): Promise<BatchItemResult[]> {
  const results: BatchItemResult[] = [];
  const seen = new Set<string>();
  const queue = [...inputs];
  const total = queue.length;

  for (let index = 0; index < total; index++) {
    // Stop the batch before touching the next file once cancelled — the decode
    // in flight is aborted through the same signal below.
    if (signal?.aborted) break;
    const input = queue[index];
    const emit = (phase: BatchPhase): void => {
      try { onProgress?.({ index, total, source: input.name, phase }); } catch { /* a display failure must not cost converted files */ }
    };

    let sha256: string | undefined;
    try {
      emit('decoding');
      // Read this file's bytes only now, and let `buffer` fall out of scope at
      // the end of the iteration so it's collected before the next file is read.
      const buffer = await input.bytes();
      // The digest of these exact bytes, before the decode can drop them.
      sha256 = await sha256OfBytes(buffer);
      const cloud = await decode(buffer, input.name, signal);
      // A decode that read only a sample, or a file that ended early, is not
      // the full file: refuse it as the single export does.
      const shortfall = fullDecodeRefusal(cloud);
      if (shortfall) {
        results.push({
          source: input.name, file: null, sha256, sourcePoints: cloud.pointCount,
          report: { source: input.name, ok: false, pointCount: 0, crsNote: '—', log: [{ level: 'error', message: shortfall }] },
        });
        emit('error');
        continue;
      }
      emit('converting');
      const { file: written, report } = convertCloudForDownload(cloud, { ...options, createdAt: options.createdAt ?? new Date(), digests: exportDigests({ sha256, note: null }, declaredCrsOrigin(cloud.metadata?.crs)),
        ...(losses ? { lossPolicy: { strict: losses.strict, assessOnly: losses.assessOnly, baseline: losses.baselines?.[index] ?? null } } : {}) });
      let file = written;
      if (written && postWrite) {
        try {
          file = await postWrite(written);
        } catch (err) {
          if (signal?.aborted) break;
          const detail = err instanceof Error ? err.message : String(err);
          results.push({
            source: input.name, file: null, sha256, sourcePoints: cloud.pointCount,
            report: { ...report, ok: false, pointCount: 0, log: [...report.log, { level: 'error', message: `${written.filename} was not written: ${detail}` }] },
          });
          emit('error');
          continue;
        }
      }
      const finalFile = file
        ? { ...file, filename: dedupeName(file.filename, seen) }
        : null;
      // ASCII outputs (XYZ/ASC) carry no CRS slot, so the converter returns the
      // `.prj` WKT for every CRS mode: the source WKT on keep (the EPSG
      // definition when the file carries only a code), the target definition on
      // assign and reproject. It is named as the export
      // panel names it, beside its point file.
      let sidecar: ConvertedFile | undefined;
      if (finalFile?.prj) {
        const prjName = dedupeName(finalFile.filename.replace(/\.[^.]+$/, '.prj'), seen);
        sidecar = { filename: prjName, mime: 'text/plain', bytes: new TextEncoder().encode(finalFile.prj) };
      }
      results.push({ source: input.name, report, file: finalFile, sidecar, sha256, sourcePoints: cloud.pointCount });
      emit(endPhase(file !== null, report));
    } catch (err) {
      if (signal?.aborted) break; // the user stopped the run; the file is not at fault
      const detail = err instanceof Error ? err.message : String(err);
      results.push({
        source: input.name,
        file: null,
        ...(sha256 !== undefined ? { sha256 } : {}),
        report: {
          source: input.name,
          ok: false,
          pointCount: 0,
          crsNote: '—',
          log: [{ level: 'error', message: `Could not read ${input.name}: ${detail}` }],
        },
      });
      emit('error');
    }
  }

  return results;
}

/** Summarise a batch for a headline report line. */
export function summariseBatch(results: ReadonlyArray<BatchItemResult>): {
  ok: number;
  failed: number;
  points: number;
} {
  let ok = 0;
  let failed = 0;
  let points = 0;
  for (const r of results) {
    if (r.report.ok) {
      ok++;
      points += r.report.pointCount;
    } else {
      failed++;
    }
  }
  return { ok, failed, points };
}
