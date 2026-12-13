/**
 * The Inspect point card on a short screen.
 *
 * A UTM scan with RGB fills the card with more than twenty rows, taller than a
 * phone in landscape. The card must cap its height to the view and scroll, and
 * keep the Copy foot pinned to its bottom so Copy stays reachable.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const css = readFileSync('src/styles/60-measure-inspect.css', 'utf8');
const rule = (sel: string): string => {
  const m = new RegExp(`^${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{[^}]*\\}`, 'm').exec(css);
  expect(m, sel).not.toBeNull();
  return m![0];
};

describe('Inspect card height', () => {
  it('caps the card to the view and scrolls inside it', () => {
    const card = rule('.olv-inspect-card');
    expect(card).toMatch(/max-height: calc\(100% - 24px\)/);
    expect(card).toMatch(/overflow-y: auto/);
    expect(card).toMatch(/overscroll-behavior: contain/);
  });

  it('keeps the Copy foot pinned to the bottom of the card', () => {
    const foot = rule('.olv-inspect-card-foot');
    expect(foot).toMatch(/position: sticky/);
    expect(foot).toMatch(/bottom: 0/);
    expect(foot).toMatch(/background: /);
  });
});
