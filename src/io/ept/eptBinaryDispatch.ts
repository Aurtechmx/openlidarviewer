/**
 * eptBinaryDispatch.ts: where a binary EPT tile is decoded.
 *
 * The one place that decides between the page and the decode worker. The worker
 * is off: every tile decodes on the page. The two point counts below apply only
 * while it is on (`?eptBinaryWorker=on`, which the deployed build ignores). They
 * are the sizes the tests run at the boundary, not measured crossover points;
 * change a number together with `version`.
 */
import { readDevFlags } from '../../perf/devFlags';

export interface EptBinaryDispatchPolicy {
  readonly version: number;
  /** Whether tiles may go to the worker at all. */
  readonly worker: boolean;
  /** Tiles of at most this many points decode on the page even with the worker on. */
  readonly pageMaxPoints: number;
  /** The largest tile the page decodes in the worker's place when no worker can start. */
  readonly fallbackMaxPoints: number;
  /** Memory for decodes in progress: tile copies, output arrays and scratch. */
  readonly maxReservedBytes: number;
  /** Workers started before the session stops trying, until the user asks again. */
  readonly maxWorkerStarts: number;
}

export const EPT_BINARY_DISPATCH: EptBinaryDispatchPolicy = Object.freeze({
  version: 1,
  worker: false,
  pageMaxPoints: 20_000,
  fallbackMaxPoints: 100_000,
  maxReservedBytes: 256 * 1024 * 1024,
  maxWorkerStarts: 3,
});

/** The policy in force in this page. */
export function activeEptBinaryDispatch(): EptBinaryDispatchPolicy {
  return readDevFlags().eptBinaryWorker ? { ...EPT_BINARY_DISPATCH, worker: true } : EPT_BINARY_DISPATCH;
}

/** `page` and `worker` say where a tile decodes; `refuse` leaves it for a retry. */
export type EptBinaryPlace = 'page' | 'worker' | 'refuse';

/** Where a tile of `pointCount` points decodes. */
export function eptBinaryPlace(
  policy: EptBinaryDispatchPolicy,
  pointCount: number,
  workerAvailable: boolean,
): EptBinaryPlace {
  if (!policy.worker || pointCount <= policy.pageMaxPoints) return 'page';
  if (workerAvailable) return 'worker';
  return pointCount <= policy.fallbackMaxPoints ? 'page' : 'refuse';
}
