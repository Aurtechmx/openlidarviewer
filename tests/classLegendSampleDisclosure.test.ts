/**
 * classLegendSampleDisclosure.test.ts
 *
 * The Classes legend counts the points the loader actually held, so on a cloud
 * strided for display every class figure describes the sample rather than the
 * survey. These tests pin the disclosure, not its wording: a sampled scan gets
 * a visible caption, a fully resident one gets none. Both directions matter —
 * a caption shown unconditionally would be a caveat everywhere and therefore a
 * caveat nowhere, so the absent case is asserted as hard as the present one.
 *
 * Also pinned: the sensor-inference density signal names the area its footprint
 * comes from, since the app computes both a bounding box and a tighter hull and
 * a reader cannot otherwise tell which one the density is over.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { ClassLegendPanel, UNCLASSIFIED_MAJORITY_HINT } from '../src/ui/ClassLegendPanel';
import { classify } from '../src/diagnostics/provenance';

import { FakeEl, installFakeDom } from './support/measurePanelDom';

beforeAll(() => {
  installFakeDom({ fragment: true });
});

/** The per-class counts of the session that motivated this: they sum to the sample. */
const COUNTS = new Map<number, number>([
  [1, 1_059],
  [2, 1_700_456],
  [3, 457_117],
  [4, 426_754],
  [5, 237_263],
  [6, 152_622],
]);
const LOADED = 2_975_271;

/** The sample caption node, or null when the panel never built one. */
function caption(panel: ClassLegendPanel): FakeEl | null {
  return (panel.element as unknown as FakeEl).querySelector('.olv-cl-samplenote');
}

/** Whether the caption is currently visible to the reader. */
function captionShown(panel: ClassLegendPanel): boolean {
  const node = caption(panel);
  return node !== null && !node.classList.contains('olv-hidden');
}

/** The visible counts-basis captions (the edit note is a different statement). */
function countsCaptions(panel: ClassLegendPanel): FakeEl[] {
  const root = panel.element as unknown as FakeEl;
  return [...root.querySelectorAll('.olv-cl-samplenote'), ...root.querySelectorAll('.olv-cl-streamnote')]
    .filter((n, i, all) => all.indexOf(n) === i && !n.classList.contains('olv-cl-editnote') && !n.classList.contains('olv-hidden'));
}

/**
 * The protected statements (scripts/protected-phrases.json, ids
 * sample-class-stream and sample-class-counts) and the denominator each names.
 * Each must render word for word whenever it applies, merged caption or not.
 */
const STREAM_STATEMENT = 'Counts from unique decoded nodes seen so far, not full-source totals.';
const SAMPLE_STATEMENT = 'Counts, Solo and hide act on the loaded display sample';
const STREAM_DENOMINATOR = 'not full-source totals';
const SAMPLE_DENOMINATOR = 'not the full cloud';

describe('Classes legend: the protected count statements render exactly', () => {
  const streamed = (): ClassLegendPanel => {
    const panel = new ClassLegendPanel();
    panel.setClasses(COUNTS, { loaded: LOADED, declared: LOADED });
    panel.setStreamingMode(true);
    return panel;
  };
  const sampled = (): ClassLegendPanel => {
    const panel = new ClassLegendPanel();
    panel.setClasses(COUNTS, { loaded: LOADED, declared: 47_900_000 });
    return panel;
  };

  it('streaming only: the streaming statement, with its denominator, and no sample statement', () => {
    const notes = countsCaptions(streamed());
    expect(notes).toHaveLength(1);
    expect(notes[0].textContent).toContain(STREAM_STATEMENT);
    expect(notes[0].textContent).toContain(STREAM_DENOMINATOR);
    expect(notes[0].textContent).not.toContain(SAMPLE_STATEMENT);
  });

  it('display sample only: the sample statement, with its denominator, and no streaming statement', () => {
    const notes = countsCaptions(sampled());
    expect(notes).toHaveLength(1);
    expect(notes[0].textContent).toContain(SAMPLE_STATEMENT);
    expect(notes[0].textContent).toContain(SAMPLE_DENOMINATOR);
    expect(notes[0].textContent).not.toContain(STREAM_STATEMENT);
  });

  it('both: one caption carrying each statement word for word and both denominators', () => {
    const panel = sampled();
    panel.setStreamingMode(true);
    const notes = countsCaptions(panel);
    expect(notes).toHaveLength(1);
    const text = notes[0].textContent;
    expect(text).toContain(STREAM_STATEMENT);
    expect(text).toContain(SAMPLE_STATEMENT);
    expect(text).toContain(STREAM_DENOMINATOR);
    expect(text).toContain(SAMPLE_DENOMINATOR);
  });
});

describe('Classes legend — counts name their basis', () => {
  it('a sampled scan labels its class counts as the loaded sample', () => {
    const panel = new ClassLegendPanel();
    panel.setClasses(COUNTS, { loaded: LOADED, declared: 47_900_000 });
    expect(captionShown(panel)).toBe(true);
    // Wording is free to change; it must say the counts are of what was loaded.
    expect(caption(panel)?.textContent ?? '').toMatch(/sample/i);
  });

  it('a fully resident scan carries no sample caveat', () => {
    const panel = new ClassLegendPanel();
    panel.setClasses(COUNTS, { loaded: LOADED, declared: LOADED });
    expect(captionShown(panel)).toBe(false);
  });

  it('a source that declares no total carries no sample caveat', () => {
    const panel = new ClassLegendPanel();
    panel.setClasses(COUNTS, { loaded: LOADED });
    expect(captionShown(panel)).toBe(false);
    panel.setClasses(COUNTS);
    expect(captionShown(panel)).toBe(false);
  });

  it('a streamed and sampled scan carries one caption that names both denominators', () => {
    const panel = new ClassLegendPanel();
    panel.setClasses(COUNTS, { loaded: LOADED, declared: 47_900_000 });
    panel.setStreamingMode(true);
    expect(countsCaptions(panel)).toHaveLength(1);
    expect(countsCaptions(panel)[0].textContent).toMatch(/unique decoded nodes/);
    expect(countsCaptions(panel)[0].textContent).toMatch(/loaded display sample/);
    panel.setStreamingMode(false);
    expect(captionShown(panel)).toBe(true);
    expect(caption(panel)?.textContent ?? '').not.toMatch(/unique decoded nodes/);
  });

  it('loading a resident scan after a sampled one clears the caveat', () => {
    const panel = new ClassLegendPanel();
    panel.setClasses(COUNTS, { loaded: LOADED, declared: 47_900_000 });
    expect(captionShown(panel)).toBe(true);
    panel.setClasses(COUNTS, { loaded: LOADED, declared: LOADED });
    expect(captionShown(panel)).toBe(false);
  });
});

describe('Capture provenance — the density footprint names its basis', () => {
  it('a drone-scale density signal says which area it is over', () => {
    const f = classify({
      sourceFormat: 'las',
      pointCount: 47_900_000,
      extent: [204.0, 332.3, 60],
      densityPerSqM: 707,
    });
    const signals = f.signals.join(' | ');
    expect(signals).toMatch(/pts\/m²/);
    // The app also computes a tighter hull area, so the figure has to say the
    // basis is the bounding box rather than leaving the reader to guess.
    expect(signals).toMatch(/bounding.box/i);
  });
});

describe('Classes legend — every figure names the loaded sample', () => {
  it('the count tooltip says the figure is loaded points, not a live shown count', () => {
    const panel = new ClassLegendPanel();
    panel.setClasses(COUNTS, { loaded: LOADED, declared: LOADED });
    const count = (panel.element as unknown as FakeEl).querySelector('span.olv-cl-count');
    // The whole file is loaded: no display sample to name.
    expect(count?.title).toBe(`${count?.textContent} loaded points`);
  });

  it('the count tooltip names the display sample only when the counts are one', () => {
    const panel = new ClassLegendPanel();
    panel.setClasses(COUNTS, { loaded: LOADED, declared: 47_900_000 });
    const count = (panel.element as unknown as FakeEl).querySelector('span.olv-cl-count');
    expect(count?.title).toBe(`${count?.textContent} points in the loaded display sample`);
  });

  it('the sample caption says Solo and hide scope the loaded sample', () => {
    const panel = new ClassLegendPanel();
    panel.setClasses(COUNTS, { loaded: LOADED, declared: 47_900_000 });
    expect(caption(panel)?.textContent ?? '').toMatch(/Solo/);
    expect(caption(panel)?.textContent ?? '').toMatch(/loaded display sample/);
  });
});

describe('Classes legend: an unclassified majority says where the rest went', () => {
  /** The hint node under class 1, or null when the panel never built one. */
  function hint(panel: ClassLegendPanel): FakeEl | null {
    return (panel.element as unknown as FakeEl).querySelector('.olv-cl-row-hint');
  }

  it('shows the hint when code 1 holds more than half the counted points', () => {
    const panel = new ClassLegendPanel();
    panel.setClasses(new Map([[1, 900], [2, 100]]));
    expect(hint(panel)?.textContent).toBe(UNCLASSIFIED_MAJORITY_HINT);
  });

  it('stays silent when the file is mostly classified', () => {
    const panel = new ClassLegendPanel();
    panel.setClasses(new Map([[1, 100], [2, 900]]));
    expect(hint(panel)).toBeNull();
  });

  it('stays silent at exactly half', () => {
    const panel = new ClassLegendPanel();
    panel.setClasses(new Map([[1, 500], [2, 500]]));
    expect(hint(panel)).toBeNull();
  });

  it('counts Created (0) with Unclassified (1), so an all-class-0 file gets the hint', () => {
    const panel = new ClassLegendPanel();
    panel.setClasses(new Map([[0, 600], [1, 100], [2, 300]]));
    expect(hint(panel)?.textContent).toBe(UNCLASSIFIED_MAJORITY_HINT);
  });
});
