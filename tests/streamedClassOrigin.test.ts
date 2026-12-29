/**
 * The declaration line this viewer writes into its own LAS files, read by a
 * streaming source from the head it already holds or from one bounded read of
 * the VLR block, with the answer a whole-file load gives.
 */
import { describe, it, expect, vi } from 'vitest';
import { writeLas14 } from '../src/convert/writeLas';
import type { GlobalPoints } from '../src/convert/globalPoints';
import { parseLasHeader } from '../src/io/lasHeader';
import { olvDeclarationLine, type OlvClassOrigin } from '../src/io/olvDeclaration';
import { MAX_DECLARATION_BLOCK_BYTES, readStreamedDeclaration } from '../src/io/streamedClassOrigin';

const METHOD = 'olv.class.derived-heuristic@3';

const KINDS: { readonly name: string; readonly origin: OlvClassOrigin | null }[] = [
  { name: 'derived', origin: { state: 'derived', method: METHOD } },
  { name: 'derived then edited by hand', origin: { state: 'derived', method: METHOD, edited: true } },
  { name: 'cleared', origin: { state: 'cleared' } },
  { name: 'of unknown origin', origin: { state: 'source', originUnknown: true } },
  { name: 'the producer\'s, edited by hand', origin: { state: 'source', edited: true } },
  { name: 'the producer\'s', origin: null },
];

function points(n: number): GlobalPoints {
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  const z = new Float64Array(n);
  for (let i = 0; i < n; i++) { x[i] = 500000 + (i % 200) * 1.5; y[i] = 4000000 + Math.floor(i / 200) * 1.5; z[i] = 100 + (i % 13) * 0.4; }
  return { count: n, x, y, z, intensity: new Uint16Array(n).fill(100), classification: new Uint8Array(n).fill(2) };
}

/** An OpenLiDARViewer LAS 1.4 with `origin` declared (none for null), the text padded by `pad` bytes before the line. */
function olvLas(origin: OlvClassOrigin | null, n = 8, pad = 0): ArrayBuffer {
  const line = origin ? olvDeclarationLine({ classOrigin: origin }) : null;
  const provenance = ['Source: test scan', ...(pad > 0 ? ['x'.repeat(pad)] : []), ...(line ? [line] : [])];
  const bytes = writeLas14(points(n), { provenance });
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

const reader = (buffer: ArrayBuffer) => vi.fn(async (offset: number, length: number) => buffer.slice(offset, offset + length));

const readStreamedClassOrigin = async (...args: Parameters<typeof readStreamedDeclaration>) => (await readStreamedDeclaration(...args)).classOrigin;

describe('the class origin of a streamed file', () => {
  for (const k of KINDS) {
    it(`reads codes ${k.name} as a whole-file load reads them`, async () => {
      const file = olvLas(k.origin);
      const read = reader(file);
      const streamed = await readStreamedClassOrigin(read, file.byteLength);
      expect(streamed ?? null).toEqual(parseLasHeader(file).olvDeclaration?.classOrigin ?? null);
      expect(streamed).toEqual(k.origin === null ? null : expect.objectContaining(k.origin));
    });
  }

  it('reads the VLR block with one bounded read when the head stops before the line', async () => {
    const file = olvLas({ state: 'cleared' }, 8, 20_000);
    const pointData = new DataView(file).getUint32(96, true);
    const read = reader(file);
    expect(await readStreamedClassOrigin(read, file.byteLength, file.slice(0, 16_384))).toEqual({ state: 'cleared' });
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith(0, pointData);
  });

  it('reads nothing past the header of a LAS another writer made', async () => {
    const file = olvLas({ state: 'derived', method: METHOD }, 8, 20_000);
    new Uint8Array(file).set(new TextEncoder().encode('PDAL\0\0\0\0\0\0\0\0\0\0\0'), 26);
    const read = reader(file);
    expect(await readStreamedClassOrigin(read, file.byteLength)).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
    expect(read.mock.calls[0]![1]).toBeLessThanOrEqual(375);
  });

  it('states nothing when the VLR block cannot be read', async () => {
    const file = olvLas({ state: 'cleared' }, 8, 20_000);
    const failing = vi.fn(async (offset: number, length: number) => {
      if (offset === 0 && length <= 375) return file.slice(0, length);
      throw new Error('read failed');
    });
    expect(await readStreamedClassOrigin(failing, file.byteLength)).toBeUndefined();
    // A VLR block past the bound is not read.
    const huge = file.slice(0);
    new DataView(huge).setUint32(96, MAX_DECLARATION_BLOCK_BYTES + 1, true);
    const read = reader(huge);
    expect(await readStreamedClassOrigin(read, MAX_DECLARATION_BLOCK_BYTES + 10)).toBeUndefined();
    expect(read).toHaveBeenCalledTimes(1);
  });
});

describe('the intensity of a streamed file', () => {
  it('is normalised when the declaration says so, read with the class origin in one read of the block', async () => {
    const line = olvDeclarationLine({ classOrigin: { state: 'cleared' }, intensityNormalised: true })!;
    const bytes = writeLas14(points(8), { provenance: ['x'.repeat(20_000), line] });
    const file = bytes.slice().buffer as ArrayBuffer;
    const read = reader(file);
    expect(await readStreamedDeclaration(read, file.byteLength, file.slice(0, 16_384))).toEqual({ classOrigin: { state: 'cleared' }, intensityNormalised: true });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('is not said to be normalised without a declaration, or when the block is not read', async () => {
    const file = olvLas(null);
    expect((await readStreamedDeclaration(reader(file), file.byteLength)).intensityNormalised).toBe(false);
    const failing = vi.fn(async (): Promise<ArrayBuffer> => { throw new Error('read failed'); });
    expect(await readStreamedDeclaration(failing, file.byteLength)).toEqual({ classOrigin: undefined, intensityNormalised: false });
  });
});
