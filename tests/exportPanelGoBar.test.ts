/**
 * exportPanelGoBar.test.ts
 *
 * The Export panel's point-cloud action sits in a footer that sticks to the
 * bottom of the panel's scroll area: one Export button, a line naming the
 * selected format and the points it writes, and the run's status. While the
 * button is unavailable the line gives the reason instead. The full summary
 * and its caveat stay in the export step above the footer.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { FakeEl, installFakeDom, classifiedCloud, pickFormat, exportNote } from './helpers/exportPanelHarness';

beforeAll(installFakeDom);

async function panel() {
  const { ExportPanel } = await import('../src/ui/ExportPanel');
  const cloud = classifiedCloud([2, 2, 6, 1]);
  const p = new ExportPanel({
    getCloud: () => cloud,
    hasFullSource: () => false,
    isReduced: () => false,
    getFullCloud: () => Promise.resolve(null),
  });
  return { p, root: p.element as unknown as FakeEl };
}

const bar = (root: FakeEl): FakeEl => root.findByClass('olv-export-go-bar')[0];
const scope = (root: FakeEl): FakeEl => root.findByClass('olv-export-go-scope')[0];

describe('Export footer', () => {
  it('holds the one Export button and the status, after the export step', async () => {
    const { root } = await panel();
    const b = bar(root);
    expect(b).toBeDefined();
    expect(root.findByClass('olv-bc-convert')).toHaveLength(1);
    expect(b.findByClass('olv-bc-convert')).toHaveLength(1);
    expect(b.findByClass('olv-export-status')).toHaveLength(1);
    expect(b.findByClass('olv-export-crop-cancel')).toHaveLength(1);
    // The summary and its caveat stay in the export step on the rail.
    const rail = root.findByClass('olv-export-rail')[0];
    expect(rail.findByClass('olv-export-summary')).toHaveLength(1);
    expect(rail.findByClass('olv-export-summary-note')).toHaveLength(1);
    expect(rail.findByClass('olv-bc-convert')).toHaveLength(0);
    const body = root.findByClass('olv-export-body')[0];
    expect(body.children.indexOf(b)).toBe(body.children.indexOf(rail) + 1);
  });

  it('names the selected format and the points it writes', async () => {
    const { root } = await panel();
    pickFormat(root, 'LAS 1.2');
    expect(scope(root).textContent).toBe('LAS 1.2 · 4 points, ~307 B');
    expect(scope(root).getAttribute('aria-hidden')).toBe('true');
    pickFormat(root, 'XYZ');
    expect(scope(root).textContent).toMatch(/^XYZ · 4 points, ~/);
    expect(scope(root).classList.contains('is-blocked')).toBe(false);
  });

  it('gives the reason while Export is unavailable, and the button keeps its description', async () => {
    const { p, root } = await panel();
    p.setCrsKnown(true);
    root.findByClass('olv-bc-pill').find((x) => x.textContent === 'Reproject')!.fire('click');
    const reason = 'Choose a target EPSG to reproject into before exporting.';
    const btn = root.findByClass('olv-export-btn')[0];
    expect(btn.getAttribute('aria-disabled')).toBe('true');
    expect(btn.getAttribute('aria-describedby')).toBe('olv-export-summary-note');
    expect(exportNote(root).textContent).toBe(reason);
    expect(scope(root).textContent).toBe(reason);
    expect(scope(root).classList.contains('is-blocked')).toBe(true);
    root.findByClass('olv-bc-input')[1].value = '4326';
    root.findByClass('olv-bc-input')[1].fire('input');
    expect(scope(root).classList.contains('is-blocked')).toBe(false);
  });
});
