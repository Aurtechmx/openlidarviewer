/**
 * decodeReservations.ts: a byte budget for decodes in progress.
 *
 * Each request sets aside the peak its decode needs and gives it back when the
 * request ends. A cancelled request can leave a worker decoding for a little
 * longer, so its bytes may stay counted until the caller's check says the
 * worker has moved on.
 */
export class DecodeReservations {
  private readonly _maxBytes: number;
  private readonly _held = new Map<object, number>();
  private _lingering: { readonly bytes: number; readonly over: () => boolean }[] = [];

  constructor(maxBytes: number) {
    this._maxBytes = maxBytes;
  }

  /** Bytes set aside. */
  get bytes(): number {
    this._lingering = this._lingering.filter((l) => !l.over());
    let total = 0;
    for (const bytes of this._held.values()) total += bytes;
    for (const l of this._lingering) total += l.bytes;
    return total;
  }

  /**
   * Set `bytes` aside for `key`. False when they do not fit. With nothing set
   * aside any size is taken: the decoder has its own limit for a single tile.
   */
  reserve(key: object, bytes: number): boolean {
    const taken = this.bytes;
    if (taken > 0 && taken + bytes > this._maxBytes) return false;
    this._held.set(key, bytes);
    return true;
  }

  /** Give back what `key` holds, at once or once `over` answers true. */
  release(key: object, over?: () => boolean): void {
    const bytes = this._held.get(key);
    if (bytes === undefined) return;
    this._held.delete(key);
    if (over && !over()) this._lingering.push({ bytes, over });
  }
}
