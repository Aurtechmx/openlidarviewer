import { afterEach, describe, expect, it } from 'vitest';
import { returnFocus } from '../src/ui/focusReturn';

type Fake = { dataset: Record<string, string>; focused: number; focus: (o?: FocusOptions) => void; options?: FocusOptions };
const page: Fake[] = [];
const control = (key?: string, onPage = true): Fake => {
  const c: Fake = { dataset: key ? { focusKey: key } : {}, focused: 0, focus(o) { c.focused++; c.options = o; } };
  if (onPage) page.push(c);
  return c;
};
(globalThis as { document?: unknown }).document = {
  contains: (e: unknown) => page.includes(e as Fake),
  querySelectorAll: () => page.filter((e) => e.dataset.focusKey !== undefined),
};
afterEach(() => { page.length = 0; });
const call = (c: Fake, o?: FocusOptions): void => returnFocus(c as unknown as HTMLElement, o);

describe('returnFocus', () => {
  it('focuses the control when it is still on the page, with the caller options', () => {
    const c = control('profile-chart:a');
    call(c, { preventScroll: true });
    expect(c.focused).toBe(1);
    expect(c.options).toEqual({ preventScroll: true });
  });

  it('focuses the redrawn control with the same focus key when the original was replaced', () => {
    const old = control('profile-chart:b', false);
    const other = control('profile-chart:other');
    const fresh = control('profile-chart:b');
    call(old);
    expect(fresh.focused).toBe(1);
    expect(other.focused).toBe(0);
    expect(old.focused).toBe(0);
  });

  it('does nothing for a removed control without a focus key', () => {
    const keyed = control('profile-chart:c');
    const gone = control(undefined, false);
    call(gone);
    expect(keyed.focused + gone.focused).toBe(0);
  });
});
