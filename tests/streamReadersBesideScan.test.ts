/**
 * What is shown about a large streamed file while loaded scans are open beside
 * it: the state strip, the colour bar, the scan report, the full-cloud grade,
 * the Provenance card and the measurements taken on it.
 *
 * The coordinate system service describes the active loaded scan then, so each
 * of these reads the stream's own resolved system: the one its header states,
 * or the one stored for that file. Which loaded scan is active changes none of
 * them.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
vi.mock('../src/ui/ResultFocus', () => ({ openResultFocus: () => {} }));
import type { FakeEl } from './support/measurePanelDom';
import { COLORADO_FEET, gridTile, installPage, openMixedScene, UTM31, UTM33, type MixedScene } from './support/mixedScene';
import { createInspectorCardRefreshers } from '../src/app/inspectorCardRefreshers';
import { mountStateStrip } from '../src/app/stateStrip/stateStripMount';
import { createStreamingUiCoordinator } from '../src/app/streamingUiCoordinator';
import { wireFrameChange } from '../src/app/classLegendRefresh';
import { streamRecordOf } from '../src/io/previewRecord';
import { captureProvenance } from '../src/diagnostics/captureProvenance';
import { keyForSourceSha256 } from '../src/geo/CrsService';
import { verticalMetresPerUnit, type SpatialContext } from '../src/geo/SpatialContext';
import type { CrsInfo } from '../src/io/crs';
import { markSourceDigestSettled } from '../src/io/sourceFiles';
import type { PointCloud } from '../src/model/PointCloud';
import type { MeasureUnitFrame } from '../src/render/measure/types';

const tile = (name: string, crs: CrsInfo | undefined, x = 500_000): PointCloud => gridTile(name, [x, 4_500_000, 100], crs, { n: 3 });
let bytes = 0;
const fileNamed = (name: string): File => new File([new Uint8Array([bytes++])], name);

/** What the stream declares, and the system, unit and height label the strip gives it when it is open alone. */
const STREAMS: readonly (readonly [string, CrsInfo | undefined, string])[] = [
  ['another UTM zone', UTM31, 'WGS 84 / UTM zone 31N · metres'],
  ['US survey feet', COLORADO_FEET, 'NAD83(2011) / Colorado North (ftUS) · US survey ft'],
  ['no coordinate system', undefined, 'CRS unknown · unknown'],
];

beforeAll(() => {
  installPage();
  Object.assign(document, { documentElement: { style: { removeProperty: () => {} } }, querySelectorAll: () => [] });
});

/** The strip as the workspace shell mounts it, over one scene. */
function strip(s: MixedScene) {
  const active = new Set<() => void>(), studio = s.studio({ presentCodes: () => [], classificationIsDerived: () => false });
  const m = mountStateStrip({
    crs: s.streamCrs, streamingName: () => (s.viewer.streamingCloud as { name?: string } | null)?.name, activeCloudName: () => s.scans.activeCloud()?.name,
    onActiveChange: (fn) => { active.add(fn); return () => { active.delete(fn); }; },
    studio: { state: () => ({ facts: studio.facts() }), subscribe: () => () => {} }, results: null, hasScan: () => true, open: () => {},
  });
  const item = (id: string): string => (m.element as unknown as FakeEl).querySelector(`.olv-ss-${id}`)?.querySelector('.olv-ss-text')?.textContent ?? '';
  return { mount: m, read: () => ({ name: item('dataset'), crs: item('crs'), vertical: item('vertical'), basis: item('basis') }) };
}
/** The strip of a scene that holds the stream alone. */
function aloneStrip(crs: CrsInfo | undefined) {
  const s = openMixedScene();
  s.stream(crs);
  const st = strip(s), out = st.read();
  st.mount.dispose();
  return out;
}

describe('the state strip names the stream and gives the system of the stream', () => {
  it.each(STREAMS)('that declares %s', (_, crs, text) => {
    const alone = aloneStrip(crs);
    expect(alone).toMatchObject({ name: 'stream.las', crs: text, basis: 'Currently loaded points' });
    const s = openMixedScene();
    const a = s.open(tile('a.las', UTM33)), b = s.open(tile('b.las', COLORADO_FEET, 3_000_000));
    const st = strip(s);
    expect(st.read()).toMatchObject({ name: 'b.las', basis: 'Full dataset' });
    s.stream(crs);
    expect(st.read()).toEqual(alone);
    for (const id of [a, b]) {
      s.activate(id);
      expect(st.read()).toEqual(alone);
    }
    st.mount.dispose();
  });

  it('follows a system set by hand on the active scan only for that scan', () => {
    const s = openMixedScene();
    s.open(tile('a.las', UTM33));
    s.stream(UTM31);
    const st = strip(s), before = st.read();
    s.setCrs(32634);
    expect(s.crs.current()?.epsg).toBe(32634);
    expect(st.read()).toEqual(before);
    s.closeStream();
    expect(st.read()).toMatchObject({ name: 'a.las', crs: s.crs.context().crsName + ' · metres' });
    st.mount.dispose();
  });

  it('takes the system stored for the stream once the check of its file is done', () => {
    const s = openMixedScene();
    s.open(tile('a.las', UTM33));
    const file = fileNamed('stream.las'), sha = 'e'.repeat(64);
    s.stored.set(keyForSourceSha256(sha), { epsg: 32635, kind: 'projected', updatedAt: 1 });
    s.stream(UTM31, undefined, { file });
    const st = strip(s);
    expect(st.read().crs).toBe('WGS 84 / UTM zone 31N · metres');
    markSourceDigestSettled(file, sha);
    expect(st.read().crs).toContain('EPSG:32635');
    expect(s.crs.current()?.epsg).toBe(32633);
    st.mount.dispose();
  });

  it('stays on the stream when the last loaded scan is removed', () => {
    const s = openMixedScene();
    const a = s.open(tile('a.las', UTM33));
    s.stream(COLORADO_FEET);
    const st = strip(s), beside = st.read();
    s.remove(a);
    expect(st.read()).toEqual(beside);
    expect(st.read()).toEqual(aloneStrip(COLORADO_FEET));
    st.mount.dispose();
  });
});

describe('the full-cloud grade reads the system of the stream', () => {
  it.each(STREAMS)('that declares %s, whichever loaded scan is active', async (_, crs) => {
    const s = openMixedScene();
    const a = s.open(tile('a.las', UTM33));
    s.open(tile('b.las', COLORADO_FEET, 3_000_000));
    s.stream(crs);
    s.activate(a);
    const given: SpatialContext[] = [];
    const ui = createStreamingUiCoordinator({
      renderer: {} as never, isPhone: () => false, getViewer: () => s.viewer, debug: false, createPanel: () => ({}) as never,
      gradeContext: () => s.streamCrs.context(),
      loadGrade: async () => ({ runFullCloudGrade: async (d) => { given.push(d.context); } }),
    });
    await ui.runGrade();
    const alone = openMixedScene();
    alone.stream(crs);
    expect(given).toEqual([alone.crs.context()]);
  });
});

describe('a running full-cloud grade of the stream', () => {
  /** Start the grade over one scene, with the frame change wired as in main.ts. */
  async function running(s: MixedScene) {
    let given: AbortSignal | undefined;
    const ui = createStreamingUiCoordinator({
      renderer: {} as never, isPhone: () => false, getViewer: () => s.viewer, debug: false, createPanel: () => ({}) as never,
      gradeContext: () => s.streamCrs.context(),
      loadGrade: async () => ({ runFullCloudGrade: (d) => { given = d.signal; return new Promise<void>(() => {}); } }),
    });
    wireFrameChange({
      crsService: s.crs, onResolved: () => {}, cancelFullCloudGrade: () => ui.cancelGrade(), gradedCrs: () => s.streamCrs.current(),
      invalidate: () => [], clearTerrainCache: () => {}, noteStale: () => {},
    });
    void ui.runGrade();
    await vi.waitFor(() => expect(given).toBeDefined());
    return { cancelled: () => given!.aborted };
  }

  it.each(STREAMS)('that declares %s goes on through what changes for the loaded scans', async (_, crs) => {
    const s = openMixedScene();
    const a = s.open(tile('a.las', UTM33)), b = s.open(tile('b.las', COLORADO_FEET, 3_000_000));
    const file = fileNamed('stream.las');
    s.stream(crs, undefined, { file });
    const grade = await running(s), after: Record<string, boolean> = {};
    s.activate(a);
    after['another row pressed'] = grade.cancelled();
    s.setCrs(32634);
    after['a system set by hand'] = grade.cancelled();
    s.useDetected();
    after['the detected system taken back'] = grade.cancelled();
    s.remove(b);
    after['a scan removed'] = grade.cancelled();
    markSourceDigestSettled(file, 'a'.repeat(64));
    after['the check of the file done'] = grade.cancelled();
    s.remove(a);
    after['the last scan removed'] = grade.cancelled();
    expect(Object.entries(after).filter(([, cancelled]) => cancelled)).toEqual([]);
    // The grade is measured in the stream's own system, so a change of that system cancels it.
    s.setCrs(32635);
    expect(grade.cancelled()).toBe(true);
  });

  it('is cancelled when the system stored for the stream is found', async () => {
    const s = openMixedScene();
    s.open(tile('a.las', UTM33));
    const file = fileNamed('stream.las'), sha = 'b'.repeat(64);
    s.stored.set(keyForSourceSha256(sha), { epsg: 2277, kind: 'projected', updatedAt: 1 });
    s.stream(UTM31, undefined, { file });
    const grade = await running(s);
    markSourceDigestSettled(file, sha);
    expect(grade.cancelled()).toBe(true);
    expect(s.crs.current()?.epsg).toBe(32633);
  });

  it('is cancelled by a system set by hand on a stream that is open alone', async () => {
    const s = openMixedScene();
    s.stream(UTM31);
    const grade = await running(s);
    s.setCrs(32631);
    expect(grade.cancelled()).toBe(true);
  });
});

describe('the colour bar is read in the height unit of the stream', () => {
  it('while a scan in metres is active beside a stream in feet, and the other way round', () => {
    const unit = (s: MixedScene) => verticalMetresPerUnit(s.streamCrs.context(), 'horizontal-when-known');
    const s = openMixedScene();
    const metres = s.open(tile('a.las', UTM33)), feet = s.open(tile('b.las', COLORADO_FEET, 3_000_000));
    s.stream(COLORADO_FEET);
    s.activate(metres);
    expect(unit(s)).toBeCloseTo(0.3048006, 7);
    s.stream(UTM31);
    s.activate(feet);
    expect(unit(s)).toBe(1);
    s.stream(undefined);
    expect(unit(s)).toBeUndefined();
    s.closeStream();
    expect(unit(s)).toBeCloseTo(0.3048006, 7);
  });
});

describe('the Provenance card of the stream', () => {
  /** The cards over one scene, with a reading of the density they last classified. */
  function cards(s: MixedScene) {
    const seen: (number | undefined)[] = [];
    const inspector = { setProvenance: () => {}, clearProvenance: () => {}, setDatasetIntelligence: () => {}, clearDatasetIntelligence: () => {} } as never;
    const c = createInspectorCardRefreshers(inspector, () => s.crs.context(), undefined, () => s.streamCrs.context());
    const store = captureProvenance.setScan.bind(captureProvenance), again = captureProvenance.setSignals.bind(captureProvenance);
    captureProvenance.setScan = (scan) => { seen.push(scan?.signals.densityPerSqM); store(scan); };
    captureProvenance.setSignals = (signals) => { seen.push(signals.densityPerSqM); again(signals); };
    return { c, last: () => seen[seen.length - 1], done: () => { captureProvenance.setScan = store; captureProvenance.setSignals = again; captureProvenance.clear(); } };
  }

  it.each(STREAMS)('that declares %s measures its density in its own unit', (_, crs) => {
    const s = openMixedScene();
    s.open(tile('a.las', UTM33));
    s.open(tile('b.las', undefined, 3_000_000));
    const cloud = s.stream(crs) as never;
    const { c, last, done } = cards(s);
    c.refreshProvenanceFromStreaming(cloud);
    // 9,000,000 points on 100 by 100 units.
    const metres = crs?.linearUnitToMetres;
    if (metres === undefined) expect(last()).toBeUndefined(); else expect(last()).toBeCloseTo(900 / metres ** 2, 6);
    const own = last();
    // A change of the active loaded scan's frame is not about the stream.
    s.setCrs(32634);
    c.refreshProvenanceForFrame(s.scans.activeCloud()!);
    expect(last()).toBe(own);
    // The stream's own is.
    c.refreshProvenanceForFrame(cloud);
    expect(last()).toBe(own);
    done();
  });
});

describe('a measurement on the stream', () => {
  it('is read in the system stored for the stream', () => {
    const s = openMixedScene();
    s.open(tile('a.las', UTM33));
    const file = fileNamed('stream.las'), sha = 'f'.repeat(64);
    // The header states metres; the file was set to US survey feet before.
    s.stored.set(keyForSourceSha256(sha), { epsg: 2277, kind: 'projected', updatedAt: 1 });
    markSourceDigestSettled(file, sha);
    const cloud = s.stream(UTM31, undefined, { file });
    const frame = (s.measure as unknown as { _unitResolver(layer: string): MeasureUnitFrame | null })._unitResolver(streamRecordOf(cloud)!.layerId!);
    expect(frame?.projectedEpsg).toBe(2277);
    expect(frame?.unitToMetres).toBeCloseTo(1200 / 3937, 12);
  });
});

/**
 * main.ts gives each of these readers the stream's own reads. It writes each
 * call on one line, so the test looks for those lines.
 */
describe('the wiring in main.ts', () => {
  const main = readFileSync(join(process.cwd(), 'src/main.ts'), 'utf8');
  it.each([
    ['the reads themselves, made before anything subscribes', 'const crsService = new CrsService(), streamCrs = streamCrsReads(crsService, () => (scans.activeCloud() ? viewer?.streamingCloud : null));'],
    ['the full-cloud grade', 'gradeContext: () => streamCrs.context(),'],
    ['what cancels the grade', 'cancelFullCloudGrade: () => streamingUi.cancelGrade(), gradedCrs: () => streamCrs.current(),'],
    ['the colour bar', 'const ctx = streamCrs.context();'],
    ['the scan report after a class filter', 'runStreamingModules(cloud, streamCrs.context(), classLegendPanel.getVisibility().isFiltered()),'],
    ['the scan report on open', 'runStreamingModules: (cloud, classFilterActive) => runStreamingModules(cloud, streamCrs.context(), classFilterActive),'],
    ['the state strip', 'hasScan, crsService, stripCrs: streamCrs,'],
    ['the Provenance card', '() => !!analysePanel?.runStaleReason(), () => streamCrs.context());'],
  ])('%s', (_, line) => {
    expect(main.split(line)).toHaveLength(2);
  });
});
