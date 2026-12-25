/**
 * eptBinaryDecode.ts: timed decodes of one size of binary EPT tile.
 *
 * Times `decodeEptBinaryTile`, the decoder a streamed tile goes through, and
 * nothing around it: building the tile and checking the result are outside the
 * timed span. The first decode of the process is reported apart from the
 * warmups, which are run and thrown away. Every decode is checked on every
 * output channel; a wrong value ends the run.
 */
import { decodeEptBinaryTile } from '../../src/io/ept/eptBinaryDecode';
import { BENCH_SCHEMA, BENCH_STRIDE, benchMismatch, benchTile } from '../fixtures/eptBinaryTile';
import { QUANTILE_CONVENTION, ascending, quantileSorted } from '../runner/stats';
export { captureEnvironment } from '../framework/env';

export const EPT_BINARY_DECODE_SIZES = [50_000, 100_000, 250_000, 500_000] as const;
export const EPT_BINARY_DECODE_WARMUPS = 10;
export const EPT_BINARY_DECODE_MEASURED = 11;

export interface EptBinaryDecodeRecord {
  readonly points: number;
  readonly tileBytes: number;
  /** The first decode in the process, before any warmup. */
  readonly coldMs: number;
  readonly warmups: number;
  /** Measured decodes in run order. */
  readonly measuredMs: readonly number[];
  readonly medianMs: number;
  readonly p95Ms: number;
  readonly quantile: typeof QUANTILE_CONVENTION;
  /** Decodes whose every channel was checked. */
  readonly checked: number;
}

export function measureEptBinaryDecode(
  points: number,
  warmups = EPT_BINARY_DECODE_WARMUPS,
  measured = EPT_BINARY_DECODE_MEASURED,
  decode: typeof decodeEptBinaryTile = decodeEptBinaryTile,
): EptBinaryDecodeRecord {
  const tile = benchTile(points);
  let checked = 0;
  const once = (): number => {
    const start = performance.now();
    const decoded = decode(tile, points, BENCH_SCHEMA, [0, 0, 0]);
    const ms = performance.now() - start;
    const wrong = benchMismatch(decoded, points);
    if (wrong !== null) throw new Error(`EPT binary decode of ${points} points is wrong: ${wrong}`);
    checked++;
    return ms;
  };
  const coldMs = once();
  for (let i = 0; i < warmups; i++) once();
  const measuredMs = Array.from({ length: measured }, once);
  const sorted = ascending(measuredMs);
  return {
    points, tileBytes: points * BENCH_STRIDE, coldMs, warmups, measuredMs,
    medianMs: quantileSorted(sorted, 0.5), p95Ms: quantileSorted(sorted, 0.95),
    quantile: QUANTILE_CONVENTION, checked,
  };
}
