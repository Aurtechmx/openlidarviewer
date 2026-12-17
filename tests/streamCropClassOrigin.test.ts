/**
 * streamCropClassOrigin.test.ts
 *
 * A crop exported from a streamed scan states how its class codes arose, as a
 * static export of the same codes states it. The streamed COPC crop takes the
 * origin the source read from the file's declaration (`classOrigin`): derived,
 * cleared, the producer's codes edited by hand, the producer's codes (null)
 * and a declaration that could not be read (undefined, written as unknown
 * origin). The LAS or LAZ crop streamed from disk reads the file's own head.
 * Each crop is written as LAS 1.4, CSV and XYZ and read back with the
 * project's readers beside the static control.
 */
import { describe, expect, it } from 'vitest';
import { StreamingPointCloud } from '../src/render/streaming/StreamingPointCloud';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import type { RangeSource } from '../src/io/range/RangeSource';
import { readStreamCrop, readStreamFileCrop, type StreamCrop } from '../src/app/streamCropExport';
import { convertCloud } from '../src/convert/convertCloud';
import { writeLas14 } from '../src/convert/writeLas';
import type { GlobalPoints } from '../src/convert/globalPoints';
import { loadLas } from '../src/io/loadLas';
import { loadXyz } from '../src/io/loadXyz';
import { toCsv } from '../src/io/exporters';
import { olvDeclarationLine, type OlvClassOrigin } from '../src/io/olvDeclaration';
import { rememberCloudFile } from '../src/io/sourceFiles';
import type { PointCloud } from '../src/model/PointCloud';
import type { ClipBox } from '../src/render/clip/clipBox';
import { buildSyntheticCopc } from './fixtures/copc/synthCopc';
import { rawChunkDecoder } from './fixtures/copc/stockpileCopc';

const METHOD = 'olv.class.derived-heuristic@3';
const N = 24;
const REC = 30; // PDRF 6
const CLASSES = [2, 6, 1, 5];

const ab = (u: Uint8Array): ArrayBuffer => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;

interface Case {
  readonly name: string;
  /** What the streamed source holds. */
  readonly streamed: OlvClassOrigin | null | undefined;
  /** The declared origin of the static control (null: none declared). */
  readonly control: OlvClassOrigin | null;
  /** The CSV `classification_origin` value both exports write. */
  readonly csv: string;
}

const CASES: Case[] = [
  { name: 'derived', streamed: { state: 'derived', method: METHOD }, control: { state: 'derived', method: METHOD }, csv: `derived:${METHOD}` },
  { name: 'cleared', streamed: { state: 'cleared' }, control: { state: 'cleared' }, csv: 'cleared' },
  { name: 'the producer\'s, edited by hand', streamed: { state: 'source', edited: true }, control: { state: 'source', edited: true }, csv: 'edited' },
  { name: 'the producer\'s (null)', streamed: null, control: null, csv: 'source' },
  { name: 'not read (undefined)', streamed: undefined, control: { state: 'source', originUnknown: true }, csv: 'unknown' },
];

/** An OpenLiDARViewer LAS 1.4 with `origin` declared (none for null). */
function olvLas(origin: OlvClassOrigin | null): Uint8Array {
  const x = new Float64Array(N);
  const y = new Float64Array(N);
  const z = new Float64Array(N);
  for (let i = 0; i < N; i++) { x[i] = 500 + i; y[i] = 500 + (i % 4); z[i] = 50 + (i % 3); }
  const pts: GlobalPoints = {
    count: N, x, y, z, intensity: new Uint16Array(N).fill(100),
    classification: Uint8Array.from({ length: N }, (_, i) => CLASSES[i % CLASSES.length]!),
  };
  const line = origin ? olvDeclarationLine({ classOrigin: origin }) : null;
  return writeLas14(pts, { provenance: ['Source: test scan', ...(line ? [line] : [])] });
}

/** A COPC of N records in one root node, with `text` as its record 3 provenance. */
function copcWith(text: string, systemIdentifier: string): ArrayBuffer {
  const { buffer } = buildSyntheticCopc({
    pointFormat: 6, pointRecordLength: REC,
    nodes: [{ key: [0, 0, 0, 0], pointCount: N, byteSize: N * REC }],
    extraBytesVlr: new TextEncoder().encode(`${text}\0`), extraVlrRecordId: 3, extraVlrDescription: 'OpenLiDARViewer provenance',
  });
  const id = new Uint8Array(32);
  id.set(new TextEncoder().encode(systemIdentifier));
  new Uint8Array(buffer).set(id, 26);
  const view = new DataView(buffer);
  const start = view.getUint32(96, true);
  for (let i = 0; i < N; i++) {
    const p = start + i * REC;
    view.setInt32(p, (500 + i) * 100, true);
    view.setInt32(p + 4, (500 + (i % 4)) * 100, true);
    view.setInt32(p + 8, (50 + (i % 3)) * 100, true);
    view.setUint16(p + 12, 100, true);
    view.setUint8(p + 14, 1 | (1 << 4));
    view.setUint8(p + 16, CLASSES[i % CLASSES.length]!);
  }
  return buffer;
}

/** A range source whose read of the whole VLR block fails, so the declaration is not read. */
function failingBlockRead(buffer: ArrayBuffer): RangeSource {
  const inner = new ArrayBufferRangeSource(buffer);
  return new Proxy(inner, {
    get(target, prop, receiver) {
      if (prop === 'readRange') {
        return (offset: number, length: number, signal?: AbortSignal) => offset === 0 && length > 16384
          ? Promise.reject(new Error('read failed'))
          : target.readRange(offset, length, signal);
      }
      const v = Reflect.get(target, prop, receiver) as unknown;
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
}

/** The streamed COPC whose source holds `origin`. */
async function streamFor(origin: OlvClassOrigin | null | undefined): Promise<StreamingPointCloud> {
  if (origin === undefined) {
    // The declaration sits past the head slice and its block read fails.
    const text = `${'x'.repeat(20_000)}\n${olvDeclarationLine({ classOrigin: { state: 'derived', method: METHOD } })!}`;
    return StreamingPointCloud.open(failingBlockRead(copcWith(text, 'OpenLiDARViewer')), 'unread.copc.laz');
  }
  // A null origin: another writer's file, whose declaration line is not read.
  const text = olvDeclarationLine({ classOrigin: origin ?? { state: 'cleared' } })!;
  return StreamingPointCloud.open(new ArrayBufferRangeSource(copcWith(text, origin ? 'OpenLiDARViewer' : 'PDAL')), 'scan.copc.laz');
}

async function copcCrop(origin: OlvClassOrigin | null | undefined): Promise<StreamCrop> {
  const cloud = await streamFor(origin);
  expect(cloud.classOrigin).toEqual(origin);
  const o = cloud.renderOrigin;
  const clip: ClipBox = {
    box: { min: [500 - o[0] - 1, 500 - o[1] - 1, 50 - o[2] - 1], max: [500 + N - o[0] + 1, 504 - o[1] + 1, 53 - o[2] + 1] },
    mode: 'keep-inside', enabled: true,
  };
  const viewer = { streamingCloud: cloud as object | null, streamingDecoder: rawChunkDecoder, clouds: () => [] as string[] };
  const out = await readStreamCrop(viewer, clip, new AbortController().signal, () => {});
  expect('refusal' in out, 'refusal' in out ? out.refusal : '').toBe(false);
  expect((out as StreamCrop).cloud.pointCount).toBe(N);
  return out as StreamCrop;
}

/** How a cloud's class codes arose, as every export reads it. */
function originOf(c: PointCloud) {
  return {
    provenance: c.classificationProvenance,
    method: c.derivedMethod ?? null,
    edited: c.classMark.edited === true,
    filled: c.classMark.filled === true,
    unknown: c.classMark.originUnknown === true,
  };
}

/** The `classification_origin` value of the first CSV row. */
function csvOrigin(c: PointCloud): string {
  const [head, first] = toCsv(c).split('\n');
  return first!.split(',')[head!.split(',').indexOf('classification_origin')]!;
}

/** The origin each export of `c` reads back as: LAS 1.4, XYZ and the CSV column. */
async function exported(c: PointCloud) {
  const las = convertCloud(c, { format: 'las14' }).file!.bytes;
  const xyz = convertCloud(c, { format: 'xyz', allowSpectralLoss: true }).file!.bytes;
  return {
    las: originOf(await loadLas(ab(las), 'las', 'out.las')),
    xyz: originOf(await loadXyz(ab(xyz), 'out.xyz')),
    csv: csvOrigin(c),
  };
}

describe('a streamed COPC crop states the class origin a static export states', () => {
  for (const c of CASES) {
    it(c.name, async () => {
      const crop = await copcCrop(c.streamed);
      const control = await loadLas(ab(olvLas(c.control)), 'las', 'control.las');
      expect(originOf(crop.cloud)).toEqual(originOf(control));
      const got = await exported(crop.cloud);
      const want = await exported(control);
      expect(got).toEqual(want);
      expect(got.csv).toBe(c.csv);
      expect(got.las.provenance).toBe(c.control?.state ?? 'source');
      expect(got.las.unknown).toBe(c.streamed === undefined);
    });
  }
});

describe('a LAS crop streamed from disk states the class origin a static export states', () => {
  for (const c of CASES.filter((k) => k.streamed !== undefined)) {
    it(c.name, async () => {
      const bytes = olvLas(c.control);
      const stream = { kind: 'tiles', name: 'heavy.las', renderOrigin: [0, 0, 0] as const };
      rememberCloudFile(stream, new File([ab(bytes)], 'heavy.las'));
      const out = await readStreamFileCrop({ streamingCloud: stream, streamingDecoder: null, clouds: () => [] }, null, new AbortController().signal, () => {});
      expect('refusal' in out, 'refusal' in out ? out.refusal : '').toBe(false);
      const control = await loadLas(ab(bytes), 'las', 'control.las');
      const got = await exported((out as StreamCrop).cloud);
      expect(got).toEqual(await exported(control));
      expect(got.csv).toBe(c.csv);
    });
  }
});
