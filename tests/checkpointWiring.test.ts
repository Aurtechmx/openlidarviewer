/**
 * checkpointWiring.test.ts: comparing a checkpoint file with the terrain on screen.
 *
 * The dialog and the download are replaced with recorders; sampling and the
 * CSV are the real code. The tests check each refusal, the labels the dialog
 * shows, the comparison against the terrain's world position, the refusal
 * once the terrain changed, and the CSV that Save downloads.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { CheckpointDialogInput } from '../src/ui/checkpointDialog';

const dialogs = vi.hoisted(() => [] as unknown[]);
vi.mock('../src/ui/checkpointDialog', () => ({ openCheckpointDialog: (d: unknown) => { dialogs.push(d); } }));
const reviews = vi.hoisted(() => ({ shown: [] as unknown[], ended: 0, reopen: false }));
vi.mock('../src/app/checkpointReview', () => ({
  showCheckpointReview: (d: unknown) => { reviews.shown.push(d); return () => {}; },
  endCheckpointReview: () => { reviews.ended++; },
  reopenCheckpointSettings: () => reviews.reopen,
}));
const downloads = vi.hoisted(() => [] as Array<{ blob: Blob; name: string }>);
vi.mock('../src/io/download', () => ({ triggerDownload: (blob: Blob, name: string) => downloads.push({ blob, name }) }));

import { announceTerrainSurfaces, restateLabRuns } from '../src/app/results/resultSignals';
import { checkpointInputOf, openCheckpointCheck, type CheckpointShell, type CheckpointTerrainInput, type TerrainResultPanel } from '../src/app/checkpointWiring';
import type { AnalyseContoursResult } from '../src/terrain/contour/analyseContours';
import type { CheckpointRow } from '../src/validation/checkpointCsv';
import { heldCheckpointComparison } from '../src/app/heldCheckpointComparison';
import type { CheckpointReviewInput } from '../src/app/checkpointReview';
import { exportDigests } from '../src/science/exportDigestRecord';
import { readZipDirectory, readZipEntry } from '../src/io/zipRead';
import type { CheckpointSummaryRecord } from '../src/validation/checkpointExport';
import { checkpointSummaryOffer } from '../src/app/checkpointSummaryRecord';
import { readLandXml } from '../src/validation/landXmlCheckpoints';
import { declaredFrame, surveyCheckpointRows } from '../src/validation/landXmlFrame';
import type { SurveySource } from '../src/validation/landXmlRecord';
import { landXml, xmlBytes } from './helpers/landXml';

beforeEach(() => {
  dialogs.length = 0;
  downloads.length = 0;
  Object.assign(reviews, { shown: [], ended: 0, reopen: false });
});

/** A 2 × 2 terrain of 10 m cells, heights 0, 1, 2, 3 above the world origin. */
function terrain(over: Partial<CheckpointTerrainInput> = {}, crs: string | null = 'EPSG:26919'): CheckpointTerrainInput {
  const dtm = { z: new Float32Array([0, 1, 2, 3]), coverage: new Uint8Array([2, 2, 2, 2]), cols: 2, rows: 2, cellSizeM: 10, originH1: 0, originH2: 0, ...(crs ? { crs } : {}) };
  return {
    result: { dtm } as unknown as AnalyseContoursResult,
    isGeographic: false,
    worldOriginX: 300000,
    worldOriginY: 4700000,
    worldOriginZ: 50,
    crsName: 'NAD83 / UTM zone 19N',
    resolvedUnitToMetres: 1,
    filename: 'ridge.laz',
    sceneUpAxis: 'z',
    isStale: () => false,
    ...over,
  };
}

function shellWith(input: CheckpointTerrainInput | null) {
  const toasts: string[] = [];
  const shell: CheckpointShell = { input: async () => input, toast: (m) => toasts.push(m) };
  return { shell, toasts };
}

const row = (id: string, x: number, y: number, z: number): CheckpointRow =>
  ({ line: 2, id, x, y, z, usage: 'independent', usageText: 'independent', stratum: null, sigma: null, problem: null });

const lastDialog = () => dialogs.at(-1) as CheckpointDialogInput;

describe('checkpoint check: refusals', () => {
  const cases: Array<[string, CheckpointTerrainInput | null, string]> = [
    ['no terrain', null, 'Run terrain analysis first. Checkpoints are compared with its current terrain.'],
    ['geographic terrain', terrain({ isGeographic: true }), 'Checkpoints are compared on terrain in a projected coordinate system.'],
    ['a Y-up scan', terrain({ sceneUpAxis: 'y' }), 'Checkpoints are compared on Z-up scans.'],
    ['no world position', terrain({ worldOriginZ: null }), 'The terrain has no world position, so surveyed coordinates cannot be placed on it.'],
    ['an unknown unit', terrain({ resolvedUnitToMetres: 0.5 }), 'The terrain\'s horizontal unit is not known, so surveyed coordinates cannot be placed on it.'],
    ['no unit at all', terrain({ resolvedUnitToMetres: null }), 'The terrain\'s horizontal unit is not known, so surveyed coordinates cannot be placed on it.'],
    ['a height unit unlike the horizontal unit', terrain({ resolvedUnitToMetres: 1200 / 3937, verticalUnitToMetres: 1 }), 'The terrain\'s height unit differs from its horizontal unit (m against US ft). Checkpoints are compared when both are the same unit.'],
  ];
  for (const [what, input, message] of cases) {
    it(`refuses ${what} without opening the dialog`, async () => {
      const { shell, toasts } = shellWith(input);
      await openCheckpointCheck(shell);
      expect(toasts).toEqual([message]);
      expect(dialogs).toHaveLength(0);
    });
  }
});

describe('checkpoint check: dialog, comparison and CSV', () => {
  it('opens when the height unit matches the horizontal unit or is not known', async () => {
    for (const v of [1, null]) {
      const before = dialogs.length;
      const { shell, toasts } = shellWith(terrain({ resolvedUnitToMetres: 1, verticalUnitToMetres: v }));
      await openCheckpointCheck(shell);
      expect(toasts).toEqual([]);
      expect(dialogs.length).toBe(before + 1);
    }
  });

  it('labels the dialog with the terrain CRS and unit', async () => {
    const { shell, toasts } = shellWith(terrain({ resolvedUnitToMetres: 1200 / 3937 }));
    await openCheckpointCheck(shell);
    expect(toasts).toEqual([]);
    expect(lastDialog().crsLabel).toBe('EPSG:26919');
    expect(lastDialog().unitLabel).toBe('US ft');
  });

  it('falls back to the CRS name, then to a plain phrase, when the terrain names no CRS', async () => {
    await openCheckpointCheck(shellWith(terrain({}, null)).shell);
    expect(lastDialog().crsLabel).toBe('NAD83 / UTM zone 19N');
    await openCheckpointCheck(shellWith(terrain({ crsName: null }, null)).shell);
    expect(lastDialog().crsLabel).toBe('the scan\'s coordinate system');
  });

  it('places surveyed coordinates on the terrain through its world position', async () => {
    const { shell } = shellWith(terrain());
    await openCheckpointCheck(shell);
    // Cell (1, 0) holds height 1, so its world height is 51.
    const { samples, summary } = lastDialog().compare([row('cp1', 300015, 4700005, 51.1), row('away', 299000, 4700005, 50)], 0.15, 'unknown');
    expect(samples[0]!.status).toBe('returned');
    expect(samples[0]!.terrainZ).toBeCloseTo(51, 6);
    expect(samples[1]!.status).toBe('outside');
    expect(summary).toBeTruthy();
  });

  it('refuses to compare once the terrain on screen has changed', async () => {
    let stale = false;
    const { shell } = shellWith(terrain({ isStale: () => stale }));
    await openCheckpointCheck(shell);
    expect(() => lastDialog().compare([row('cp1', 300015, 4700005, 51)], null, 'unknown')).not.toThrow();
    stale = true;
    expect(() => lastDialog().compare([row('cp1', 300015, 4700005, 51)], null, 'unknown'))
      .toThrow('The terrain on screen changed since this dialog opened. Close it and open it again to compare with the current terrain.');
  });

  it('downloads the results as CSV named after the scan', async () => {
    const { shell } = shellWith(terrain({ filename: 'ridge.copc.laz' }));
    await openCheckpointCheck(shell);
    lastDialog().save(lastDialog().compare([row('cp1', 300015, 4700005, 51.1)], 0.15, 'unknown'));
    expect(downloads).toHaveLength(1);
    expect(downloads[0]!.name).toBe('ridge.copc-checkpoints.csv');
    expect(downloads[0]!.blob.type).toBe('text/csv');
    const lines = (await downloads[0]!.blob.text()).trim().split('\n');
    expect(lines[0]).toMatch(/^line,id,x,y,surveyed_z/);
    expect(lines[1]).toContain('cp1');
  });

  it('writes the results CSV with a UTF-8 byte-order mark', async () => {
    const { shell } = shellWith(terrain({ filename: 'ridge.copc.laz' }));
    await openCheckpointCheck(shell);
    const comparison = lastDialog().compare([row('cp1', 300015, 4700005, 51.1)], 0.15, 'unknown');
    downloads.length = 0;
    lastDialog().save(comparison);
    expect([...new Uint8Array(await downloads[0]!.blob.arrayBuffer()).subarray(0, 4)]).toEqual([0xef, 0xbb, 0xbf, 0x6c]);
  });

  it('names the CSV "terrain" when the scan has no file name', async () => {
    const { shell } = shellWith(terrain({ filename: null }));
    await openCheckpointCheck(shell);
    lastDialog().save(lastDialog().compare([], null, 'unknown'));
    expect(downloads[0]!.name).toBe('terrain-checkpoints.csv');
  });
});

describe('checkpoint check: saving after the terrain changed', () => {
  const STALE = 'The terrain on screen changed since this dialog opened. Close it and open it again to compare with the current terrain.';

  it('refuses to save results once the terrain on screen has changed, through the same check as Compare', async () => {
    let stale = false;
    const { shell } = shellWith(terrain({ isStale: () => stale }));
    await openCheckpointCheck(shell);
    const comparison = lastDialog().compare([row('cp1', 300015, 4700005, 51.1)], 0.15, 'unknown');
    stale = true;
    expect(() => lastDialog().save(comparison)).toThrow(STALE);
    expect(downloads).toHaveLength(0);
  });

  it('writes the difference to one decimal past the tolerance and the accuracy status of each row', async () => {
    const { shell } = shellWith(terrain());
    await openCheckpointCheck(shell);
    lastDialog().save(lastDialog().compare([row('cp1', 300015, 4700005, 50.875)], 0.125, 'unknown'));
    const lines = (await downloads[0]!.blob.text()).replace(/^\uFEFF/, '').trim().split('\n');
    expect(lines[0]).toBe('line,id,x,y,surveyed_z,usage,stratum,status,terrain_z,terrain_minus_survey,cell_height,eligible,in_accuracy,accuracy_status,within_tolerance,problem');
    expect(lines[1]).toBe('2,cp1,300015,4700005,50.875,independent,,returned,51.0000,0.1250,measured,yes,no,insufficient,yes,');
  });
});

describe('checkpoint check: CSV and summary ZIP', () => {
  const STALE = 'The terrain on screen changed since this dialog opened. Close it and open it again to compare with the current terrain.';
  const SHA = 'c'.repeat(64);
  const digests = (sha256: string | null) => async () => exportDigests({ sha256, note: sha256 ? null : 'not available for streamed sources' }, null);
  const never = new AbortController().signal;
  const cp = [row('cp1', 300015, 4700005, 51.1)];
  const read = async (blob: Blob) => {
    const dir = await readZipDirectory(blob);
    const text = async (i: number) => new TextDecoder().decode(await readZipEntry(blob, dir[i]!));
    return { names: dir.map((e) => e.name), csv: await text(0), summary: JSON.parse(await text(1)) as CheckpointSummaryRecord };
  };

  it('downloads the pair named after the scan, with the scan, terrain and frame it was made in', async () => {
    const { shell } = shellWith(terrain({ exportDigests: digests(SHA), layerId: 'c1' }));
    await openCheckpointCheck(shell);
    const c = lastDialog().compare(cp, 0.15, 'unknown');
    const r = await lastDialog().saveVersioned!(c, never);
    expect(r).toMatchObject({ state: 'ready', warnings: [], key: { inputs: [{ id: 'c1', identity: 'sha256', value: SHA }], method: { id: 'olv.validation.checkpoint-comparison', version: 1 } } });
    expect(downloads.map((d) => [d.name, d.blob.type])).toEqual([['ridge-checkpoints-v2.zip', 'application/zip']]);
    const z = await read(downloads[0]!.blob);
    expect(z.names).toEqual(['checkpoint-v2.csv', 'summary.json']);
    expect(z.csv.split('\n')[1]).toMatch(/,2,0,yes,yes,51,/);
    expect(z.summary).toMatchObject({ sourceId: `sha256:${SHA}`, crs: 'EPSG:26919', unit: 'm', tolerance: 0.15, counts: { total: 1, declaredInGrid: 1, withinTolerance: 1 } });
    expect(z.summary.terrainId).toMatch(/^grid-[0-9a-f]{58}$/);
  });

  it('names this session when the scan has no whole-file hash, and says why', async () => {
    const { shell } = shellWith(terrain({ exportDigests: digests(null), layerId: 'c1' }));
    await openCheckpointCheck(shell);
    const r = await lastDialog().saveVersioned!(lastDialog().compare(cp, null, 'unknown'), never);
    expect(r).toMatchObject({ state: 'ready', warnings: ['The summary names the scan for this session only: its SHA-256 is not available for streamed sources.'] });
    expect((await read(downloads[0]!.blob)).summary.sourceId).toMatch(/^session:[0-9a-f-]{36}:c1$/);
  });

  it('refuses once the terrain changed, before and during the wait for the hash', async () => {
    let stale = false;
    let release!: (v: Awaited<ReturnType<ReturnType<typeof digests>>>) => void;
    const { shell } = shellWith(terrain({ isStale: () => stale, exportDigests: () => new Promise((r) => { release = r; }) }));
    await openCheckpointCheck(shell);
    const c = lastDialog().compare(cp, null, 'unknown');
    const during = lastDialog().saveVersioned!(c, never);
    stale = true;
    release(await digests(SHA)());
    expect(await during).toEqual({ state: 'stale', code: 'source.changed', detail: STALE });
    expect(await lastDialog().saveVersioned!(c, never)).toMatchObject({ state: 'stale' });
    expect(downloads).toHaveLength(0);
  });

  it('writes nothing after it is cancelled or a newer save began', async () => {
    const releases: Array<(v: Awaited<ReturnType<ReturnType<typeof digests>>>) => void> = [];
    const { shell } = shellWith(terrain({ exportDigests: () => new Promise((r) => { releases.push(r); }) }));
    await openCheckpointCheck(shell);
    const c = lastDialog().compare(cp, null, 'unknown');
    const abort = new AbortController();
    const cancelled = lastDialog().saveVersioned!(c, abort.signal);
    abort.abort();
    const first = lastDialog().saveVersioned!(c, never);
    const second = lastDialog().saveVersioned!(c, never);
    for (const r of releases) r(await digests(SHA)());
    expect((await Promise.all([cancelled, first, second])).map((o) => o.state)).toEqual(['cancelled', 'cancelled', 'ready']);
    expect(downloads).toHaveLength(1);
  });

  it('reports a hash that failed', async () => {
    const { shell } = shellWith(terrain({ exportDigests: async () => { throw new Error('disk error'); } }));
    await openCheckpointCheck(shell);
    expect(await lastDialog().saveVersioned!(lastDialog().compare(cp, null, 'unknown'), never)).toEqual({ state: 'failed', code: 'source.unreadable', detail: 'The results were not saved: disk error' });
  });

  it('saves only the comparison made last', async () => {
    const { shell } = shellWith(terrain({ exportDigests: digests(SHA) }));
    await openCheckpointCheck(shell);
    const old = lastDialog().compare(cp, null, 'unknown');
    lastDialog().compare(cp, 0.2, 'unknown');
    expect(() => lastDialog().save(old)).toThrow('These results are from an earlier comparison. Press Compare again.');
    expect(await lastDialog().saveVersioned!(old, never)).toMatchObject({ state: 'stale', code: 'comparison.changed' });
    expect(downloads).toHaveLength(0);
  });
});

describe('the comparison held for a review package', () => {
  it('is the last one made, and is dropped once the terrain changed', async () => {
    let stale = false;
    let changed!: () => void;
    let left = 0;
    const basis = { analysedPointCount: 5, declaredPointCount: 5, coverage: 'full', loadStride: null } as const;
    const { shell } = shellWith(terrain({ isStale: () => stale, layerId: 'c1', analysedBasis: basis, onResultChange: (fn) => { changed = fn; return () => { left++; }; } }));
    await openCheckpointCheck(shell);
    const c = lastDialog().compare([row('cp1', 300015, 4700005, 51.1)], 0.15, 'unknown');
    expect(heldCheckpointComparison()).toMatchObject({ comparison: c, layerId: 'c1', analysedBasis: basis, crs: 'EPSG:26919', unit: 'm' });
    changed();
    expect(heldCheckpointComparison()?.comparison).toBe(c);
    stale = true;
    changed();
    expect(left).toBe(1);
    stale = false;
    expect(heldCheckpointComparison()).toBeNull();
  });

  it('is not handed on when it is stale and no change was announced', async () => {
    let stale = false;
    const { shell } = shellWith(terrain({ isStale: () => stale }));
    await openCheckpointCheck(shell);
    lastDialog().compare([row('cp1', 300015, 4700005, 51.1)], 0.15, 'unknown');
    expect(heldCheckpointComparison()).not.toBeNull();
    stale = true;
    expect(heldCheckpointComparison()).toBeNull();
  });
});

describe('a new terrain analysis on the same scan', () => {
  const STALE = 'The terrain on screen changed since this dialog opened. Close it and open it again to compare with the current terrain.';
  const basis = { analysedPointCount: 5, declaredPointCount: 5, coverage: 'full', loadStride: null } as const;

  /** A terrain panel whose own freshness check knows the scan and its frame, and not which run is shown. */
  function panel() {
    let shown: AnalyseContoursResult | null = terrain().result;
    let fresh = true;
    const listeners = new Set<() => void>();
    const current = () => (fresh ? shown : null);
    const p: TerrainResultPanel = {
      flowPulseInput: () => (current() ? { ...terrain({ layerId: 'c1', exportDigests: async () => exportDigests({ sha256: 'c'.repeat(64), note: null }, null) }), result: shown!, isStale: () => !fresh } : null),
      currentAnalysedBasis: () => (current() ? basis : null),
      currentResultForProvenance: current,
      subscribeResult: (fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    };
    return {
      p,
      listeners,
      frameChanged: () => { fresh = false; },
      rerun: () => { shown = terrain().result; fresh = true; for (const fn of [...listeners]) fn(); },
      cleared: () => { shown = null; for (const fn of [...listeners]) fn(); },
    };
  }
  async function compared(t: ReturnType<typeof panel>) {
    await openCheckpointCheck({ input: async () => checkpointInputOf(t.p), toast: () => {} });
    return lastDialog().compare([row('cp1', 300015, 4700005, 51.1)], 0.15, 'unknown');
  }

  it.each([
    ['run again with the same settings', (t: ReturnType<typeof panel>) => { t.rerun(); }],
    ['run again after its coordinate system changed', (t: ReturnType<typeof panel>) => { t.frameChanged(); t.rerun(); }],
    ['cleared', (t: ReturnType<typeof panel>) => { t.cleared(); }],
  ])('drops the held comparison and refuses Compare and both saves once the terrain is %s', async (_how, change) => {
    const t = panel();
    const c = await compared(t);
    expect(heldCheckpointComparison()).toMatchObject({ comparison: c, layerId: 'c1', analysedBasis: basis });
    change(t);
    expect(t.listeners.size).toBe(0);
    expect(heldCheckpointComparison()).toBeNull();
    expect(() => lastDialog().save(c)).toThrow(STALE);
    expect(await lastDialog().saveVersioned!(c, new AbortController().signal)).toEqual({ state: 'stale', code: 'source.changed', detail: STALE });
    expect(() => lastDialog().compare([], null, 'unknown')).toThrow(STALE);
    expect(downloads).toHaveLength(0);
  });

  it('drops the held comparison once the coordinate system changed, before any new run', async () => {
    const t = panel();
    await compared(t);
    t.frameChanged();
    expect(heldCheckpointComparison()).toBeNull();
  });

  it('tells a dialog that a second scan was opened beside the compared one, though the panel said nothing', () => {
    const t = panel();
    const surface = {};
    const seen: Array<boolean> = [];
    let surfaces = { held: surface as object | null, current: surface as object | null };
    announceTerrainSurfaces(() => surfaces);
    const inp = checkpointInputOf(t.p)!;
    const leave = inp.onResultChange!(() => { seen.push(inp.isStale()); });
    t.frameChanged();
    surfaces = { held: surface, current: null };
    restateLabRuns();
    expect(seen).toEqual([true]);
    leave();
    surfaces = { held: null, current: null };
    restateLabRuns();
    expect(seen).toEqual([true]);
    expect(t.listeners.size).toBe(0);
  });

  it('refuses a ZIP whose terrain is run again while the hash is awaited', async () => {
    const t = panel();
    const c = await compared(t);
    const saving = lastDialog().saveVersioned!(c, new AbortController().signal);
    t.rerun();
    expect(await saving).toMatchObject({ state: 'stale', code: 'source.changed' });
    expect(downloads).toHaveLength(0);
  });

  it('keeps the comparison and its saves while the same terrain stays', async () => {
    const t = panel();
    const c = await compared(t);
    for (const fn of t.listeners) fn();
    expect(heldCheckpointComparison()?.comparison).toBe(c);
    expect(await lastDialog().saveVersioned!(c, new AbortController().signal)).toMatchObject({ state: 'ready' });
    expect(checkpointInputOf({ ...t.p, flowPulseInput: () => null })).toBeNull();
  });
});

describe('a page served over plain HTTP', () => {
  it('opens the dialog, compares and saves the ZIP without crypto.randomUUID', async () => {
    const real = globalThis.crypto;
    vi.stubGlobal('crypto', { getRandomValues: real.getRandomValues.bind(real) });
    vi.resetModules();
    try {
      const m = await import('../src/app/checkpointWiring');
      await m.openCheckpointCheck(shellWith(terrain()).shell);
      const c = lastDialog().compare([row('cp1', 300015, 4700005, 51.1)], 0.15, 'unknown');
      expect(await lastDialog().saveVersioned!(c, new AbortController().signal)).toMatchObject({ state: 'ready' });
      expect(downloads.map((d) => d.name)).toEqual(['ridge-checkpoints-v2.zip']);
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });
});

describe('checkpoint check: Review on scan', () => {
  const compared = async (over: Partial<CheckpointTerrainInput> = {}, crs: string | null = 'EPSG:26919') => {
    await openCheckpointCheck(shellWith(terrain(over, crs)).shell);
    const d = lastDialog();
    return { d, shown: d.compare([row('cp1', 300015, 4700005, 51.1)], 0.15, 'unknown') };
  };
  const review = () => reviews.shown.at(-1) as CheckpointReviewInput;

  it('hands over the comparison made last, with the grid it was placed on', async () => {
    const { d, shown } = await compared();
    const show = d.review!(shown);
    expect(reviews.shown).toHaveLength(0);
    show();
    expect(review().comparison).toBe(shown);
    expect(review().frame).toEqual({ worldOrigin: { x: 300000, y: 4700000, z: 50 }, originH1: 0, originH2: 0, cellSizeM: 10 });
    expect([review().unit, review().unplaced, review().isStale()]).toEqual(['m', null, false]);
  });

  it('refuses an earlier comparison and a changed terrain', async () => {
    let stale = false;
    const { d, shown } = await compared({ isStale: () => stale });
    const next = d.compare([row('cp1', 300005, 4700005, 50)], null, 'unknown');
    expect(() => d.review!(shown)).toThrow('These results are from an earlier comparison. Press Compare again.');
    stale = true;
    expect(() => d.review!(next)).toThrow('The terrain on screen changed since this dialog opened.');
  });

  it('is out of date once the comparison is dropped, and drops it for saves and packages', async () => {
    const { d, shown } = await compared();
    d.review!(shown)();
    expect(heldCheckpointComparison()?.comparison).toBe(shown);
    d.dropped!();
    expect(review().isStale()).toBe(true);
    expect(reviews.ended).toBe(1);
    expect(heldCheckpointComparison()).toBeNull();
    expect(() => d.save(shown)).toThrow('These results are from an earlier comparison.');
  });

  it('draws no markers for a scan that names no coordinate system', async () => {
    const { d, shown } = await compared({ crsName: null }, null);
    d.review!(shown)();
    expect(review().unplaced).toMatch(/^Markers are not drawn: the scan names no coordinate system/);
    expect(d.assumptions![0]).toBe('The scan names no coordinate system.');
  });

  it('states that the references are not checked, and a height unit that is not stated', async () => {
    const { d } = await compared();
    expect(d.assumptions!.join(' ')).toContain('are not read, so they are not checked. The scan states no vertical reference.');
    expect(d.assumptions!.at(-1)).toBe('The scan does not state its height unit. Its heights are taken as m.');
    expect((await compared({ verticalUnitToMetres: 1 })).d.assumptions).toHaveLength(1);
  });

  it('opens the settings of a review that is open, not a new dialog', async () => {
    reviews.reopen = true;
    await openCheckpointCheck(shellWith(terrain()).shell);
    expect(dialogs).toHaveLength(0);
  });
});

describe('checkpoint check: survey points from a LandXML file', () => {
  const never = new AbortController().signal;
  const FT = '<Units><Imperial linearUnit="foot" elevationUnit="feet"/></Units>';
  /** Two points, one in the cell of height 51 and one in the cell of height 50, in international feet. */
  const FEET = `<CgPoint name="cp1" desc="nail">${4700005 / 0.3048} ${300015 / 0.3048} ${51.1 / 0.3048}</CgPoint><CgPoint name="gcp">${4700005 / 0.3048} ${300005 / 0.3048} ${50 / 0.3048}</CgPoint>`;

  async function sourceOf(xml: string, over: Partial<SurveySource> = {}): Promise<SurveySource> {
    const r = await readLandXml(xmlBytes(xml), never);
    if (r.state !== 'ready') throw new Error(JSON.stringify(r));
    const declared = declaredFrame(r.survey);
    if ('code' in declared) throw new Error(declared.detail);
    return { fileName: 'site.xml', fileSha256: 'b'.repeat(64), survey: r.survey, declared, xyUnit: 'ft', zUnit: 'ft', roles: ['independent', 'control'], meaning: 'unknown', ...over };
  }
  const rowsOf = (s: SurveySource) => surveyCheckpointRows(s.survey.points, { ...s, unit: 'm' });
  async function compared(over: Partial<CheckpointTerrainInput> = {}) {
    const { shell } = shellWith(terrain({ layerId: 'c1', ...over }));
    await openCheckpointCheck(shell);
    const d = lastDialog();
    const source = await sourceOf(landXml(FEET, FT));
    return { d, source, shown: d.compare(rowsOf(source), 0.15, 'unknown', source) };
  }
  const entries = async (blob: Blob) => new Map(await Promise.all((await readZipDirectory(blob)).map(async (e) => [e.name, new TextDecoder().decode(await readZipEntry(blob, e))] as const)));

  it('gives the dialog the frame of the scan and what the scan does not state', async () => {
    const { d } = await compared();
    expect(d.survey).toEqual({ scan: { crs: 'EPSG:26919', crsNamed: true, verticalReference: null, unit: 'm' }, notes: ['The scan does not state its height unit. Its heights are taken as m.'] });
    await openCheckpointCheck(shellWith(terrain({ crsName: null, verticalUnitToMetres: 1 }, null)).shell);
    expect(lastDialog().survey).toMatchObject({ scan: { crsNamed: false }, notes: ['The scan names no coordinate system.'] });
  });

  it('reads the terrain under points in feet', async () => {
    const { shown } = await compared();
    expect(shown.samples.map((s) => [s.row.id, s.status, s.terrainZ])).toEqual([['cp1', 'returned', 51], ['gcp', 'returned', 50]]);
    expect(shown.samples[0]!.difference).toBeCloseTo(-0.1, 9);
    expect(shown.summary).toMatchObject({ eligible: 1, notIndependent: 1, withinTolerance: 1 });
  });

  it('writes the survey file beside the pair, which has the same bytes as from a table of the same rows', async () => {
    const { d, shown, source } = await compared();
    await d.saveVersioned!(shown, never);
    const table = d.compare(rowsOf(source), 0.15, 'unknown');
    await d.saveVersioned!(table, never);
    const [xml, csv] = await Promise.all(downloads.map((x) => entries(x.blob)));
    expect([...csv!.keys()]).toEqual(['checkpoint-v2.csv', 'summary.json']);
    expect([...xml!.keys()]).toEqual(['checkpoint-v2.csv', 'summary.json', 'survey-points.json']);
    expect(xml!.get('checkpoint-v2.csv')).toBe(csv!.get('checkpoint-v2.csv'));
    const [a, b] = [xml, csv].map((m) => ({ ...(JSON.parse(m!.get('summary.json')!) as CheckpointSummaryRecord), sourceId: '' }));
    expect(a).toEqual(b);
    expect(JSON.parse(xml!.get('survey-points.json')!)).toMatchObject({
      fileName: 'site.xml', declaredByFile: { linearUnit: 'foot', elevationUnit: 'feet' }, confirmedByOperator: { horizontalSystem: { name: 'EPSG:26919' }, xyUnit: 'ft', zUnit: 'ft' },
      conversion: { unit: 'm', xyFactor: 0.3048, zFactor: 0.3048 }, points: [{ point: 1, name: 'cp1', description: 'nail', role: 'independent' }, { point: 2, name: 'gcp', role: 'control' }],
    });
  });

  it('holds the units and the confirmation for a review package, and drops them with the comparison', async () => {
    const { d, source } = await compared({ analysedBasis: { analysedPointCount: 10, declaredPointCount: 10, coverage: 'full', loadStride: null } });
    const held = heldCheckpointComparison()!;
    const NOTE = 'The checkpoints come from a LandXML file with X, Y and heights in ft, converted to m. The operator confirmed its horizontal system and vertical reference as the scan\'s.';
    expect(held.sourceNote).toBe(NOTE);
    const offer = checkpointSummaryOffer(held, 'c1');
    expect(offer.unavailable).toBeNull();
    expect(offer.record(false).warnings.at(-1)).toBe(NOTE);
    expect(offer.lines(false)).toContain(NOTE);
    expect(JSON.stringify(offer.record(true))).not.toMatch(/cp1|nail|site\.xml/);
    d.compare(rowsOf(source), 0.15, 'unknown');
    expect(heldCheckpointComparison()!.sourceNote).toBeUndefined();
  });

  it('hands the points to the review as points', async () => {
    const { d, shown, source } = await compared();
    d.review!(shown)();
    const input = reviews.shown.at(-1) as CheckpointReviewInput;
    expect(input).toMatchObject({ comparison: shown, rowName: 'Point', unplaced: null });
    expect(input.about).toContain('converted to m');
    d.review!(d.compare(rowsOf(source), 0.15, 'unknown'))();
    expect(reviews.shown.at(-1)).not.toHaveProperty('rowName');
  });
});
