/**
 * openOwnership.test.ts
 *
 * One open owns the scan at a time. Each accepted open takes ownership, which
 * aborts the signal of the open it took over from, and only the newest open
 * still owns.
 */
import { describe, expect, it } from 'vitest';
import { createOpenOwnership, isOpenSuperseded, openSuperseded } from '../src/app/openOwnership';

describe('createOpenOwnership', () => {
  it('the newest claim owns and the older one is aborted', () => {
    const opens = createOpenOwnership();
    const a = opens.claim();
    expect(a.owns()).toBe(true);
    expect(a.signal.aborted).toBe(false);
    const b = opens.claim();
    expect(a.owns()).toBe(false);
    expect(a.signal.aborted).toBe(true);
    expect(b.owns()).toBe(true);
    expect(b.signal.aborted).toBe(false);
  });

  it('a claim taken over twice stays aborted and does not own again', () => {
    const opens = createOpenOwnership();
    const a = opens.claim();
    opens.claim();
    const c = opens.claim();
    expect(a.owns()).toBe(false);
    expect(c.owns()).toBe(true);
  });
});

describe('openSuperseded', () => {
  it('is an AbortError the catalog panel drops without a message', () => {
    const err = openSuperseded();
    expect(err.name).toBe('AbortError');
    expect(isOpenSuperseded(err)).toBe(true);
    expect(isOpenSuperseded(new Error('SAS sign returned HTTP 503'))).toBe(false);
  });
});
