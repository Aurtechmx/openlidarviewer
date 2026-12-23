/**
 * The display tiles of a streamed COPC or EPT scan are decoded without scan
 * angle, user data, scanner channel, scan direction and edge of flight line. A
 * LAS export of those points writes the fields as 0, and the export summary,
 * the conversion report and the file say so.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { convertCloud } from '../src/convert/convertCloud';
import { LEGACY_CLASS_REINTERPRETATION_OPT_IN, type ConvertFormat } from '../src/convert/types';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { parseCopcMetadata } from '../src/io/copc/copcHeader';
import { decodeEptBinaryTile } from '../src/io/ept/eptBinaryDecode';
import type { EptSchemaField } from '../src/io/ept/eptTypes';
import { wktForEpsg } from '../src/io/epsgWkt';
import { parseLasHeaderFields } from '../src/io/lasHeader';
import { StreamingPointCloud } from '../src/render/streaming/StreamingPointCloud';
import { buildResidentSnapshot, streamedMetadata } from '../src/render/streaming/residentSnapshot';
import { readStreamCrop } from '../src/app/streamCropExport';
import type { PointCloud } from '../src/model/PointCloud';
import { buildSyntheticCopc } from './fixtures/copc/synthCopc';
import { rawChunkDecoder } from './fixtures/copc/stockpileCopc';
import { exportNote, installFakeDom, panelFor, pickFormat } from './helpers/exportPanelHarness';

vi.mock('../src/io/download', () => ({ downloadBytes: () => {}, triggerDownload: () => {} }));
beforeAll(() => installFakeDom());

const REC = 30; // PDRF 6
const N = 4;
const EVENT = 'acquisition-not-read';
const LAS14_LOSS = 'Scan angle, user data, scanner channel, scan direction and edge of flight line are written as 0';
const LAS12_LOSS = 'Scan angle, user data, scan direction and edge of flight line are written as 0';

/** Four PDRF 6 records with scan angle 15 degrees (2500 steps of 0.006) and user data 9. */
async function openCopc(classCode = 2): Promise<StreamingPointCloud> {
  const { buffer } = buildSyntheticCopc({
    pointFormat: 6, pointRecordLength: REC, scale: [0.001, 0.001, 0.001], offset: [500_000, 4_100_000, 0],
    center: [500_050, 4_100_050, 50], halfsize: 64, globalEncoding: 17, wkt: wktForEpsg(32610)!,
    nodes: [{ key: [0, 0, 0, 0], pointCount: N, byteSize: N * REC }],
  });
  expect(parseCopcMetadata(buffer).header.pointCount).toBe(N);
  const view = new DataView(buffer);
  const start = view.getUint32(96, true);
  for (let k = 0; k < N; k++) {
    const p = start + k * REC;
    for (let a = 0; a < 3; a++) view.setInt32(p + a * 4, 40_000 + k * 1000, true);
    view.setUint8(p + 14, 0x11);
    view.setUint8(p + 16, classCode);
    view.setUint8(p + 17, 9);
    view.setInt16(p + 18, 2500, true);
    view.setFloat64(p + 22, 300_000_000 + k, true);
  }
  return StreamingPointCloud.open(new ArrayBufferRangeSource(buffer), 'angles.copc.laz');
}

async function copcSnapshot(cloud: StreamingPointCloud): Promise<PointCloud> {
  const chunks = [];
  for (const { record } of cloud.octree.nodes()) {
    chunks.push(await rawChunkDecoder.decode(await cloud.readNodeChunk(record), cloud.decodeMeta(record)));
  }
  return buildResidentSnapshot(chunks, {
    source: cloud, origin: cloud.renderOrigin, name: cloud.name, sourceFormat: 'laz', ...streamedMetadata(cloud, cloud.crs()),
  })!;
}

const field = (name: string, type: EptSchemaField['type'], size: number, scale?: number): EptSchemaField =>
  ({ name, type, size, ...(scale !== undefined ? { scale } : {}) } as EptSchemaField);
const XYZ = [field('X', 'signed', 4, 0.01), field('Y', 'signed', 4, 0.01), field('Z', 'signed', 4, 0.01)];
const EPT_ANGLES = [...XYZ, field('ScanAngleRank', 'float', 4), field('UserData', 'unsigned', 1), field('ScanDirectionFlag', 'unsigned', 1)];

/** The display snapshot of a one-tile binary EPT with `schema`; every byte of the tile is 1. */
function eptSnapshot(schema: readonly EptSchemaField[]): PointCloud {
  const stride = schema.reduce((n, f) => n + f.size, 0);
  const tile = new Uint8Array(N * stride).fill(1).buffer;
  return buildResidentSnapshot([decodeEptBinaryTile(tile, N, schema, [0, 0, 0])], {
    origin: [0, 0, 0], name: 'ept', sourceFormat: 'laz', ...streamedMetadata({ kind: 'ept', metadata: { schema } }, null),
  })!;
}

function convert(cloud: PointCloud, format: ConvertFormat) {
  const { file, report } = convertCloud(cloud, { format });
  expect(file, report.log.map((l) => l.message).join('\n')).not.toBeNull();
  const bytes = file!.bytes;
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  return {
    buf,
    text: new TextDecoder('latin1').decode(bytes),
    event: (report.events ?? []).find((e) => e.id === EVENT),
  };
}

function scanAngles14(buf: ArrayBuffer): number[] {
  const h = parseLasHeaderFields(buf);
  const v = new DataView(buf);
  return Array.from({ length: Number(h.pointCount) }, (_, k) => v.getInt16(h.offsetToPointData + k * h.pointDataRecordLength + 18, true));
}

describe('LAS export of a streamed COPC display sample', () => {
  it('LAS 1.4 names the five fields it writes as 0, in the report and in the file', async () => {
    const out = convert(await copcSnapshot(await openCopc()), 'las14');
    expect(scanAngles14(out.buf)).toEqual([0, 0, 0, 0]);
    expect(out.event).toMatchObject({ kind: 'dropped', level: 'warn', points: N });
    expect(out.event!.message).toContain(LAS14_LOSS);
    expect(out.text).toContain(LAS14_LOSS);
    expect(out.event!.message).toContain('Convert at full resolution with a Keep inside clip box keeps them when this scan is the only one open.');
  });

  it('LAS 1.2 leaves out the scanner channel, which it has no field for', async () => {
    const out = convert(await copcSnapshot(await openCopc()), 'las');
    expect(out.event!.message).toContain(LAS12_LOSS);
    expect(out.text).toContain(LAS12_LOSS);
  });

  it('LAS 1.2 is refused for class 12, reserved in format 6 and overlap in LAS 1.2, until allowed', async () => {
    const cloud = await copcSnapshot(await openCopc(12));
    const refused = convertCloud(cloud, { format: 'las' });
    expect(refused.file).toBeNull();
    expect(refused.report.log.find((l) => l.level === 'error')?.message).toContain(LEGACY_CLASS_REINTERPRETATION_OPT_IN);
    expect(convertCloud(cloud, { format: 'las', allowLegacyClassReinterpretation: true }).file).not.toBeNull();
  });

  it('XYZ says nothing about them', async () => {
    expect(convert(await copcSnapshot(await openCopc()), 'xyz').event).toBeUndefined();
  });

  it('full resolution inside a clip box keeps the scan angle and gives no notice', async () => {
    const cloud = await openCopc();
    const crop = await readStreamCrop(
      { streamingCloud: cloud, streamingDecoder: rawChunkDecoder, clouds: () => [] },
      { box: { min: [-1000, -1000, -1000], max: [1000, 1000, 1000] }, mode: 'keep-inside', enabled: true },
      new AbortController().signal, () => {},
    );
    if ('refusal' in crop) throw new Error(crop.refusal);
    const out = convert(crop.cloud, 'las14');
    expect(scanAngles14(out.buf)).toEqual([2500, 2500, 2500, 2500]);
    expect(out.event).toBeUndefined();
  });
});

describe('LAS export of a streamed EPT display sample', () => {
  it('names the fields the schema declares', () => {
    const out = convert(eptSnapshot(EPT_ANGLES), 'las');
    expect(out.event!.message).toContain('Scan angle, user data and scan direction are written as 0');
    expect(out.text).toContain('Scan angle, user data and scan direction are written as 0');
    // An EPT scan is not read again, so no way to keep them is offered.
    expect(out.event!.message).toMatch(/do not hold the source values\.$/);
  });

  it('says nothing when the schema declares none', () => {
    expect(convert(eptSnapshot(XYZ), 'las').event).toBeUndefined();
  });
});

describe('Export panel summary of a streamed scan', () => {
  it('offers no full-resolution read for an EPT scan', async () => {
    const { streamedExportFacts } = await import('../src/ui/ExportPanel');
    const root = await panelFor(null as never, {
      summaryInfo: () => ({
        pointCount: N, hasRgb: false, hasGpsTime: true, crsName: null, hasWkt: true, classProvenance: 'source',
        ...streamedExportFacts({ kind: 'ept', metadata: { schema: EPT_ANGLES } } as never),
      }),
    });
    pickFormat(root, 'LAS 1.2');
    expect(exportNote(root).textContent).toContain('Scan angle, user data and scan direction are written as 0');
    expect(exportNote(root).textContent).not.toContain('Convert at full resolution');
  });

  it('names the fields before the export', async () => {
    const { streamedExportFacts } = await import('../src/ui/ExportPanel');
    const cloud = await openCopc();
    const root = await panelFor(null as never, {
      summaryInfo: () => ({
        pointCount: N, hasRgb: false, hasGpsTime: true, crsName: null, hasWkt: true, classProvenance: 'source', ...streamedExportFacts(cloud),
      }),
      getResolvedSourceCrs: () => cloud.crs(),
    });
    pickFormat(root, 'LAS 1.2');
    expect(exportNote(root).textContent).toContain(LAS12_LOSS);
    expect(exportNote(root).textContent).toContain('with a Keep inside clip box');
    pickFormat(root, 'LAS 1.4');
    expect(exportNote(root).textContent).toContain(LAS14_LOSS);
    pickFormat(root, 'XYZ');
    expect(exportNote(root).textContent).not.toContain('written as 0');
  });
});
