/**
 * eptBinaryProtocol.ts: the messages between the page and the binary EPT decode
 * worker, and the form a decode failure takes between them.
 *
 * A failure crosses as fields, so the page rebuilds the error the decoder threw
 * and never reads its text to decide what to do.
 */
import type { DecodedChunk } from '../../copc/copcChunkDecode';
import {
  LoadError, failureActionOf, withFailureAction, type DecodeFailureAction, type LoadErrorCategory,
} from '../../loadErrors';
import { EptTruncatedTileError } from '../eptBinaryDecode';
import type { EptSchemaField } from '../eptTypes';

/** One tile to decode. `buffer` is transferred, so it must be the caller's own copy. */
export interface EptBinaryJob {
  /** The opened dataset the tile belongs to. The reply repeats it. */
  readonly generation: number;
  readonly buffer: ArrayBuffer;
  readonly pointCount: number;
  readonly schema: readonly EptSchemaField[];
  readonly renderOrigin: readonly [number, number, number];
  readonly rgbEightBit?: boolean;
  readonly pointSemantics?: boolean;
}

export interface EptBinaryDecodeMessage extends EptBinaryJob {
  readonly type: 'decode';
  readonly requestId: number;
}
export type EptBinaryInMessage = EptBinaryDecodeMessage | { readonly type: 'cancel'; readonly requestId: number };

/** A decode failure as plain fields. */
export interface EptBinaryFailure {
  readonly message: string;
  readonly action: DecodeFailureAction;
  /** Present for a tile that ended short. */
  readonly expectedBytes?: number;
  readonly actualBytes?: number;
  /** Present for a refusal of the file. */
  readonly category?: LoadErrorCategory;
}

/** What the worker answers for one tile. Its decoder ran between the two times, in ms since the epoch. */
export type EptBinaryResult = { readonly generation: number; readonly startedAt: number; readonly finishedAt: number } & (
  | { readonly chunk: DecodedChunk; readonly failure?: undefined }
  | { readonly chunk?: undefined; readonly failure: EptBinaryFailure }
);

/** The fields of a thrown decode error. */
export function describeEptBinaryFailure(err: unknown): EptBinaryFailure {
  const message = err instanceof Error ? err.message : String(err);
  const action = failureActionOf(err);
  if (err instanceof EptTruncatedTileError) {
    return { message, action, expectedBytes: err.expectedBytes, actualBytes: err.actualBytes };
  }
  return err instanceof LoadError ? { message, action, category: err.category } : { message, action };
}

/** The error those fields describe. */
export function eptBinaryErrorOf(failure: EptBinaryFailure): Error {
  const { message, action, expectedBytes, actualBytes, category } = failure;
  let error: Error;
  if (expectedBytes !== undefined && actualBytes !== undefined) {
    error = new EptTruncatedTileError(message, expectedBytes, actualBytes);
  } else if (category !== undefined) {
    error = new LoadError(category, message);
  } else {
    error = new Error(message);
  }
  return withFailureAction(error, action);
}
