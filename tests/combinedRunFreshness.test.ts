/**
 * combinedRunFreshness.test.ts
 *
 * A whole-scan terrain run reads every visible scan that may be combined, not
 * only the active one. These tests pin that the result records which loaded
 * scans it read and their class epochs, so a class edit on any of them makes
 * the result stale (exports refused, review not export-ready), while an edit
 * on a scan the run never read leaves it current. They also pin that the
 * Feature candidates and Range frames follow the active scan on a class edit
 * and on a layer switch, whatever result the panel holds.
 */

import { beforeAll, describe, expect, it, vi } from 'vitest';
import { analyseContours } from '../src/terrain/contour/analyseContours';
import type { TerrainPoint } from '../src/terrain/TerrainContracts';
import { analysisFreshnessBreach, FRESHNESS_REFUSALS, FRESHNESS_STANDING } from '../src/science/analysisFreshness';
import { buildExportHealth, buildScanStory } from '../src/intelligence/scanStory';
import { gatherGroundFacts } from '../src/render/integrableClouds';
import { ClassificationEpochs } from '../src/render/measure/classificationEpoch';
import { CLASS_EDIT_STALE_NOTICE, noteClassEditOnPanel } from '../src/app/classLegendRefresh';
import { installAnalysePanelDom, type FakeEl } from './helpers/analysePanelDom';

const mounts = vi.hoisted(() => ({ feature: [] as string[], range: [] as string[] }));
vi.mock('../src/lazyChunks', async (orig) => ({
  ...(await orig<object>()),
  loadFeatureCandidatesMount: () => Promise.resolve({
    mountFeatureCandidates: (o: { cloud: { name: string } }) => { mounts.feature.push(o.cloud.name); return { dispose: () => {} }; },
  }),
  loadRangeWorkbenchMount: () => Promise.resolve({
    mountRangeWorkbench: (o: { layerId: string }) => { mounts.range.push(o.layerId); return { dispose: () => {} }; },
  }),
}));
vi.mock('../src/model/organizedRangeLink', async (orig) => ({
  ...(await orig<object>()),
  // Only scan A carries an acquisition grid.
  organizedRangeFor: (id: string | null) => (id === 'a' ? { layerId: 'a', set: {}, recordPosition: () => {}, upAxis: 'z' } : null),
}));

beforeAll(() => {
  installAnalysePanelDom({ ns: true });
  (globalThis as unknown as Record<string, unknown>).HTMLInputElement ??= class {};
});

const tick = () => new Promise((r) => setTimeout(r, 0));

function hillScene(): TerrainPoint[] {
  const pts: TerrainPoint[] = [];
  for (let x = 0; x <= 30; x++) {
    for (let y = 0; y <= 30; y++) {
      const dx = x - 15;
      const dy = y - 15;
      pts.push({ x, y, z: 6 * Math.exp(-(dx * dx + dy * dy) / 200) });
    }
  }
  return pts;
}

/** A panel over two open scans A and B with per-scan class epochs and a clip key. */
async function twoScans(extra: { onStaleChange?: () => void; getMapContext?: () => never } = {}) {
  const { AnalysePanel } = await import('../src/ui/AnalysePanel');
  const epochs = new Map<string, number>([['a', 0], ['b', 0]]);
  const frameBumps = new Map<string, number>();
  const codesOf = (id: string) => (epochs.get(id) ?? 0) - (frameBumps.get(id) ?? 0);
  const state = { active: 'a', clip: '', crs: 0 };
  const cloud = (name: string) => ({ name, classification: Uint8Array.from([2, 6]), positions: new Float32Array(6) });
  const clouds = new Map([['a', cloud('a')], ['b', cloud('b')]]);
  const panel = new AnalysePanel({
    getActiveScanId: () => state.active,
    getExportBasename: () => state.active,
    activeClassificationEpoch: () => epochs.get(state.active) ?? 0,
    classificationEpochOf: (id) => epochs.get(id) ?? 0,
    activeClassCodeChanges: () => codesOf(state.active), classCodeChangesOf: codesOf,
    clipKey: () => state.clip,
    crsRevision: () => state.crs,
    getFeatureCloud: (id) => (clouds.get(id) ?? null) as never,
    getMapContext: () => ({ worldOrigin: { x: 0, y: 0, z: 0 }, linearUnit: 'metre' as const }),
    ...extra,
  });
  const result = analyseContours(hillScene(), { cellSizeM: 2, crs: 'EPSG:32610', verticalDatum: 'EPSG:5703' });
  return {
    panel,
    result,
    /** Land a run on A that read `sources` at their current epochs. */
    landOnA: (sources: readonly string[] | null) => {
      state.active = 'a';
      panel.update(result, {
        targetId: 'a', crsRevision: 0, clipKey: '',
        ...(sources ? { sourceEpochs: Object.fromEntries(sources.map((id) => [id, epochs.get(id) ?? 0])) } : {}),
      });
    },
    edit: (id: string) => { epochs.set(id, (epochs.get(id) ?? 0) + 1); },
    activate: (id: string) => { state.active = id; },
    setClip: (key: string) => { state.clip = key; },
    moveFrame: () => { state.crs += 1; },
    /** A coordinate system change on scan `id` with derived classes: its epoch moves, its codes do not. */
    moveFrameOverDerived: (id: string) => {
      state.crs += 1;
      epochs.set(id, (epochs.get(id) ?? 0) + 1);
      frameBumps.set(id, (frameBumps.get(id) ?? 0) + 1);
    },
    notice: () => (panel.element as unknown as FakeEl).findByClass('olv-analyse-stale-notice')[0]?.textContent ?? '',
  };
}

describe('the freshness stamp covers every scan the run read', () => {
  const now = { targetId: 'a', classificationEpoch: 0, crsRevision: 0, clipKey: '' };
  const same = (x: string | null, y: string | null) => x === y;
  const stamp = { targetId: 'a', classificationEpoch: 0, crsRevision: 0, coverageMode: 'full', clipKey: '', sourceEpochs: { a: 0, b: 2 } };

  it('reports a class change when another scan the run read was edited', () => {
    expect(analysisFreshnessBreach(stamp, { ...now, sourceEpoch: (id) => (id === 'b' ? 3 : 0) }, same)).toBe('classification');
    expect(analysisFreshnessBreach(stamp, { ...now, sourceEpoch: (id) => (id === 'b' ? 2 : 0) }, same)).toBeNull();
  });

  it('does not count closing a scan the run read when it was not edited', () => {
    const epochs = new ClassificationEpochs();
    epochs.bump('b');
    epochs.bump('b');
    epochs.forget('b');
    expect(analysisFreshnessBreach(stamp, { ...now, sourceEpoch: (id) => epochs.current(id) }, same)).toBeNull();
  });

  it('still counts an edit made before a scan the run read was closed', () => {
    const epochs = new ClassificationEpochs();
    epochs.bump('b');
    epochs.bump('b');
    epochs.bump('b');
    epochs.forget('b');
    expect(analysisFreshnessBreach(stamp, { ...now, sourceEpoch: (id) => epochs.current(id) }, same)).toBe('classification');
  });

  it('records the epoch of every gathered scan, ground kept by the clip or not', () => {
    const cloud = { classificationProvenance: 'source', producerClassesIntact: true } as never;
    const facts = gatherGroundFacts([{ cloud, cls: [2], id: 'a', epoch: 1 }, { cloud, cls: [1], id: 'b', epoch: 4 }], [true, false]);
    expect(facts.sourceEpochs).toEqual({ a: 1, b: 4 });
    // A source with no id leaves the sources unknown rather than half known.
    expect(gatherGroundFacts([{ cloud, cls: [2] }]).sourceEpochs).toBeUndefined();
  });
});

describe('a class edit on a scan that fed a combined run', () => {
  it('makes the run on A stale, refuses its exports and caveats it', async () => {
    const s = await twoScans();
    s.landOnA(['a', 'b']);
    expect(s.panel.resultRef()!.sources).toEqual(['a', 'b']);
    s.activate('b');
    s.edit('b');
    noteClassEditOnPanel(s.panel, 'b', CLASS_EDIT_STALE_NOTICE);
    s.activate('a');
    expect(s.panel.resultRef()!.fresh).toBe(false);
    expect(s.panel.exportProductStatus('dem')).toEqual({ ready: false, reason: FRESHNESS_STANDING.classification });
    expect(s.notice()).toBe(CLASS_EDIT_STALE_NOTICE);
  });

  it('leaves a run that read only A current and uncaveated', async () => {
    const s = await twoScans();
    s.landOnA(['a']);
    s.activate('b');
    s.edit('b');
    noteClassEditOnPanel(s.panel, 'b', CLASS_EDIT_STALE_NOTICE);
    s.activate('a');
    expect(s.panel.resultRef()!.fresh).toBe(true);
    expect(s.notice()).toBe('');
  });

  it('caveats a run whose sources were not recorded', async () => {
    const s = await twoScans();
    s.landOnA(null);
    expect(s.panel.resultRef()!.sources).toBeNull();
    s.edit('b');
    noteClassEditOnPanel(s.panel, 'b', CLASS_EDIT_STALE_NOTICE);
    expect(s.notice()).toBe(CLASS_EDIT_STALE_NOTICE);
  });
});

describe('the Export review follows the freshness gate', () => {
  it('a stale two-scan run keeps its data area apart from the active scan figures in the Story', async () => {
    const s = await twoScans({ getMapContext: () => ({ resolvedUnitToMetres: 1 }) as never });
    // A run over A and B on a metre grid, so its data area is stated.
    const metric = analyseContours(hillScene(), { cellSizeM: 2, crs: 'EPSG:32610', verticalDatum: 'EPSG:5703', horizontalUnitToMetres: 1 });
    s.panel.update(metric, { targetId: 'a', crsRevision: 0, clipKey: '', sourceEpochs: { a: 0, b: 0 } });
    s.panel.setContourFrame({ analysedBasis: { coverage: 'full', loadStride: null, analysedPointCount: 2_022_820, declaredPointCount: 2_022_820, scanCount: 2 } } as never);
    const story = () => {
      const f = s.panel.storyFacts()!;
      return buildScanStory({ pointCount: 1_031_451, areaM2: 132_600, dataAreaM2: f.dataAreaM2, dataAreaScanCount: f.dataAreaScanCount }).headline;
    };
    expect(s.panel.storyFacts()!.dataAreaM2).toBeGreaterThan(0);
    expect(story()).toContain('across the 2 scans analysed together');
    s.setClip('clip-1'); // any freshness break: the run is stale, its data area still shown
    expect(s.panel.currentAnalysedBasis()).toBeNull();
    expect(s.panel.storyFacts()!.dataAreaM2).toBeGreaterThan(0);
    expect(s.panel.storyFacts()!.dataAreaScanCount).toBe(2);
    expect(story()).toContain('across the 2 scans analysed together');
    expect(story()).not.toMatch(/data area \(/);
  });

  it('does not call a run export-ready once the clip box or the classes changed', async () => {
    const s = await twoScans();
    s.landOnA(['a', 'b']);
    const fresh = s.panel.storyFacts()!;
    expect(fresh.exportReadiness).not.toBe('Blocked');
    expect(fresh.staleNote).toBeUndefined();
    s.setClip('clip-1');
    const clipped = s.panel.storyFacts()!;
    expect(clipped.exportReadiness).toBe('Blocked');
    expect(clipped.staleNote).toBe(FRESHNESS_STANDING.clip);
    // The stale reason is its own fact, not the sample note.
    expect(clipped.basisNote).not.toBe(FRESHNESS_STANDING.clip);
    s.setClip('');
    s.edit('b');
    expect(s.panel.storyFacts()!.exportReadiness).toBe('Blocked');
    expect(s.panel.storyFacts()!.staleNote).toBe(FRESHNESS_STANDING.classification);
  });

  it('the Dataset Story and the review of a stale run recommend none of its products, on any scope', async () => {
    const s = await twoScans();
    s.landOnA(['a', 'b']);
    const inputs = () => {
      const f = s.panel.storyFacts()!;
      return { surfaceTier: f.surfaceTier, products: f.products, terrainExportReadiness: f.exportReadiness, terrainBasisNote: f.basisNote, terrainStaleNote: f.staleNote };
    };
    const current = buildScanStory(inputs());
    expect(current.bestFor.length).toBeGreaterThan(0);
    s.setClip('clip-1');
    const story = buildScanStory(inputs());
    expect(story.bestFor).toEqual([]);
    expect(story.useCaution).toEqual([]);
    expect(story.assessment).not.toBe('Good');
    expect(story.primaryLimiter).toBe(FRESHNESS_STANDING.clip);
    expect(story.nextStep).toMatch(/Run Analyse again/);
    for (const coverageMode of ['full', 'display-sample', 'sampled', 'resident-only'] as const) {
      const h = buildExportHealth({ ...inputs(), coverageMode });
      expect(h.blockers).toContain(FRESHNESS_STANDING.clip);
      const row = h.rows.find((r) => r.label === 'Terrain products')!;
      expect(row.value).toBe('Out of date');
      expect(row.restatesItem).toBeUndefined();
    }
  });
});

describe('the Terrain page Dataset Story follows the freshness gate', () => {
  const clipOn = { mode: 'keep-inside', fromFile: false, text: 'Clip on.' } as never;

  /** A panel wired as the host wires it: a stale change rebuilds the story from the live inputs and mounts it. */
  async function wired() {
    const stories: ReturnType<typeof buildScanStory>[] = [];
    const ref: { s?: Awaited<ReturnType<typeof twoScans>> } = {};
    const s = await twoScans({
      onStaleChange: () => {
        const f = ref.s!.panel.storyFacts();
        stories.push(buildScanStory({ surfaceTier: f?.surfaceTier, products: f?.products, terrainExportReadiness: f?.exportReadiness, terrainBasisNote: f?.basisNote, terrainStaleNote: f?.staleNote }));
        ref.s!.panel.setDatasetStory(null);
      },
    });
    ref.s = s;
    return { s, stories };
  }

  it('rebuilds the story on a clip move on the run\'s own scan, and again once the clip is put back', async () => {
    const { s, stories } = await wired();
    s.landOnA(['a']);
    expect(stories).toHaveLength(0);
    s.setClip('k1');
    s.panel.setClipScopeNote(clipOn);
    expect(stories).toHaveLength(1);
    expect(stories[0].bestFor).toEqual([]);
    expect(stories[0].primaryLimiter).toBe(FRESHNESS_STANDING.clip);
    // A second move under the same stale fact leaves the story as it is.
    s.setClip('k2');
    s.panel.setClipScopeNote(clipOn);
    expect(stories).toHaveLength(1);
    s.setClip('');
    s.panel.setClipScopeNote(null);
    expect(stories).toHaveLength(2);
    expect(stories[1].bestFor.length).toBeGreaterThan(0);
  });

  it('rebuilds the story after a class edit and after a coordinate system change on the active scan', async () => {
    const { s, stories } = await wired();
    s.landOnA(['a']);
    s.edit('a');
    noteClassEditOnPanel(s.panel, 'a', CLASS_EDIT_STALE_NOTICE);
    expect(stories).toHaveLength(1);
    expect(stories[0].bestFor).toEqual([]);
    expect(stories[0].primaryLimiter).toBe(FRESHNESS_STANDING.classification);
    const w = await wired();
    w.s.landOnA(['a']);
    w.s.moveFrame();
    w.s.panel.restateStaleNotice();
    expect(w.stories).toHaveLength(1);
    expect(w.stories[0].bestFor).toEqual([]);
    expect(w.stories[0].primaryLimiter).toBe(FRESHNESS_STANDING.frame);
  });
});

describe('a run made stale by a coordinate system change', () => {
  it('leaves its own coordinate system and datum out of the story facts, so the one in force is read', async () => {
    const s = await twoScans();
    s.landOnA(['a']);
    const fresh = s.panel.storyFacts()!;
    expect(fresh.crsKnown).toBe(true);
    expect(fresh.datumKnown).toBe(true);
    s.moveFrame();
    const stale = s.panel.storyFacts()!;
    expect(stale.staleNote).toBe(FRESHNESS_STANDING.frame);
    expect('crsKnown' in stale).toBe(false);
    expect('datumKnown' in stale).toBe(false);
    // A clip move keeps them: the frame the run used is still the one in force.
    const c = await twoScans();
    c.landOnA(['a']);
    c.setClip('k1');
    expect(c.panel.storyFacts()!.staleNote).toBe(FRESHNESS_STANDING.clip);
    expect(c.panel.storyFacts()!.crsKnown).toBe(true);
  });
});

describe('the stale caveat names the fact that stands now', () => {
  const clipOn = { mode: 'keep-inside', fromFile: false, text: 'Clip on.' } as never;

  it('turning the clip back off keeps a class-edit caveat while the result is still stale', async () => {
    const s = await twoScans();
    s.landOnA(['a', 'b']);
    s.setClip('k1');
    s.panel.setClipScopeNote(clipOn);
    expect(s.notice()).toBe(FRESHNESS_STANDING.clip);
    s.edit('b');
    noteClassEditOnPanel(s.panel, 'b', CLASS_EDIT_STALE_NOTICE);
    expect(s.notice()).toBe(CLASS_EDIT_STALE_NOTICE);
    s.setClip('');
    s.panel.setClipScopeNote(null);
    expect(s.panel.resultRef()!.fresh).toBe(false);
    expect(s.notice()).toBe(CLASS_EDIT_STALE_NOTICE);
  });

  it('a clip move after a class edit keeps the class-edit caveat', async () => {
    const s = await twoScans();
    s.landOnA(['a']);
    s.setClip('k1');
    s.panel.setClipScopeNote(clipOn);
    s.edit('a');
    noteClassEditOnPanel(s.panel, 'a', CLASS_EDIT_STALE_NOTICE);
    s.setClip('k2');
    s.panel.setClipScopeNote(clipOn);
    expect(s.notice()).toBe(CLASS_EDIT_STALE_NOTICE);
  });

  it('a clip changed while another scan is active is caveated when the run\'s scan is back', async () => {
    const s = await twoScans();
    s.landOnA(['a']);
    s.activate('b');
    s.panel.syncForeignScan();
    s.setClip('k1');
    s.panel.setClipScopeNote(clipOn);
    s.activate('a');
    s.panel.syncForeignScan();
    expect(s.panel.exportProductStatus('dem')).toEqual({ ready: false, reason: FRESHNESS_STANDING.clip });
    expect(s.notice()).toBe(FRESHNESS_STANDING.clip);
    // The clip put back while away: current again, and the caveat goes.
    s.activate('b');
    s.panel.syncForeignScan();
    s.setClip('');
    s.panel.setClipScopeNote(null);
    s.activate('a');
    s.panel.syncForeignScan();
    expect(s.panel.resultRef()!.fresh).toBe(true);
    expect(s.notice()).toBe('');
  });

  it('keeps a class-edit caveat set while away, and drops a refusal for the other scan', async () => {
    const s = await twoScans();
    s.landOnA(['a', 'b']);
    s.activate('b');
    s.panel.syncForeignScan();
    s.edit('b');
    noteClassEditOnPanel(s.panel, 'b', CLASS_EDIT_STALE_NOTICE);
    s.activate('a');
    s.panel.syncForeignScan();
    expect(s.notice()).toBe(CLASS_EDIT_STALE_NOTICE);
    // An export tried on B states the scan refusal; back on A the caveat names the class change.
    s.activate('b');
    s.panel.syncForeignScan();
    expect(s.panel.exportProductStatus('dem').ready).toBe(false);
    (s.panel as unknown as { _refuseForeignScanExport(): boolean })._refuseForeignScanExport();
    expect(s.notice()).toBe(FRESHNESS_REFUSALS.scan);
    s.activate('a');
    s.panel.syncForeignScan();
    expect(s.notice()).toBe(FRESHNESS_STANDING.classification);
  });
});

describe('the Feature candidates and Range frames follow the active scan', () => {
  it('re-key after a class edit on the active scan while another scan\'s result is held', async () => {
    const s = await twoScans();
    s.landOnA(['a']);
    s.activate('b');
    s.panel.setDatasetStory(null);
    await tick();
    const before = mounts.feature.length;
    expect(mounts.feature.at(-1)).toBe('b');
    s.edit('b');
    noteClassEditOnPanel(s.panel, 'b', CLASS_EDIT_STALE_NOTICE);
    await tick();
    expect(mounts.feature.length).toBe(before + 1);
    expect(mounts.feature.at(-1)).toBe('b');
    // No caveat lands on A's result.
    s.activate('a');
    expect(s.notice()).toBe('');
  });

  it('re-key on a layer switch', async () => {
    const s = await twoScans();
    await tick();
    expect(mounts.range.at(-1)).toBe('a');
    const internals = s.panel as unknown as { _featureScanId: string | null; _rangeLayerId: string | null };
    expect(internals._featureScanId).toBe('a');
    s.activate('b');
    // A layer switch reaches the panel through the Dataset Story refresh.
    s.panel.setDatasetStory(null);
    await tick();
    expect(internals._featureScanId).toBe('b');
    expect(mounts.feature.at(-1)).toBe('b');
    // B has no acquisition grid, so A's Range frames are taken down.
    expect(internals._rangeLayerId).toBeNull();
    s.activate('a');
    s.panel.setDatasetStory(null);
    await tick();
    expect(internals._featureScanId).toBe('a');
    expect(internals._rangeLayerId).toBe('a');
  });
});

describe('a coordinate system change named after another stale fact', () => {
  it('names the coordinate system and reads the one in force when only derived classes moved with the frame', async () => {
    const s = await twoScans();
    s.landOnA(['a', 'b']);
    s.moveFrameOverDerived('a');
    s.moveFrameOverDerived('b');
    const facts = s.panel.storyFacts()!;
    expect(facts.staleNote).toBe(FRESHNESS_STANDING.frame);
    expect('crsKnown' in facts).toBe(false);
    expect('datumKnown' in facts).toBe(false);
  });

  it('keeps the class change as the reason after a class edit, and still reads the coordinate system in force', async () => {
    const s = await twoScans();
    s.landOnA(['a']);
    s.edit('a');
    s.moveFrameOverDerived('a');
    const facts = s.panel.storyFacts()!;
    expect(facts.staleNote).toBe(FRESHNESS_STANDING.classification);
    expect('crsKnown' in facts).toBe(false);
    expect('datumKnown' in facts).toBe(false);
    // A class edit alone keeps the run's own frame facts.
    const c = await twoScans();
    c.landOnA(['a']);
    c.edit('a');
    expect(c.panel.storyFacts()!.crsKnown).toBe(true);
  });

  it('counts an edit on another scan the run read', async () => {
    const s = await twoScans();
    s.landOnA(['a', 'b']);
    s.edit('b');
    s.moveFrameOverDerived('a');
    expect(s.panel.storyFacts()!.staleNote).toBe(FRESHNESS_STANDING.classification);
  });

  it('counts an edit made after the gather and before the result landed', async () => {
    const s = await twoScans();
    const sources = { a: 0 };
    s.edit('a');
    s.panel.update(s.result, { targetId: 'a', crsRevision: 0, clipKey: '', sourceEpochs: sources });
    s.moveFrameOverDerived('a');
    expect(s.panel.storyFacts()!.staleNote).toBe(FRESHNESS_STANDING.classification);
  });

  it('rebuilds the story when the frame moves under a result already stale from a class edit', async () => {
    const stories: number[] = [];
    const s = await twoScans({ onStaleChange: () => { stories.push(1); } });
    s.landOnA(['a']);
    s.edit('a');
    s.panel.restateStaleNotice();
    expect(stories).toHaveLength(1);
    s.moveFrame();
    s.panel.restateStaleNotice();
    expect(stories).toHaveLength(2);
    expect('crsKnown' in s.panel.storyFacts()!).toBe(false);
  });

  it('rebuilds the story on every coordinate system change, not only the first', async () => {
    const stories: number[] = [];
    const s = await twoScans({ onStaleChange: () => { stories.push(1); } });
    s.landOnA(['a']);
    s.moveFrame();
    s.panel.restateStaleNotice();
    expect(stories).toHaveLength(1);
    s.moveFrame();
    s.panel.restateStaleNotice();
    expect(stories).toHaveLength(2);
    // A restate with nothing moved rebuilds nothing.
    s.panel.restateStaleNotice();
    expect(stories).toHaveLength(2);
  });

  it('reports the result stale on any fact, not only another scan', async () => {
    const s = await twoScans();
    s.landOnA(['a']);
    expect(s.panel.runIsStale()).toBe(false);
    s.setClip('k1');
    expect(s.panel.runIsStale()).toBe(true);
    expect(s.panel.runIsForOtherScan()).toBe(false);
    s.setClip('');
    expect(s.panel.runIsStale()).toBe(false);
    s.activate('b');
    expect(s.panel.runIsStale()).toBe(true);
  });

  it('gives the standing reason for a run on this scan that is out of date, and none for another scan', async () => {
    const s = await twoScans();
    expect(s.panel.runStaleReason()).toBeNull();
    s.landOnA(['a']);
    expect(s.panel.runStaleReason()).toBeNull();
    s.setClip('k1');
    expect(s.panel.runStaleReason()).toBe(FRESHNESS_STANDING.clip);
    s.setClip('');
    expect(s.panel.runStaleReason()).toBeNull();
    s.activate('b');
    expect(s.panel.runStaleReason()).toBeNull();
  });
});
