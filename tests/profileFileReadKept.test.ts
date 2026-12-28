/**
 * profileFileReadKept.test.ts: what a corridor read from the file leaves
 * behind. The loaded chart it replaced comes back when it is let go, a session
 * keeps the read as history after the dock closed, and a cancelled vertex drag
 * changes neither.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { installFakeDom } from './support/measurePanelDom';
import { fileReadRig, HALF_WIDTH } from './helpers/fileReadRig';
import { rawChunkDecoder } from './fixtures/copc/stockpileCopc';
import { applyFileRead, FILE_READ_REASONS, readProfileFromFile, releaseFileRead } from '../src/app/profileFileRead';

beforeAll(() => {
  installFakeDom({ ns: true });
  (globalThis as { window?: unknown }).window ??= { addEventListener: () => {}, removeEventListener: () => {} };
});

type Rig = Awaited<ReturnType<typeof fileReadRig>>;
const read = (r: Rig, over: object = {}) => readProfileFromFile(r.ports, { id: 'p1', signal: new AbortController().signal, ...over });

async function held(opts: Parameters<typeof fileReadRig>[0] = {}) {
  const r = await fileReadRig(opts);
  const loaded = JSON.stringify(r.m().profileChart), record = JSON.stringify(r.m().profileProvenance);
  const got = (await read(r))!;
  expect(applyFileRead(r.ports, 'p1', got)).toBe(true);
  expect(JSON.stringify(r.m().profileChart)).not.toBe(loaded);
  return { r, loaded, record, got };
}

describe('the loaded chart after a read is let go', () => {
  it('is the one from before the read when the scan is closed', async () => {
    const { r, loaded, record } = await held();
    r.state.stream = null;
    r.state.resident = [];
    r.measure.settleFileReads();
    expect(JSON.stringify(r.m().profileChart)).toBe(loaded);
    expect(JSON.stringify(r.m().profileProvenance)).toBe(record);
    expect(r.measure.getSummaries()[0]!.profileChartWithheld).toBeUndefined();
  });

  it('is not cut through another scan opened beside it', async () => {
    const { r, loaded } = await held();
    r.openBeside();
    r.measure.settleFileReads();
    expect(JSON.stringify(r.m().profileChart)).toBe(loaded);
    expect(r.m().profileProvenance!.sources.map((s) => s.layerId)).toEqual(['streaming:stockpile.copc.laz']);
  });

  it('is saved as it was although its tiles are gone', async () => {
    const { r, loaded } = await held();
    r.state.resident = [];
    expect(JSON.stringify(r.measure.loadedProfile(r.m()).profileChart)).toBe(loaded);
  });

  it('follows the percentile and the stations chosen while the read was held', async () => {
    const { r, loaded } = await held();
    r.measure.resampleProfile('p1', { corridorWidthM: HALF_WIDTH, groundPercentile: 90, sampleCount: 12 });
    r.state.stream = null;
    r.state.resident = [];
    r.measure.settleFileReads();
    expect(r.m().profileChart).toHaveLength(12);
    expect(r.m().profileGroundPercentile).toBe(90);
    expect(JSON.stringify(r.m().profileChart)).not.toBe(loaded);
    expect(r.m().profileProvenance!.fileRead).toBeUndefined();
  });

  it('is not used for another line: that one is read again', async () => {
    const { r, loaded } = await held();
    r.m().points[1] = [r.b[0] - 5, r.b[1], r.b[2]];
    r.measure.settleFileReads();
    expect(JSON.stringify(r.m().profileChart)).not.toBe(loaded);
    expect(r.m().profileProvenance!.scope).toBe('resident-snapshot');
  });
});

describe('the read as history', () => {
  it('stays with the profile after the read is let go, and goes with the corridor', async () => {
    const { r, got } = await held();
    releaseFileRead(r.ports);
    expect(r.m().profileProvenance!.fileRead).toBeUndefined();
    expect(r.m().profileFileRead).toEqual(got.record);
    r.measure.resampleProfile('p1', { corridorWidthM: 3, groundPercentile: 25, sampleCount: 64 });
    expect(r.m().profileFileRead).toBeUndefined();
  });

  it('is not written for a profile that was never read from the file', async () => {
    const r = await fileReadRig();
    r.measure.settleFileReads();
    expect(r.m().profileFileRead).toBeUndefined();
  });
});

describe('a vertex drag over a held read', () => {
  const drag = (r: Rig): void => {
    const c = r.measure as unknown as { _drag: object; _measurements: { points: number[][] }[] };
    const m = r.m();
    c._drag = { id: 'p1', vi: 1, x: 0, y: 0, moved: true, start: m.points.map((p) => [...p]), layers: undefined, before: { ...m, points: m.points.map((p) => [...p]) }, withheld: undefined };
    m.points[1] = [r.b[0] - 6, r.b[1], r.b[2]];
  };

  it('keeps the read and its chart when the drag is cancelled', async () => {
    const { r, got } = await held();
    const chart = JSON.stringify(r.m().profileChart);
    drag(r);
    r.measure.settleFileReads();
    expect(r.measure.cancelDrag()).toBe(true);
    expect(r.m().points[1]).toEqual(r.b);
    expect(r.m().profileProvenance!.fileRead).toBe(got.record);
    expect(JSON.stringify(r.m().profileChart)).toBe(chart);
  });

  it('reads a chart that is read again meanwhile along the line from before the drag', async () => {
    const { r } = await held();
    const chart = JSON.stringify(r.m().profileChart), read = r.m().profileProvenance, to = [r.b[0] - 6, r.b[1], r.b[2]];
    drag(r);
    r.measure.resampleProfilesInPlace();
    expect(r.m().profileProvenance).not.toBe(read);
    expect(JSON.stringify(r.m().profileChart)).toBe(chart);
    expect(r.m().points[1]).toEqual(to);
    r.measure.cancelDrag();
    expect(JSON.stringify(r.m().profileChart)).toBe(chart);
    expect(r.m().points[1]).toEqual(r.b);
  });
});

describe('the returns kept', () => {
  const coloured = (seen: unknown[] = []) => ({
    decode: async (b: ArrayBuffer, meta: never, s: never) => {
      const chunk = await rawChunkDecoder.decode(b, meta, s);
      seen.push(meta);
      return { ...chunk, rgb: new Uint8Array(chunk.pointCount * 3).fill(200), rgbEightBit: true };
    },
  }) as never;

  it('have the colour depth the open scan has shown', async () => {
    const dark = await fileReadRig({ decoder: coloured() });
    dark.cloud.noteDecodedRgbDepth(false);
    for (const n of (await read(dark))!.nodes) expect([...n.channels!.rgb!].every((v) => v === 0)).toBe(true);
    // Control: with no 16-bit value seen anywhere, the channels are read as stored.
    const plain = await fileReadRig({ decoder: coloured() });
    for (const n of (await read(plain))!.nodes) expect([...n.channels!.rgb!].every((v) => v === 200)).toBe(true);
  });

  it('are not held when the file has none in the corridor, and the reason says so', async () => {
    const r = await fileReadRig();
    r.m().points = [[-5_000, -5_000, 0], [-4_990, -5_000, 0]];
    const e = await read(r).then(() => null, (x: unknown) => x);
    expect((e as Error | null)?.message).toBe('Not read: the file has no returns in this corridor.');
  });

  it('are not read when the corridor meets more nodes than a section can number', async () => {
    let decoded = 0;
    const r = await fileReadRig({ decoder: { decode: (b, meta, s) => { decoded++; return rawChunkDecoder.decode(b, meta, s); } } });
    const e = await read(r, { maxNodes: 2 }).then(() => null, (x: unknown) => x);
    expect((e as Error).message).toBe(FILE_READ_REASONS.nodes);
    expect(decoded).toBe(0);
  });
});
