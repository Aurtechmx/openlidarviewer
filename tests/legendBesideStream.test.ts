/**
 * The Classes legend and the Scan report with a large streamed file open
 * beside loaded scans.
 *
 * Each of them describes one scan: the stream once it opens, a loaded scan
 * after a press on its row or a classify run on it. The classes of the
 * stream's nodes reach the legend only while it describes the stream, and a
 * class edit of a loaded scan only while it describes that scan. The report
 * follows the legend, whose filter scopes it.
 *
 * The hooks are run from the text of main.ts, over the real panel, the real
 * tally of the stream and the real refresh of a pressed row.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
vi.mock('../src/ui/ResultFocus', () => ({ openResultFocus: () => {} }));
import { byClass, FakeEl } from './support/measurePanelDom';
import { gridTile, installPage, openMixedScene, UTM31, UTM33 } from './support/mixedScene';
import * as legendRefresh from '../src/app/classLegendRefresh';
import { classCountSampleOf, legendProvenance, seedClassLegend } from '../src/app/classLegendRefresh';
import { refreshActiveLayerSurfaces } from '../src/app/ScanService';
import * as streamBesideText from '../src/app/streamBesideText';
import { createStreamingClassLedger } from '../src/app/streamingClassLedger';
import { openLocalHeavyLas } from '../src/app/openLocalHeavyLas';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import type { PointCloud } from '../src/model/PointCloud';
import { ClassLegendPanel, type ClassCountSample } from '../src/ui/ClassLegendPanel';
import { counting, lasBytes, makeDeps, makeEnv, spyFile } from './support/heavyLasFakes';

beforeAll(() => {
  installPage();
  (globalThis as unknown as { document: Record<string, unknown> }).document.createDocumentFragment = () => new FakeEl('#fragment');
});

const main = readFileSync(join(process.cwd(), 'src/main.ts'), 'utf8');
/** What main.ts runs between `head` and the first `end` after it. */
function body(head: string, end: string): string {
  const from = main.indexOf(head);
  expect(from, head).toBeGreaterThan(0);
  return main.slice(from + head.length, main.indexOf(end, from));
}

/** The shell's legend, report and hooks over one scene. */
function shell() {
  const s = openMixedScene(), legend = new ClassLegendPanel(), tally = createStreamingClassLedger(), none = (): void => {};
  let report = '';
  const refreshClassLegend = (classes?: ArrayLike<number>, sample?: ClassCountSample, provenance?: string): void => seedClassLegend(legend, classes, sample, provenance);
  const env: Record<string, unknown> = {
    ...legendRefresh, viewer: s.viewer, v: s.viewer, scans: s.scans, runtime: { streamingClasses: tally }, classLegendPanel: legend, refreshClassLegend,
    syncInspectClassScope: none, syncColorModeForActive: none, reclassifyUi: null, analysePanel: null, terrainRunner: { abortAndClearCache: none },
    processStudio: { refresh: none, refreshOnClassCodes: none }, exportPanel: { refresh: none }, inspectorCards: { refreshTerrainFreshness: none },
    inspector: { setReport: (rows: string) => { report = rows; }, compareDifference: { dropStale: none } },
    lastStreamingReportCloud: { name: 'stream.las' }, streamCrs: s.streamCrs, currentClassScope: () => null,
    runModules: (c: PointCloud) => `report of ${c.name}`, runStreamingModules: (c: { name: string }) => `report of ${c.name}`,
  };
  Object.assign(s.viewer, { isStreamingActive: () => !!s.viewer.streamingCloud });
  const hook = (text: string, ...args: string[]) => (...given: unknown[]): void => {
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    (new Function(...Object.keys(env), ...args, text) as (...a: unknown[]) => void)(...Object.values(env), ...given);
  };
  const refreshScopedReport = hook(body('function refreshScopedReport(): void {', '\n}\n'));
  env.refreshScopedReport = refreshScopedReport;
  const node = hook(body('viewer.onStreamingNodeClasses = (nodeId, classes) => {', '\n  };'), 'nodeId', 'classes');
  const edited = hook(body('v.onClassificationEdited = (id) => {', '}; // the Scan Report'), 'id');
  const press = (id: string): void => {
    s.activate(id);
    refreshActiveLayerSurfaces<PointCloud>({
      refreshCrs: none, refreshProvenance: none, refreshDatasetIntelligence: none, refreshClassLegend, syncColorMode: none, setDetail: none, refreshDatasetStory: none,
      setReport: (c) => { report = `report of ${c.name}`; },
    }, s.viewer.getCloud(id)!, id);
  };
  return {
    s, legend, tally, press, edited, refreshScopedReport, report: () => report,
    /** Open a scan as `openScan.ts` does: the legend and the report are its own. */
    open(name: string, classes?: readonly number[], x = 500_000): string {
      const cloud = gridTile(name, [x, 4_500_000, 100], UTM33, { n: 3, ...(classes ? { classes } : {}) }), id = s.open(cloud);
      refreshClassLegend(cloud.classification, { ...classCountSampleOf(cloud), scan: id }, legendProvenance(cloud));
      report = `report of ${name}`;
      return id;
    },
    /** Open the stream as `revealHeavyStreamingSurfaces` does: an empty legend that waits for its nodes. */
    stream(): void {
      s.stream(UTM31);
      tally.reset();
      legend.setClasses(new Map());
      refreshScopedReport();
    },
    /** A node of the stream with `n` points of each class. */
    node: (id: string, codes: readonly number[], n = 1): void => node(id, Uint8Array.from(codes.flatMap((c) => Array.from({ length: n }, () => c)))),
    /** What the legend states: points by class, and the note under them. */
    shown: () => ({
      classes: legend.presentCodes().map((code, i) => [code, Number((legend.element as unknown as FakeEl).querySelectorAll('.olv-cl-count')[i]?.textContent)]),
      note: byClass(legend.element as unknown as FakeEl, 'olv-cl-samplenote')?.textContent ?? '',
    }),
  };
}
type Shell = ReturnType<typeof shell>;
const aloneAfter = (go: (h: Shell) => void) => { const h = shell(); go(h); return h.shown(); };

describe('the classes of a stream that is open beside loaded scans', () => {
  const NODES = (h: Shell): void => { h.node('0', [2, 6], 5); h.node('1', [2, 9], 7); };

  it('fill the legend once it opens, as when it is open alone', () => {
    const alone = aloneAfter((h) => { h.stream(); NODES(h); });
    expect(alone.classes).toEqual([[2, 12], [6, 5], [9, 7]]);
    expect(aloneAfter((h) => { h.open('a.las', [2, 3]); h.stream(); NODES(h); })).toEqual(alone);
  });

  it('are not added to those of a loaded scan whose row was pressed', () => {
    const h = shell();
    const a = h.open('a.las', [2, 3]);
    h.open('b.las', [5], 500_010);
    h.stream();
    h.node('0', [2, 6], 5);
    h.press(a);
    const own = h.shown();
    expect(own.classes).toEqual([[2, 5], [3, 4]]);
    h.node('1', [2, 9], 7);
    expect(h.shown()).toEqual(own);
    expect([...h.tally.aggregate()]).toEqual([[2, 12], [6, 5], [9, 7]]);
  });

  it('do not fill the legend of a loaded scan that has none', () => {
    const h = shell();
    const a = h.open('a.las');
    h.open('b.las', [5], 500_010);
    h.stream();
    h.press(a);
    const own = h.shown();
    expect(own.classes).toEqual([]);
    h.node('0', [2, 6], 5);
    expect(h.shown()).toEqual(own);
  });

  it('leave the legend on the loaded scan while a large file shows its preview', () => {
    const h = shell();
    h.open('a.las', [2, 3]);
    const own = h.shown();
    h.s.stream(UTM31); // the preview is drawn; the legend stays
    h.node('0', [2, 6], 5);
    expect(h.shown()).toEqual(own);
  });
});

describe('the note under the class shares on the Data page, whose heading names a loaded scan', () => {
  const NOTE = 'Shares of the points in the nodes streamed in so far. They can differ from the whole file.';
  const text = /\n {4}classShareNote: (.*),\n/.exec(readFileSync(join(process.cwd(), 'src/app/workspace/workspaceShell.ts'), 'utf8'))![1]!;
  /** The note as the workspace shell hands it to the Data page. */
  const note = (h: Shell): string | null => {
    const d = { classLegend: h.legend, inspector: { sourceName: () => h.s.scans.activeCloud()?.name ?? '' }, results: { viewer: h.s.viewer } };
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    return (new Function(...Object.keys(streamBesideText), 'd', `return (${text})();`) as (...a: unknown[]) => string | null)(...Object.values(streamBesideText), d);
  };

  it('names the streamed scan while the classes are of its points', () => {
    const h = shell();
    const a = h.open('a.las', [2, 3]);
    h.open('b.las', [5], 500_010);
    expect(note(h)).toBeNull();
    h.stream();
    h.node('0', [6], 5);
    expect(note(h)).toBe(`Classes of stream.las. ${NOTE}`);
    h.press(a);
    expect(note(h)).toBeNull();
  });

  it('names no scan when the streamed one is open alone', () => {
    const h = shell();
    h.stream();
    h.node('0', [6], 5);
    expect(note(h)).toBe(NOTE);
  });
});

describe('a class edit of the active loaded scan beside a stream', () => {
  /** Give the points of a scan other classes, as an edit or an Undo does. */
  const give = (h: Shell, id: string, codes: readonly number[] | null): void => {
    const cloud = h.s.viewer.getCloud(id)!;
    Object.defineProperty(cloud, 'classification', { value: codes ? Uint8Array.from({ length: cloud.pointCount }, (_, i) => codes[i % codes.length]!) : undefined, configurable: true });
    h.edited(id);
  };

  it('leaves the legend of the stream as it is', () => {
    const h = shell();
    const a = h.open('a.las', [2, 3]);
    h.stream();
    h.node('0', [2, 6], 5);
    const own = h.shown();
    for (const codes of [[7], null]) {
      give(h, a, codes);
      expect(h.shown()).toEqual(own);
      expect(h.report()).toBe('report of stream.las');
    }
  });

  it('shows once its row was pressed, and the emptied legend stays its own', () => {
    const h = shell();
    const a = h.open('a.las', [2, 3]);
    h.open('b.las', [5], 500_010);
    h.stream();
    h.press(a);
    give(h, a, [7]);
    expect(h.shown().classes).toEqual([[7, 9]]);
    give(h, a, null);
    expect(h.shown().classes).toEqual([]);
    h.node('0', [2, 6], 5);
    expect(h.shown().classes).toEqual([]);
    expect(h.report()).toBe('report of a.las');
  });

  it('shows with no stream open', () => {
    const h = shell();
    const a = h.open('a.las', [2, 3]);
    give(h, a, [7]);
    expect(h.shown()).toEqual({ classes: [[7, 9]], note: '' });
    give(h, a, null);
    expect(h.shown()).toEqual({ classes: [], note: '' });
    give(h, a, [2]);
    expect(h.shown()).toEqual({ classes: [[2, 9]], note: '' });
  });
});

describe('a class hidden before a large file opens', () => {
  /** Open a large file with the real executor over the real legend. `statics` are the loaded scans beside it. */
  async function opened(statics: readonly string[], hidden: readonly number[]) {
    const { deps, viewer } = makeDeps(), legend = new ClassLegendPanel(), masks: number[][] = [];
    viewer.clouds = () => [...statics];
    viewer.getCloud = (id) => ({ name: id });
    Object.assign(deps.streaming, { classLegendPanel: legend });
    legend.setClasses(new Map([[2, 10], [6, 5]]));
    legend.applyFilter(hidden);
    legend.onChange((v) => { masks.push(v.hiddenCodes()); });
    const range = counting(new ArrayBufferRangeSource(lasBytes(50_000)));
    expect((await openLocalHeavyLas(spyFile('big.las', 999_999_999), new AbortController().signal, deps, makeEnv(range))).status).toBe('attached');
    const atOpen = legend.getVisibility().hiddenCodes();
    legendRefresh.seedStreamLegend(legend, new Map([[2, 7], [6, 3], [9, 1]]), 6);
    return { atOpen, withNodes: legend.getVisibility().hiddenCodes(), masks };
  }

  it('stays hidden beside a loaded scan, in the scene and on the legend', async () => {
    expect(await opened(['a.las'], [6])).toEqual({ atOpen: [6], withNodes: [6], masks: [[6], [6]] });
  });

  it('leaves nothing to set when no class is hidden', async () => {
    expect(await opened(['a.las'], [])).toEqual({ atOpen: [], withNodes: [], masks: [] });
  });

  it('is shown on the legend of a scan that opens alone', async () => {
    expect(await opened([], [6])).toEqual({ atOpen: [], withNodes: [], masks: [] });
  });
});

describe('the Scan report after a class filter', () => {
  it('stays on the scan the legend describes', () => {
    const h = shell();
    const a = h.open('a.las', [2, 3]);
    h.open('b.las', [5], 500_010);
    h.refreshScopedReport();
    expect(h.report()).toBe('report of b.las');
    h.stream();
    h.node('0', [2, 6], 5);
    h.refreshScopedReport();
    expect(h.report()).toBe('report of stream.las');
    h.press(a);
    h.refreshScopedReport();
    expect(h.report()).toBe('report of a.las');
  });

  it('is that of the stream when it is open alone, before and after its first classes', () => {
    const h = shell();
    h.stream();
    expect(h.report()).toBe('report of stream.las');
    h.node('0', [2, 6], 5);
    h.refreshScopedReport();
    expect(h.report()).toBe('report of stream.las');
  });
});
