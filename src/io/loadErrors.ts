/**
 * loadErrors.ts
 *
 * Maps a load failure — from any stage of the pipeline — to a clear,
 * categorised, user-facing message. No cryptic stack trace ever reaches the
 * toast; the raw error still goes to the console under `?debug=1`.
 *
 * The pipeline throws a typed {@link LoadError} where it knows the category
 * itself (an unsupported format, say). Errors that arrive untyped — a worker
 * decode failure, a third-party loader's throw — are classified best-effort
 * from their message text. {@link LoadError} is the clean seam: a v0.3 loader
 * that throws it with a precise category is described precisely, with no change
 * here.
 *
 * Pure — no DOM, no three.js — unit-tested in Node.
 */

/** The category a load failure falls into — drives the user-facing message. */
export type LoadErrorCategory =
  | 'unsupported-format'
  | 'malformed-file'
  | 'memory-constraint'
  | 'gpu-limitation'
  | 'decode-failure'
  | 'resource-load';

/**
 * Marks a LoadError. It is a registered symbol, so every copy of this module in
 * one thread uses the same key.
 */
const LOAD_ERROR_BRAND = Symbol.for('openlidarviewer.LoadError');

/** A load failure tagged with its category, so the UI can explain it clearly. */
export class LoadError extends Error {
  /**
   * `instanceof LoadError` reads the brand rather than the prototype chain. A
   * worker can hold two copies of this module: WebKit evaluates a worker's
   * entry chunk again when a lazily loaded chunk imports from it, so a loader
   * throws one copy's LoadError and the worker's catch tests the other's. With
   * a prototype test the category and report were dropped and the user saw the
   * generic decode-failure message instead of the loader's reason.
   */
  static override [Symbol.hasInstance](value: unknown): boolean {
    return typeof value === 'object' && value !== null && (value as Record<symbol, unknown>)[LOAD_ERROR_BRAND] === true;
  }
  readonly category: LoadErrorCategory;
  /**
   * A plain-text report the UI offers to copy (the open failure report for a
   * file no format probe opens). When present, `message` is written for the
   * user and is shown in place of the category message.
   */
  readonly report?: string;
  /**
   * True when `message` was written for the user and must reach the toast as
   * it is: a refusal that names the file's size and the way round it, say.
   * Without it, or a report, the toast shows the category's general message
   * and the message is a developer's detail for the console.
   */
  readonly userFacing: boolean;
  constructor(category: LoadErrorCategory, message: string, report?: string, options?: { cause?: unknown; userFacing?: boolean }) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'LoadError';
    this.category = category;
    if (report !== undefined) this.report = report;
    this.userFacing = options?.userFacing === true;
    Object.defineProperty(this, LOAD_ERROR_BRAND, { value: true });
  }
}

// ── What a streamed tile's failure allows next ──────────────────────────────
// The decoder that knows why a tile failed states it on the error; the scheduler
// reads it without importing any format's code or matching message text. An
// error that states nothing is treated as `refetch`.

/**
 * - `refetch`: the bytes may be at fault, so the next try reads them again.
 * - `terminal`: the same bytes and schema always fail, so no try is left.
 * - `retry-cached`: the bytes are good (a worker failed, memory ran out), so
 *   the next try decodes the cached copy.
 */
export type DecodeFailureAction = 'refetch' | 'terminal' | 'retry-cached';

const ACTION = Symbol.for('openlidarviewer.decodeFailureAction');

/** State on `error` what it allows next, and return it. */
export function withFailureAction<E extends object>(error: E, action: DecodeFailureAction): E {
  Object.defineProperty(error, ACTION, { value: action, configurable: true });
  return error;
}

/** What a failed read or decode allows next. */
export function failureActionOf(error: unknown): DecodeFailureAction {
  if (typeof error !== 'object' || error === null) return 'refetch';
  return ((error as Record<symbol, unknown>)[ACTION] as DecodeFailureAction | undefined) ?? 'refetch';
}

/** The message shown when neither graphics backend can start, so no scan can be drawn. */
export const GRAPHICS_UNAVAILABLE_MESSAGE =
  'This browser could not start 3D graphics. Neither WebGPU nor WebGL 2 is available. '
  + 'Turn on hardware acceleration in the browser settings, or try another browser.';

/**
 * Wait for the viewer's graphics backend. A failed start becomes a user-facing
 * {@link LoadError}, so every open path's catch shows the same plain message
 * instead of reading the renderer's throw as a fault in the file. A backend
 * that never answers leaves the wait when `signal` aborts, with its reason.
 */
export async function graphicsReady(ready: Promise<unknown> | undefined, signal?: AbortSignal): Promise<void> {
  if (!ready) return;
  if (signal?.aborted) throw signal.reason;
  let stop = (): void => {};
  const cancelled = new Promise<never>((_, reject) => { stop = () => reject(signal!.reason); });
  signal?.addEventListener('abort', stop);
  try {
    await Promise.race([ready, cancelled]);
  } catch (cause) {
    if (signal?.aborted) throw signal.reason;
    throw new LoadError('gpu-limitation', GRAPHICS_UNAVAILABLE_MESSAGE, undefined, { cause, userFacing: true });
  } finally {
    signal?.removeEventListener('abort', stop);
  }
}

/** What a reload costs, as the second half of a sentence. */
export const RELOAD_COST = 'a reload closes open scans, so save your session first if you can.';

/** The one sentence that tells the user to reload, and what it costs. */
export const RELOAD_ADVICE = `Reload the page to try again; ${RELOAD_COST}`;

/** The clear, user-facing message for each failure category. */
const CATEGORY_MESSAGE: Record<LoadErrorCategory, string> = {
  'unsupported-format': "This file type isn't supported yet.",
  'malformed-file': 'This file could not be read: it may be malformed or incomplete.',
  'memory-constraint': "This file is too large for this device's memory.",
  'gpu-limitation':
    "This scan exceeds what this device's GPU can display; it was reduced.",
  'decode-failure': 'Decoding failed: the file may be corrupt or truncated.',
  'resource-load':
    `Part of the viewer could not be loaded. Check your connection. ${RELOAD_ADVICE}`,
};

/** The user-facing message for a known failure category. */
export function messageForCategory(category: LoadErrorCategory): string {
  return CATEGORY_MESSAGE[category];
}

/**
 * Best-effort classification of an untyped error from its message text — the
 * fallback for failures that did not arrive as a typed {@link LoadError}.
 */
export function classifyLoadError(message: string): LoadErrorCategory {
  const m = message.toLowerCase();
  // A failed code-chunk fetch — not a problem with the file. Browsers phrase
  // it as "failed to fetch dynamically imported module" (Chromium), "error
  // loading dynamically imported module" (Firefox), "importing a module
  // script failed" (Safari), or "loading chunk … failed"; Vite's module
  // preloader phrases a failed preload as "unable to preload CSS/…".
  if (
    m.includes('dynamically imported module') ||
    m.includes('importing a module script') ||
    m.includes('loading chunk') ||
    m.includes('unable to preload')
  ) {
    return 'resource-load';
  }
  if (
    m.includes('unrecognised') ||
    m.includes('unrecognized') ||
    m.includes('unsupported') ||
    m.includes('not supported')
  ) {
    return 'unsupported-format';
  }
  if (m.includes('memory') || m.includes('allocation') || m.includes('heap')) {
    return 'memory-constraint';
  }
  if (
    m.includes('header') ||
    m.includes('malformed') ||
    m.includes('invalid') ||
    m.includes('empty') ||
    m.includes('no points')
  ) {
    return 'malformed-file';
  }
  return 'decode-failure';
}

/**
 * Map any thrown value to a clear, user-facing load-failure message. A typed
 * {@link LoadError} carries its own category; anything else is classified from
 * its message text. Never throws, and never returns an empty string.
 */
export function describeLoadError(error: unknown): string {
  if (error instanceof LoadError) {
    return error.report !== undefined || error.userFacing ? error.message : messageForCategory(error.category);
  }
  const message = error instanceof Error ? error.message : String(error);
  if (!message) return messageForCategory('decode-failure');
  return messageForCategory(classifyLoadError(message));
}
