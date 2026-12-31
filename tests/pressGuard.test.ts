/**
 * pressGuard.test.ts: a redraw waits for the end of a press, runs once, and is
 * never lost, however the press ends.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPressGuard, type PressGuard } from '../src/ui/pressGuard';

describe('createPressGuard', () => {
  let target: EventTarget;
  let page: EventTarget;
  let redraw: ReturnType<typeof vi.fn<() => void>>;
  let guard: PressGuard;
  /** Ask for a redraw; true when it was held back. */
  const held = (): boolean => {
    const before = redraw.mock.calls.length;
    guard.run(redraw);
    return redraw.mock.calls.length === before;
  };
  const press = () => target.dispatchEvent(new Event('pointerdown'));
  const send = (type: string) => page.dispatchEvent(new Event(type));

  beforeEach(() => {
    vi.useFakeTimers();
    target = new EventTarget();
    page = new EventTarget();
    vi.stubGlobal('window', page);
    redraw = vi.fn<() => void>();
    guard = createPressGuard(target);
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('redraws at once when no control is pressed', () => {
    expect(held()).toBe(false);
    vi.runAllTimers();
    expect(redraw).toHaveBeenCalledTimes(1);
  });

  it('holds nothing back for a press that does not count', () => {
    guard = createPressGuard(target, () => false);
    press();
    expect(held()).toBe(false);
  });

  it('redraws once after the click', () => {
    press();
    expect(held()).toBe(true);
    expect(held()).toBe(true);
    send('pointerup');
    send('click');
    expect(redraw).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(redraw).toHaveBeenCalledTimes(1);
  });

  it('does not redraw again when the click already did', () => {
    press();
    held();
    send('pointerup');
    send('click');
    expect(held()).toBe(false);
    vi.runAllTimers();
    expect(redraw).toHaveBeenCalledTimes(1);
  });

  it('draws a part alone when no control is pressed, and the whole after a press', () => {
    const part = vi.fn<() => void>();
    guard.run(part, redraw);
    expect(part).toHaveBeenCalledTimes(1);
    expect(redraw).not.toHaveBeenCalled();
    press();
    guard.run(part, redraw);
    send('pointerup');
    send('click');
    vi.runAllTimers();
    expect(part).toHaveBeenCalledTimes(1);
    expect(redraw).toHaveBeenCalledTimes(1);
  });

  it('draws the whole when the click asks for a part while a redraw waits', () => {
    const part = vi.fn<() => void>();
    press();
    held();
    send('pointerup');
    send('click');
    guard.run(part, redraw);
    expect(part).not.toHaveBeenCalled();
    expect(redraw).toHaveBeenCalledTimes(1);
    vi.runAllTimers();
    expect(redraw).toHaveBeenCalledTimes(1);
  });

  it('waits for a click that comes a moment after the release', () => {
    press();
    held();
    send('pointerup');
    vi.advanceTimersByTime(50);
    expect(redraw).not.toHaveBeenCalled();
    expect(held()).toBe(true);
    send('click');
    vi.runAllTimers();
    expect(redraw).toHaveBeenCalledTimes(1);
  });

  it.each([['a release with no click', 'pointerup', 100], ['a cancelled press', 'pointercancel', 0], ['a release the page never hears of', null, 5_000]])(
    'redraws after %s', (_what, type, wait) => {
      press();
      held();
      if (type) send(type);
      vi.advanceTimersByTime(wait);
      expect(redraw).toHaveBeenCalledTimes(1);
      expect(held()).toBe(false);
    });

  it('runs only the latest redraw, and none once it is dropped', () => {
    const first = vi.fn();
    press();
    guard.run(first);
    guard.run(redraw);
    send('click');
    vi.runAllTimers();
    expect(first).not.toHaveBeenCalled();
    expect(redraw).toHaveBeenCalledTimes(1);
    press();
    guard.run(redraw);
    guard.cancel();
    send('click');
    vi.runAllTimers();
    expect(redraw).toHaveBeenCalledTimes(1);
  });

  it('keeps a waiting redraw through a second press', () => {
    press();
    held();
    send('click');
    press();
    vi.advanceTimersByTime(0);
    expect(redraw).not.toHaveBeenCalled();
    send('click');
    vi.runAllTimers();
    expect(redraw).toHaveBeenCalledTimes(1);
  });

  it('does not redraw after a press during which nothing changed', () => {
    press();
    send('pointerup');
    send('click');
    vi.runAllTimers();
    expect(redraw).not.toHaveBeenCalled();
  });
});
