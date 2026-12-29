/**
 * profileFileRead.test.ts: a profile's corridor read from the open COPC file:
 * what it holds, when it is refused, and what lets it go.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { installFakeDom } from './support/measurePanelDom';
import { fileReadRig, HALF_WIDTH, scanned } from './helpers/fileReadRig';
import { rawChunkDecoder } from './fixtures/copc/stockpileCopc';
import { applyFileRead, FILE_READ_REASONS, FileReadRefusal, readProfileFromFile } from '../src/app/profileFileRead';
import { GROUND_COMPARE_REASONS } from '../src/app/profileGroundCompare';
import { profileMetresPerUnit } from '../src/app/measurementExportFrame';
import { spatialContextFrom } from '../src/geo/SpatialContext';
import { describeFileRead } from '../src/science/profileFileRead';
import { parseFileRead } from '../src/io/sessionFileRead';

beforeAll(() => {
  installFakeDom({ ns: true });
  (globalThis as { window?: unknown }).window ??= { addEventListener: () => {}, removeEventListener: () => {} };
});

const live = () => new AbortController().signal;
type Rig = Awaited<ReturnType<typeof fileReadRig>>;
const read = (r: Rig, over: object = {}) => readProfileFromFile(r.ports, { id: 'p1', signal: live(), ...over });
const refusal = async (r: Rig, over: object = {}): Promise<string> => {
  const e = await read(r, over).then(() => null, (x: unknown) => x);
  expect(e).toBeInstanceOf(FileReadRefusal);
  return (e as Error).message;
};

describe('reading a profile corridor from its file', () => {
  it('holds what a full scan of the file holds, and states the read', async () => {
    const r = await fileReadRig();
    const said: string[] = [];
    const before = r.m().profileChart;
    const held = (await read(r, { onStatus: (t: string) => said.push(t) }))!;
    const all = scanned(r);
    expect(held.record).toMatchObject({ inCorridor: all.length, withheld: all.filter((p) => p.withheld).length, sourceName: 'stockpile.copc.laz' });
    expect(held.nodes.reduce((n, x) => n + x.positions!.length / 3, 0)).toBe(all.filter((p) => !p.withheld).length);
    expect(held.halfWidth).toBe(HALF_WIDTH);
    // Reading alone changes nothing that is drawn.
    expect(r.m().profileChart).toBe(before);
    expect(said[1]).toMatch(/^Reading [\d,]+ nodes from the file: [\d,]+ records, [\d.,]+ [KM]iB\.$/);
    expect(applyFileRead(r.ports, 'p1', held)).toBe(true);
    const m = r.m();
    expect(m.profileProvenance).toMatchObject({ scope: 'file-corridor', residentOnly: false, complete: true, capturedAt: held.record.readAt });
    expect(m.profileProvenance!.fileRead).toBe(held.record);
    expect(m.profileChartResidentOnly).toBeUndefined();
    expect(m.profileWithheld).toMatchObject({ sourcePoints: held.record.inCorridor, withheldExcluded: held.record.withheld });
    expect(describeFileRead(held.record)).toContain(`in the corridor ${all.length}`);
  });

  it('gives the same chart whatever is loaded, and the same chart back from another percentile', async () => {
    const r = await fileReadRig();
    applyFileRead(r.ports, 'p1', (await read(r))!);
    const chart = JSON.stringify(r.m().profileChart), stamp = JSON.stringify(r.m().profileProvenance);
    r.state.resident = [];
    r.measure.resampleProfilesInPlace();
    r.state.resident = [r.state.node('0-0-0-0', -9_000), r.state.node('3-1-1-0', 90_000)];
    r.measure.resampleProfilesInPlace();
    expect(JSON.stringify(r.m().profileChart)).toBe(chart);
    expect(JSON.stringify(r.m().profileProvenance)).toBe(stamp);
    const again = { corridorWidthM: HALF_WIDTH, sampleCount: r.m().profileChart!.length };
    r.measure.resampleProfile('p1', { ...again, groundPercentile: 90 });
    expect(JSON.stringify(r.m().profileChart)).not.toBe(chart);
    expect(r.m().profileProvenance!.fileRead).toBeDefined();
    r.measure.resampleProfile('p1', { ...again, groundPercentile: 25 });
    expect(JSON.stringify(r.m().profileChart)).toBe(chart);
  });

  it.each([
    ['ept', { kind: 'ept' }], ['tiles', { kind: 'tiles' }], ['beside', { statics: 1 }], ['units', { metres: null }],
  ] as const)('refuses for %s, before anything is read', async (why, opts) => {
    let decoded = 0;
    const r = await fileReadRig({ ...opts, decoder: { decode: (b, meta, s) => { decoded++; return rawChunkDecoder.decode(b, meta, s); } } });
    expect(await refusal(r)).toBe(FILE_READ_REASONS[why]);
    expect(decoded).toBe(0);
    expect(r.seam.fileRead()).toBeNull();
  });

  const crsOf = (epsg: number, name: string, over: object = {}) => ({ kind: 'projected', name, epsg, linearUnit: 'metre', linearUnitToMetres: 1, source: 'user', confidence: 'user-confirmed', ...over });
  const degrees = { kind: 'geographic', linearUnit: 'unknown', linearUnitToMetres: Number.NaN };
  it.each([
    ['mercator', 'EPSG:3395', crsOf(3395, 'WGS 84 / World Mercator')],
    ['mercator', 'EPSG:3857', crsOf(3857, 'WGS 84 / Pseudo-Mercator')],
    ['mercator', 'EPSG:3388', crsOf(3388, 'Pulkovo 1942 / Caspian Sea Mercator')],
    ['degrees', 'EPSG:4326', crsOf(4326, 'WGS 84', degrees)],
    ['geocentric', 'EPSG:4978', crsOf(4978, 'WGS 84', { kind: 'geocentric' })],
    ['units', 'a grid with no unit', crsOf(0, 'Unnamed grid', { epsg: undefined, linearUnit: 'unknown', linearUnitToMetres: Number.NaN })],
    ['units', 'no coordinate system', null],
  ] as const)('gives the reason %s for %s', async (why, _name, crs) => {
    const metres = profileMetresPerUnit(spatialContextFrom(crs as never));
    expect(metres).toBeNull();
    const r = await fileReadRig({ metres });
    r.state.crs = crs;
    const said = await refusal(r);
    expect(said).toBe(FILE_READ_REASONS[why]);
    expect(said.includes('Set the coordinate system')).toBe(why === 'units');
  });

  it('words a grid or frame that gives no ground distances as the ground comparison does', () => {
    const tail = (s: string): string => s.slice(s.indexOf(': ') + 2);
    expect(tail(FILE_READ_REASONS.mercator)).toBe(tail(GROUND_COMPARE_REASONS.mercator));
    expect(tail(FILE_READ_REASONS.degrees)).toBe(tail(GROUND_COMPARE_REASONS.degrees));
    expect(tail(FILE_READ_REASONS.geocentric)).toBe(tail(GROUND_COMPARE_REASONS.noVertical));
  });

  it('refuses an unfinished hierarchy and a corridor over the memory limit', async () => {
    const r = await fileReadRig();
    expect(await refusal(r, { maxKept: 20 })).toMatch(/more than 20 returns.*Draw a shorter line or a narrower corridor\.$/);
    Object.defineProperty(r.cloud.octree, 'isComplete', { value: false });
    expect(await refusal(r)).toBe(FILE_READ_REASONS.hierarchy);
    Object.defineProperty(r.cloud.octree, 'fullyLoaded', { value: false });
    expect(await refusal(r)).toBe(FILE_READ_REASONS.loading);
  });

  it('refuses a file whose index has a gap away from the corridor', async () => {
    const r = await fileReadRig();
    r.cloud.octree.errors.push('node 5-31-31-31 is listed more than once');
    expect(await refusal(r)).toBe(FILE_READ_REASONS.hierarchy);
    expect(r.seam.fileRead()).toBeNull();
    r.cloud.octree.errors.length = 0;
    expect(await read(r)).not.toBeNull();
  });

  it('names a page that could not be read, a running retry and the size limit apart from a fault of the file', async () => {
    const r = await fileReadRig();
    let gap: { cause: 'loading' | 'unread' | 'replaced' | 'limit' | 'fault'; error: string } | null = null;
    Object.defineProperty(r.cloud.octree, 'indexGap', { value: () => gap });
    for (const [cause, why] of [['unread', 'unread'], ['loading', 'loading'], ['replaced', 'replaced'], ['limit', 'limit'], ['fault', 'hierarchy']] as const) {
      gap = { cause, error: 'x' };
      expect(await refusal(r)).toBe(FILE_READ_REASONS[why]);
    }
    expect(FILE_READ_REASONS.unread).toContain('Use Retry missing tiles');
    expect(FILE_READ_REASONS.replaced).not.toContain('Retry');
    for (const why of ['unread', 'loading', 'replaced', 'limit'] as const) expect(FILE_READ_REASONS[why]).not.toContain('contradicts');
    gap = null;
    expect(await read(r)).not.toBeNull();
  });

  it('refuses a read that lacks one node, and keeps the loaded points', async () => {
    let n = 0;
    const r = await fileReadRig({ decoder: { decode: (b, meta, s) => (++n === 4 ? Promise.reject(new Error('HTTP 503')) : rawChunkDecoder.decode(b, meta, s)) } });
    const chart = r.m().profileChart;
    expect(await refusal(r)).toMatch(/not every return.*HTTP 503/);
    expect(r.m().profileChart).toBe(chart);
    expect(r.seam.fileRead()).toBeNull();
  });

  it('gives nothing when cancelled, or when the line or the scan changed while it read', async () => {
    const stop = new AbortController();
    const c = await fileReadRig({ decoder: { decode: (b, meta, s) => { stop.abort(); return rawChunkDecoder.decode(b, meta, s); } } });
    await expect(read(c, { signal: stop.signal })).resolves.toBeNull();
    let during = (): void => {};
    const decoder = { decode: (b: ArrayBuffer, meta: never, s: never) => { during(); return rawChunkDecoder.decode(b, meta, s); } } as never;
    const moved = await fileReadRig({ decoder });
    during = () => { moved.m().points[1] = [0, 0, 0]; };
    expect(await refusal(moved)).toBe(FILE_READ_REASONS.changed);
    const closed = await fileReadRig({ decoder });
    during = () => { closed.state.stream = null; };
    expect(await refusal(closed)).toBe(FILE_READ_REASONS.changed);
  });
});

describe('letting a held read go', () => {
  const held = async () => {
    const r = await fileReadRig();
    const loaded = JSON.stringify(r.m().profileChart);
    applyFileRead(r.ports, 'p1', (await read(r))!);
    expect(JSON.stringify(r.m().profileChart)).not.toBe(loaded);
    const back = () => { expect(r.m().profileProvenance?.fileRead).toBeUndefined(); expect(r.m().profileProvenance?.scope).not.toBe('file-corridor'); };
    return { r, loaded, back };
  };

  it('returns to the loaded points on release', async () => {
    const { r, loaded, back } = await held();
    r.seam.dropFileRead();
    r.measure.settleFileReads();
    back();
    expect(JSON.stringify(r.m().profileChart)).toBe(loaded);
  });

  it.each([
    ['the width', (r: Rig) => { r.measure.resampleProfile('p1', { corridorWidthM: 3, groundPercentile: 25, sampleCount: 64 }); }],
    ['the line', (r: Rig) => { r.m().points[1] = [r.b[0] - 5, r.b[1], r.b[2]]; r.measure.settleFileReads(); }],
    ['the CRS', (r: Rig) => { r.state.crs = { kind: 'projected', name: 'x', epsg: 32612 }; r.measure.settleFileReads(); }],
    ['the scans open', (r: Rig) => { r.state.stream = { ...r.state.stream!, statics: 1 }; r.measure.settleFileReads(); }],
  ])('lets it go when %s changes', async (_what, change) => {
    const { r, back } = await held();
    change(r);
    back();
    expect(r.seam.fileRead()).toBeNull();
  });

  it('takes the chart down with the reason when no loaded points lie on a changed line', async () => {
    const { r } = await held();
    r.m().points[1] = [r.b[0] - 5, r.b[1], r.b[2]];
    r.state.resident = [];
    r.seam.dropFileRead();
    r.measure.settleFileReads();
    expect(r.m().profileChart).toBeUndefined();
    expect(r.measure.getSummaries()[0]!.profileChartWithheld).toMatch(/no loaded points can be read along this line/);
  });

  it('is saved as loaded points with the read as history, and reopens that way', async () => {
    const { r, loaded } = await held();
    const saved = r.measure.loadedProfile(r.m());
    expect(JSON.stringify(saved.profileChart)).toBe(loaded);
    expect(saved.profileProvenance!.fileRead).toBeUndefined();
    expect(saved.profileFileRead).toEqual(r.m().profileProvenance!.fileRead);
    // The profile on screen keeps the read.
    expect(r.m().profileProvenance!.fileRead).toBeDefined();
    r.measure.loadMeasurements([JSON.parse(JSON.stringify(saved))]);
    expect(r.measure.getSummaries()[0]!.profileFileRead).toEqual(saved.profileFileRead);
    // The history is of that corridor: another width has none.
    r.measure.resampleProfile('p1', { corridorWidthM: 3, groundPercentile: 25, sampleCount: 64 });
    expect(r.m().profileFileRead).toBeUndefined();
  });

  it('reads a record from a session only when it is whole', () => {
    const rec = { readAt: '2026-01-02T03:04:05.000Z', sourceName: 'a', nodes: 1, tested: 9, inCorridor: 5, withheld: 1 };
    expect(parseFileRead(rec)).toEqual(rec);
    for (const bad of [null, { ...rec, tested: 4 }, { ...rec, withheld: 6 }, { ...rec, nodes: -1 }, { ...rec, readAt: 'yesterday' }, { ...rec, inCorridor: '5' }]) expect(parseFileRead(bad)).toBeUndefined();
  });
});
