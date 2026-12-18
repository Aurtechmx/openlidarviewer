/**
 * deployCheck.test.ts: the check for a newer deploy when a tab becomes visible,
 * driven with an injected fetch, clock and event target.
 */

import { describe, it, expect, vi } from 'vitest';
import { installDeployCheck, deployCheckApplies, DEPLOY_CHECK_INTERVAL_MS, DEPLOY_CHECK_TICK_MS } from '../src/app/deployCheck';
import type { DeployCheckDeps } from '../src/app/deployCheck';
import { installStaleChunkRecovery, NEW_VERSION_MESSAGE } from '../src/app/staleChunkReload';
import type { BuildIdentity } from '../src/build/buildIdentity';

const RUNNING: BuildIdentity = {
  version: '0.7.3-alpha.1', commit: 'aaaaaaa', dirty: false,
  builtAt: '2026-12-01T00:00:00.000Z', node: 'v22.18.0', channel: 'live',
};

function served(over: Partial<BuildIdentity> = {}): Record<string, unknown> {
  return { project: 'openlidarviewer', ...RUNNING, commitFull: 'a'.repeat(40), sourceKind: 'git', ...over };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function rig(fetchImpl: () => Promise<Response>, startAt = 1_000_000) {
  let t = startAt;
  const listeners = new Map<string, (e: unknown) => void>();
  let visible = true;
  const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) => fetchImpl());
  const onNewVersion = vi.fn();
  const deps: DeployCheckDeps = {
    running: RUNNING,
    pageHref: 'https://example.org/app/index.html?x=1#y',
    fetchFn: fetchFn as unknown as typeof fetch,
    now: () => t,
    target: {
      addEventListener: (type, l) => { listeners.set(type, l); },
      removeEventListener: (type) => { listeners.delete(type); },
    },
    isVisible: () => visible,
    isOnline: () => true,
  };
  const check = installDeployCheck(deps, onNewVersion);
  async function show(): Promise<void> {
    visible = true;
    listeners.get('visibilitychange')?.({});
    await check.settled();
  }
  return {
    fetchFn, onNewVersion, check, show, listeners,
    advance: (ms: number) => { t += ms; },
    hide: () => { visible = false; listeners.get('visibilitychange')?.({}); },
  };
}

describe('installDeployCheck', () => {
  it('a different served identity shows the notice once', async () => {
    const r = rig(async () => jsonResponse(served({ commit: 'bbbbbbb', builtAt: '2026-12-10T00:00:00.000Z' })));
    await r.show();
    expect(r.onNewVersion).toHaveBeenCalledTimes(1);
    r.advance(DEPLOY_CHECK_INTERVAL_MS + 1);
    await r.show();
    expect(r.onNewVersion).toHaveBeenCalledTimes(1);
  });

  it('fetches the same-origin file beside the page, uncached and without credentials', async () => {
    const r = rig(async () => jsonResponse(served()));
    await r.show();
    expect(r.fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = r.fetchFn.mock.calls[0];
    expect(url).toBe('https://example.org/app/build-identity.json');
    expect(init).toMatchObject({ cache: 'no-store', credentials: 'omit' });
  });

  it('the same identity shows nothing', async () => {
    const r = rig(async () => jsonResponse(served()));
    await r.show();
    expect(r.fetchFn).toHaveBeenCalledTimes(1);
    expect(r.onNewVersion).not.toHaveBeenCalled();
  });

  it('a throwing fetch shows nothing', async () => {
    const r = rig(async () => { throw new TypeError('Failed to fetch'); });
    await r.show();
    expect(r.fetchFn).toHaveBeenCalledTimes(1);
    expect(r.onNewVersion).not.toHaveBeenCalled();
  });

  it('a 404 shows nothing', async () => {
    const r = rig(async () => jsonResponse(served({ commit: 'bbbbbbb' }), 404));
    await r.show();
    expect(r.onNewVersion).not.toHaveBeenCalled();
  });

  it('a file that is not a build identity shows nothing', async () => {
    const r = rig(async () => new Response('<!doctype html><html></html>', { status: 200, headers: { 'content-type': 'text/html' } }));
    await r.show();
    expect(r.onNewVersion).not.toHaveBeenCalled();
  });

  it('a second visibility change within 30 minutes does not fetch', async () => {
    const r = rig(async () => jsonResponse(served()));
    await r.show();
    r.hide();
    r.advance(DEPLOY_CHECK_INTERVAL_MS - 1);
    await r.show();
    expect(r.fetchFn).toHaveBeenCalledTimes(1);
    r.advance(2);
    await r.show();
    expect(r.fetchFn).toHaveBeenCalledTimes(2);
  });

  it('a tab becoming hidden does not fetch', async () => {
    const r = rig(async () => jsonResponse(served()));
    r.hide();
    await r.check.settled();
    expect(r.fetchFn).not.toHaveBeenCalled();
  });

  it('offline does not fetch', async () => {
    const fetchFn = vi.fn();
    const listeners = new Map<string, (e: unknown) => void>();
    const check = installDeployCheck({
      running: RUNNING, pageHref: 'https://example.org/', fetchFn: fetchFn as unknown as typeof fetch,
      now: () => 0, target: { addEventListener: (t, l) => { listeners.set(t, l); } },
      isVisible: () => true, isOnline: () => false,
    }, vi.fn());
    listeners.get('visibilitychange')?.({});
    await check.settled();
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

/** A rig with a timer the test fires by hand; the tab stays visible unless hidden. */
function timedRig(fetchImpl: () => Promise<Response>) {
  let t = 1_000_000;
  let visible = true;
  let tick: (() => void) | null = null;
  let tickMs = 0;
  let stopped = false;
  const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) => fetchImpl());
  const onNewVersion = vi.fn();
  const check = installDeployCheck({
    running: RUNNING,
    pageHref: 'https://example.org/app/index.html',
    fetchFn: fetchFn as unknown as typeof fetch,
    now: () => t,
    target: { addEventListener: () => {}, removeEventListener: () => {} },
    isVisible: () => visible,
    isOnline: () => true,
    every: (fn, ms) => { tick = fn; tickMs = ms; return () => { stopped = true; }; },
  }, onNewVersion);
  return {
    fetchFn, onNewVersion, check,
    tickMs: () => tickMs,
    stopped: () => stopped,
    hide: () => { visible = false; },
    async wait(ms: number): Promise<void> {
      t += ms;
      tick?.();
      await check.settled();
    },
  };
}

describe('a tab that stays visible', () => {
  it('is checked on a timer once an interval has passed since install', async () => {
    const r = timedRig(async () => jsonResponse(served()));
    expect(r.tickMs()).toBe(DEPLOY_CHECK_TICK_MS);
    await r.wait(DEPLOY_CHECK_TICK_MS);
    expect(r.fetchFn).not.toHaveBeenCalled();
    await r.wait(DEPLOY_CHECK_INTERVAL_MS);
    expect(r.fetchFn).toHaveBeenCalledTimes(1);
    await r.wait(DEPLOY_CHECK_TICK_MS);
    expect(r.fetchFn).toHaveBeenCalledTimes(1);
    await r.wait(DEPLOY_CHECK_INTERVAL_MS);
    expect(r.fetchFn).toHaveBeenCalledTimes(2);
  });

  it('shows the notice once and stops the timer', async () => {
    const r = timedRig(async () => jsonResponse(served({ commit: 'ccccccc' })));
    await r.wait(DEPLOY_CHECK_INTERVAL_MS);
    expect(r.onNewVersion).toHaveBeenCalledTimes(1);
    expect(r.stopped()).toBe(true);
  });

  it('a hidden tab is not checked on the timer', async () => {
    const r = timedRig(async () => jsonResponse(served()));
    r.hide();
    await r.wait(DEPLOY_CHECK_INTERVAL_MS * 2);
    expect(r.fetchFn).not.toHaveBeenCalled();
  });

  it('dispose stops the timer', () => {
    const r = timedRig(async () => jsonResponse(served()));
    r.check.dispose();
    expect(r.stopped()).toBe(true);
  });
});

describe('deployCheckApplies', () => {
  it('runs only for a built app served over http(s)', () => {
    expect(deployCheckApplies(RUNNING, 'https://example.org/app/', true)).toBe(true);
    expect(deployCheckApplies(RUNNING, 'http://localhost:4173/', true)).toBe(true);
    expect(deployCheckApplies(RUNNING, 'file:///srv/olv/index.html', true)).toBe(false);
    expect(deployCheckApplies({ ...RUNNING, channel: 'dev' }, 'https://example.org/', true)).toBe(false);
    expect(deployCheckApplies(RUNNING, 'https://example.org/', false)).toBe(false);
    expect(deployCheckApplies(RUNNING, 'not a url', true)).toBe(false);
  });
});

describe('installStaleChunkRecovery with a deploy check', () => {
  it('a newer deploy goes to the new-version notice with a reload action, and nothing reloads on its own', async () => {
    const listeners = new Map<string, (e: unknown) => void>();
    const reload = vi.fn();
    const onStaleWithWork = vi.fn();
    installStaleChunkRecovery({
      eventTarget: null, storage: null, reload, log: () => {}, onStaleWithWork,
      deployCheck: {
        running: RUNNING, pageHref: 'https://example.org/',
        fetchFn: (async () => jsonResponse(served({ builtAt: '2026-12-10T00:00:00.000Z' }))) as unknown as typeof fetch,
        now: () => 0, target: { addEventListener: (t, l) => { listeners.set(t, l); } },
        isVisible: () => true, isOnline: () => true,
      },
    });
    listeners.get('visibilitychange')?.({});
    for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0));
    expect(onStaleWithWork).toHaveBeenCalledTimes(1);
    expect(onStaleWithWork.mock.calls[0][0]).toBe(NEW_VERSION_MESSAGE);
    expect(reload).not.toHaveBeenCalled();
    onStaleWithWork.mock.calls[0][1].reload();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
