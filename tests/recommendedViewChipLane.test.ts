/**
 * recommendedViewChipLane.test.ts
 *
 * On a phone the recommended-view chip queues in the screen's one transient
 * lane like the other cards, so it never shows beside the session recovery
 * notice: it waits behind the card on screen, starts its auto-hide timer only
 * once it is shown, and gives the lane back when it hides.
 */

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { RecommendedViewChip } from '../src/ui/RecommendedViewChip';
import { appTransientLane } from '../src/ui/transientLane';
import { FakeEl, installFakeDom } from './support/measurePanelDom';
import type { ViewRecommendation } from '../src/render/camera/recommendView';

const REC: ViewRecommendation = { preset: 'top', reason: 'Flat, wide scan' };
let phone = true;

beforeAll(() => {
  installFakeDom();
});

beforeEach(() => {
  vi.useFakeTimers();
  const g = globalThis as unknown as Record<string, unknown>;
  g.window = { setTimeout, clearTimeout };
  g.HTMLElement = FakeEl;
  g.Node = FakeEl;
  g.document = { createElement: (tag: string) => new FakeEl(tag), activeElement: null, contains: () => true };
  phone = true;
  g.matchMedia = () => ({ matches: phone });
});

afterEach(() => {
  vi.useRealTimers();
  delete (globalThis as unknown as Record<string, unknown>).matchMedia;
});

describe('the recommended-view chip shares the phone lane', () => {
  it('waits behind a card already on screen and starts its timer only when shown', () => {
    const notice = new FakeEl('div') as unknown as HTMLElement;
    appTransientLane().claim(notice);
    const chip = new RecommendedViewChip(1000);
    const el = chip.element as unknown as FakeEl;
    chip.show(REC, () => {});
    expect(el.classList.contains('olv-lane-wait')).toBe(true);
    expect(el.dataset.autohide).toBeUndefined();
    vi.advanceTimersByTime(5000);
    expect(el.classList.contains('olv-hidden')).toBe(false);

    appTransientLane().release(notice);
    expect(el.classList.contains('olv-lane-wait')).toBe(false);
    expect(el.dataset.autohide).toBe('running');
    vi.advanceTimersByTime(1000);
    expect(el.classList.contains('olv-hidden')).toBe(true);
    expect(appTransientLane().front()).toBeNull();
  });

  it('gives the lane to the next card when dismissed', () => {
    const chip = new RecommendedViewChip(1000);
    chip.show(REC, () => {});
    expect(appTransientLane().front()).toBe(chip.element);
    const next = new FakeEl('div') as unknown as HTMLElement;
    appTransientLane().claim(next);
    chip.hide();
    expect(appTransientLane().front()).toBe(next);
    appTransientLane().release(next);
  });

  it('off the phone layout shows at once, as before', () => {
    phone = false;
    const other = new FakeEl('div') as unknown as HTMLElement;
    appTransientLane().claim(other);
    const chip = new RecommendedViewChip(1000);
    const el = chip.element as unknown as FakeEl;
    chip.show(REC, () => {});
    expect(el.classList.contains('olv-lane-wait')).toBe(false);
    expect(el.dataset.autohide).toBe('running');
    chip.hide();
  });
});
