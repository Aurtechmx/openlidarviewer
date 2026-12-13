/**
 * boxClipRegionWording.test.ts
 *
 * A box drawn with Draw clipping box is a footprint that clips the scan's full
 * height. It is stated as a measurement first: the result card's headline and
 * the label in the scene are the two sides, and the clip-region statement is a
 * second line on the card. The summary value the list, the copied text and the
 * exports read is unchanged.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { installFakeDom, FakeEl } from './support/measurePanelDom';
import { BOX_CLIP_REGION_NOTE, formatBoxHeadline, splitBoxClipNote } from '../src/render/measure/format';
import { buildResultModel } from '../src/app/measureResultModel';
import type { MeasurementSummary } from '../src/render/measure/MeasureController';
import type { MeasureSceneContext } from '../src/render/measure/measureConfidence';

beforeAll(() => { installFakeDom({ ns: true }); });

const SCENE = { unitVerified: true } as unknown as MeasureSceneContext;

describe('splitBoxClipNote', () => {
  it('splits a clip-region headline into its sides and the statement', () => {
    const value = formatBoxHeadline(268.79, 373.02, Number.NaN, Number.NaN, 'metric');
    expect(value).toBe('268.79 m × 373.02 m  · clip region: full scan height');
    expect(splitBoxClipNote(value)).toEqual({ figure: '268.79 m × 373.02 m', note: BOX_CLIP_REGION_NOTE });
  });

  it('leaves every other headline whole', () => {
    for (const v of [formatBoxHeadline(2, 2, 2, 8, 'metric'), formatBoxHeadline(2, 2, 0, Number.NaN, 'metric'), '12.35 m', '—', '']) {
      expect(splitBoxClipNote(v)).toEqual({ figure: v, note: null });
    }
  });
});

describe('the result model of a clip-region box', () => {
  const sum = (value: string): MeasurementSummary => ({ id: 'b1', kind: 'box', name: 'Box 1', value }) as MeasurementSummary;

  it('has the sides as its headline and the statement as its note; the copied text keeps both', () => {
    const m = buildResultModel(sum('268.79 m × 373.02 m  · clip region: full scan height'), SCENE);
    expect(m.value).toBe('268.79 m × 373.02 m');
    expect(m.note).toBe('Clip region: full scan height');
    expect(m.copyText).toContain('268.79 m × 373.02 m  · clip region: full scan height');
  });

  it('has no note for a box with a height, or for another kind', () => {
    expect(buildResultModel(sum('2.00 m × 2.00 m × 2.00 m  · 8.0000 m³'), SCENE).note).toBeNull();
    expect(buildResultModel({ id: 'd', kind: 'distance', name: 'Distance 1', value: '3.00 m' } as MeasurementSummary, SCENE).note).toBeNull();
  });
});

describe('the result card', () => {
  it('shows the note on its own muted line under the headline and hides the line without one', async () => {
    const { MeasureResultCard } = await import('../src/ui/MeasureResultCard');
    const noop = (): void => {};
    const card = new MeasureResultCard({ onCopy: noop, onOpenDetails: noop, onUseAsClip: noop, onDismiss: noop, onDelete: noop });
    const root = card.element as unknown as FakeEl;
    const base = { id: 'b1', kind: 'box', name: 'Box 1', status: 'ok' as const, caveat: null, copyText: 'x', canClip: true };
    card.show({ ...base, value: '268.79 m × 373.02 m', note: 'Clip region: full scan height' });
    const note = root.querySelectorAll('.olv-result-note')[0]!;
    expect(root.querySelectorAll('.olv-result-value')[0]!.textContent).toBe('268.79 m × 373.02 m');
    expect(note.textContent).toBe('Clip region: full scan height');
    expect(note.classList.contains('olv-hidden')).toBe(false);
    card.show({ ...base, id: 'b2', value: '2 m × 2 m × 2 m  · 8 m³', note: null });
    expect(note.classList.contains('olv-hidden')).toBe(true);
  });
});

describe('the label in the scene', () => {
  it('carries the sides only, while the summary keeps the statement', async () => {
    const { MeasureController } = await import('../src/render/measure/MeasureController');
    const measure = new MeasureController({ onExit: () => {} } as unknown as ConstructorParameters<typeof MeasureController>[0]);
    measure.setActive(true);
    measure.setKind('box');
    measure.boxFootprint = true;
    measure.addPoint([0, 0, 0]);
    measure.addPoint([4, 4, 3]);
    const label = (measure as unknown as { _buildModel(): { labels: { text: string; primary: boolean }[] } })._buildModel().labels.find((l) => l.primary)!.text;
    expect(label).not.toMatch(/clip region/);
    expect(label).toMatch(/×/);
    expect(measure.getSummaries()[0]!.value).toMatch(/clip region: full scan height$/);
    expect(measure.getSummaries()[0]!.value.startsWith(label)).toBe(true);
  });
});
