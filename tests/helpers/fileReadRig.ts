/**
 * fileReadRig.ts: the stockpile as an open streamed COPC file, with one coarse
 * node loaded, a real measure controller and the profile seam between them.
 */
import { StreamingPointCloud } from '../../src/render/streaming/StreamingPointCloud';
import { ArrayBufferRangeSource } from '../../src/io/range/ArrayBufferRangeSource';
import { createProfileSectionSeam, type ProfileSeamResidentNode } from '../../src/render/measure/profileSectionSeam';
import { MeasureController } from '../../src/render/measure/MeasureController';
import type { ProfileReturnsPorts, StreamedScan } from '../../src/app/profileReturnsExport';
import type { FileReadPorts } from '../../src/app/profileFileRead';
import type { ChunkDecoder } from '../../src/io/copc/copcChunkDecode';
import type { Vec3 } from '../../src/render/measure/types';
import { buildStockpileCopc, OFFSET, rawChunkDecoder, STEP, stockpileRecords, type Rec } from '../fixtures/copc/stockpileCopc';

export const HALF_WIDTH = 1.5;

type SeamLayer = ReturnType<Parameters<typeof createProfileSectionSeam>[0]['layers']> extends Iterable<infer L> ? L : never;

export async function fileReadRig(opts: { decoder?: ChunkDecoder; kind?: string; statics?: number; metres?: number | null; loaded?: boolean } = {}) {
  const line: Rec[] = Array.from({ length: 140 }, (_, i) => ({ x: 845_000 + i * 250, y: 850_000 + i * 78, z: 24_000 + (i % 9) * 10, cls: 2, withheld: i % 20 === 0 }));
  const records = [...stockpileRecords(), ...line];
  const fixture = await buildStockpileCopc(OFFSET, undefined, records);
  const cloud = await StreamingPointCloud.open(new ArrayBufferRangeSource(fixture.buffer.slice(0)), 'stockpile.copc.laz');
  const o = cloud.renderOrigin;
  const at = (r: { x: number; y: number; z: number }): Vec3 => [r.x * STEP + OFFSET[0] - o[0], r.y * STEP + OFFSET[1] - o[1], r.z * STEP + OFFSET[2] - o[2]];
  const a = at({ x: 845_000, y: 850_000, z: 24_000 }), b = at({ x: 880_000, y: 861_000, z: 24_000 });
  // What the display holds: a few returns on the line, 5 m above the ground.
  const node = (key: string, lift: number): ProfileSeamResidentNode => {
    const recs = line.filter((_, i) => i % 2 === 0);
    return { key, positions: Float32Array.from(recs.flatMap((r) => at({ ...r, z: r.z + lift }))), channels: { classification: new Uint8Array(recs.length).fill(2), classificationFlags: new Uint8Array(recs.length) } };
  };
  const state = {
    stream: { cloud: opts.kind ? { kind: opts.kind, name: 'x' } : cloud, decoder: opts.decoder ?? rawChunkDecoder, statics: opts.statics ?? 0 } as StreamedScan | null,
    resident: opts.loaded === false ? [] : [node('0-0-0-0', 5_000)],
    crs: null as object | null,
    layers: [] as SeamLayer[],
    node,
  };
  const measure = new MeasureController({ onExit: () => {} } as unknown as ConstructorParameters<typeof MeasureController>[0]);
  const seam = createProfileSectionSeam({
    layers: () => state.layers, residentNodes: () => state.resident, streamingMayCombine: (statics) => state.stream !== null && statics === 0, worldUp: () => [0, 0, 1],
    streamingCoverage: () => ({ knownNodeCount: 99, residentNodeCount: state.resident.length, hierarchyComplete: true }),
    streamingSourceId: () => 'streaming:stockpile.copc.laz',
  });
  measure.setContext({ worldUp: [0, 0, 1], origin: [o[0], o[1], o[2]] });
  measure.setProfileSampler((p, q, so) => seam.sampleSeries(p, q, so));
  measure.heldFileRead = () => seam.fileRead()?.record ?? null;
  measure.loadMeasurements([
    { id: 'p1', kind: 'profile', name: 'Profile 1', points: [a, b], profileCorridorWidth: HALF_WIDTH, profileChart: [{ distance: 0, height: 0 }, { distance: 1, height: 0 }] } as never,
  ]);
  measure.resampleProfilesInPlace();
  const returns = {
    measure: () => measure, layers: () => null, classificationEpoch: () => 0, returnReaders: () => seam.returnReaders(),
    crs: () => state.crs, metresPerUnit: () => (opts.metres === undefined ? 1 : opts.metres), streamed: () => state.stream,
    source: () => ({ scanName: 'stockpile', crs: null, verticalDatum: null, refused: null }),
  } as unknown as ProfileReturnsPorts;
  const ports: FileReadPorts = { returns, measure: () => measure, seam: () => seam };
  const m = () => measure.getMeasurements()[0]!;
  /** A second scan shown beside the stream, with returns 80 m up along the line. */
  const openBeside = (): void => {
    const positions = Float32Array.from(line.flatMap((p) => at({ ...p, z: p.z + 80_000 })));
    state.layers = [{ id: 'other', displayName: 'other', mesh: { visible: true }, locked: false, positions, channels: {}, bounds: null } as unknown as SeamLayer];
    state.stream = { ...state.stream!, statics: 1 };
  };
  return { cloud, fixture, records, state, measure, seam, returns, ports, m, a, b, origin: o, openBeside };
}

/** The records of the file inside a capsule, from the endpoints alone. */
export function scanned(r: Awaited<ReturnType<typeof fileReadRig>>, half = HALF_WIDTH): Rec[] {
  const { a, b, origin: o } = r;
  const dx = b[0] - a[0], dy = b[1] - a[1];
  return r.records.filter((p) => {
    const x = Math.fround(p.x * STEP + OFFSET[0] - o[0]), y = Math.fround(p.y * STEP + OFFSET[1] - o[1]);
    const t = Math.min(1, Math.max(0, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy) <= half;
  });
}
