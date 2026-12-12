/**
 * LAS 1.2 defines a pulse of at most five returns, so a return number or
 * number of returns above 5 cannot be written as it is. Writing it clamped
 * changes which return a point is (return 6 of 7 reads back as 5 of 5), so
 * the write is refused unless the request opts in. Bytes are read back with
 * the project's decoder.
 */

import { describe, it, expect } from 'vitest';
import { PointCloud } from '../src/model/PointCloud';
import { convertCloud } from '../src/convert/convertCloud';
import { loadLas } from '../src/io/loadLas';
import { LEGACY_RETURN_CLAMP_OPT_IN } from '../src/convert/types';

function multiReturnCloud(): PointCloud {
  return new PointCloud({
    positions: Float32Array.from([0, 0, 0, 1, 1, 1, 2, 2, 2]),
    returnNumber: Uint8Array.from([1, 8, 3]),
    returnCount: Uint8Array.from([12, 12, 9]),
    origin: [500000, 4100000, 10],
    sourceFormat: 'las',
    name: 'multi.las',
  });
}

async function decode(bytes: Uint8Array): Promise<PointCloud> {
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  return loadLas(buf, 'las', 'out.las');
}

describe('LAS 1.2 return clamp', () => {
  it('refuses by default, naming the count, LAS 1.4 and the opt-in', () => {
    const { file, report } = convertCloud(multiReturnCloud(), { format: 'las' });
    expect(file).toBeNull();
    expect(report.ok).toBe(false);
    const msg = report.log.find((e) => e.level === 'error')!.message;
    expect(msg).toMatch(/3 points/);
    expect(msg).toMatch(/LAS 1\.4/);
    expect(msg).toContain(LEGACY_RETURN_CLAMP_OPT_IN);
  });

  it('opted in, writes the clamped values, warns, and records it in the file', async () => {
    const { file, report } = convertCloud(multiReturnCloud(), { format: 'las', allowLegacyReturnClamp: true });
    expect(report.ok).toBe(true);
    expect(report.log.some((e) => e.level === 'warn' && /3 points/.test(e.message))).toBe(true);
    const out = await decode(file!.bytes);
    expect(Array.from(out.returnNumber ?? [])).toEqual([1, 5, 3]);
    expect(Array.from(out.returnCount ?? [])).toEqual([5, 5, 5]);
    expect(new TextDecoder().decode(file!.bytes)).toMatch(/returns above 5 clamped to 5 on 3 points, so return 6 of 7 reads as 5 of 5/);
  });

  it('LAS 1.4 keeps returns up to 15 and needs no opt-in', async () => {
    const { file, report } = convertCloud(multiReturnCloud(), { format: 'las14' });
    expect(report.ok).toBe(true);
    const out = await decode(file!.bytes);
    expect(Array.from(out.returnNumber ?? [])).toEqual([1, 8, 3]);
    expect(Array.from(out.returnCount ?? [])).toEqual([12, 12, 9]);
  });

  it('writes returns of 5 or fewer with no refusal, and refuses either field at 6', () => {
    const make = (rn: number, rc: number) => new PointCloud({
      positions: Float32Array.from([0, 0, 0]),
      returnNumber: Uint8Array.from([rn]),
      returnCount: Uint8Array.from([rc]),
      origin: [0, 0, 0],
      sourceFormat: 'las',
      name: 'ok.las',
    });
    expect(convertCloud(make(5, 5), { format: 'las' }).report.ok).toBe(true);
    expect(convertCloud(make(1, 6), { format: 'las' }).report.ok).toBe(false);
    expect(convertCloud(make(6, 6), { format: 'las' }).report.ok).toBe(false);
  });
});
