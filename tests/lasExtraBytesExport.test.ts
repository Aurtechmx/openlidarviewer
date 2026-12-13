/**
 * Extra Bytes (LASF_Spec record 4) through the LAS conversion: kept on a LAS 1.4
 * write when the records match one to one, otherwise named and refused until a
 * reduced copy is allowed. Output is read by a byte reader independent of the app.
 */
import { describe, expect, it } from 'vitest';
import { convertCloud } from '../src/convert/convertCloud';
import { runBatch } from '../src/convert/convertRunner';
import { decodeFull } from '../src/convert/decodeFull';
import { needsNativeChannels, withNativeChannels } from '../src/convert/nativeChannels';
import { spectralLosses } from '../src/convert/spectralLoss';
import { loadLas } from '../src/io/loadLas';
import { clipCloud } from '../src/render/clip/clipCloud';
import { buildSpectralLas, extraBytesDescriptor, extraBytesOf, readSpectralLas, spectralGrid } from './helpers/spectralLas';
import type { ConvertOptions } from '../src/convert/types';

const buf = (b: Uint8Array): ArrayBuffer => b.slice().buffer as ArrayBuffer;
const LAS14: ConvertOptions = { format: 'las14' };
const WIDTH = 3;
const grid = spectralGrid();
const errorOf = (r: ReturnType<typeof convertCloud>): string => r.report.log.find((l) => l.level === 'error')?.message ?? '';

function expectExtra(bytes: Uint8Array, indices: readonly number[]): void {
  const out = readSpectralLas(bytes);
  expect(out.pdrf).toBe(8);
  expect(out.recordLength).toBe(38 + WIDTH);
  expect(out.extraVlr).toEqual(extraBytesDescriptor(WIDTH));
  expect(out.points.map((p) => p.extra)).toEqual(indices.map((i) => extraBytesOf(i, WIDTH)));
  expect(out.points.map((p) => p.nir)).toEqual(indices.map((i) => grid[i].nir));
}

describe('LAS extra bytes', () => {
  const bytes = buildSpectralLas(8, grid, '', WIDTH);
  const all = grid.map((_, i) => i);

  it('the batch keeps every extra byte and the descriptor record', async () => {
    const [r] = await runBatch([{ name: 'e.las', sizeBytes: 1, bytes: async () => buf(bytes) }],
      { ...LAS14, crsMode: 'assign', targetEpsg: 32612 }, decodeFull);
    expect(r.file).not.toBeNull();
    expectExtra(r.file!.bytes, all);
  });

  it('a loaded scan keeps them after the one-to-one re-read', async () => {
    const loaded = await loadLas(buf(bytes), 'las', 'e.las');
    expect(loaded.metadata?.spectral?.extraBytes).toBe(WIDTH);
    expect(needsNativeChannels(loaded, 'las14')).toBe(true);
    const native = withNativeChannels(loaded, await decodeFull(buf(bytes), 'e.las'));
    expect(native).not.toBeNull();
    expectExtra(convertCloud(native!, LAS14).file!.bytes, all);
  });

  it('a clip keeps each point with its own extra bytes', async () => {
    const full = await decodeFull(buf(bytes), 'e.las');
    const clipped = clipCloud(full, { enabled: true, mode: 'keep-inside', box: { min: [0, 0, -1e6], max: [9.5, 9.5, 1e6] } });
    const kept = all.filter((i) => full.positions[i * 3] <= 9.5 && full.positions[i * 3 + 1] <= 9.5);
    expect(kept.length).toBeLessThan(grid.length);
    expectExtra(convertCloud(clipped, LAS14).file!.bytes, kept);
  });

  it('a write without them is refused by name, then recorded when allowed', async () => {
    const loaded = await loadLas(buf(bytes), 'las', 'e.las');
    const refused = convertCloud(loaded, LAS14);
    expect(refused.file).toBeNull();
    expect(errorOf(refused)).toContain('3 extra bytes per point (LASF_Spec record 4: col0, col1, col2) are not written');
    const out = convertCloud(loaded, { ...LAS14, allowSpectralLoss: true });
    const read = readSpectralLas(out.file!.bytes);
    expect(read.recordLength).toBe(36);
    expect(read.extraVlr).toBeNull();
    expect(read.text).toContain('extra bytes per point');
  });

  it('names the fields the descriptor record declares', async () => {
    const loaded = await loadLas(buf(bytes), 'las', 'e.las');
    expect(loaded.metadata?.spectral?.extraBytesFields).toEqual(['col0', 'col1', 'col2']);
  });

  it('only LAS 1.4 output holds them', () => {
    const s = { extraBytes: 2 } as const;
    expect(spectralLosses(s, { extraBytes: true }, 'las14')).toEqual([]);
    expect(spectralLosses(s, { extraBytes: true }, 'las')).toEqual(['2 extra bytes per point (LASF_Spec record 4) are not written']);
    expect(spectralLosses(s, {}, 'xyz')).toEqual(['2 extra bytes per point (LASF_Spec record 4) are not written']);
  });

  it('records of another revision do not attach', async () => {
    const loaded = await loadLas(buf(bytes), 'las', 'e.las');
    const other = await decodeFull(buf(buildSpectralLas(8, grid.slice(1), '', WIDTH)), 'e.las');
    expect(withNativeChannels(loaded, other)).toBeNull();
  });
});
