/**
 * imageAlphaScale.test.ts: which value of a 16-bit alpha band is opaque, drawn
 * whole and in windows, and what the layer info says about it.
 */
import { describe, expect, it } from 'vitest';
import { decodeGeoTiff, readGeoTiffInfo, readingOfAlpha } from '../src/io/geotiffRead';
import { drawWindow } from '../src/io/rasterDisplay';
import * as display from '../src/io/rasterDisplay';
import { createImageTileHost } from '../src/io/imageTileHost';
import { openRaster } from '../src/io/rasterWindow';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import type { DrawnWindow, TiledImageInfo, TileMessage, TileReply } from '../src/io/imageTileProtocol';
import { drawingNotes, tiledDetail } from '../src/app/imageTileText';
import { plainTiff, type PlainTiffSpec } from './helpers/plainTiff';
import { tiledTiff, type TiledTiffSpec } from './helpers/tiledTiff';

const u16 = (v: readonly number[]): Uint8Array => new Uint8Array(Uint16Array.from(v).buffer);
const ascii = (s: string): Uint8Array => new TextEncoder().encode(`${s}\0`);
type Fields = NonNullable<PlainTiffSpec['fields']>;
const ALPHA: Fields[number] = [338, 3, u16([2]), 1];
const maximum = (tag: 281 | 341, alpha: number): Fields[number] => [tag, 3, u16([5000, alpha]), 2];
const statistics = (alpha: number): Fields[number] => {
  const xml = ascii(`<GDALMetadata><Item name="STATISTICS_MAXIMUM" sample="0">5000</Item><Item name="STATISTICS_MAXIMUM" sample="1">${alpha}</Item></GDALMetadata>`);
  return [42112, 2, xml, xml.length];
};

/** A row of 16-bit grey pixels with the alpha values given. */
const row = (alpha: readonly number[], fields: Fields = [], o: Partial<PlainTiffSpec> = {}): Uint8Array<ArrayBuffer> =>
  plainTiff({ width: alpha.length, height: 1, block: { rows: 1 }, bits: 16, spp: 2, blocks: [u16(alpha.flatMap((a, i) => [1000 + i * 500, a]))], fields: [ALPHA, ...fields], ...o }).bytes;
const whole = async (bytes: Uint8Array<ArrayBuffer>) => {
  const blob = new Blob([bytes]);
  const image = await decodeGeoTiff(blob, await readGeoTiffInfo(blob));
  return { alpha: Array.from({ length: image.width * image.height }, (_, i) => image.rgba[i * 4 + 3]!), notes: drawingNotes(image), stretch: image.stretch };
};

describe('a 16-bit alpha band drawn whole', () => {
  it('is read as 0 to 255 when its largest value is 255, and says so', async () => {
    const r = await whole(row([255, 0, 128, 255]));
    expect(r.alpha).toEqual([255, 0, 128, 255]);
    expect(r.notes).toEqual(['alpha read as 0 to 255: the largest 16-bit alpha value read is 255']);
    // The colours are stretched from the pixels that show.
    expect(r.stretch!.high).toBeGreaterThan(r.stretch!.low);
  });

  it.each([
    ['uses the whole range', [65535, 0, 32768, 255], [255, 0, 128, 0]],
    ['has one value just over 255', [255, 255, 256, 0], [0, 0, 1, 0]],
  ] as const)('keeps its scale when it %s, with nothing to say', async (_what, values, shown) => {
    const r = await whole(row(values));
    expect(r.alpha).toEqual(shown);
    expect(r.notes).toEqual([]);
  });

  it('stays transparent when it holds small values only, and says so', async () => {
    const low = await whole(row([200, 10, 0]));
    expect(low.alpha).toEqual([0, 0, 0]);
    expect(low.notes).toEqual(['the 16-bit alpha values read are at most 200 of 65,535, so those pixels are transparent']);
    const none = await whole(row([0, 0]));
    expect(none.alpha).toEqual([0, 0]);
    expect(none.notes).toEqual(['every alpha value read is 0, so those pixels are transparent']);
  });

  it.each([
    ['MaxSampleValue', maximum(281, 255)],
    ['SMaxSampleValue', maximum(341, 255)],
    ['the band statistics', statistics(255)],
  ])('takes 255 from %s when the values read stop short of it', async (_what, field) => {
    const r = await whole(row([200, 0], [field]));
    expect(r.alpha).toEqual([200, 0]);
    expect(r.notes).toEqual(['alpha read as 0 to 255, the largest value the file states for its 16-bit alpha']);
  });

  it.each([
    ['states a larger one', maximum(341, 60000)],
    ['has band statistics with a larger one', statistics(60000)],
  ])('stays transparent when the file %s', async (_what, field) => {
    const r = await whole(row([255, 0], [field]));
    expect(r.alpha).toEqual([0, 0]);
    expect(r.notes[0]).toContain('at most 255 of 65,535');
  });

  it('does not take the tag default of 65535 as a statement, nor 255 against a value over it', async () => {
    expect((await whole(row([255, 0], [maximum(281, 65535), maximum(341, 65535)]))).alpha).toEqual([255, 0]);
    const over = await whole(row([65535, 255], [maximum(341, 255)]));
    expect([over.alpha, over.notes]).toEqual([[255, 0], []]);
  });

  it('is judged by the pixels the file stores and its mask shows', async () => {
    // The strip left out reads as NoData, 65535, in every band.
    const stored = u16([1000, 255, 2000, 0]);
    const sparse = plainTiff({ width: 2, height: 2, block: { rows: 1 }, bits: 16, spp: 2, blocks: [stored, new Uint8Array(0)], noData: '65535', fields: [ALPHA] }).bytes;
    expect((await whole(sparse)).alpha).toEqual([255, 0, 0, 0]);
    const masked = await whole(row([255, 65535], [], { maskBlocks: [Uint8Array.of(0b10000000)] }));
    expect(masked.alpha).toEqual([255, 0]);
  });

  it('opens a file whose metadata cannot be read, as before', async () => {
    const bytes = row([65535, 0], [statistics(255)]);
    const v = new DataView(bytes.buffer);
    for (let i = 0; i < v.getUint16(8, true); i++) if (v.getUint16(10 + i * 12, true) === 42112) v.setUint32(18 + i * 12, 0x7fffffff, true);
    expect((await whole(bytes)).alpha).toEqual([255, 0]);
  });

  it('leaves 8-bit and signed alpha as they are', async () => {
    const eight = plainTiff({ width: 3, height: 1, block: { rows: 1 }, spp: 2, blocks: [Uint8Array.of(9, 200, 9, 10, 9, 0)], fields: [ALPHA] }).bytes;
    expect(await whole(eight)).toMatchObject({ alpha: [200, 10, 0], notes: [] });
    const signed = row([255, 0], [], { format: 2 });
    expect(await whole(signed)).toMatchObject({ alpha: [255, 0], notes: [] });
  });
});

describe('the rule', () => {
  it('takes 255 as opaque only without a value over it', () => {
    const max = (stated: number | null, largest: number | null): number => readingOfAlpha(stated, largest).max;
    expect([max(null, 255), max(255, 255), max(255, 7), max(255, null)]).toEqual([255, 255, 255, 255]);
    expect([max(null, 254), max(null, 256), max(null, null), max(255, 256), max(300, 255), max(200, 200)]).toEqual(new Array(6).fill(65535));
  });
});

describe('a 16-bit alpha band drawn in windows', () => {
  const spec: TiledTiffSpec = { width: 1024, height: 1024, tile: 256, bits: 16, value: (x, y) => 1000 + x + y };
  /** Open through the worker's own message handler. */
  async function host(bytes: Uint8Array<ArrayBuffer>) {
    const waiting = new Map<number, (r: TileReply) => void>();
    const send = createImageTileHost((r) => waiting.get(r.id)!(r));
    let id = 0;
    const ask = async <T>(m: Record<string, unknown>): Promise<T> => {
      const reply = await new Promise<TileReply>((done) => { waiting.set(++id, done); send({ ...m, session: 's', id } as TileMessage); });
      if (!reply.ok) throw new Error(reply.error);
      return reply.value as T;
    };
    const info = await ask<TiledImageInfo>({ kind: 'open', source: { file: new File([bytes], 'a.tif') } });
    const alphaAt = async (col: number, r: number): Promise<number> => (await ask<DrawnWindow[]>({ kind: 'windows', windows: [{ ifd: 0, col, row: r, width: 256, height: 256 }], stretch: null }))[0]!.rgba[3]!;
    return { info, alphaAt };
  }

  it('has one scale for every window, from an overview, and the row says which', async () => {
    // The first tile holds 128 only, so it could not decide by itself.
    const { info, alphaAt } = await host(tiledTiff({ ...spec, alpha: (x) => (x < 256 ? 128 : 255), overviews: [2, 4] }).bytes);
    expect([await alphaAt(0, 0), await alphaAt(512, 0)]).toEqual([128, 255]);
    expect(tiledDetail(info, null, false)).toContain('alpha read as 0 to 255: the largest 16-bit alpha value read is 255');
  });

  it('is judged from windows spread over an image with no small overview', async () => {
    const { info, alphaAt } = await host(tiledTiff({ ...spec, alpha: (x, y) => (x >= 768 && y >= 768 ? 255 : 0) }).bytes);
    expect([await alphaAt(0, 0), await alphaAt(768, 768)]).toEqual([0, 255]);
    expect(info.alphaNote).toContain('0 to 255');
  });

  it('keeps the 16-bit scale, and stays transparent with small values only', async () => {
    const full = await host(tiledTiff({ ...spec, alpha: (x) => (x < 256 ? 255 : 65535), overviews: [4] }).bytes);
    expect([await full.alphaAt(0, 0), await full.alphaAt(512, 0), full.info.alphaNote]).toEqual([0, 255, undefined]);
    const low = await host(tiledTiff({ ...spec, alpha: () => 90, overviews: [4] }).bytes);
    expect([await low.alphaAt(0, 0), low.info.alphaNote]).toEqual([0, 'the 16-bit alpha values read are at most 90 of 65,535, so those pixels are transparent']);
  });

  it('reads nothing for an image without such a band', async () => {
    const bytes = tiledTiff({ ...spec, overviews: [4] }).bytes;
    const inner = new ArrayBufferRangeSource(bytes.slice().buffer, 'a.tif');
    let reads = 0;
    const raster = await openRaster({ id: () => 'a', kind: () => inner.kind(), size: () => inner.size(), readRange: (o, l, s) => { reads++; return inner.readRange(o, l, s); } });
    const before = reads;
    await display.readAlpha(raster);
    expect(reads).toBe(before);
    expect((await drawWindow(raster, { ifd: 0, col: 0, row: 0, width: 256, height: 256 }, null)).rgba[3]).toBe(255);
  });
});
