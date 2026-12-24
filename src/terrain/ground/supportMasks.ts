/**
 * supportMasks.ts: the three encodings of which terrain cells hold a height,
 * one byte per cell, row-major.
 *
 * - live confidence, on the grid itself: 0 missing, 1 interpolated, 2 measured;
 * - receipt, digested in the area receipt: 0 missing, 1 measured, 2 filled;
 * - occupancy: 0 missing, 1 has a height.
 *
 * Code 1 and code 2 mean opposite things in the first two, so each mask has its
 * own type and one is not accepted where another is expected.
 */
import type { CellCoverage } from './cellConfidence';

declare const encoding: unique symbol;
type Mask<E extends string> = Uint8Array & { readonly [encoding]: E };
export type LiveSupportMask = Mask<'live'>;
export type ReceiptSupportMask = Mask<'receipt'>;
export type OccupancyMask = Mask<'occupancy'>;

export const LIVE_SUPPORT = { missing: 0, interpolated: 1, measured: 2 } as const satisfies Record<string, CellCoverage>;
export const RECEIPT_SUPPORT = { missing: 0, measured: 1, filled: 2 } as const;

/** A copy of the grid's own codes. Throws on a code the grid does not use. */
export function liveSupportMask(coverage: ArrayLike<number>): LiveSupportMask {
  const out = new Uint8Array(coverage.length);
  for (let i = 0; i < out.length; i++) {
    const c = coverage[i]!;
    if (c !== LIVE_SUPPORT.missing && c !== LIVE_SUPPORT.interpolated && c !== LIVE_SUPPORT.measured) {
      throw new RangeError(`cell ${i} holds ${c}, which is not a live support code`);
    }
    out[i] = c;
  }
  return out as LiveSupportMask;
}

/**
 * The receipt's codes. A cell with a height is measured when a ground return
 * landed in it, else filled. A grid with no height is not asked for its counts.
 */
export function receiptSupportMask(coverage: ArrayLike<number>, counts: ArrayLike<number>): ReceiptSupportMask {
  const out = new Uint8Array(coverage.length);
  for (let i = 0; i < out.length; i++) {
    if (coverage[i] === LIVE_SUPPORT.missing) continue;
    if (counts.length !== coverage.length) throw new RangeError(`${coverage.length} cells have ${counts.length} ground counts`);
    out[i] = counts[i]! > 0 ? RECEIPT_SUPPORT.measured : RECEIPT_SUPPORT.filled;
  }
  return out as ReceiptSupportMask;
}

/** 1 where the grid has a height, measured or interpolated. */
export function occupancyMask(coverage: ArrayLike<number>): OccupancyMask {
  const live = liveSupportMask(coverage);
  return live.map((c) => (c === LIVE_SUPPORT.missing ? 0 : 1)) as OccupancyMask;
}
