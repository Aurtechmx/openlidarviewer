/**
 * The Export summary of a streamed scan. It counts the resident frontier, which
 * grows as nodes arrive; it used to be read once when the scan opened and kept
 * "Open a scan to export. · (0 points)" while millions of points were on screen.
 */
import { describe, expect, it, beforeAll, vi } from 'vitest';
import { installFakeDom, type FakeEl } from './helpers/exportPanelHarness';
import { WAITING_FOR_POINTS } from '../src/ui/ExportPanel';
import { scopeItem, type ExportHealth } from '../src/intelligence/scanStory';

beforeAll(() => { installFakeDom(); });

async function panel(state: { points: number; pending: boolean }) {
  const { ExportPanel } = await import('../src/ui/ExportPanel');
  const p = new ExportPanel({
    getCloud: () => null,
    hasFullSource: () => false,
    isReduced: () => true,
    getFullCloud: async () => null,
    isStreamingPending: () => state.pending,
    summaryInfo: () => ({ pointCount: state.points, hasRgb: false, hasGpsTime: false, crsName: null, hasWkt: false, classProvenance: 'source' }),
  });
  const root = p.element as unknown as FakeEl;
  return { p, summary: () => root.findByClass('olv-export-summary')[0]?.textContent ?? '' };
}

describe('Export summary of a streamed scan', () => {
  it('says it is waiting for points, not that no scan is open, before the first node', async () => {
    const { summary } = await panel({ points: 0, pending: true });
    expect(summary()).toBe(WAITING_FOR_POINTS);
  });

  it('shows the count once nodes arrive and refreshSummary is called', async () => {
    const state = { points: 0, pending: true };
    const { p, summary } = await panel(state);
    expect(summary()).toBe(WAITING_FOR_POINTS);
    state.points = 2_400_000;
    state.pending = false;
    p.refreshSummary();
    expect(summary()).toContain('2,400,000 points');
    expect(summary()).not.toContain('Open a scan to export');
  });

  it('still says "Open a scan to export" when nothing is open', async () => {
    const { summary } = await panel({ points: 0, pending: false });
    expect(summary()).toContain('Open a scan to export.');
  });
});

describe('Export review block of a streamed scan', () => {
  const partial: ExportHealth = {
    verdict: 'caution',
    rows: [{ label: 'Scan scope', value: 'Resident preview', tier: 'caution' }],
    blockers: [scopeItem('resident-only')],
    items: [{ text: scopeItem('resident-only'), wrong: false }],
  };
  const full: ExportHealth = {
    verdict: 'ready',
    rows: [{ label: 'Scan scope', value: 'Full cloud', tier: 'good' }],
    blockers: [],
    items: [],
  };

  it('drops "Streamed-in part only" on the next summary tick once every record is resident', async () => {
    vi.useFakeTimers();
    try {
      const state = { health: partial };
      const { ExportPanel } = await import('../src/ui/ExportPanel');
      const p = new ExportPanel({
        getCloud: () => null,
        hasFullSource: () => false,
        isReduced: () => false,
        getFullCloud: async () => null,
        isStreamingPending: () => false,
        summaryInfo: () => ({ pointCount: 1000, hasRgb: false, hasGpsTime: false, crsName: null, hasWkt: false, classProvenance: 'source' }),
        exportHealth: () => state.health,
      });
      const root = p.element as unknown as FakeEl;
      p.refresh();
      expect(root.textContent).toContain('Streamed-in part only');
      state.health = full;
      p.refreshSummarySoon();
      vi.advanceTimersByTime(600);
      expect(root.textContent).not.toContain('Streamed-in part only');
      expect(root.textContent).toContain('Full cloud');
    } finally {
      vi.useRealTimers();
    }
  });
});
