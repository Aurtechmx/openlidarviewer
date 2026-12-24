/**
 * Stored 16-bit RGB and NIR through the LAS conversion: batch decode, the
 * loaded-scan re-read, clips, and the named refusal where they cannot be kept.
 * Inputs and outputs are read by a byte reader independent of the app.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { convertCloud } from '../src/convert/convertCloud';
import { runBatch } from '../src/convert/convertRunner';
import { decodeFull } from '../src/convert/decodeFull';
import { needsNativeChannels, withNativeChannels } from '../src/convert/nativeChannels';
import { spectralLosses } from '../src/convert/spectralLoss';
import { streamedSpectral } from '../src/io/sourceSpectral';
import { loadLas } from '../src/io/loadLas';
import { toPly, toXyz } from '../src/io/exporters';
import { clipCloud } from '../src/render/clip/clipCloud';
import { buildSpectralLas, readSpectralLas, spectralGrid, type SpectralPoint } from './helpers/spectralLas';
import { PointCloud } from '../src/model/PointCloud';
import type { ConvertOptions } from '../src/convert/types';

const buf = (b: Uint8Array): ArrayBuffer => b.slice().buffer as ArrayBuffer;
const LAS14: ConvertOptions = { format: 'las14' };
const errorOf = (r: ReturnType<typeof convertCloud>): string => r.report.log.find((l) => l.level === 'error')?.message ?? '';

function expectStored(bytes: Uint8Array, src: readonly SpectralPoint[]): void {
  const out = readSpectralLas(bytes);
  expect(out.count).toBe(src.length);
  out.points.forEach((p, i) => {
    expect(p.rgb).toEqual(src[i].rgb);
    expect(p.nir).toBe(src[i].nir);
    expect(Math.abs(p.xyz[0] - src[i].x)).toBeLessThan(1e-6);
    expect(Math.abs(p.xyz[2] - src[i].z)).toBeLessThan(1e-6);
  });
}

/** The loaded-scan route: display decode, then the export's re-read. */
async function loadedWithNative(bytes: Uint8Array): Promise<{ loaded: PointCloud; native: PointCloud }> {
  const loaded = await loadLas(buf(bytes), 'las', 's.las');
  expect(loaded.rgb16).toBeUndefined();
  const native = withNativeChannels(loaded, await decodeFull(buf(bytes), 's.las'));
  expect(native).not.toBeNull();
  return { loaded, native: native! };
}

describe('stored RGB and NIR in LAS 1.4', () => {
  const grid = spectralGrid();

  it('keeps every value from a format 8 file through the batch', async () => {
    const bytes = buildSpectralLas(8, grid);
    const [r] = await runBatch([{ name: 'a.las', sizeBytes: 1, bytes: async () => buf(bytes) }],
      { ...LAS14, crsMode: 'assign', targetEpsg: 32612 }, decodeFull);
    expect(r.file).not.toBeNull();
    expect(readSpectralLas(r.file!.bytes).pdrf).toBe(8);
    expect(readSpectralLas(r.file!.bytes).recordLength).toBe(38);
    expectStored(r.file!.bytes, grid);
  });

  it('keeps every value from a format 8 LAZ file', async () => {
    const laz = readFileSync('tests/fixtures/spectral-pdrf8.laz');
    const { file } = convertCloud(await decodeFull(buf(new Uint8Array(laz)), 'a.laz'), LAS14);
    expectStored(file!.bytes, grid);
  });

  it('keeps every value of a loaded scan after the re-read', async () => {
    const { loaded, native } = await loadedWithNative(buildSpectralLas(8, grid));
    expect(needsNativeChannels(loaded, 'las14')).toBe(true);
    expectStored(convertCloud(native, LAS14).file!.bytes, grid);
  });

  it('keeps live class edits and Withheld flags beside the stored values', async () => {
    const src = grid.map((p, i) => ({ ...p, flags: i === 3 ? 4 : 0 }));
    const { loaded, native } = await loadedWithNative(buildSpectralLas(8, src));
    loaded.classification![7] = 6;
    const out = readSpectralLas(convertCloud(native, LAS14).file!.bytes);
    expect(out.points[7].cls).toBe(6);
    expect(out.points[7].nir).toBe(src[7].nir);
    expect(native.classificationFlags![3]).toBe(4);
  });

  it('keeps values with their points through a clip and a reprojection', async () => {
    const { native } = await loadedWithNative(buildSpectralLas(8, grid));
    const clip = { enabled: true, mode: 'keep-inside' as const, box: { min: [0, 0, -1e6] as [number, number, number], max: [13.5, 12.5, 1e6] as [number, number, number] } };
    const clipped = clipCloud(native, clip);
    expect(clipped.pointCount).toBeGreaterThan(0);
    expect(clipped.pointCount).toBeLessThan(grid.length);
    const out = readSpectralLas(convertCloud(clipped, { format: 'las14', crsMode: 'reproject', sourceEpsg: 32612, targetEpsg: 32613 }).file!.bytes);
    const kept = grid.filter((_, i) => {
      const [x, y] = [native.positions[i * 3], native.positions[i * 3 + 1]];
      return x >= 0 && x <= 13.5 && y >= 0 && y <= 12.5;
    });
    expect(out.points.map((p) => p.nir)).toEqual(kept.map((p) => p.nir));
    expect(out.points.map((p) => p.rgb)).toEqual(kept.map((p) => p.rgb));
  });

  it('keeps RGB and NIR of a format 10 file and needs the waveform loss allowed', async () => {
    const cloud = await decodeFull(buf(buildSpectralLas(10, grid)), 'w.las');
    const refused = convertCloud(cloud, LAS14);
    expect(refused.file).toBeNull();
    expect(errorOf(refused)).toContain('Waveform packet references are not written');
    expect(errorOf(refused)).not.toContain('NIR');
    const out = convertCloud(cloud, { ...LAS14, allowSpectralLoss: true });
    expectStored(out.file!.bytes, grid);
    expect(readSpectralLas(out.file!.bytes).text).toContain('Waveform packet references are not written');
  });

  it('writes 8-bit values stored in the low byte unchanged', async () => {
    const low = grid.map((p, i) => ({ ...p, rgb: [i % 256, 7, 255] as [number, number, number] }));
    const { native } = await loadedWithNative(buildSpectralLas(8, low));
    expectStored(convertCloud(native, LAS14).file!.bytes, low);
  });

  it('format 7 control: display-exact colours keep the same triplets with no re-read', async () => {
    const src = grid.map((p, i) => ({ ...p, rgb: [(i % 3) * 257, 128 * 257, 255 * 257] as [number, number, number], nir: undefined }));
    const loaded = await loadLas(buf(buildSpectralLas(7, src)), 'las', 's.las');
    // Only the records' GPS time is named; the colours need nothing.
    expect(loaded.metadata?.spectral).toEqual({ pointTime: true });
    const out = readSpectralLas(convertCloud(loaded, LAS14).file!.bytes);
    expect(out.pdrf).toBe(7);
    expect(out.points.map((p) => p.rgb)).toEqual(src.map((p) => p.rgb));
  });

  it('does not attach when a position differs', async () => {
    const bytes = buildSpectralLas(8, grid);
    const loaded = await loadLas(buf(bytes), 'las', 's.las');
    const full = await decodeFull(buf(bytes), 's.las');
    (full.positions as Float32Array)[0] += 1;
    expect(withNativeChannels(loaded, full)).toBeNull();
  });

  it('does not attach records of another revision or order', async () => {
    const loaded = await loadLas(buf(buildSpectralLas(8, grid)), 'las', 's.las');
    const reordered = [...grid].reverse();
    expect(withNativeChannels(loaded, await decodeFull(buf(buildSpectralLas(8, reordered)), 's.las'))).toBeNull();
    expect(withNativeChannels(loaded, await decodeFull(buf(buildSpectralLas(8, grid.slice(1))), 's.las'))).toBeNull();
  });
});

describe('a route that cannot keep them', () => {
  const grid = spectralGrid();

  it('refuses a display-only LAS 1.4 write until the reduced copy is allowed, then records it', async () => {
    const loaded = await loadLas(buf(buildSpectralLas(8, grid)), 'las', 's.las');
    const refused = convertCloud(loaded, LAS14);
    expect(refused.file).toBeNull();
    expect(errorOf(refused)).toContain('Near-infrared (NIR) is not written; 16-bit RGB is reduced to 8 bits');
    const out = convertCloud(loaded, { ...LAS14, allowSpectralLoss: true });
    const read = readSpectralLas(out.file!.bytes);
    expect(read.pdrf).toBe(7);
    expect(read.text).toContain('Conversion event spectral-reduced');
    expect(read.text).toContain('Allowed in the export request');
  });

  it('LAS 1.2 keeps 16-bit RGB and names NIR', async () => {
    const full = await decodeFull(buf(buildSpectralLas(8, grid)), 's.las');
    expect(errorOf(convertCloud(full, { format: 'las' }))).toBe(
      'The file was not written. Near-infrared (NIR) is not written. Tick "Allow a reduced copy without all stored source values" to write a reduced copy.');
    const out = readSpectralLas(convertCloud(full, { format: 'las', allowSpectralLoss: true }).file!.bytes);
    expect(out.version).toBe('1.2');
    expect(out.points.map((p) => p.rgb)).toEqual(grid.map((p) => p.rgb));
  });

  it('names the losses for each text format', async () => {
    const s = { nir: true, rgb: 'full' } as const;
    expect(spectralLosses(s, {}, 'xyz')).toEqual(['near-infrared (NIR) is not written', '16-bit RGB is reduced to 8 bits']);
    expect(spectralLosses(s, {}, 'asc')).toEqual(['near-infrared (NIR) is not written', 'RGB is not written']);
    expect(spectralLosses({ rgb: 'low-byte' }, {}, 'xyz')).toEqual([]);
    const loaded = await loadLas(buf(buildSpectralLas(8, grid)), 'las', 's.las');
    expect(toPly(loaded)).toContain('comment reduced copy of the source: near-infrared (NIR) is not written');
    expect(toXyz(loaded)).toContain('# reduced copy of the source: 16-bit RGB is reduced to 8 bits');
  });

  it('reads a streamed source from its own metadata', () => {
    expect(streamedSpectral({ kind: 'copc', metadata: { header: { pointDataRecordFormat: 8 } } })).toEqual({ nir: true, rgb: 'unknown' });
    expect(streamedSpectral({ kind: 'copc', metadata: { header: { pointDataRecordFormat: 6 } } })).toBeUndefined();
    expect(streamedSpectral({ kind: 'ept', metadata: { schema: ['Red', 'Green', 'Blue', 'Infrared'].map((name) => ({ name })) } })).toEqual({ nir: true, rgb: 'unknown' });
    expect(streamedSpectral({ kind: '3dtiles' })).toBeUndefined();
  });
});

describe('the listed losses of a spectral source', () => {
  const src = spectralGrid().map((p, i) => ({ ...p, rgb: [i % 2 === 0 ? 0x1234 : 257 * 7, 0, 257] as [number, number, number] }));
  const LIST = { lossPolicy: {} } as const;
  const loss = (r: ReturnType<typeof convertCloud>, code: string) => r.report.losses?.find((d) => d.fieldCode === code);

  it('lists nothing irreversible for a LAS 1.4 copy, and strict mode writes the same bytes', async () => {
    const cloud = await decodeFull(buf(buildSpectralLas(8, src)), 's.las');
    const plain = convertCloud(cloud, LAS14);
    const strict = convertCloud(cloud, { ...LAS14, lossPolicy: { strict: true } });
    expect(strict.report.losses!.filter((d) => !d.reversible)).toEqual([]);
    expect(strict.report.withheld).toBeUndefined();
    expect(strict.file!.bytes).toEqual(plain.file!.bytes);
    expectStored(strict.file!.bytes, src);
  });

  it('lists the dropped NIR of a LAS 1.2 copy with every point, and the written file has none', async () => {
    const cloud = await decodeFull(buf(buildSpectralLas(8, src)), 's.las');
    const out = convertCloud(cloud, { format: 'las', allowSpectralLoss: true, ...LIST });
    expect(loss(out, 'spectral.nir.dropped')).toMatchObject({ eventId: 'spectral-reduced', kind: 'dropped', count: src.length, countBasis: 'points', certainty: 'known', requiresApproval: true, remedy: 'use-las14' });
    // LAS 1.2 formats 2 and 3 hold 16-bit RGB, so the depth is not on the list.
    expect(loss(out, 'spectral.rgb.depth-reduced')).toBeUndefined();
    const read = readSpectralLas(out.file!.bytes);
    expect(read.version).toBe('1.2');
    expect([2, 3]).toContain(read.pdrf);
    expect(out.file!.bytes[25]).toBe(2);
  });

  it('counts the points an 8-bit colour export reduces, apart from the NIR of the same points', async () => {
    const cloud = await decodeFull(buf(buildSpectralLas(8, src)), 's.las');
    const out = convertCloud(cloud, { format: 'xyz', allowSpectralLoss: true, ...LIST });
    // Every second point has 0x1234 in red; 257 times a byte loses nothing.
    expect(loss(out, 'spectral.rgb.depth-reduced')).toMatchObject({ kind: 'quantised', count: src.length / 2, certainty: 'known' });
    // The same points lose their NIR too: two entries, one event.
    expect(loss(out, 'spectral.nir.dropped')!.count).toBe(src.length);
    expect(out.report.events!.filter((e) => e.id === 'spectral-reduced')).toHaveLength(1);
  });

  it('settles an unknown stored depth once the stored values are read', async () => {
    const cloud = await decodeFull(buf(buildSpectralLas(7, src)), 's.las');
    const unread = streamedSpectral({ kind: 'copc', metadata: { header: { pointDataRecordFormat: 7 } } } as never)!;
    expect(unread.rgb).toBe('unknown');
    Object.assign(cloud, { metadata: { ...cloud.metadata, spectral: unread } });
    const held = convertCloud(cloud, { format: 'xyz', allowSpectralLoss: true, ...LIST });
    expect(loss(held, 'spectral.rgb.depth-reduced')).toMatchObject({ certainty: 'known', count: src.length / 2 });
    // Without the stored values the depth stays open, which strict mode refuses.
    const sample = await loadLas(buf(buildSpectralLas(7, src)), 'las', 's.las');
    Object.assign(sample, { metadata: { ...sample.metadata, spectral: unread } });
    const open = convertCloud(sample, { format: 'xyz', allowSpectralLoss: true, ...LIST });
    expect(loss(open, 'spectral.rgb.depth-reduced')).toMatchObject({ certainty: 'pending', count: null });
    const strict = convertCloud(sample, { format: 'xyz', allowSpectralLoss: true, lossPolicy: { strict: true } });
    expect(strict.file).toBeNull();
    expect(strict.report.withheld).toContainEqual({ code: 'loss.unresolved', fieldCode: 'spectral.rgb.depth-reduced', after: null });
  });

  it('keeps an approval from covering strict mode, and keeps the refusal of an approval that is missing', async () => {
    const cloud = await decodeFull(buf(buildSpectralLas(8, src)), 's.las');
    const strict = convertCloud(cloud, { format: 'las', allowSpectralLoss: true, lossPolicy: { strict: true } });
    expect(strict.file).toBeNull();
    expect(errorOf(strict)).toContain('Near-infrared not written');
    // 8-bit values in the low byte are written times 257: reversible, and still refused until allowed.
    const low = new PointCloud({
      positions: Float32Array.of(1, 2, 3), colors: Uint8Array.of(9, 8, 7), origin: [0, 0, 0], sourceFormat: 'ply', name: 'low.ply',
      metadata: { spectral: { rgb: 'low-byte' } },
    });
    const missing = convertCloud(low, { ...LAS14, lossPolicy: { strict: true } });
    expect(missing.file).toBeNull();
    expect(missing.report.withheld).toBeUndefined();
    expect(errorOf(missing)).toContain('multiplied by 257');
    expect(convertCloud(low, { ...LAS14, allowSpectralLoss: true, lossPolicy: { strict: true } }).file).not.toBeNull();
  });
});
