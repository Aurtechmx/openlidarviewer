/**
 * groundComparisonWatch.ts: takes a drawn ground comparison down when an input
 * it was made from changes. Edits, CRS changes and layer changes reach the
 * scene by different paths, so the inputs themselves are compared.
 */
export const COMPARISON_WATCH_MS = 400;

export interface ComparisonWatch {
  /** Drop the comparison if an input changed; true when it was dropped. */
  check(): boolean;
  stop(): void;
}

/** Watch until stopped or dropped. `reason` is null while the inputs hold. */
export function watchComparison(reason: () => string | null, drop: (why: string) => void): ComparisonWatch {
  let live = true;
  const stop = (): void => {
    live = false;
    clearInterval(timer);
  };
  const check = (): boolean => {
    if (!live) return false;
    const why = reason();
    if (why === null) return false;
    stop();
    drop(why);
    return true;
  };
  const timer = setInterval(check, COMPARISON_WATCH_MS);
  return { check, stop };
}
