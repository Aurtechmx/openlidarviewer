/**
 * pagePause.ts: let the page draw and take input between slices of work on
 * the page, without a timer's clamp. Shared by the profile returns export,
 * the ground comparison and the page-thread field simulation run.
 */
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
