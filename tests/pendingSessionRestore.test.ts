// What these tests would catch:
//
//  - A session imported on an empty viewer left waiting after Close or a
//    reset, so a later scan open applied a session the user had closed.
//  - A streamed first open leaving the session waiting, so a later additive
//    static open took it and dropped it without applying.
//  - A streamed open dropping the session without telling the user.
//  - A streamed open dropping the session but keeping the clip box and point
//    filters it had applied to the empty viewer, so the new scan drew through
//    a box saved over another scan.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import {
  clearPendingSessionRestore,
  dropPendingSessionForStream,
  markPendingSessionRestore,
  takePendingSessionRestore,
} from '../src/app/pendingSessionRestore';
import { activateCommittedStreamingCloud, type OpenStreamingDeps } from '../src/app/openStreaming';

const file = (): File => new File(['{}'], 'site.olvsession');

describe('pending session restore', () => {
  it('is taken once', () => {
    const f = file();
    markPendingSessionRestore(f);
    expect(takePendingSessionRestore()).toBe(f);
    expect(takePendingSessionRestore()).toBeNull();
  });

  it('is cleared on reset', () => {
    markPendingSessionRestore(file());
    clearPendingSessionRestore();
    expect(takePendingSessionRestore()).toBeNull();
  });

  it('the reset that Close and removing the last scan run clears it', () => {
    const main = readFileSync(join(import.meta.dirname, '..', 'src', 'main.ts'), 'utf8');
    const body = main.slice(main.indexOf('function resetToEmptyState(): void {'));
    expect(body.slice(0, body.indexOf('\n}\n'))).toContain('clearPendingSessionRestore(true);');
  });
});

describe('a streamed open while a session waits', () => {
  const cleared = { measure: vi.fn(), annotate: vi.fn(), bookmarks: vi.fn(), views: vi.fn(), retire: vi.fn() };
  const deps = (showToast: (m: string) => void): OpenStreamingDeps => {
    const any = () => vi.fn();
    const viewer = { measure: { reset: cleared.measure }, annotate: { reset: cleared.annotate } };
    return new Proxy({ showToast, getViewer: () => viewer, bookmarks: { clear: cleared.bookmarks }, refreshViewsUI: cleared.views, retireSceneState: cleared.retire, stage: { hideEmptyState: any() }, inspectorCards: { refreshProvenanceFromStreaming: any() } } as Record<string, unknown>, {
      get: (t, k) => (k in t ? t[k as string] : new Proxy(vi.fn(), { get: () => vi.fn() })),
    }) as unknown as OpenStreamingDeps;
  };

  it('drops the session, clears its restored work and says so', () => {
    markPendingSessionRestore(file());
    const toast = vi.fn();
    activateCommittedStreamingCloud({ kind: 'copc', name: 'scan.copc.laz', sourcePointCount: 1, crs: () => null }, deps(toast));
    expect(takePendingSessionRestore()).toBeNull();
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('its work was cleared'));
    expect(cleared.measure).toHaveBeenCalledTimes(1);
    expect(cleared.annotate).toHaveBeenCalledTimes(1);
    expect(cleared.bookmarks).toHaveBeenCalledTimes(1);
    expect(cleared.views).toHaveBeenCalledTimes(1);
    // The session's clip box and filters were applied to an empty viewer; they go with its work.
    expect(cleared.retire).toHaveBeenCalledTimes(1);
  });

  it('says nothing when no session waits', () => {
    const toast = vi.fn();
    const clear = vi.fn();
    dropPendingSessionForStream(toast, clear);
    expect(toast).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
  });
});
