/**
 * The Inspect point card on a short screen.
 *
 * A UTM scan with RGB fills the card with more than twenty rows, taller than a
 * phone in landscape. The card must cap its height to the view and scroll, and
 * keep the Copy foot pinned to its bottom so Copy stays reachable.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { cardBottom } from '../src/render/InspectTool';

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

  it('ends above a dock that lies across the bottom', () => {
    expect(cardBottom({ left: 16, right: 1140, top: 650 }, 590, 212, 720)).toBe(650);
  });

  it('uses the whole view without a dock, beside it, or next to a side rail', () => {
    expect(cardBottom(null, 590, 212, 720)).toBe(720);
    expect(cardBottom({ left: 16, right: 500, top: 650 }, 590, 212, 720)).toBe(720);
    // A phone in landscape: the dock is a column on the left.
    expect(cardBottom({ left: 4, right: 60, top: 58 }, 12, 212, 390)).toBe(390);
    // A dock that is not laid out has no width.
    expect(cardBottom({ left: 0, right: 0, top: 0 }, 12, 212, 720)).toBe(720);
  });
});
