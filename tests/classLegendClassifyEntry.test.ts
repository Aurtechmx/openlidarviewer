/**
 * The Classes legend as the way into classification. A scan with no classes
 * opens on what Auto-classify can do, with the dead footer hidden. The
 * unclassified-majority hint offers the next step. The derived caption says
 * plainly that the classes are derived, not the file's own, with the ground
 * support figure, every caveat and how to keep them. Solo can be pressed
 * again to show every class, and the count tooltip names its real basis.
 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { ClassLegendPanel } from '../src/ui/ClassLegendPanel';
import { installFakeDom, type FakeEl } from './support/measurePanelDom';
import { CLASS_ORIGIN_UNKNOWN_NOTE } from '../src/export/clearedClassNote';
import { PointCloud } from '../src/model/PointCloud';
import { ClassEditHistory, recordClassEdit, stepClassEdit } from '../src/render/measure/classEditHistory';
import { classDigest, legendProvenance, noteClassificationEdited } from '../src/app/classLegendRefresh';
import {
  DERIVED_CLASSES_LINE, EMPTY_CLASSES_LINE, EMPTY_CLASSES_TITLE, FILLED_CLASSES_LINE, FILLED_EDITED_CLASSES_LINE, RESTORED_CLASSES_LINE, RESTORED_FILLED_CLASSES_LINE, SESSION_KEEP_LINE,
} from '../src/render/class/classifyCopy';

beforeAll(() => installFakeDom({ fragment: true }));

const root = (p: ClassLegendPanel) => p.element as unknown as FakeEl;
const hidden = (n: FakeEl | null | undefined) => !n || n.classList.contains('olv-hidden');
const caption = (p: ClassLegendPanel) => root(p).querySelector('.olv-cl-derived')!;

function withActions() {
  const panel = new ClassLegendPanel();
  const auto = vi.fn();
  const fill = vi.fn();
  panel.setClassifyActions({ autoClassify: auto, fillUnclassified: fill });
  return { panel, auto, fill };
}

describe('a scan with no classes', () => {
  it('says what Auto-classify can do and hides the footer that has nothing to act on', () => {
    const { panel } = withActions();
    panel.setClasses(new Map());
    const empty = root(panel).querySelector('.olv-cl-empty')!;
    expect(hidden(empty)).toBe(false);
    expect(empty.querySelector('.olv-cl-empty-title')!.textContent).toBe(EMPTY_CLASSES_TITLE);
    expect(empty.querySelector('.olv-cl-empty-line')!.textContent).toBe(EMPTY_CLASSES_LINE);
    expect(hidden(root(panel).querySelector('.olv-cl-footer'))).toBe(true);
    panel.setClasses(new Map([[2, 5]]));
    expect(hidden(root(panel).querySelector('.olv-cl-footer'))).toBe(false);
  });

  it('does not promise Auto-classify on a streaming scan or with no action wired', () => {
    const plain = new ClassLegendPanel();
    plain.setClasses(new Map());
    expect(hidden(root(plain).querySelector('.olv-cl-empty-line'))).toBe(true);
    const { panel } = withActions();
    panel.setClasses(new Map());
    panel.setStreamingMode(true);
    expect(hidden(root(panel).querySelector('.olv-cl-empty-line'))).toBe(true);
  });
});

describe('the unclassified-majority hint offers the next step', () => {
  it('offers Auto-classify when the file has no classes of its own', () => {
    const { panel, auto } = withActions();
    panel.setClasses(new Map([[0, 50], [1, 40]]));
    const act = root(panel).querySelector('.olv-cl-hint-action')!;
    expect(act.textContent).toBe('Auto-classify these points');
    act.click();
    expect(auto).toHaveBeenCalledTimes(1);
  });

  it('offers Fill unclassified when the file has classes of its own', () => {
    const { panel, fill } = withActions();
    panel.setClasses(new Map([[1, 70], [2, 20], [6, 10]]));
    const act = root(panel).querySelector('.olv-cl-hint-action')!;
    expect(act.textContent).toBe('Fill unclassified points');
    act.click();
    expect(fill).toHaveBeenCalledTimes(1);
  });

  it('leaves derived and cleared classes alone', () => {
    const { panel } = withActions();
    panel.setClasses(new Map([[1, 70], [2, 30]]));
    panel.setDerivedProvenance(true);
    expect(root(panel).querySelector('.olv-cl-row-hint')).toBeNull();
    expect(root(panel).querySelector('.olv-cl-hint-action')).toBeNull();
    panel.setClasses(new Map([[1, 100]]));
    panel.syncProvenance('cleared');
    expect(root(panel).querySelector('.olv-cl-row-hint')).toBeNull();
  });
});

describe('derived classes restored from a session', () => {
  const lines = (p: ClassLegendPanel): string[] => caption(p).children.map((c) => c.textContent ?? '');

  it('shows the derived line, the stored support figure and that the run\'s caveats were not kept', () => {
    const panel = new ClassLegendPanel();
    panel.setClasses(new Map());
    panel.replaceCounts(new Map([[2, 5]]), 77);
    panel.syncProvenance('derived', { support: 0.42, restored: true });
    expect(lines(panel)).toEqual([DERIVED_CLASSES_LINE, 'Ground support 0.42 (heuristic, not accuracy).', RESTORED_CLASSES_LINE, SESSION_KEEP_LINE]);
    // The caption stays with these codes when the legend comes back to them.
    panel.syncProvenance('cleared');
    panel.syncProvenance('derived');
    expect(lines(panel)).toContain(RESTORED_CLASSES_LINE);
  });

  it('leaves a live derive\'s caption alone', () => {
    const panel = new ClassLegendPanel();
    panel.setClasses(new Map());
    panel.replaceCounts(new Map([[2, 5]]), 78);
    panel.syncProvenance('derived', { support: 0.42 });
    expect(lines(panel)).toEqual([DERIVED_CLASSES_LINE, SESSION_KEEP_LINE]);
  });
});

describe('what the Data tab is told', () => {
  it('reports where the classes came from', () => {
    const panel = new ClassLegendPanel();
    panel.setClasses(new Map([[2, 5]]));
    expect(panel.classesProvenance()).toBe('source');
    panel.setDerivedProvenance(true);
    expect(panel.classesProvenance()).toBe('derived');
    panel.setDerivedProvenance(true, { filled: true });
    expect(panel.classesProvenance()).toBe('filled');
    panel.syncProvenance('cleared');
    expect(panel.classesProvenance()).toBe('cleared');
    panel.syncProvenance('filled');
    expect(panel.classesProvenance()).toBe('filled');
    expect(panel.classificationIsDerived()).toBe(true);
  });

  it('offers Auto-classify only where it would run', () => {
    const { panel } = withActions();
    panel.setClasses(new Map());
    expect(panel.classifyOffer()?.kind).toBe('auto');
    panel.setClasses(new Map([[0, 5], [1, 5]]));
    expect(panel.classifyOffer()?.kind).toBe('auto');
    panel.setClasses(new Map([[1, 5], [2, 5]]));
    expect(panel.classifyOffer()?.kind).toBe('fill');
    panel.setClasses(new Map([[2, 5]]));
    expect(panel.classifyOffer()).toBeNull();
    panel.setClasses(new Map([[2, 5], [1, 1]]));
    panel.setDerivedProvenance(true);
    expect(panel.classifyOffer()).toBeNull();
    panel.setClasses(new Map());
    panel.setStreamingMode(true);
    expect(panel.classifyOffer()).toBeNull();
    expect(new ClassLegendPanel().classifyOffer()).toBeNull();
  });
});

describe('a fill whose kept classes held hand edits', () => {
  it('says the other classes hold hand edits, live and after a sync', () => {
    const panel = new ClassLegendPanel();
    panel.setClasses(new Map([[2, 5], [6, 2]]));
    panel.setDerivedProvenance(true, { filled: true, edited: true, warnings: [] });
    expect(panel.classesProvenance()).toBe('filledEdited');
    expect(panel.classificationIsDerived()).toBe(true);
    expect(caption(panel).children[0]!.textContent).toBe(FILLED_EDITED_CLASSES_LINE);
    // An undo to a plain fill, then a redo, follow the codes.
    panel.syncProvenance('filled');
    expect(caption(panel).children[0]!.textContent).toBe(FILLED_CLASSES_LINE);
    panel.syncProvenance('filledEdited');
    expect(caption(panel).children[0]!.textContent).toBe(FILLED_EDITED_CLASSES_LINE);
  });
});

describe('the fill caption follows hand edits made after the fill', () => {
  it('says edited after a lasso on filled codes, and plain filled again after Undo', () => {
    const panel = new ClassLegendPanel();
    const cloud = new PointCloud({ positions: new Float32Array(18), origin: [0, 0, 0], sourceFormat: 'las', name: 'a.las', classification: Uint8Array.from([2, 2, 6, 1, 0, 2]) });
    const history = new ClassEditHistory();
    const notify = (): void => noteClassificationEdited({
      classification: cloud.classification, provenance: legendProvenance(cloud), mark: cloud.classMark, active: true,
      legend: panel, clearTerrainCache: () => {}, noteStale: () => {},
    });
    panel.setClasses(new Map([[2, 3], [6, 1], [1, 1], [0, 1]]));
    recordClassEdit(history, cloud, (buf) => buf.set([2, 2, 6, 3, 3, 2]), 'derived', 'olv.class.derived-heuristic@3', { filled: true });
    panel.setDerivedProvenance(true, { filled: true, warnings: [] });
    expect(caption(panel).children[0]!.textContent).toBe(FILLED_CLASSES_LINE);
    recordClassEdit(history, cloud, (buf) => { buf[0] = 6; });
    notify();
    expect(panel.classesProvenance()).toBe('filledEdited');
    expect(caption(panel).children[0]!.textContent).toBe(FILLED_EDITED_CLASSES_LINE);
    stepClassEdit(history, cloud, 'undo');
    notify();
    expect(panel.classesProvenance()).toBe('filled');
    expect(caption(panel).children[0]!.textContent).toBe(FILLED_CLASSES_LINE);
    stepClassEdit(history, cloud, 'redo');
    notify();
    expect(caption(panel).children[0]!.textContent).toBe(FILLED_EDITED_CLASSES_LINE);
  });

  it('says edited on restored filled codes that held hand edits, with the restored line', () => {
    const panel = new ClassLegendPanel();
    panel.setClasses(new Map([[2, 5], [6, 2]]));
    panel.syncProvenance('filledEdited', { restored: true });
    expect(caption(panel).children[0]!.textContent).toBe(FILLED_EDITED_CLASSES_LINE);
    expect(caption(panel).children.map((c) => c.textContent)).toContain(RESTORED_FILLED_CLASSES_LINE);
  });

  it('names no Auto-classify run on restored filled codes, where Auto-classify does not run', () => {
    for (const state of ['filled', 'filledEdited']) {
      const panel = new ClassLegendPanel();
      panel.setClasses(new Map());
      panel.replaceCounts(new Map([[2, 5], [6, 2]]), 91);
      panel.syncProvenance(state, { restored: true });
      const lines = caption(panel).children.map((c) => c.textContent ?? '');
      expect(lines).toContain(RESTORED_FILLED_CLASSES_LINE);
      expect(lines.join(' ')).not.toMatch(/run Auto-classify/);
    }
  });
});

describe('classes of unknown origin', () => {
  it('say so, are not offered Fill unclassified, and are told to the Data tab as unknown', () => {
    const { panel } = withActions();
    panel.setClasses(new Map([[1, 5], [2, 5], [6, 2]]));
    expect(panel.classifyOffer()?.kind).toBe('fill');
    panel.syncProvenance('unknown');
    expect(panel.classesProvenance()).toBe('unknown');
    expect(panel.classificationIsDerived()).toBe(false);
    expect(panel.classifyOffer()?.kind).toBe('auto');
    expect(caption(panel).children.map((c) => c.textContent)).toEqual([CLASS_ORIGIN_UNKNOWN_NOTE]);
    panel.syncProvenance('source');
    expect(hidden(caption(panel))).toBe(true);
  });
});

describe('the derived caption', () => {
  it('states derived, not the file\'s own, the support figure, every caveat and how to keep them', () => {
    const panel = new ClassLegendPanel();
    panel.setClasses(new Map([[2, 5], [6, 1]]));
    panel.setDerivedProvenance(true, { confidencePct: 62, warnings: ['Sparse ground support.', 'Coarse grid.'] });
    const lines = caption(panel).children.map((c) => c.textContent);
    expect(lines).toEqual([DERIVED_CLASSES_LINE, 'Ground support 0.62 (heuristic, not accuracy).', 'Sparse ground support.', 'Coarse grid.', SESSION_KEEP_LINE]);
    expect(caption(panel).textContent).not.toMatch(/⚠|—/);
  });

  it('says a fill kept the file\'s own classes', () => {
    const panel = new ClassLegendPanel();
    panel.setClasses(new Map([[2, 5], [1, 1]]));
    panel.setDerivedProvenance(true, { filled: true });
    expect(caption(panel).children[0]!.textContent).toBe(FILLED_CLASSES_LINE);
  });
});

describe('Solo', () => {
  it('reads as pressed on the soloed class, and a second press shows every class', () => {
    const panel = new ClassLegendPanel();
    const changes = vi.fn();
    panel.onChange(changes);
    panel.setClasses(new Map([[2, 5], [6, 1]]));
    const solo = () => root(panel).querySelectorAll('.olv-cl-solo')[0]!;
    expect(solo().getAttribute('aria-pressed')).toBe('false');
    solo().click();
    expect(solo().getAttribute('aria-pressed')).toBe('true');
    expect(solo().title).toBe('Show all classes again');
    expect(root(panel).querySelectorAll('.olv-cl-solo')[1]!.getAttribute('aria-pressed')).toBe('false');
    solo().click();
    expect(panel.getVisibility().isFiltered()).toBe(false);
    expect(solo().getAttribute('aria-pressed')).toBe('false');
    expect(changes).toHaveBeenCalledTimes(2);
  });
});

describe('the run caption after Undo and Redo of a first Auto-classify', () => {
  it('comes back with the support figure and caveats once the codes return', () => {
    const panel = new ClassLegendPanel();
    const codes = Uint8Array.from([2, 2, 2, 3, 2]);
    // The run: the legend is seeded for scan a, then given the run's caption.
    panel.setClasses(new Map([[2, 4], [3, 1]]), { loaded: 5, heldDigest: classDigest(codes), scan: 'a' });
    panel.setDerivedProvenance(true, { confidencePct: 51, warnings: ['Coarse classification grid (2.4 m).'] });
    const runLines = caption(panel).children.map((c) => c.textContent);
    expect(runLines).toContain('Ground support 0.51 (heuristic, not accuracy).');
    // Undo of a first attach: the scan has no classes, so the legend empties.
    panel.setClasses(new Map());
    // Redo: the class-edit notifier recounts the active scan.
    noteClassificationEdited({
      classification: codes, provenance: 'derived', active: true, scan: 'a',
      legend: panel, clearTerrainCache: () => {}, noteStale: () => {},
    });
    expect(caption(panel).children.map((c) => c.textContent)).toEqual(runLines);
  });
});

describe('hand edits for the Data tab', () => {
  it('reads the host\'s hand-edit fact, and none while streaming or unwired', () => {
    const panel = new ClassLegendPanel();
    expect(panel.classesHandEdited()).toBe(false);
    let edited = true;
    panel.setHandEditedQuery(() => edited);
    expect(panel.classesHandEdited()).toBe(true);
    edited = false;
    expect(panel.classesHandEdited()).toBe(false);
    edited = true;
    panel.setStreamingMode(true);
    expect(panel.classesHandEdited()).toBe(false);
    panel.setStreamingMode(false);
    panel.setHandEditedQuery(() => { throw new Error('gone'); });
    expect(panel.classesHandEdited()).toBe(false);
  });
});
