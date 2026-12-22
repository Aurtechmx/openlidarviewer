/**
 * projectCardDracoStep.test.ts: the "Project ready" card of a glTF states the
 * position step of Draco data and of quantised positions; a scan without
 * either has no row.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import type { FakeEl } from './support/measurePanelDom';
import { installManualTimerDom } from './helpers/manualTimerDom';

beforeAll(() => {
  installManualTimerDom();
});

const INFO = {
  name: 'model.glb', format: 'glb', shownCount: 4, totalCount: 4,
  width: 1, depth: 1, height: 1, sizeUnit: 'm' as const, maxPhysicalDimM: 1,
  hasRgb: false, hasIntensity: false, hasClassification: false,
};

function rowValue(root: FakeEl, label: string): string | null {
  for (const row of root.querySelectorAll('.olv-pc-row')) {
    if (row.querySelector('.olv-pc-label')?.textContent === label) return row.querySelector('.olv-pc-value')?.textContent ?? null;
  }
  return null;
}

describe('Project card: Draco position step', () => {
  it('shows the step from the scan metadata, and no row without it', async () => {
    const { ProjectCard } = await import('../src/ui/ProjectCard');
    const card = new ProjectCard();
    const el = card.element as unknown as FakeEl;
    card.show({ ...INFO, source: { metadata: { dracoPositionStep: { step: 4 * 3 / 63, largestAxis: true } } } });
    expect(rowValue(el, 'Draco position step')).toBe('0.190 m (largest axis)');
    expect(rowValue(el, 'Stored position step')).toBeNull();
    card.hide();
    card.show({ ...INFO, source: { metadata: { storedPositionStep: { step: 0.001, largest: false } } } });
    expect(rowValue(el, 'Stored position step')).toBe('0.00100 m');
    card.hide();
    card.show({ ...INFO, source: {} });
    expect(rowValue(el, 'Draco position step')).toBeNull();
    expect(rowValue(el, 'Stored position step')).toBeNull();
  });
});
