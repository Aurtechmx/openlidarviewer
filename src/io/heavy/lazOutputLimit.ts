/**
 * lazOutputLimit.ts: the ceiling on the arrays one whole LAZ decode fills.
 *
 * A small LAZ can declare a very large number of points without a false byte in
 * it, so a file whose records are many times its own size is held to the
 * largest load any device plan allows. A file below that ratio backs its point
 * count with its own bytes, and the memory of the device decides.
 */
import { LoadError } from '../loadErrors';
import { memoryCeilingBytes } from '../loadPlan';
import type { LasHeader } from '../lasHeader';
import { rawPointsBytesPerPoint, type AllocRawPointsOptions } from '../lasDecodeShared';

/** `navigator.deviceMemory` reports 8 GB at most, so this is the highest load ceiling. */
export const MAX_LAZ_OUTPUT_BYTES = memoryCeilingBytes(8, false);

/** Record bytes per byte of LAZ up to which a file is not held to {@link MAX_LAZ_OUTPUT_BYTES}. */
export const LAZ_OUTPUT_LIMIT_RATIO = 50;

/** The header fields {@link assertLazOutputFits} reads. */
type LazOutputHeader = Pick<LasHeader, 'pointCount' | 'pointFormat' | 'pointDataRecordLength'>;

/**
 * Refuse a decode that would keep `kept` records of a `fileBytes` LAZ in more
 * than {@link MAX_LAZ_OUTPUT_BYTES}, when the file's records are over
 * {@link LAZ_OUTPUT_LIMIT_RATIO} times its size.
 */
export function assertLazOutputFits(
  kept: number,
  header: LazOutputHeader,
  fileBytes: number,
  options?: AllocRawPointsOptions,
): void {
  const bytes = kept * rawPointsBytesPerPoint(header.pointFormat, options);
  if (bytes <= MAX_LAZ_OUTPUT_BYTES) return;
  if (header.pointCount * header.pointDataRecordLength <= LAZ_OUTPUT_LIMIT_RATIO * fileBytes) return;
  throw new LoadError(
    'memory-constraint',
    `LAZ: ${kept.toLocaleString('en-US')} points would fill ${bytes.toLocaleString('en-US')} bytes of memory ` +
      `(limit ${MAX_LAZ_OUTPUT_BYTES.toLocaleString('en-US')} for a file of ${fileBytes.toLocaleString('en-US')} bytes).`,
  );
}
