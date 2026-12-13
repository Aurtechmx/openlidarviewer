/**
 * The Classes legend for keyboard and screen-reader users: the whole class
 * name toggles the class (one label holds the checkbox, swatch and name, Solo
 * stays outside it), the checkbox is named "Show <class>", and the collapse
 * toggle says whether the panel is open and what pressing it does.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { ClassLegendPanel } from '../src/ui/ClassLegendPanel';
import { installFakeDom, type FakeEl } from './support/measurePanelDom';

beforeAll(() => installFakeDom({ fragment: true }));

describe('Classes legend accessibility', () => {
  it('puts the checkbox, swatch and name in one label, Solo outside it', () => {
    const legend = new ClassLegendPanel();
    legend.setClasses(new Map([[2, 10], [6, 4]]), undefined, 6);
    const root = legend.element as unknown as FakeEl;
    const row = root.querySelector('.olv-cl-row')!;
    const toggle = row.querySelector('label.olv-cl-toggle')!;
    expect(toggle).toBeTruthy();
    expect(toggle.querySelector('.olv-cl-check')).toBeTruthy();
    expect(toggle.querySelector('.olv-cl-swatch')).toBeTruthy();
    expect(toggle.querySelector('.olv-cl-name')).toBeTruthy();
    expect(toggle.querySelector('.olv-cl-solo')).toBeNull();
    expect(row.querySelector('.olv-cl-solo')).toBeTruthy();
    expect(toggle.querySelector('.olv-cl-check')!.getAttribute('aria-label')).toBe('Show Ground');
  });

  it('the collapse toggle states whether the panel is open and swaps its name', () => {
    const legend = new ClassLegendPanel();
    const root = legend.element as unknown as FakeEl;
    const btn = root.querySelector('.olv-collapse-toggle')!;
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    expect(btn.getAttribute('aria-label')).toBe('Collapse Classes panel');
    btn.click();
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    expect(btn.getAttribute('aria-label')).toBe('Expand Classes panel');
    btn.click();
    expect(btn.getAttribute('aria-expanded')).toBe('true');
  });

  it('the Edit classes note is announced through the shared live region, not as a hidden status', () => {
    const src = readFileSync(new URL('../src/ui/reclassifyUi.ts', import.meta.url), 'utf8');
    expect(src).not.toMatch(/note\.setAttribute\('role', 'status'\)/);
    expect(src).toMatch(/announcePolite\(/);
  });
});
