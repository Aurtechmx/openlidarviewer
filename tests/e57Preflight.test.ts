/**
 * e57Preflight.test.ts
 *
 * The E57 preflight: what a file declares about itself, read without decoding
 * a point.
 *
 * LAS/LAZ get a budget plan because their public header is in the head slice.
 * E57's equivalent facts — a `recordCount` and a prototype per scan — live in
 * the XML section instead, which the 48-byte header locates exactly. Reading
 * them costs the head slice plus the pages the XML occupies: tens of KB on a
 * 600 MB file. That is the whole basis for planning an E57 decode before it
 * allocates, so this file pins both halves — the two-slice read path a caller
 * holding a `File` uses, and the summary the plan is built from.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  preflightE57,
  preflightE57FromXmlPages,
  e57XmlPageRun,
  e57XmlPageRunFromHead,
  summariseE57Scans,
  e57FieldIsConsumed,
  e57LocalFieldName,
  E57_CONSUMED_FIELDS,
} from '../src/io/e57/preflight';
import { e57BytesPerRecord, planE57Decode } from '../src/io/loadPlan';
import { parseE57Header } from '../src/io/e57/header';
import { ATTR_COLOUR_INVALID, ATTR_INTENSITY_INVALID } from '../src/model/PointCloud';
import { toCsv } from '../src/io/exporters';
import { loadE57 } from '../src/io/loadE57';
import { buildE57 } from './helpers/e57Writer';
import type { E57Scan, E57Field } from '../src/io/e57/schema';

const HEAD_SLICE_BYTES = 16384;

function read(path: string): ArrayBuffer {
  const b = readFileSync(new URL(path, import.meta.url));
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
}

/**
 * The two-slice read a caller holding a `File` performs: a head slice for the
 * header, then exactly the pages the XML lives on. Returns the bytes read
 * alongside the result so the test can assert the cost, not just the answer.
 */
function preflightByTwoSlices(file: ArrayBuffer): {
  result: ReturnType<typeof preflightE57>;
  bytesRead: number;
} {
  const head = file.slice(0, Math.min(HEAD_SLICE_BYTES, file.byteLength));
  const run = e57XmlPageRunFromHead(head, file.byteLength);
  const pages = new Uint8Array(file, run.physicalStart, run.physicalEnd - run.physicalStart);
  return {
    result: preflightE57FromXmlPages(pages, run),
    bytesRead: head.byteLength + pages.length,
  };
}

describe('E57 preflight — committed fixtures', () => {
  it('recovers the record count and attributes of a colour + intensity scan', () => {
    const pre = preflightE57(read('./pumpARowColumnIndexNoInvalidPoints.e57'));
    expect(pre.scanCount).toBe(1);
    expect(pre.mergeableScanCount).toBe(1);
    expect(pre.recordCount).toBe(155_201);
    expect(pre.skippedRecordCount).toBe(0);
    expect(pre.attributes).toEqual({
      hasColor: true,
      hasIntensity: true,
      hasClassification: false,
      hasNormals: false,
      hasAttributeMask: true,
      e57OtherBytes: 8, // ScaledInteger intensity can require a measured copy.
    });
  });

  it('counts only the columns the loader consumes', () => {
    // Eight Float64 point columns — cartesian x/y/z + invalid state + colour
    // x3 + intensity — at eight bytes each, plus the two Uint16 index columns
    // this scan's grid declaration earns it.
    const pre = preflightE57(read('./pumpARowColumnIndexNoInvalidPoints.e57'));
    expect(pre.decodeBytesPerRecord).toBe(8 * 8 + 2 + 2);
  });

  it('recovers a bare Float scan with no attributes', () => {
    const pre = preflightE57(read('./bunnyFloat.e57'));
    expect(pre.recordCount).toBe(30_571);
    expect(pre.attributes.hasColor).toBe(false);
    expect(pre.attributes.hasIntensity).toBe(false);
  });

  it('resolves namespaced normals by their local name', () => {
    // Normals ride the `nor:` surface-normals extension, so the prototype keys
    // are `nor:normalX` and friends. `loadE57` resolves them by local name and
    // the preflight has to agree, or the estimate misses 12 bytes a point.
    const pre = preflightE57(read('./fixtures/synthetic-normals.e57'));
    expect(pre.attributes.hasNormals).toBe(true);
  });

  it('the two-slice read agrees with the whole-buffer read', () => {
    for (const path of [
      './pumpARowColumnIndexNoInvalidPoints.e57',
      './bunnyFloat.e57',
      './fixtures/synthetic.e57',
      './fixtures/e57-libe57format/ColouredCubeFloat.e57',
    ]) {
      const file = read(path);
      expect(preflightByTwoSlices(file).result).toEqual(preflightE57(file));
    }
  });

  it('reads a small fraction of the file, not the file', () => {
    // The claim the whole preflight rests on. On the 2.6 MB fixture the XML is
    // a few KB; the ratio only improves as files grow, because the XML section
    // describes scans rather than points.
    const file = read('./pumpARowColumnIndexNoInvalidPoints.e57');
    const { bytesRead } = preflightByTwoSlices(file);
    expect(bytesRead).toBeLessThan(file.byteLength / 10);
  });
});

describe('E57 preflight — refusals', () => {
  it('refuses a corrupt XML page rather than planning from damaged bytes', () => {
    const file = read('./pumpARowColumnIndexNoInvalidPoints.e57');
    const head = file.slice(0, HEAD_SLICE_BYTES);
    const run = e57XmlPageRunFromHead(head, file.byteLength);
    const pages = new Uint8Array(
      file.slice(run.physicalStart, run.physicalEnd),
    );
    pages[run.logicalOffset + 8] ^= 0xff;
    expect(() => preflightE57FromXmlPages(pages, run)).toThrow(/CRC-32C/);
  });

  it('refuses a header whose XML section runs past the file', () => {
    const file = read('./bunnyFloat.e57');
    const header = parseE57Header(file);
    expect(() =>
      e57XmlPageRun({ ...header, xmlLogicalLength: header.filePhysicalLength * 2 }),
    ).toThrow(/past the file/);
  });

  it('refuses an XML offset that points into a page checksum', () => {
    const file = read('./bunnyFloat.e57');
    const header = parseE57Header(file);
    // The last four bytes of a 1024-byte page are the CRC trailer, not payload.
    expect(() => e57XmlPageRun({ ...header, xmlPhysicalOffset: 1021 })).toThrow(
      /page checksum/,
    );
  });

  it('reads the header out of a head slice without calling the file truncated', () => {
    // `parseE57Header` compares the declared length against the buffer it was
    // handed. A head slice is shorter than the file by design, so the preflight
    // has to pass the real length or every large file reads as truncated.
    const file = read('./bunnyFloat.e57');
    const head = file.slice(0, 128);
    expect(() => parseE57Header(head)).toThrow(/truncated/);
    expect(parseE57Header(head, file.byteLength).pageSize).toBe(1024);
  });
});

// ────────────────────────────────────────────────────────────────────────────
// summariseE57Scans — the attribute rules, mirrored from loadE57
// ────────────────────────────────────────────────────────────────────────────

function field(name: string): E57Field {
  return { name, type: 'float', floatBytes: 8 };
}

function scan(name: string, recordCount: number, fields: string[]): E57Scan {
  return {
    name,
    guid: `guid-${name}`,
    recordCount,
    fileOffset: 0,
    prototype: fields.map(field),
    pose: null,
    colorLimits: null,
    intensityLimits: null,
    indexBounds: null,
    structuredFields: {
      rowIndex: fields.includes('rowIndex'),
      columnIndex: fields.includes('columnIndex'),
      returnIndex: fields.includes('returnIndex'),
      returnCount: fields.includes('returnCount'),
      sphericalRange: fields.includes('sphericalRange'),
    },
  };
}

const XYZ = ['cartesianX', 'cartesianY', 'cartesianZ'];
const RGB = ['colorRed', 'colorGreen', 'colorBlue'];

describe('summariseE57Scans', () => {
  it('colour, intensity and classes count when any merged scan carries them, normals only when all do', () => {
    const NORMALS = ['nor:normalX', 'nor:normalY', 'nor:normalZ'];
    const pre = summariseE57Scans([
      scan('rich', 100, [...XYZ, ...RGB, 'intensity', 'classification', ...NORMALS]),
      scan('bare', 100, XYZ),
    ]);
    expect(pre.attributes).toEqual({ hasColor: true, hasIntensity: true, hasClassification: true, hasNormals: false, hasAttributeMask: true, e57OtherBytes: 8 });
  });

  it('colour needs its three channels in one scan', () => {
    const pre = summariseE57Scans([
      scan('red and green', 100, [...XYZ, 'colorRed', 'colorGreen']),
      scan('blue', 100, [...XYZ, 'colorBlue']),
    ]);
    expect(pre.attributes.hasColor).toBe(false);
  });

  it('states the channels the loader keeps for scans that differ', async () => {
    const xyz = (from: number) =>
      XYZ.map((name, k) => ({ name, type: 'float' as const, values: [from + k, from + k + 1, from + k + 2] }));
    const extra = ['intensity', 'classification', ...RGB].map((name, k) => ({
      name, type: 'integer' as const, minimum: 0, maximum: 255, values: [1 + k, 2 + k, 3 + k],
    }));
    const file = buildE57({ scans: [{ name: 'rich', fields: [...xyz(0), ...extra] }, { name: 'bare', fields: xyz(5) }] });
    const cloud = await loadE57(file.slice(0));
    expect(preflightE57(file).attributes).toEqual({
      hasColor: cloud.colors !== undefined,
      hasIntensity: cloud.intensity !== undefined,
      hasClassification: cloud.classification !== undefined,
      hasNormals: cloud.normals !== undefined,
      hasAttributeMask: cloud.attributeInvalid !== undefined,
    });
    expect(cloud.colors).toBeDefined();
  });

  it('budgets retained channels and one shared validity mask for a mixed file', () => {
    const pre = summariseE57Scans([
      scan('rich', 7_500_000, [...XYZ, ...RGB, 'intensity', 'classification']),
      scan('bare', 7_500_000, XYZ),
    ]);
    expect(pre.attributes).toMatchObject({ hasColor: true, hasIntensity: true, hasClassification: true });
    // 44 column bytes on average + 36 XYZ + RGB, both intensity arrays, class and mask.
    expect(e57BytesPerRecord(pre.decodeBytesPerRecord, pre.attributes)).toBe(95);
    const plan = planE57Decode({
      sourceCount: pre.recordCount, fileBytes: 270_000_000, deviceMemoryGB: 8, isMobile: false,
      attributes: pre.attributes, decodeBytesPerRecord: pre.decodeBytesPerRecord,
    });
    expect(plan.fullDecodeEstimateBytes).toBe(2_165_000_000);
    expect(plan.mode).toBe('stride');
    expect(plan.stride).toBe(2);
    expect(plan.memoryEstimateBytes).toBeLessThanOrEqual(plan.ceilingBytes);
  });

  it('requires all RGB components on the same station and normals on every station', () => {
    const pre = summariseE57Scans([
      scan('a', 100, [...XYZ, 'colorRed', 'nor:normalX', 'nor:normalY', 'nor:normalZ']),
      scan('b', 100, [...XYZ, 'colorGreen', 'colorBlue']),
      { ...scan('bad-pose', 100, [...XYZ, ...RGB, 'intensity', 'classification']), poseRefused: 'bad' },
    ]);
    expect(pre.attributes).toEqual({ hasColor: false, hasNormals: false, hasIntensity: false, hasClassification: false });
  });

  it('a classification gap alone needs no missing-colour or intensity mask', () => {
    const pre = summariseE57Scans([scan('a', 100, [...XYZ, 'classification']), scan('b', 100, XYZ)]);
    expect(pre.attributes.hasClassification).toBe(true);
    expect(e57BytesPerRecord(pre.decodeBytesPerRecord, pre.attributes)).toBe(28 + 36 + 1);
  });

  it('reserves one validity byte when a kept channel has an invalidity flag', () => {
    const pre = summariseE57Scans([scan('a', 100, [...XYZ, ...RGB, 'isColorInvalid'])]);
    expect(e57BytesPerRecord(pre.decodeBytesPerRecord, pre.attributes)).toBe(56 + 36 + 3 + 1);
  });

  it('a skipped scan cannot veto an attribute the merged scans all carry', () => {
    // The scan with no Cartesian x/y/z contributes no points, so it must
    // contribute nothing to the attribute decision either — the same rule
    // `loadE57` applies when it partitions before deciding.
    const pre = summariseE57Scans([
      scan('cartesian', 100, [...XYZ, ...RGB]),
      scan('spherical', 40, ['sphericalRange', 'sphericalAzimuth']),
    ]);
    expect(pre.attributes.hasColor).toBe(true);
    expect(pre.mergeableScanCount).toBe(1);
    expect(pre.recordCount).toBe(100);
    expect(pre.skippedRecordCount).toBe(40);
  });

  it('a scan whose pose is refused is skipped like the loader skips it', () => {
    const pre = summariseE57Scans([
      scan('placed', 100, [...XYZ, ...RGB]),
      { ...scan('unplaced', 40, XYZ), poseRefused: 'pose rotation quaternion is degenerate' },
    ]);
    expect(pre.attributes.hasColor).toBe(true);
    expect(pre.mergeableScanCount).toBe(1);
    expect(pre.recordCount).toBe(100);
    expect(pre.skippedRecordCount).toBe(40);
  });

  it('a file with no mergeable scan declares no attributes and no records', () => {
    const pre = summariseE57Scans([scan('spherical', 40, ['sphericalRange'])]);
    expect(pre.recordCount).toBe(0);
    expect(pre.decodeBytesPerRecord).toBe(0);
    expect(pre.attributes).toEqual({
      hasColor: false,
      hasIntensity: false,
      hasClassification: false,
      hasNormals: false,
    });
  });

  it('carries the column cost of a skipped scan rather than losing it', () => {
    // The parse decodes every scan's consumed columns, including a scan the
    // merge later drops. Attributing that cost to the records that DO become
    // points keeps the estimate above the real allocation instead of below it.
    const withSkipped = summariseE57Scans([
      scan('cartesian', 100, XYZ),
      scan('extra', 100, [...XYZ, 'intensity']),
    ]);
    const alone = summariseE57Scans([scan('cartesian', 100, XYZ)]);
    expect(withSkipped.decodeBytesPerRecord).toBeGreaterThan(alone.decodeBytesPerRecord);
  });

  it('averages a fractional column count over scans with different prototypes', () => {
    const pre = summariseE57Scans([
      scan('a', 100, XYZ), // 3 consumed
      scan('b', 100, [...XYZ, 'intensity']), // 4 consumed
    ]);
    expect(pre.decodeBytesPerRecord).toBeCloseTo(3.5 * 8, 10);
  });
});

describe('the consumed-field predicate', () => {
  it('strips an extension prefix before matching', () => {
    expect(e57LocalFieldName('nor:normalX')).toBe('normalX');
    expect(e57LocalFieldName('cartesianX')).toBe('cartesianX');
    expect(e57FieldIsConsumed('nor:normalX')).toBe(true);
  });

  it('rejects the columns the loader never reads', () => {
    expect(e57FieldIsConsumed('rowIndex')).toBe(false);
    expect(e57FieldIsConsumed('columnIndex')).toBe(false);
    expect(e57FieldIsConsumed('sphericalRange')).toBe(false);
    expect(e57FieldIsConsumed('rlms:amplitude')).toBe(false);
  });

  it('accepts exactly the eighteen fields the merge consumes', () => {
    // Twelve point fields, the two attribute-invalid flags the merge counts,
    // the measured return index and count, and the point time and its flag.
    expect(E57_CONSUMED_FIELDS.size).toBe(18);
    expect(e57FieldIsConsumed('timeStamp')).toBe(true);
    expect(e57FieldIsConsumed('isTimeStampInvalid')).toBe(true);
    expect(e57FieldIsConsumed('returnIndex')).toBe(true);
    expect(e57FieldIsConsumed('returnCount')).toBe(true);
    expect(e57FieldIsConsumed('isColorInvalid')).toBe(true);
    expect(e57FieldIsConsumed('isIntensityInvalid')).toBe(true);
    for (const name of E57_CONSUMED_FIELDS) expect(e57FieldIsConsumed(name)).toBe(true);
  });
});

describe('E57 additional merge buffers', () => {
  const timed = (start?: number) => ({
    ...scan('time', 10_000_000, [...XYZ, 'timeStamp']),
    ...(start === undefined ? {} : { acquisitionStart: start }),
  });
  const cost = (scans: E57Scan[]) => {
    const pre = summariseE57Scans(scans);
    return e57BytesPerRecord(pre.decodeBytesPerRecord, pre.attributes);
  };
  it('masks non-finite values with no flag before they can become valid numbers in CSV', async () => {
    const file = buildE57({ scans: [{ name: 'nonfinite', fields: [
      ...XYZ.map((name) => ({ name, type: 'float' as const, values: [1, 2, 3] })),
      { name: 'colorRed', type: 'float', values: [10, NaN, 30] },
      { name: 'colorGreen', type: 'float', values: [10, 20, 30] },
      { name: 'colorBlue', type: 'float', values: [10, 20, 30] },
      { name: 'intensity', type: 'float', values: [NaN, 10, Infinity] },
    ] }] });
    expect(preflightE57(file).attributes.hasAttributeMask).toBe(true);
    const cloud = await loadE57(file, 'nonfinite.e57');
    expect(Array.from(cloud.attributeInvalid!)).toEqual([ATTR_INTENSITY_INVALID, ATTR_COLOUR_INVALID, ATTR_INTENSITY_INVALID]);
    const rows = toCsv(cloud).trim().split('\n').slice(1).map((row) => row.split(',').slice(3));
    expect(rows).toEqual([['10', '10', '10', ''], ['', '', '', '10'], ['30', '30', '30', '']]);
  });

  it('reserves a measured intensity column across the entire merge if any scan can lose precision', async () => {
    const xyz = (from: number) =>
      XYZ.map((name, k) => ({ name, type: 'float' as const, values: [from + k, from + k + 1, from + k + 2] }));
    const file = buildE57({ scans: [
      { name: 'fractional', fields: [...xyz(0), { name: 'intensity', type: 'float', values: [10, 10.25, 12] }] },
      { name: 'bare', fields: xyz(5) },
    ] });
    const pre = preflightE57(file);
    const cloud = await loadE57(file);
    expect(cloud.sourceIntensity!.byteLength).toBe(8 * pre.recordCount);
    const held = cloud.intensity!.byteLength + cloud.attributeInvalid!.byteLength + cloud.sourceIntensity!.byteLength;
    expect(e57BytesPerRecord(pre.decodeBytesPerRecord, pre.attributes)).toBe(
      pre.decodeBytesPerRecord + 36 + held / pre.recordCount,
    );
  });

  it('skips the reserve for exact integers but includes ranges that may clamp or merge', () => {
    const a = scan('integer', 3, XYZ);
    a.prototype.push({ name: 'intensity', type: 'integer', minimum: 0, maximum: 255 });
    expect(cost([a])).toBe(32 + 36 + 2);
    expect(cost([{ ...a, intensityLimits: { minimum: 0, maximum: 100 } }])).toBe(32 + 36 + 2 + 8);
    expect(cost([{ ...a, intensityLimits: { minimum: 0, maximum: 100000 } }])).toBe(32 + 36 + 2 + 8);
  });

  it('strides when the possible measured intensity copy crosses the memory ceiling', () => {
    const a = scan('fractional', 17_000_000, [...XYZ, 'intensity']);
    a.prototype.forEach((f) => { f.floatBytes = 4; });
    const pre = summariseE57Scans([a]);
    const plan = planE57Decode({
      sourceCount: pre.recordCount, fileBytes: 280_000_000, deviceMemoryGB: 8, isMobile: false,
      attributes: pre.attributes, decodeBytesPerRecord: pre.decodeBytesPerRecord,
    });
    expect(plan.fullDecodeEstimateBytes).toBe(2_103_000_000);
    expect(plan.mode).toBe('stride');
    expect(plan.stride).toBe(2);
  });

  it('budgets both absolute times and stored offsets for mixed stations before admitting a load', () => {
    const pre = summariseE57Scans([timed(1_200_000_000), timed()]);
    const plan = planE57Decode({
      sourceCount: pre.recordCount, fileBytes: 170_000_000, deviceMemoryGB: 8, isMobile: false,
      attributes: pre.attributes, decodeBytesPerRecord: pre.decodeBytesPerRecord,
    });
    expect(plan.fullDecodeEstimateBytes).toBe(2_440_000_000);
    expect(plan.mode).toBe('stride');
    expect(plan.stride).toBe(2);
  });
  it('keeps start zero valid, counts only one shared mask and ignores station dates alone', () => {
    expect(cost([timed(0)])).toBe(32 + 36 + 8 + 1);
    expect(cost([timed()])).toBe(32 + 36 + 8 + 2 + 8);
    expect(cost([{ ...scan('both', 3, [...XYZ, ...RGB, 'isColorInvalid', 'timeStamp']), acquisitionStart: 0 }])).toBe(64 + 36 + 3 + 8 + 1);
    expect(cost([{ ...scan('date', 3, XYZ), acquisitionStart: 0 }])).toBe(24 + 36);
  });
  it('reserves the return pair only when every merged station supplies both columns', () => {
    const a = scan('pair', 3, [...XYZ, 'returnIndex', 'returnCount']);
    expect(cost([a])).toBe(40 + 36 + 2);
    expect(cost([a, scan('b', 3, XYZ)])).toBe(32 + 36);
  });
  it('includes the temporary 16-bit RGB buffer only for a wide range', () => {
    const a = scan('wide', 3, XYZ);
    for (const name of RGB) a.prototype.push({ name, type: 'integer', minimum: 0, maximum: 65535 });
    const narrow = { minimum: 0, maximum: 255 };
    const limits = { red: narrow, green: narrow, blue: narrow };
    expect(cost([{ ...a, colorLimits: limits }])).toBe(48 + 36 + 3);
    expect(cost([{ ...a, colorLimits: { ...limits, blue: { minimum: 0, maximum: 256 } } }])).toBe(48 + 36 + 3 + 6);
  });
});
