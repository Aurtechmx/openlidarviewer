/**
 * What the app says of the active loaded scan while a large streamed file is
 * open beside it.
 *
 * The coordinate system service describes the loaded scan then, so everything
 * a reader combines with it (points, classes, origin, extent, name) has to be
 * of that scan too. Each case compares the scan beside a stream with the same
 * scan alone.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
vi.mock('../src/ui/ResultFocus', () => ({ openResultFocus: () => {} }));
import { COLORADO_FEET, gridTile, installPage, openMixedScene, UTM31, UTM33, type MixedScene } from './support/mixedScene';
import { wireFrameChange } from '../src/app/classLegendRefresh';
import { createCompareDifference, type HeldDifference } from '../src/app/comparePair';
import { createInspectorCardRefreshers } from '../src/app/inspectorCardRefreshers';
import { floorPlanPositions } from '../src/app/floorPlanPositions';
import { createSessionLog } from '../src/app/sessionLog/sessionLog';
import { installSessionLogRecorder } from '../src/app/sessionLog/sessionLogRecorder';
import { terrainBlockReason } from '../src/app/terrainAnalysisRunner';
import { captureProvenance } from '../src/diagnostics/captureProvenance';
import type { CrsInfo } from '../src/io/crs';
import { markSourceDigestSettled } from '../src/io/sourceFiles';
import type { PointCloud } from '../src/model/PointCloud';
import { ProcessService } from '../src/process/ProcessService';
import { ClassificationEpochs } from '../src/render/measure/classificationEpoch';
import { analysisFreshnessBreach } from '../src/science/analysisFreshness';
import { ClassLegendPanel } from '../src/ui/ClassLegendPanel';

beforeAll(installPage);

/** What the stream declares beside a scan in EPSG:32633, in metres. */
const STREAMS: readonly (readonly [string, CrsInfo | undefined])[] = [
  ['another UTM zone', UTM31], ['US survey feet', COLORADO_FEET], ['no coordinate system', undefined],
];

const tile = (name: string, crs: CrsInfo | undefined, classes?: readonly number[], x = 500_000): PointCloud => gridTile(name, [x, 4_500_000, 100], crs, { n: 4, classes });

/** The class legend as the shell fills it: with the loaded scan's classes on open and on a press on its row, with the stream's when a stream opens. */
function studioOver(s: MixedScene) {
  const legend = new ClassLegendPanel();
  const fill = (codes: ArrayLike<number> | null | undefined, provenance?: string): void => {
    const counts = new Map<number, number>();
    for (const c of Array.from(codes ?? [])) counts.set(c, (counts.get(c) ?? 0) + 1);
    legend.setClasses(counts);
    if (provenance && provenance !== 'none') legend.syncProvenance(provenance);
  };
  return { studio: s.studio(legend), fill };
}

describe('Process Studio and the export permit of a terrain run', () => {
  const CLASSED = [2, 2, 5, 6];

  it.each(STREAMS)('describe the active loaded scan beside a stream that declares %s', (_, crs) => {
    const s = openMixedScene();
    const cloud = tile('a.las', UTM33, CLASSED);
    s.open(cloud);
    const { studio, fill } = studioOver(s);
    fill(cloud.classification, cloud.classificationProvenance);
    const alone = studio.facts()!;
    expect(alone).toMatchObject({ kind: 'static', coverage: 'full', pointCount: 16, classification: 'full', groundClassified: true, hasBuildingClass: true });
    // The legend describes the stream from here on, and takes its classes as they load.
    s.stream(crs);
    fill([]);
    expect(studio.facts()).toEqual(alone);
    fill([1, 1, 9]);
    expect(studio.facts()).toEqual(alone);
    s.closeStream();
    fill(cloud.classification, cloud.classificationProvenance);
    expect(studio.facts()).toEqual(alone);
  });

  it('keep the permit a terrain run was given before the stream opened', () => {
    const s = openMixedScene();
    const cloud = tile('a.las', UTM33, CLASSED);
    s.open(cloud);
    const { studio, fill } = studioOver(s);
    fill(cloud.classification, cloud.classificationProvenance);
    const token = ProcessService.fromFacts([studio.facts()!]).authorize('dtm');
    expect(token).not.toBeNull();
    s.stream(COLORADO_FEET);
    fill([1]);
    expect(ProcessService.fromFacts([studio.facts()!]).verifyAuthorization(token, 'dtm')).toEqual({ ok: true });
  });

  it('state derived and filled classes of the loaded scan as alone', () => {
    const s = openMixedScene();
    const derived = tile('a.las', UTM33), filled = tile('b.las', UTM33, [2, 1], 500_050);
    derived.attachDerivedClassification(new Uint8Array(16).fill(2), 'm@1');
    filled.attachDerivedClassification(new Uint8Array(16).fill(2), 'm@1', { filled: true });
    for (const [cloud, provenance, more] of [[derived, 'derived', {}], [filled, 'filled', { classesFilled: 'filled' }]] as const) {
      s.open(cloud);
      const { studio, fill } = studioOver(s);
      fill(cloud.classification, provenance);
      const alone = studio.facts()!;
      expect(alone).toMatchObject({ classificationProvenance: 'derived', ...more });
      s.stream(UTM31);
      fill([]);
      expect(studio.facts()).toEqual(alone);
      s.closeStream();
    }
  });

  it('follow a press on the row of another loaded scan', () => {
    const facts = (withStream: boolean) => {
      const s = openMixedScene();
      const a = tile('a.las', UTM33, CLASSED), b = tile('b.las', COLORADO_FEET, [1, 2], 3_000_000);
      const ids = [s.open(a), s.open(b)];
      const { studio, fill } = studioOver(s);
      if (withStream) s.stream(UTM31);
      return ids.map((id, i) => { s.activate(id); fill(i ? b.classification : a.classification, 'source'); if (withStream) fill([9]); return studio.facts(); });
    };
    expect(facts(true)).toEqual(facts(false));
  });

  it('describe the stream once no loaded scan is left', () => {
    const over = (s: MixedScene) => { const { studio, fill } = studioOver(s); fill([1]); return studio.facts(); };
    const s = openMixedScene();
    const a = s.open(tile('a.las', UTM33, CLASSED));
    s.stream(COLORADO_FEET);
    s.remove(a);
    const alone = openMixedScene();
    alone.stream(COLORADO_FEET);
    expect(over(s)).toEqual(over(alone));
    expect(over(s)).toMatchObject({ kind: 'streaming', coverage: 'resident-only', pointCount: 9_000_000 });
  });
});

describe('the capture type', () => {
  afterEach(() => { captureProvenance.clear(); });
  /** 500,000 returns in the file over 57 by 57 units: a drone survey in metres, a denser and smaller scan in feet. */
  const dense = (name: string, crs: CrsInfo | undefined, x = 500_000): PointCloud =>
    Object.defineProperty(gridTile(name, [x, 4_500_000, 100], crs, { n: 20, step: 3 }), 'declaredPointCount', { value: 500_000 });

  /** The Provenance card over one scene, filled as the shell fills it, with what it shows. */
  function cardOver(s: MixedScene) {
    let shown: string | null = null;
    const inspector = {
      setProvenance: (f: { label: string; signals: readonly string[] }) => { shown = [f.label, ...f.signals].join('\n'); }, clearProvenance: () => { shown = null; },
      setDatasetIntelligence: () => {}, clearDatasetIntelligence: () => {},
    } as never;
    const cards = createInspectorCardRefreshers(inspector, () => s.crs.context(), undefined, () => s.streamCrs.context());
    return {
      shown: () => shown,
      /** Open a scan, which the route then reads as `verdict`. */
      open: (cloud: PointCloud, verdict: 'object' | 'terrain'): string => { const id = s.open(cloud); cards.refreshProvenance(cloud, id); captureProvenance.setVerdict(verdict, id); return id; },
      press: (id: string): void => { s.activate(id); cards.refreshProvenance(s.viewer.getCloud(id)!, id); },
      stream: (crs: CrsInfo | undefined): void => { cards.refreshProvenanceFromStreaming(s.stream(crs) as never); },
      setCrs: (epsg: number): void => { s.frameChanges.length = 0; s.setCrs(epsg); for (const source of s.frameChanges) cards.refreshProvenanceForFrame(source); },
    };
  }
  const capture = async (s: MixedScene) => (await s.report()).provenance;

  it.each(STREAMS)('in the report of the active loaded scan is its own beside a stream that declares %s', async (_, crs) => {
    const s = openMixedScene(), card = cardOver(s);
    const a = card.open(dense('a.las', UTM33), 'object');
    const alone = await capture(s);
    expect(alone).toMatchObject({ label: 'Capture method not determined' });
    card.stream(crs);
    expect(await capture(s)).toEqual(alone);
    expect(captureProvenance.verdict(a)).toBe('object');
    // Another stream takes the place of the first.
    card.stream(UTM31);
    expect(await capture(s)).toEqual(alone);
    // Its card shows the stream, without the shape the route read in the loaded scan.
    const beside = card.shown();
    captureProvenance.setVerdict('object', a);
    expect(card.shown()).toBe(beside);
    captureProvenance.clear();
    const t = openMixedScene(), other = cardOver(t);
    other.stream(UTM31);
    expect(beside).toBe(other.shown());
  });

  it('is read again when the system of the loaded scan is set by hand beside a stream', async () => {
    const withStream = async (open: boolean) => {
      captureProvenance.clear();
      const s = openMixedScene(), card = cardOver(s);
      card.open(dense('a.las', UTM33), 'terrain');
      if (open) card.stream(UTM31);
      const before = await capture(s), shown = card.shown();
      card.setCrs(2277);
      if (open) expect(card.shown()).toBe(shown);
      return { before, after: await capture(s) };
    };
    const alone = await withStream(false);
    expect(alone.after).not.toEqual(alone.before);
    expect(await withStream(true)).toEqual(alone);
  });

  it('follows a press on a row, the removal of a scan and the close of the stream', async () => {
    const s = openMixedScene(), card = cardOver(s);
    const a = card.open(dense('a.las', UTM33), 'terrain');
    const ofA = await capture(s), shownA = card.shown();
    const b = card.open(dense('b.las', COLORADO_FEET, 3_000_000), 'object');
    const ofB = await capture(s), shownB = card.shown();
    expect(ofB).not.toEqual(ofA);
    card.stream(UTM31);
    const shownT = card.shown();
    expect(await capture(s)).toEqual(ofB);
    card.press(a);
    expect([await capture(s), card.shown()]).toEqual([ofA, shownA]);
    // The scan that is not active goes: nothing is said of the active one.
    s.remove(b);
    captureProvenance.clearIf(b);
    expect([await capture(s), card.shown()]).toEqual([ofA, shownA]);
    card.stream(COLORADO_FEET);
    expect(card.shown()).not.toBe(shownA);
    // The stream closes and the loaded scan stays.
    s.closeStream();
    captureProvenance.streamClosed(s.scans.activeId);
    expect([await capture(s), card.shown()]).toEqual([ofA, shownA]);
    expect([shownB, shownT]).not.toContain(null);
  });

  it('is that of the stream once the last loaded scan is removed', () => {
    const s = openMixedScene(), card = cardOver(s);
    const a = card.open(dense('a.las', UTM33), 'object');
    card.stream(UTM31);
    const shown = card.shown();
    s.remove(a);
    captureProvenance.clearIf(a);
    expect(card.shown()).toBe(shown);
    expect(captureProvenance.verdict(null)).toBeNull();
    expect(captureProvenance.ownedBy(a)).toBe(false);
    expect(captureProvenance.ownedBy(null)).toBe(true);
  });

  it('is not that of a scan which left the scene when a stream took its place, once that stream closes', () => {
    const s = openMixedScene(), card = cardOver(s);
    const a = card.open(dense('a.las', UTM33), 'object');
    card.stream(UTM31);
    const shown = card.shown();
    // A COPC, EPT or 3D Tiles stream takes the loaded scans out of the scene.
    s.remove(a);
    s.closeStream();
    captureProvenance.streamClosed(s.scans.activeId);
    expect(card.shown()).toBe(shown);
    expect(captureProvenance.ownedBy(a)).toBe(false);
  });
});

describe('a terrain run, the route and the floor plan', () => {
  const node = tile('stream.las', UTM31, undefined, 400_000).positions;
  const HIDDEN = 'The open scan is hidden. Show it in Data, then run terrain analysis.', LOCKED = 'The open scan is locked out of picking. Unlock it in Data, then run terrain analysis.';
  const reason = (s: MixedScene): string | null => terrainBlockReason(s.viewer, s.scans.activeCloud(), s.crs);

  it.each(STREAMS)('read no point of a stream that declares %s while the loaded scan is hidden or locked', (_, crs) => {
    const s = openMixedScene();
    const cloud = tile('a.las', UTM33), a = s.open(cloud);
    s.stream(crs, undefined, { node });
    const shown = s.viewer.gatherTerrainPositions()!;
    expect([shown.totalPoints, shown.residentOnly, reason(s)]).toEqual([16, false, null]);
    for (const [away, back, why] of [
      [() => s.viewer.setCloudVisible(a, false), () => s.viewer.setCloudVisible(a, true), HIDDEN],
      [() => s.viewer.setCloudLocked(a, true), () => s.viewer.setCloudLocked(a, false), LOCKED],
    ] as const) {
      away();
      expect(s.viewer.gatherTerrainPositions()).toBeNull();
      expect(s.viewer.gatherReads((s.viewer.streamingCloud as { readonly id: string }).id)).toBe(false);
      expect(reason(s)).toBe(why);
      const snapshot = { positions: new Float32Array(3) };
      expect(floorPlanPositions(s.viewer, snapshot, 1000)).toBe(snapshot.positions);
      back();
    }
    expect(s.viewer.gatherTerrainPositions()!.positions).toEqual(shown.positions);
  });

  it('name the reason of loaded scans that cannot be combined, as without the stream', () => {
    const reasons = (withStream: boolean) => {
      const s = openMixedScene();
      s.open(tile('a.las', undefined));
      s.open(tile('b.las', undefined, undefined, 3_000_000));
      if (withStream) s.stream(UTM31, undefined, { node });
      return [reason(s), s.viewer.gatherTerrainPositions()];
    };
    const alone = reasons(false);
    expect(alone).toEqual([expect.any(String), null]);
    expect(reasons(true)).toEqual(alone);
  });

  it('read the stream once it is open alone', () => {
    const s = openMixedScene();
    const a = s.open(tile('a.las', UTM33));
    s.stream(UTM31, undefined, { node });
    s.remove(a);
    expect(s.viewer.gatherTerrainPositions()).toMatchObject({ totalPoints: 16, residentOnly: true });
    expect(reason(s)).toBeNull();
  });
});

describe('the results of the loaded scans', () => {
  /** A terrain run, derived classes and a comparison of the loaded scans, and the session log, wired as in main.ts. */
  function results(s: MixedScene, a: string, b: string) {
    Object.assign(s.viewer, { _classEpochs: new ClassificationEpochs() });
    const { viewer, crs } = s, reached = new Set<string>(), layers = new Set<() => void>(), slot: { lastDifference: HeldDifference | null } = { lastDifference: null };
    const log = createSessionLog();
    installSessionLogRecorder({
      log, crs, doc: { addEventListener: () => {}, removeEventListener: () => {} } as unknown as Document,
      scans: {
        clouds: () => viewer.clouds(), getCloud: (id) => viewer.getCloud(id), get streamingCloud() { return viewer.streamingCloud ?? null; },
        onActiveChange: () => () => {}, onLayersChange: (fn) => { layers.add(fn); return () => {}; }, activeName: () => s.scans.activeCloud()?.name ?? viewer.streamingCloud?.name ?? null,
      },
    });
    wireFrameChange({
      crsService: crs, onResolved: () => {}, cancelFullCloudGrade: () => {}, gradedCrs: () => s.streamCrs.current(),
      invalidate: () => viewer.invalidateDerivedClassificationsForFrame(), clearTerrainCache: () => { reached.add('the terrain cache'); },
      noteStale: () => { reached.add('the notice of derived classes'); }, restate: () => { reached.add('the notice of the frame'); }, endLabRuns: () => { reached.add('the runs over the terrain'); },
    });
    const compared = createCompareDifference({
      slot, ids: () => viewer.clouds(), selection: () => ({ before: a, after: b }), lookup: (id) => viewer.getCloud(id), stableIdFor: s.stableIdFor,
      inputKeyFor: (id) => { const c = viewer.getCloud(id)!; return JSON.stringify([crs.resolveFor({ name: c.name, detected: c.metadata?.crs ?? undefined, source: 'las-vlr' }), viewer.classificationEpoch(id)]); },
      setDifferenceAvailable: () => {}, setCompareResult: () => { reached.add('the comparison'); },
    });
    crs.subscribe(() => compared.dropStale());
    compared.begin([a, b], viewer.getCloud(a), viewer.getCloud(b));
    compared.hold({ stem: 'difference', asc: () => '' });
    const id = s.scans.activeId!, run = { targetId: id, classificationEpoch: viewer.classificationEpoch(id), crsRevision: crs.crsRevision(), coverageMode: 'full' } as const;
    return {
      /** What was marked out of date, stopped or cleared so far. */
      reached: () => [
        ...reached, ...(slot.lastDifference ? [] : ['the difference to download']), ...viewer.clouds().filter((i) => viewer.getCloud(i)!.derivedClassificationFrameInvalid).map((i) => `the derived classes of ${viewer.getCloud(i)!.name}`),
        ...(analysisFreshnessBreach(run, { targetId: s.scans.activeId, classificationEpoch: viewer.classificationEpoch(id), crsRevision: crs.crsRevision() }, (x, y) => x !== null && x === y) ? ['the terrain result'] : []),
      ],
      log: () => { for (const fn of layers) fn(); return log.entries().map((e) => e.text); },
    };
  }

  it.each(STREAMS)('and the session log are left alone by a stream that declares %s', (_, crs) => {
    const s = openMixedScene();
    const first = tile('a.las', UTM33), b = s.open(tile('b.las', UTM33, undefined, 500_050)), a = s.open(first);
    first.attachDerivedClassification(new Uint8Array(16).fill(2), 'm@1');
    const work = results(s, a, b);
    const before = work.log();
    const seen: Record<string, readonly string[]> = {}, file = new File([new Uint8Array([7])], 'stream.las'), sha = 'c'.repeat(64);
    s.stored.set(`sha256:${sha}`, { epsg: 2277, kind: 'projected', updatedAt: 1 });
    s.stream(crs, undefined, { file });
    seen.opened = work.reached();
    const opened = work.log().slice(before.length);
    markSourceDigestSettled(file, sha);
    seen['its own system found'] = work.reached();
    s.stream(COLORADO_FEET, undefined, { name: 'other.las' });
    seen.replaced = work.reached();
    s.closeStream();
    seen.closed = work.reached();
    expect(Object.entries(seen).filter(([, marked]) => marked.length > 0)).toEqual([]);
    expect(opened).toEqual(['Opened stream.las']);
    expect(work.log().slice(before.length)).toEqual(['Opened stream.las', 'Closed stream.las']);
    // A system set by hand on the scan itself reaches all of it.
    s.setCrs(32634);
    expect(new Set(work.reached())).toEqual(new Set([
      'the terrain cache', 'the notice of derived classes', 'the notice of the frame', 'the runs over the terrain', 'the comparison', 'the difference to download', 'the derived classes of a.las', 'the terrain result',
    ]));
  });

  it('the session log names the system of the stream once the last loaded scan is removed', () => {
    const s = openMixedScene();
    const b = s.open(tile('b.las', UTM33, undefined, 500_050)), a = s.open(tile('a.las', UTM33));
    s.stream(UTM31);
    const work = results(s, a, b), before = work.log();
    s.remove(b);
    s.remove(a);
    expect(work.log().slice(before.length)).toEqual(expect.arrayContaining(['CRS: WGS 84 / UTM zone 31N (EPSG:32631), from the LAS header']));
  });
});
