/**
 * returnMetadataEvents.ts: what a LAS write says about return numbers beyond
 * the records themselves.
 *
 * - Global Encoding bit 3 declares the return numbers generated rather than
 *   measured. LAS 1.4 carries it on when the source declared it, or when the
 *   writer fills return 1 of 1 for a source that had no return numbers. LAS
 *   1.2 has no such bit, and the export says the declaration is not kept.
 *
 * Pure data. No DOM, no I/O.
 */

import type { ConversionEvent } from './conversionEvents';

interface Returns {
  readonly count: number;
  readonly returnNumber?: Uint8Array;
}

/**
 * Whether a LAS 1.4 write declares its return numbers generated: the source
 * said so, or the source had none and the writer fills return 1 of 1.
 */
export function writesSyntheticReturns(declared: boolean | undefined, g: Returns): boolean {
  return declared === true || g.returnNumber == null;
}

/** The notice for a LAS 1.2 write of a source that declared its return numbers generated. */
export function syntheticReturnsDroppedEvent(declared: boolean | undefined, count: number): ConversionEvent | null {
  if (declared !== true) return null;
  return {
    id: 'synthetic-returns-dropped',
    kind: 'dropped',
    level: 'warn',
    points: count,
    message: 'The source declares its return numbers generated, not measured. LAS 1.2 has no field for that declaration, so it is not kept; LAS 1.4 keeps it.',
    acknowledged: false,
  };
}
