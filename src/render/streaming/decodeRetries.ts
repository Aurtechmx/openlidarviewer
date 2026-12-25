/**
 * decodeRetries.ts: how often a failed node may be tried again.
 *
 * A node whose read, decode or drawing fails is retried with exponential backoff, up to
 * {@link MAX_DECODE_RETRIES} attempts in all. Past the cap it stays in the
 * `error` state and is not requested again, so a bad tile cannot cause an
 * endless fetch and decode loop or keep the queued signal busy. A failure the
 * same bytes always repeat is `terminal` and goes past the cap at once. A read
 * answered for another version of the file has the usual attempts: the servers
 * behind one address can name an unchanged file differently, and the next read
 * may meet the one that was opened. Only
 * {@link DecodeRetries.clear}, called for the retry action and when the browser
 * is back online, gives such a node its attempts back.
 *
 * Pure: the caller passes the time.
 */

/** What a decode error allows next: read again, decode the same bytes again, or stop. */
export { failureActionOf } from '../../io/loadErrors';

/** Attempts a node has before it stays in the `error` state. */
export const MAX_DECODE_RETRIES = 4;
const RETRY_BACKOFF_BASE_MS = 500;
const RETRY_BACKOFF_MAX_MS = 30_000;

/** What is known about one failed attempt. */
export interface FailedAttempt {
  /** Another try cannot succeed. */
  readonly terminal?: boolean;
  /** The node decoded, and drawing it is what failed. */
  readonly drawing?: boolean;
  /** The server answered for another version of the file than the one opened. */
  readonly changed?: boolean;
}

/** Failed attempts per node, and when each failed node may be tried again. */
export class DecodeRetries {
  private readonly _failures = new Map<string, number>();
  private readonly _readyAt = new Map<string, number>();
  /** Nodes whose last failure was in the drawing. */
  private readonly _undrawn = new Set<string>();
  /** Nodes whose last failure was a read of another version of the file. */
  private readonly _changed = new Set<string>();
  private _exhausted = 0;

  /** Whether a node has no attempt left because the file on the server changed. */
  get sourceChanged(): boolean {
    for (const id of this._changed) if ((this._failures.get(id) ?? 0) >= MAX_DECODE_RETRIES) return true;
    return false;
  }

  /** Count one failed attempt; the wait before the next one doubles each time. */
  fail(id: string, now: number, attempt: FailedAttempt = {}): void {
    const before = this._failures.get(id) ?? 0;
    const failures = attempt.terminal ? Math.max(before + 1, MAX_DECODE_RETRIES) : before + 1;
    this._failures.set(id, failures);
    if (before < MAX_DECODE_RETRIES && failures >= MAX_DECODE_RETRIES) this._exhausted++;
    if (attempt.drawing) this._undrawn.add(id);
    else this._undrawn.delete(id);
    if (attempt.changed) this._changed.add(id);
    else this._changed.delete(id);
    this._readyAt.set(
      id,
      now + Math.min(RETRY_BACKOFF_MAX_MS, RETRY_BACKOFF_BASE_MS * 2 ** (failures - 1)),
    );
  }

  /** A node that reached the renderer has no failure on record. */
  succeed(id: string): void {
    if ((this._failures.get(id) ?? 0) >= MAX_DECODE_RETRIES) this._exhausted--;
    this._failures.delete(id);
    this._readyAt.delete(id);
    this._undrawn.delete(id);
    this._changed.delete(id);
  }

  /** Whether a failed node has an attempt left and its wait is over. */
  eligible(id: string, now: number): boolean {
    if ((this._failures.get(id) ?? 0) >= MAX_DECODE_RETRIES) return false;
    const readyAt = this._readyAt.get(id);
    return readyAt === undefined || now >= readyAt;
  }

  /** Nodes with no attempt left. */
  get exhaustedCount(): number {
    return this._exhausted;
  }

  /** Nodes with no attempt left whose last failure was in the drawing. */
  get exhaustedDrawCount(): number {
    let n = 0;
    for (const id of this._undrawn) if ((this._failures.get(id) ?? 0) >= MAX_DECODE_RETRIES) n++;
    return n;
  }

  /** Failed attempts on record, summed over every node. */
  get failedAttempts(): number {
    let total = 0;
    for (const failures of this._failures.values()) total += failures;
    return total;
  }

  /** Forget every failure; returns the ids that had one. */
  clear(): string[] {
    const ids = [...this._failures.keys()];
    this._failures.clear();
    this._readyAt.clear();
    this._undrawn.clear();
    this._changed.clear();
    this._exhausted = 0;
    return ids;
  }
}
