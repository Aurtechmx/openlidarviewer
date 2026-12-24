/**
 * plainTiff.ts: writes a classic little-endian TIFF from a list of fields and
 * stored blocks, with no checks, so a test can also write files that are not valid.
 */
export interface PlainTiffSpec {
  readonly width: number;
  readonly height: number;
  /** Tile side, or rows per strip. */
  readonly block: { readonly tile: number } | { readonly rows: number };
  readonly spp?: number;
  readonly bits?: number;
  /** TIFF SampleFormat; 3 for floating point. */
  readonly format?: number;
  readonly photometric?: number;
  readonly compression?: number;
  readonly planar?: boolean;
  readonly predictor?: number;
  readonly noData?: string;
  readonly jpegTables?: Uint8Array;
  /** Stored blocks in table order; an empty one is left out of the file. */
  readonly blocks: readonly Uint8Array[];
  /** Bytes left free between two blocks. */
  readonly gap?: number;
  /** Extra zero entries at the end of both block tables. */
  readonly spareEntries?: number;
  /** A 1-bit internal mask of the same size, in the same strips. */
  readonly maskBlocks?: readonly Uint8Array[];
  /** Further fields of the image; one with a tag written above replaces it. */
  readonly fields?: ReadonlyArray<readonly [tag: number, type: 2 | 3 | 4 | 12, data: Uint8Array, count: number]>;
  /** Images after the first that hold no blocks of their own: they repeat its tables. */
  readonly morePages?: number;
}

type Entry = readonly [tag: number, type: 2 | 3 | 4 | 7 | 12, bytes: Uint8Array, count: number];

const u16 = (...v: number[]): Uint8Array => new Uint8Array(Uint16Array.from(v).buffer);
const u32 = (v: readonly number[]): Uint8Array => new Uint8Array(Uint32Array.from(v).buffer);

export function plainTiff(s: PlainTiffSpec): { bytes: Uint8Array<ArrayBuffer>; offsets: number[]; dataStart: number } {
  const spp = s.spp ?? 1;
  const gap = s.gap ?? 0;
  const images = [{ blocks: s.blocks, mask: false }, ...(s.maskBlocks ? [{ blocks: s.maskBlocks, mask: true }] : []), ...Array.from({ length: s.morePages ?? 0 }, () => ({ blocks: s.blocks, mask: false }))];
  const entriesOf = (i: number, offsets: readonly number[]): Entry[] => {
    const { blocks, mask } = images[i]!;
    const spare = new Array<number>(s.spareEntries ?? 0).fill(0);
    const at = u32([...offsets, ...spare]);
    const counts = u32([...blocks.map((b) => b.length), ...spare]);
    const n = blocks.length + spare.length;
    const tiled = 'tile' in s.block;
    const list: Entry[] = [
      [254, 4, u32([mask ? 4 : 0]), 1],
      [256, 4, u32([s.width]), 1],
      [257, 4, u32([s.height]), 1],
      [258, 3, u16(...new Array<number>(mask ? 1 : spp).fill(mask ? 1 : (s.bits ?? 8))), mask ? 1 : spp],
      [259, 3, u16(mask ? 1 : (s.compression ?? 1)), 1],
      [262, 3, u16(mask ? 4 : (s.photometric ?? 1)), 1],
      ...(tiled ? [] : ([[273, 4, at, n]] as Entry[])),
      [277, 3, u16(mask ? 1 : spp), 1],
      ...('rows' in s.block ? ([[278, 4, u32([s.block.rows]), 1], [279, 4, counts, n]] as Entry[]) : []),
      ...(s.planar && !mask ? ([[284, 3, u16(2), 1]] as Entry[]) : []),
      ...(s.predictor && !mask ? ([[317, 3, u16(s.predictor), 1]] as Entry[]) : []),
      ...('tile' in s.block ? ([[322, 4, u32([s.block.tile]), 1], [323, 4, u32([s.block.tile]), 1], [324, 4, at, n], [325, 4, counts, n]] as Entry[]) : []),
      ...(s.format && !mask ? ([[339, 3, u16(...new Array<number>(spp).fill(s.format)), spp]] as Entry[]) : []),
      ...(s.jpegTables && !mask ? ([[347, 7, s.jpegTables, s.jpegTables.length]] as Entry[]) : []),
      ...(s.noData !== undefined && !mask ? ([[42113, 2, new TextEncoder().encode(`${s.noData}\0`), s.noData.length + 1]] as Entry[]) : []),
    ];
    if (!s.fields || mask) return list;
    const own = new Set(s.fields.map(([tag]) => tag));
    return [...list.filter(([tag]) => !own.has(tag)), ...s.fields].sort((a, b) => a[0] - b[0]);
  };
  const sizeOf = (e: readonly Entry[]): number => 2 + e.length * 12 + 4 + e.reduce((n, [, , b]) => n + (b.length > 4 ? b.length + (b.length % 2) : 0), 0);
  let end = 8;
  const starts = images.map((_, i) => {
    const start = end;
    end += sizeOf(entriesOf(i, images[i]!.blocks.map(() => 0)));
    return start;
  });
  const dataStart = end;
  const offsets = images.map(({ blocks }) => blocks.map((b) => {
    if (b.length === 0) return 0;
    const o = end;
    end += b.length + gap;
    return o;
  }));
  const bytes = new Uint8Array(end);
  const v = new DataView(bytes.buffer);
  bytes.set([0x49, 0x49, 42, 0]);
  v.setUint32(4, 8, true);
  images.forEach(({ blocks }, i) => {
    const entries = entriesOf(i, offsets[i]!);
    let p = starts[i]!;
    v.setUint16(p, entries.length, true);
    p += 2;
    let extra = p + entries.length * 12 + 4;
    for (const [tag, type, data, count] of entries) {
      v.setUint16(p, tag, true);
      v.setUint16(p + 2, type, true);
      v.setUint32(p + 4, count, true);
      if (data.length <= 4) bytes.set(data, p + 8);
      else {
        v.setUint32(p + 8, extra, true);
        bytes.set(data, extra);
        extra += data.length + (data.length % 2);
      }
      p += 12;
    }
    v.setUint32(p, starts[i + 1] ?? 0, true);
    blocks.forEach((b, k) => bytes.set(b, offsets[i]![k]!));
  });
  return { bytes, offsets: offsets[0]!, dataStart };
}

/** A JPEG that is only its start marker, a frame header stating the size, then `body` as its scan. */
export function jpegOfSize(width: number, height: number, body: Uint8Array = new Uint8Array(0), before: Uint8Array = new Uint8Array(0)): Uint8Array {
  return Uint8Array.of(0xff, 0xd8, ...before, 0xff, 0xc0, 0, 11, 8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0, 0xff, 0xda, 0, 2, ...body, 0xff, 0xd9);
}

/** A WebP header stating the size, in one of the three layouts, then `body`. */
export function webpOfSize(kind: 'VP8 ' | 'VP8L' | 'VP8X', width: number, height: number, body: Uint8Array = new Uint8Array(0)): Uint8Array {
  const [w, h] = [width - 1, height - 1];
  const head = {
    'VP8 ': [0, 0, 0, 0x9d, 0x01, 0x2a, width & 255, width >> 8, height & 255, height >> 8],
    VP8L: [0x2f, w & 255, (w >> 8) | ((h & 3) << 6), (h >> 2) & 255, h >> 10],
    VP8X: [0, 0, 0, 0, w & 255, (w >> 8) & 255, w >> 16, h & 255, (h >> 8) & 255, h >> 16],
  }[kind];
  const text = (t: string): number[] => [...t].map((c) => c.charCodeAt(0));
  const size = head.length + body.length;
  const le = (n: number): number[] => [n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24];
  return Uint8Array.of(...text('RIFF'), ...le(size + 12), ...text('WEBP'), ...text(kind), ...le(size), ...head, ...body);
}
