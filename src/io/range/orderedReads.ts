/**
 * orderedReads.ts: a few reads in flight at once, their results taken in the
 * order the reads were started.
 *
 * The caller decides what to start and when. A read that fails is handed over
 * as a failure in its own turn, so one that fails early cannot overtake the
 * reads before it. {@link OrderedReads.stop} aborts what is still in flight.
 *
 * Pure: no DOM, no network of its own.
 */

/** What one read came to. */
type ReadOutcome<R> = { readonly value: R } | { readonly error: unknown };

export class OrderedReads<T, R> {
  private readonly _pending: Array<{ readonly item: T; readonly result: Promise<ReadOutcome<R>> }> = [];
  private readonly _abort = new AbortController();
  private readonly _read: (item: T, signal: AbortSignal) => Promise<R>;
  private readonly _signal: AbortSignal | undefined;
  private readonly _onAbort = (): void => this._abort.abort(this._signal?.reason);

  constructor(read: (item: T, signal: AbortSignal) => Promise<R>, signal?: AbortSignal) {
    this._read = read;
    this._signal = signal;
    if (signal?.aborted) this._onAbort();
    else signal?.addEventListener('abort', this._onAbort, { once: true });
  }

  /** The items whose results were not taken yet, first started first. */
  get waiting(): readonly T[] {
    return this._pending.map((p) => p.item);
  }

  start(item: T): void {
    const read = async (): Promise<ReadOutcome<R>> => {
      try {
        return { value: await this._read(item, this._abort.signal) };
      } catch (error) {
        return { error };
      }
    };
    this._pending.push({ item, result: read() });
  }

  /** The result of the read started first among those not taken yet. */
  async take(): Promise<ReadOutcome<R>> {
    const first = this._pending.shift();
    if (!first) throw new Error('No read was started.');
    return first.result;
  }

  /** Abort the reads in flight and stop following the caller's signal. */
  stop(): void {
    this._signal?.removeEventListener('abort', this._onAbort);
    this._abort.abort();
  }
}
