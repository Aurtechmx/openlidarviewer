/**
 * deployCheck.ts: notice a newer deploy of the app in a tab left open.
 *
 * When the tab becomes visible again, and every
 * {@link DEPLOY_CHECK_TICK_MS} while it stays visible, at most once per
 * {@link DEPLOY_CHECK_INTERVAL_MS}, the build-identity.json beside the page is
 * fetched uncached and without credentials. A tab kept in front is first
 * checked one interval after the check is installed. When it names a different build
 * from the running one, onNewVersion is called once. The page is never
 * reloaded here. Any failure, an unreadable file, offline use, a page not
 * served over http(s), and a dev build all do nothing.
 *
 * Fetch, clock, timer, visibility and the event target are injected for tests.
 */

import type { BuildIdentity } from '../build/buildIdentity';

/** The shortest time between two checks. */
export const DEPLOY_CHECK_INTERVAL_MS = 30 * 60 * 1000;

/** How often a visible tab looks at whether a check is due. */
export const DEPLOY_CHECK_TICK_MS = 5 * 60 * 1000;

/** The file the build writes beside index.html (vite.config.ts). */
export const BUILD_IDENTITY_FILE = 'build-identity.json';

const FETCH_TIMEOUT_MS = 5000;

/** Everything the check needs from the outside world. */
export interface DeployCheckDeps {
  readonly running: BuildIdentity;
  /** The page URL; the identity file is resolved beside it. */
  readonly pageHref: string;
  readonly fetchFn: typeof fetch;
  readonly now: () => number;
  /** Where `visibilitychange` is listened for: the document. */
  readonly target: {
    addEventListener(type: string, listener: (event: unknown) => void): void;
    removeEventListener?(type: string, listener: (event: unknown) => void): void;
  };
  readonly isVisible: () => boolean;
  readonly isOnline: () => boolean;
  /** Calls `fn` every `ms` and returns the stop; absent, only visibility changes start a check. */
  readonly every?: (fn: () => void, ms: number) => () => void;
}

export interface DeployCheck {
  /** Resolves when the check in flight, if any, has finished. */
  settled(): Promise<void>;
  dispose(): void;
}

/** Whether the check runs at all: a built app, served over http(s). */
export function deployCheckApplies(running: BuildIdentity, pageHref: string, prodBuild: boolean): boolean {
  if (!prodBuild || running.channel === 'dev') return false;
  try {
    const { protocol } = new URL(pageHref);
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}

const COMPARED = ['version', 'commit', 'dirty', 'builtAt', 'channel'] as const;

/** True when `served` is a readable identity of a different build; false otherwise. */
export function isDifferentBuild(running: BuildIdentity, served: unknown): boolean {
  if (!served || typeof served !== 'object') return false;
  const s = served as Record<string, unknown>;
  if (s.project !== 'openlidarviewer' || typeof s.builtAt !== 'string' || typeof s.commit !== 'string' || typeof s.version !== 'string') return false;
  return COMPARED.some((k) => s[k] !== running[k]);
}

/** The browser's own fetch, clock, document and page URL, or null where the check does not apply. */
export function browserDeployCheckDeps(running: BuildIdentity, prodBuild: boolean): DeployCheckDeps | null {
  if (typeof window === 'undefined' || typeof document === 'undefined' || typeof fetch !== 'function') return null;
  const pageHref = window.location.href;
  if (!deployCheckApplies(running, pageHref, prodBuild)) return null;
  return {
    running,
    pageHref,
    fetchFn: fetch.bind(window),
    now: () => Date.now(),
    target: document,
    isVisible: () => document.visibilityState === 'visible',
    isOnline: () => typeof navigator === 'undefined' || navigator.onLine !== false,
    every: (fn, ms) => {
      const id = window.setInterval(fn, ms);
      return () => window.clearInterval(id);
    },
  };
}

export function installDeployCheck(deps: DeployCheckDeps, onNewVersion: () => void): DeployCheck {
  let lastCheckAt = Number.NEGATIVE_INFINITY;
  const installedAt = deps.now();
  let inFlight: Promise<void> = Promise.resolve();
  let done = false;
  let url: string | null;
  try {
    const u = new URL(BUILD_IDENTITY_FILE, deps.pageHref);
    url = u.origin === new URL(deps.pageHref).origin ? u.toString() : null;
  } catch {
    url = null;
  }

  async function check(target: string): Promise<void> {
    try {
      const signal = typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(FETCH_TIMEOUT_MS) : undefined;
      const res = await deps.fetchFn(target, { cache: 'no-store', credentials: 'omit', redirect: 'error', signal });
      if (!res.ok) return;
      const served: unknown = await res.json();
      if (done || !isDifferentBuild(deps.running, served)) return;
      dispose();
      onNewVersion();
    } catch {
      // Unreachable, offline, not JSON: say nothing.
    }
  }

  function onVisibility(): void {
    if (done || !url || !deps.isVisible() || !deps.isOnline()) return;
    const at = deps.now();
    if (at - lastCheckAt < DEPLOY_CHECK_INTERVAL_MS) return;
    lastCheckAt = at;
    inFlight = check(url);
  }

  /** The timed check for a tab that stays visible: none in the first interval after install. */
  function onTick(): void {
    if (deps.now() - installedAt < DEPLOY_CHECK_INTERVAL_MS) return;
    onVisibility();
  }

  let stopTimer: (() => void) | null = null;

  function dispose(): void {
    if (done) return;
    done = true;
    deps.target.removeEventListener?.('visibilitychange', onVisibility);
    stopTimer?.();
    stopTimer = null;
  }

  deps.target.addEventListener('visibilitychange', onVisibility);
  stopTimer = deps.every?.(onTick, DEPLOY_CHECK_TICK_MS) ?? null;
  return { settled: () => inFlight, dispose };
}
