/**
 * pagePause.ts: let the page draw and take input between slices of work on
 * the page, without a timer's clamp. Shared by the profile returns export,
 * the ground comparison, the checkpoint digests and the page-thread field
 * simulation run.
 */
import type { Steps } from '../simulation/simulationSteps';

/** Work on the page between two pauses, in milliseconds. */
export const PAGE_SLICE_MS = 12;

/**
 * Run `steps` on the page to the end, pausing whenever a slice has taken
 * `sliceMs`. Null when `keep` is false after a pause.
 */
export async function runPaced<R>(
  steps: Steps<R>,
  keep: () => boolean,
  options: { readonly sliceMs?: number; readonly pause?: () => Promise<void> } = {},
): Promise<R | null> {
  const sliceMs = options.sliceMs ?? PAGE_SLICE_MS;
  const channel = pauser();
  const pause = options.pause ?? channel.pause;
  try {
    let until = performance.now() + sliceMs;
    for (;;) {
      const step = steps.next();
      if (step.done) return step.value;
      if (performance.now() < until) continue;
      await pause();
      if (!keep()) return null;
      until = performance.now() + sliceMs;
    }
  } finally {
    channel.close();
  }
}

export function pauser(): { pause(): Promise<void>; close(): void } {
  if (typeof MessageChannel === 'undefined') return { pause: () => new Promise((r) => setTimeout(r, 0)), close: () => {} };
  const { port1, port2 } = new MessageChannel();
  let wake: (() => void) | null = null;
  port1.onmessage = () => wake?.();
  return {
    pause: () => new Promise((r) => { wake = r; port2.postMessage(0); }),
    close: () => { port1.close(); port2.close(); },
  };
}
