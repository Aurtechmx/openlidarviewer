/**
 * classificationEpoch.ts
 *
 * Honesty guard for manual classification editing.
 *
 * A manual reclassification silently changes every downstream number that reads
 * the class channel — terrain analysis, the full-cloud grade, derived-class
 * exports. If those results stay on screen looking current after an edit, the
 * tool is quietly lying. This tracks a per-cloud edit EPOCH: every class edit
 * (swap, polygon reclassify, undo, redo) bumps it. A derived result stamps the
 * epoch it was computed at; later, `isStale` reports whether a class edit has
 * invalidated it, so the caller can recompute it or caveat it ("based on an
 * edited classification") instead of presenting it as fresh.
 *
 * The stamp is also a portable provenance token: a report can record "grade
 * computed at classification epoch 3" and prove, later, whether the cloud has
 * been edited since.
 *
 * Pure data. The Viewer owns the live classification buffers and bumps the
 * epoch on each edit; analysis/report code stamps and checks.
 */

export class ClassificationEpochs {
  private readonly _epoch = new Map<string, number>();
  /** Bumps from coordinate frame changes, which leave the codes as they were. */
  private readonly _frameBumps = new Map<string, number>();
  /**
   * The last epoch and frame bumps of each closed cloud. A result built over
   * several scans stamps each one's epoch, and an edit made before one of them
   * was closed must still read as an edit. Cloud ids are not reused.
   */
  private readonly _closed = new Map<string, { readonly epoch: number; readonly frame: number }>();

  /** The cloud's current edit epoch (0 = never edited); a closed cloud keeps the epoch it closed at. */
  current(id: string): number {
    return this._epoch.get(id) ?? this._closed.get(id)?.epoch ?? 0;
  }

  /** Record a classification edit on the cloud; returns the new epoch. */
  bump(id: string): number {
    const next = this.current(id) + 1;
    this._epoch.set(id, next);
    return next;
  }

  /**
   * Record a coordinate frame change on a cloud with derived classes: results
   * built on them go stale, but the codes themselves do not change.
   */
  bumpForFrame(id: string): number {
    this._frameBumps.set(id, (this._frameBumps.get(id) ?? 0) + 1);
    return this.bump(id);
  }

  /** Edits that changed the cloud's codes: the epoch less its frame-change bumps (0 = codes as loaded). */
  codeChanges(id: string): number {
    return this.current(id) - (this._frameBumps.get(id) ?? this._closed.get(id)?.frame ?? 0);
  }

  /**
   * Whether a result stamped at `stampedEpoch` has been invalidated by a later
   * edit. A result computed at the cloud's current epoch is fresh; once the
   * cloud advances past it, the result is stale.
   */
  isStale(id: string, stampedEpoch: number): boolean {
    return this.current(id) > stampedEpoch;
  }

  /**
   * A cloud was closed: keep only its last epoch, and only when it was ever
   * edited, so a result that read it can still tell whether it changed.
   */
  forget(id: string): void {
    const epoch = this._epoch.get(id) ?? 0;
    if (epoch > 0) this._closed.set(id, { epoch, frame: this._frameBumps.get(id) ?? 0 });
    this._epoch.delete(id);
    this._frameBumps.delete(id);
  }

  clear(): void {
    this._epoch.clear();
    this._frameBumps.clear();
    this._closed.clear();
  }
}
