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
import { buildResidentSnapshot, streamedMetadata } from '../src/render/streaming/residentSnapshot';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import type { RangeSource } from '../src/io/range/RangeSource';
import { readStreamCrop, readStreamFileCrop, type StreamCrop } from '../src/app/streamCropExport';
import { convertCloud } from '../src/convert/convertCloud';
import { writeLas14 } from '../src/convert/writeLas';
import type { GlobalPoints } from '../src/convert/globalPoints';
import { loadLas } from '../src/io/loadLas';
import { loadXyz } from '../src/io/loadXyz';
import { toCsv } from '../src/io/exporters';
import { OLV_SYSTEM_IDENTIFIER, olvDeclarationLine, readOlvProvenanceText, type OlvClassOrigin } from '../src/io/olvDeclaration';
import { buildExportAdapter } from '../src/render/exportAdapter';
import { figureClassificationLine, measurementCsvProvenance } from '../src/export/exportProvenanceLines';
import { activeScanBasisOf } from '../src/app/measurementScanHooks';
import { rememberCloudFile } from '../src/io/sourceFiles';
import type { PointCloud } from '../src/model/PointCloud';
import type { ClipBox } from '../src/render/clip/clipBox';
import { buildSyntheticCopc } from './fixtures/copc/synthCopc';
import { rawChunkDecoder } from './fixtures/copc/stockpileCopc';

const METHOD = 'olv.class.derived-heuristic@3';
const N = 24;
const REC = 30; // PDRF 6
const CLASSES = [2, 6, 1, 5];

const text = (u: Uint8Array): string => new TextDecoder().decode(u);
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
  { name: 'filled, then edited by hand', streamed: { state: 'derived', method: METHOD, filled: true, edited: true }, control: { state: 'derived', method: METHOD, filled: true, edited: true }, csv: `derived:${METHOD}+filled+edited` },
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

/** A range source whose reads of the VLR block past the first 16,384 bytes fail, so the declaration is not read. */
function failingBlockRead(buffer: ArrayBuffer): RangeSource {
  const inner = new ArrayBufferRangeSource(buffer);
  const blockEnd = new DataView(buffer).getUint32(96, true);
  return new Proxy(inner, {
    get(target, prop, receiver) {
      if (prop === 'readRange') {
        return (offset: number, length: number, signal?: AbortSignal) => offset < blockEnd && offset + length > 16384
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
  return cropOf(cloud);
}

async function cropOf(cloud: StreamingPointCloud): Promise<StreamCrop> {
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

/** The class lines a LAS 1.4 export of `c` holds: what the classes are, and whether they were edited. */
function lasClassLines(c: PointCloud): { readonly what: string | null; readonly edited: string } {
  const las = ab(convertCloud(c, { format: 'las14' }).file!.bytes);
  const view = new DataView(las);
  const lines = readOlvProvenanceText(las, view.getUint16(94, true), view.getUint32(100, true), OLV_SYSTEM_IDENTIFIER)!.split('\n');
  // For codes of unknown origin the edit line says it as well.
  return { what: lines.find((l) => l.startsWith('Classes: ') && !l.includes('origin unknown')) ?? null, edited: lines.find((l) => l.startsWith('Classes edited in app: '))! };
}

/** The figure note and the class lines of the measurement CSV's text file for one scan. */
function figureAndSidecar(key: object, streamed: boolean) {
  const layer = { mode: 'classification', visible: true, placement: null, cloud: key };
  const adapter = buildExportAdapter({
    clouds: () => new Map(streamed ? [] : [['a', layer]]), streaming: () => (streamed ? { cloud: key } : null),
  } as never);
  const sidecar = measurementCsvProvenance({ generatedAt: '', source: 's', crsName: 'none', digests: null } as never, activeScanBasisOf({ key, streamed }, 0)!);
  return { figure: figureClassificationLine(adapter.classificationProvenance!()!), sidecar: sidecar.split('\n').filter((l) => l.startsWith('Classes')) };
}

describe('a figure, a measurement CSV and a LAS export of one scan state the same class origin', () => {
  for (const c of CASES) {
    it(c.name, async () => {
      const { what, edited } = lasClassLines((await copcCrop(c.streamed)).cloud);
      if (c.control?.state === 'derived') expect(what).toContain(METHOD);
      if (c.control?.state === 'cleared') expect(what).toContain('source classes cleared in viewer');
      // The producer's own classes need no note on a figure.
      const figure = c.streamed === null ? null : `${what ? `${what}${what.endsWith('.') ? '' : '.'} ` : ''}${edited}.`;
      const want = { figure, sidecar: [edited, ...(what ? [what] : [])] };
      expect(figureAndSidecar(await streamFor(c.streamed), true)).toEqual(want);
      const control = await loadLas(ab(olvLas(c.control)), 'las', 'control.las');
      expect(lasClassLines(control)).toEqual({ what, edited });
      if (c.streamed !== undefined) expect(figureAndSidecar(control, false)).toEqual(want);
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

describe('a streamed COPC that declares its intensity normalised', () => {
  const open = () => StreamingPointCloud.open(new ArrayBufferRangeSource(copcWith(olvDeclarationLine({ intensityNormalised: true })!, 'OpenLiDARViewer')), 'scan.copc.laz');
  const column = (c: PointCloud): string | undefined => toCsv(c).split('\n')[0]!.split(',').find((n) => n.startsWith('intensity'));

  it('names it so in the exports of a crop, as a whole-file load does', async () => {
    const { cloud } = await cropOf(await open());
    expect(cloud.metadata?.intensityNormalisation).toEqual({ rescaled: true, scans: [] });
    expect(column(cloud)).toBe('intensity_normalised');
    const back = await loadLas(ab(convertCloud(cloud, { format: 'las14' }).file!.bytes), 'las', 'out.las');
    expect(back.metadata?.intensityNormalisation).toEqual(cloud.metadata?.intensityNormalisation);
  });

  it('names it so in the exports of the loaded points', async () => {
    const cloud = await open();
    const decoded = (await cropOf(cloud)).cloud;
    const chunk = { pointCount: N, positions: decoded.positions, intensity: decoded.intensity!, classification: decoded.classification! };
    const snapshot = buildResidentSnapshot([chunk as never], { origin: cloud.renderOrigin, name: cloud.name, sourceFormat: 'laz', ...streamedMetadata(cloud, null) })!;
    expect(column(snapshot)).toBe('intensity_normalised');
    const las = text(convertCloud(snapshot, { format: 'las', allowSpectralLoss: true }).file!.bytes);
    expect(las).toContain('intensity=normalised');
  });
});
