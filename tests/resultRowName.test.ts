/**
 * resultRowName.test.ts
 *
 * The name a Results shelf row shows. With one scan open the file part of a
 * stored title says nothing new, so the row leaves it out; with two or more it
 * stays. The stored title is never changed.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { FakeEl, installLiveFakeDom } from './helpers/liveFakeDom';
import { shelfRowName } from '../src/app/results/resultRowName';

beforeAll(installLiveFakeDom);

describe('shelfRowName', () => {
  it('leaves out the file part when exactly one scan is open', () => {
    expect(shelfRowName('Terrain surface, GKOT_433_100', ['GKOT_433_100.copc.laz'])).toBe('Terrain surface');
    expect(shelfRowName('Flow Pulse run, north.laz', ['north.laz'])).toBe('Flow Pulse run');
  });

  it('keeps the whole title with two or more scans, or with none known', () => {
    expect(shelfRowName('Terrain surface, north', ['north.laz', 'south.laz'])).toBe('Terrain surface, north');
    expect(shelfRowName('Terrain surface, north', [])).toBe('Terrain surface, north');
  });

  it('keeps a title whose last part is not the open scan', () => {
    expect(shelfRowName('Slope, 12 %', ['north.laz'])).toBe('Slope, 12 %');
    expect(shelfRowName('Terrain surface, nor', ['north.laz'])).toBe('Terrain surface, nor');
    expect(shelfRowName('Distance 1', ['north.laz'])).toBe('Distance 1');
    expect(shelfRowName('north.laz', ['north.laz'])).toBe('north.laz');
  });
});

describe('the shelf row shows the short name and keeps the stored one', () => {
  async function shelf(scans: string[]) {
    const { createResultsShelf } = await import('../src/app/results/resultsShelf');
    const entry = {
      id: 'terrain:a', type: 'terrain' as const, title: 'Terrain surface, north', createdAt: 0,
      sourceIdentity: 'a', status: 'stale' as const, route: { mode: 'analyse' as const, page: 'terrain' }, anchor: null, fit: null,
    };
    const index = { entries: () => [entry], refresh: () => {}, subscribe: () => () => {}, dispose: () => {} };
    const s = createResultsShelf({
      index: index as never, navigate: vi.fn(), aim: vi.fn(), exportTo: vi.fn(() => true),
      activeLayerId: () => 'a', layerName: () => 'north.laz', scanNames: () => scans,
    });
    const root = s.element as unknown as FakeEl;
    return { s, root, row: () => root.find((e) => e.hasClass('olv-results-row'))! };
  }

  it('one scan: the row reads "Terrain surface", its buttons and announcement keep the stored title', async () => {
    const t = await shelf(['north.laz']);
    const title = t.row().find((e) => e.hasClass('olv-results-title'))!;
    expect(title.ownText).toBe('Terrain surface');
    expect((title as unknown as { title: string }).title).toBe('Terrain surface, north');
    const focus = t.row().find((e) => e.hasClass('olv-results-focus'))!;
    expect(focus.getAttribute('aria-label')).toBe('Focus Terrain surface, north');
    focus.fire('click');
    expect(t.root.find((e) => e.hasClass('olv-results-live'))!.ownText).toBe('Showing Terrain surface, north.');
  });

  it('two scans: the row keeps the file part, and a second scan opening redraws the row', async () => {
    const scans = ['north.laz'];
    const t = await shelf(scans);
    scans.push('south.laz');
    t.s.sync();
    expect(t.row().find((e) => e.hasClass('olv-results-title'))!.ownText).toBe('Terrain surface, north');
  });

  it('the row carries its state as a class, and its buttons are quiet text buttons', async () => {
    const t = await shelf(['north.laz']);
    expect(t.row().hasClass('is-stale')).toBe(true);
    expect(t.row().find((e) => e.hasClass('olv-results-meta'))!.hasClass('olv-lt-fact')).toBe(true);
    expect(t.row().find((e) => e.hasClass('olv-results-focus'))!.hasClass('olv-lt-quiet')).toBe(true);
  });
});
