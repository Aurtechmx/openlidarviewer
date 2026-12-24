/**
 * decodeRetries.ts: how often a failed node may be tried again.
 *
 * A node whose read, decode or drawing fails is retried with exponential backoff, up to
 * {@link MAX_DECODE_RETRIES} attempts in all. Past the cap it stays in the
 * `error` state and is not requested again, so a bad tile cannot cause an
 * endless fetch and decode loop or keep the queued signal busy. Only
 * {@link DecodeRetries.clear}, called for the retry action and when the browser
 * is back online, gives such a node its attempts back.
 *
 * Pure: the caller passes the time.
 */

/** Attempts a node has before it stays in the `error` state. */
export const MAX_DECODE_RETRIES = 4;
const RETRY_BACKOFF_BASE_MS = 500;
const RETRY_BACKOFF_MAX_MS = 30_000;

/** Failed attempts per node, and when each failed node may be tried again. */
export class DecodeRetries {
  private readonly _failures = new Map<string, number>();
  private readonly _readyAt = new Map<string, number>();
  private _exhausted = 0;

  /** Count one failed attempt; the wait before the next one doubles each time. */
  fail(id: string, now: number): void {
    const failures = (this._failures.get(id) ?? 0) + 1;
    this._failures.set(id, failures);
    if (failures === MAX_DECODE_RETRIES) this._exhausted++;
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
    this._exhausted = 0;
    return ids;
  }
}
