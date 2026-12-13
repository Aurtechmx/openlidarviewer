/**
 * openOwnership.ts: one open owns the scan at a time.
 *
 * Every accepted open (a local file, a direct URL, a catalog pick, a stream)
 * takes ownership as it starts. Taking ownership aborts the signal of the open
 * it took over from, so a step that open still had pending (a catalog pick's
 * signing request) stops, and a result that arrives anyway can see it no
 * longer owns the open and drop itself without a message.
 */

/** One open's hold on the scan. */
export interface OpenClaim {
  /** Aborted as soon as a newer open takes ownership. */
  readonly signal: AbortSignal;
  /** True while no newer open has taken ownership. */
  owns(): boolean;
}

export interface OpenOwnership {
  /** Take ownership for a new open, aborting the open that held it. */
  claim(): OpenClaim;
}

export function createOpenOwnership(): OpenOwnership {
  let current: OpenClaim | null = null;
  let controller: AbortController | null = null;
  return {
    claim(): OpenClaim {
      controller?.abort();
      const next = new AbortController();
      controller = next;
      const claim: OpenClaim = { signal: next.signal, owns: () => current === claim };
      current = claim;
      return claim;
    },
  };
}

/** The rejection of an open that a newer open took over from. */
export function openSuperseded(): Error {
  const err = new Error('A newer open took over.');
  err.name = 'AbortError';
  return err;
}

/** True for an open that was taken over or aborted, which reports nothing. */
export function isOpenSuperseded(err: unknown): boolean {
  return (err as { name?: unknown } | null)?.name === 'AbortError';
}
