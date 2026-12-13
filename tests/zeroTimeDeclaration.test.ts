/**
 * A measured GPS time of exactly 1,000,000,000 GPS seconds is 0 in Adjusted
 * Standard GPS Time. A LAS this viewer writes from such a source declares the
 * field measured, so the reopened file still names the time as a loss before
 * an output without a time field drops it, and the instants stay exact. An
 * untimed source, and a zero-filled LAS that declares nothing, are unchanged.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadFile } from '../src/io/loadFile';
import { convertCloud } from '../src/convert/convertCloud';
import { SPECTRAL_LOSS_OPT_IN, spectralLosses } from '../src/convert/spectralLoss';
import { exportClassFacts } from '../src/ui/ExportPanel';
import { holdsPointTime } from '../src/io/sourceSpectral';
import { OLV_DECLARATION_PREFIX } from '../src/io/olvDeclaration';
import { ATTR_TIME_INVALID, PointCloud } from '../src/model/PointCloud';
import { buildE57, type E57FieldSpec } from './helpers/e57Writer';
import { installInProcessParseWorker, type InProcessParseWorkerHandle } from './helpers/inProcessParseWorker';

let bridge: InProcessParseWorkerHandle;
beforeAll(async () => { bridge = await installInProcessParseWorker(); }, 30_000);
afterAll(() => bridge.restore());

const TIME_LOSS = /per-point GPS time is not written/i;

function e57(stamps: number[] | null, start?: number): Uint8Array {
  const n = 2;
  const fields: E57FieldSpec[] = [
    { name: 'cartesianX', type: 'float', values: [0, 1] },
    { name: 'cartesianY', type: 'float', values: [10, 11] },
    { name: 'cartesianZ', type: 'float', values: [5, 5] },
  ];
  if (stamps) fields.push({ name: 'timeStamp', type: 'float', values: stamps.slice(0, n) });
  const buf = buildE57({ scans: [{ name: 'a', fields, ...(start !== undefined ? { acquisitionStart: start } : {}) }] });
  return new Uint8Array(buf);
}

const open = async (bytes: Uint8Array, name: string): Promise<PointCloud> => (await loadFile(new File([bytes.slice()], name))).cloud;

function las(pc: PointCloud, format: 'las' | 'las14'): Uint8Array {
  const { file, report } = convertCloud(pc, { format });
  expect(report.ok, JSON.stringify(report.log)).toBe(true);
  return file!.bytes;
}

/** GPS time of each record and the Text Area text, from the LAS bytes alone. */
function readLas(bytes: Uint8Array): { gps: number[]; text: string } {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const offset = dv.getUint32(96, true);
  const format = bytes[104] & 0x3f;
  const len = dv.getUint16(105, true);
  const n = format >= 6 ? Number(dv.getBigUint64(247, true)) : dv.getUint32(107, true);
  const at = format >= 6 ? 22 : 20;
  const gps = Array.from({ length: n }, (_, i) => dv.getFloat64(offset + i * len + at, true));
  let p = dv.getUint16(94, true);
  let text = '';
  for (let v = 0; v < dv.getUint32(100, true); v++) {
    const size = dv.getUint16(p + 20, true);
    if (dv.getUint16(p + 18, true) === 3) text = new TextDecoder().decode(bytes.subarray(p + 54, p + 54 + size)).replace(/\0.*$/s, '');
    p += 54 + size;
  }
  return { gps, text };
}

/** Whether CSV, XYZ and ASC exports of `pc` name the time loss first. */
function warnsBeforeTextOutput(pc: PointCloud): boolean {
  const facts = exportClassFacts(pc).spectral;
  const csv = TIME_LOSS.test(spectralLosses(facts, {}, 'csv').join(' '));
  const asc = convertCloud(pc, { format: 'asc' });
  const ascRefused = asc.file === null && JSON.stringify(asc.report.log).includes(SPECTRAL_LOSS_OPT_IN) && TIME_LOSS.test(JSON.stringify(asc.report.log));
  return csv && ascRefused;
}

describe('an E57 instant that encodes as adjusted GPS time 0', () => {
  for (const format of ['las14', 'las'] as const) {
    it(`(${format}) the reopened LAS still names the time as a loss and keeps the instants exact`, async () => {
      const source = await open(e57([0, 0], 1e9), 'at-instant.e57');
      expect(source.metadata?.spectral?.pointTime).toBe(true);
      expect(warnsBeforeTextOutput(source)).toBe(true);
      const first = las(source, format);
      const read = readLas(first);
      expect(read.gps).toEqual([0, 0]);
      expect(read.text).toContain(`${OLV_DECLARATION_PREFIX} gps-time=measured`);
      const back = await open(first, 'transfer.las');
      expect(Array.from(back.gpsTime!)).toEqual([0, 0]);
      expect(back.metadata?.spectral?.pointTime).toBe(true);
      expect(warnsBeforeTextOutput(back)).toBe(true);
      // A second generation keeps both the values and the fact.
      const second = readLas(las(back, format));
      expect(second.gps).toEqual([0, 0]);
      expect(second.text).toContain('gps-time=measured');
    });
  }

  it('one second later writes 1 and needs no declaration', async () => {
    const source = await open(e57([0, 0], 1e9 + 1), 'later.e57');
    const first = las(source, 'las14');
    const read = readLas(first);
    expect(read.gps).toEqual([1, 1]);
    expect(read.text).not.toContain(OLV_DECLARATION_PREFIX);
    const back = await open(first, 'later.las');
    expect(back.metadata?.spectral?.pointTime).toBe(true);
    expect(warnsBeforeTextOutput(back)).toBe(true);
  });

  it('a zero among other instants is kept exactly with no declaration', async () => {
    const source = await open(e57([0, 0.125], 1e9), 'mixed.e57');
    const read = readLas(las(source, 'las14'));
    expect(read.gps).toEqual([0, 0.125]);
    expect(read.text).not.toContain(OLV_DECLARATION_PREFIX);
  });
});

describe('sources with no measured time are unchanged', () => {
  it('an untimed E57 writes no time fact and its LAS reopens with no time to lose', async () => {
    const source = await open(e57(null), 'untimed.e57');
    expect(source.metadata?.spectral?.pointTime).toBeUndefined();
    const first = las(source, 'las14');
    expect(readLas(first).text).not.toContain('gps-time=measured');
    const back = await open(first, 'untimed.las');
    expect(back.metadata?.spectral?.pointTime).toBeUndefined();
    expect(TIME_LOSS.test(spectralLosses(exportClassFacts(back).spectral, {}, 'csv').join(' '))).toBe(false);
  });

  it('a zero-filled time field that declares nothing still holds no time', async () => {
    const pc = new PointCloud({
      positions: new Float32Array([0, 0, 0, 1, 1, 1]),
      gpsTime: new Float64Array([0, 0]),
      origin: [500000, 4000000, 100],
      sourceFormat: 'xyz',
      name: 'zero-filled',
    });
    const first = las(pc, 'las14');
    expect(readLas(first).text).not.toContain(OLV_DECLARATION_PREFIX);
    const back = await open(first, 'zero-filled.las');
    expect(back.metadata?.spectral?.pointTime).toBeUndefined();
  });

  it('a declared field whose every time is marked invalid holds no time', () => {
    const mask = new Uint8Array([ATTR_TIME_INVALID, ATTR_TIME_INVALID]);
    expect(holdsPointTime(new Float64Array([0, 0]), mask, ATTR_TIME_INVALID, true)).toBe(false);
    expect(holdsPointTime(new Float64Array([0, 0]), undefined, ATTR_TIME_INVALID, true)).toBe(true);
    expect(holdsPointTime(new Float64Array([0, 0]), undefined, ATTR_TIME_INVALID)).toBe(false);
  });
});
