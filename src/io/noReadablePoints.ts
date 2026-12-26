/**
 * noReadablePoints.ts
 *
 * The refusals for a streamed file (COPC or EPT) whose index leads to no point
 * data: it was read and holds none, it is over the node limit, or the local
 * file could not be read. They are thrown while the file is still a candidate,
 * so the scan on screen stays. Pure.
 */

import { LoadError } from './loadErrors';

/**
 * @param declared the point count the file states for itself.
 * @param empty true when the index was read whole and agrees that there are none.
 */
export function noReadablePoints(name: string, declared: number, empty: boolean): LoadError {
  const count = `${declared.toLocaleString('en-US')} point${declared === 1 ? '' : 's'}`;
  return new LoadError(
    'malformed-file',
    empty
      ? `${name} holds 0 points, so there is nothing to show.`
      : `${name} declares ${count}, but its index leads to no point data that can be read. ` +
        'It may be damaged or incomplete. Try another copy.',
    undefined,
    { userFacing: true },
  );
}

/** One index file lists more than `limit` tiles and no tile was read before it. */
export function indexOverLimit(name: string, limit: number): LoadError {
  return new LoadError(
    'memory-constraint',
    `${name} was not opened: one file of its index lists more than ${limit.toLocaleString('en-US')} tiles, the most that can be read.`,
    undefined,
    { userFacing: true },
  );
}

/** The index of a COPC passes one of its limits, and the part read up to it leads to no point data. */
export function indexOverLimits(name: string, nodes: number, pages: number): LoadError {
  return new LoadError(
    'memory-constraint',
    `${name} was not opened: its index is over the limit of ${nodes.toLocaleString('en-US')} nodes or ${pages.toLocaleString('en-US')} pages, and the part within the limit leads to no point data.`,
    undefined,
    { userFacing: true },
  );
}

/** The browser could not read the bytes of a file chosen from the disk. */
export function localFileUnreadable(name: string, cause: unknown): LoadError {
  return new LoadError(
    'decode-failure',
    `${name} could not be read. It may have been moved, changed or disconnected since it was chosen. Choose it again.`,
    undefined,
    { cause, userFacing: true },
  );
}
