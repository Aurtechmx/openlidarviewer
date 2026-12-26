/**
 * measurePanelSamplerPending.test.ts: an edit of a profile's corridor width,
 * percentile or sample count waits 250 ms before the profile is sampled again.
 * A redraw of the list in that time keeps the edit, on the same measurement.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { installFakeDom, type FakeEl } from './support/measurePanelDom';

import { MeasurePanel } from '../src/ui/MeasurePanel';
import type { MeasurementSummary, ProfileResampleParams } from '../src/render/measure/MeasureController';

beforeAll(() => installFakeDom());
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {} });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const row = (id: string): MeasurementSummary => ({
  id, kind: 'profile', name: `Section ${id}`, value: '50.00 m',
  profileChart: [0, 1, 2, 3, 4, 5].map((i) => ({ distance: i * 10, height: 100 + i, count: 12 })),
  profileCorridorWidthM: 2.5, profileGroundPercentile: 25,
});

function mount(rows = [row('p1'), row('p2')]) {
  const applied: [string, ProfileResampleParams][] = [];
  const list = { rows };
  const panel: MeasurePanel = new MeasurePanel({
    onDelete: () => {}, onRename: () => {}, onExport: () => {}, onImport: () => {},
    getUnitSystem: () => 'metric',
    // The controller answers an unknown ID with nothing, and a sampled profile with a redraw.
    onProfileResample: (id, params) => {
      if (!list.rows.some((r) => r.id === id)) return;
      applied.push([id, params]);
      panel.update(list.rows);
    },
  });
  panel.update(rows);
  const inputs = (at: number): FakeEl[] =>
    ((panel.element as unknown as FakeEl).querySelectorAll('.olv-mp-sampler')[at]!).querySelectorAll('.olv-mp-sampler-input');
  const edit = (at: number, field: 0 | 1 | 2, value: string): void => {
    const input = inputs(at)[field]!;
    input.value = value;
    input.dispatchEvent({ type: 'change' });
  };
  const show = (next: MeasurementSummary[]): void => { list.rows = next; panel.update(next); };
  return { panel, applied, inputs, edit, show, rows };
}

describe('a sampler edit that is still waiting', () => {
  it('is applied once after 250 ms when nothing redraws the list', () => {
    const m = mount();
    m.edit(0, 0, '1.5');
    vi.advanceTimersByTime(249);
    expect(m.applied).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(m.applied).toEqual([['p1', { corridorWidthM: 1.5, groundPercentile: 25, sampleCount: 64 }]]);
    vi.advanceTimersByTime(1000);
    expect(m.applied).toHaveLength(1);
  });

  it('survives a redraw, which shows the edited values', () => {
    const m = mount();
    m.edit(0, 0, '1.5');
    m.show(m.rows);
    expect(m.inputs(0)[0]!.value).toBe('1.5');
    expect(m.inputs(1)[0]!.value).toBe('2.5');
    vi.advanceTimersByTime(250);
    expect(m.applied).toEqual([['p1', { corridorWidthM: 1.5, groundPercentile: 25, sampleCount: 64 }]]);
  });

  it('keeps an edit of each control made on either side of a redraw', () => {
    const m = mount();
    m.edit(0, 0, '1.5');
    m.show(m.rows);
    m.edit(0, 1, '50');
    m.show(m.rows);
    m.edit(0, 2, '128');
    vi.advanceTimersByTime(250);
    expect(m.applied).toEqual([['p1', { corridorWidthM: 1.5, groundPercentile: 50, sampleCount: 128 }]]);
  });

  it('is applied beside an edit of a second profile', () => {
    const m = mount();
    m.edit(0, 0, '1.5');
    m.edit(1, 1, '50');
    vi.advanceTimersByTime(250);
    expect(m.applied).toEqual([
      ['p1', { corridorWidthM: 1.5, groundPercentile: 25, sampleCount: 64 }],
      ['p2', { corridorWidthM: 2.5, groundPercentile: 50, sampleCount: 64 }],
    ]);
  });

  it('stays on its own profile when the row above it is deleted', () => {
    const m = mount();
    m.edit(1, 1, '50');
    m.show([m.rows[1]!]);
    vi.advanceTimersByTime(250);
    expect(m.applied).toEqual([['p2', { corridorWidthM: 2.5, groundPercentile: 50, sampleCount: 64 }]]);
  });

  it('comes back with its profile when the deletion is undone', () => {
    const m = mount();
    m.edit(0, 1, '50');
    m.show([m.rows[1]!]);
    let undo = (): void => {};
    m.panel.offerUndo('Section p1 deleted.', () => m.show(m.rows), (_message, action) => { undo = action.onClick; });
    vi.advanceTimersByTime(3000);
    expect(m.applied).toEqual([]);
    undo();
    vi.advanceTimersByTime(250);
    expect(m.applied).toEqual([['p1', { corridorWidthM: 2.5, groundPercentile: 50, sampleCount: 64 }]]);
  });

  it('is dropped when the scan and its measurements go, and reaches no other profile', () => {
    const m = mount();
    m.edit(0, 0, '1.5');
    m.show([]);
    m.show([row('other')]);
    vi.advanceTimersByTime(250);
    m.show([row('p1')]);
    vi.advanceTimersByTime(1000);
    expect(m.applied).toEqual([]);
    expect(m.inputs(0)[0]!.value).toBe('2.5');
  });

  it('is dropped once the undo offer has ended', () => {
    const m = mount();
    m.edit(0, 1, '50');
    m.show([]);
    m.panel.offerUndo('Section p1 deleted.', () => {});
    vi.advanceTimersByTime(9000);
    m.show([]);
    m.show([row('p1')]);
    vi.advanceTimersByTime(1000);
    expect(m.applied).toEqual([]);
  });

  it.each([3000, 60_000])('is not applied when a session, not the Undo, brings the deleted profile back %d ms later', (ms) => {
    const m = mount();
    m.edit(0, 1, '50');
    m.show([m.rows[1]!]);
    m.panel.offerUndo('Section p1 deleted.', () => {});
    vi.advanceTimersByTime(ms);
    m.show([row('p1')]);
    expect(m.inputs(0)[1]!.value).toBe('25');
    vi.advanceTimersByTime(1000);
    expect(m.applied).toEqual([]);
  });

  it('is discarded by Reset, which leaves an edit of another profile in place', () => {
    const m = mount();
    m.edit(1, 1, '50');
    m.edit(0, 0, '1.5');
    (m.panel.element as unknown as FakeEl).querySelectorAll('.olv-mp-sampler-reset')[0]!.click();
    vi.advanceTimersByTime(250);
    expect(m.applied).toEqual([
      ['p1', { corridorWidthM: null, groundPercentile: null, sampleCount: null }],
      ['p2', { corridorWidthM: 2.5, groundPercentile: 50, sampleCount: 64 }],
    ]);
  });
});
