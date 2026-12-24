/**
 * elevationTiff.ts: a one-band elevation GeoTIFF for tests, in strips, from
 * rows given north first. Every field can be left out or replaced, so a test
 * can also write a file that must be refused.
 */
import { plainTiff, type PlainTiffSpec } from './plainTiff';

export type SampleType = 'uint8' | 'uint16' | 'int16' | 'float32';

export interface ElevationTiffSpec {
  /** Stored samples, the northern row first. */
  readonly rows: ReadonlyArray<readonly number[]>;
  readonly type?: SampleType;
  /** West edge, south edge and cell size. */
  readonly place?: readonly [x: number, y: number, cell: number];
  /** Pixel corner to map: a, b, c, d, e, f. Replaces `place`. */
  readonly transform?: readonly number[] | null;
  readonly rowsPerStrip?: number;
  readonly noData?: string;
  /** Strips left out of the file. */
  readonly absent?: readonly number[];
  /** 1 where the cell shows, north first; writes an internal mask. */
  readonly mask?: ReadonlyArray<readonly number[]>;
  readonly horizontal?: number | null;
  readonly vertical?: number | null;
  readonly verticalUnit?: number;
  readonly epoch?: number;
  /** Items of the GDAL metadata, as XML. */
  readonly items?: string;
  readonly fields?: PlainTiffSpec['fields'];
  readonly over?: Partial<PlainTiffSpec>;
}

const bytesOf = (a: ArrayBufferView): Uint8Array => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
const doubles = (v: readonly number[]): Uint8Array => bytesOf(Float64Array.from(v));
const shorts = (v: readonly number[]): Uint8Array => bytesOf(Uint16Array.from(v));
const text = (s: string): Uint8Array => new TextEncoder().encode(`${s}\0`);

const MAKE = {
  uint8: { bits: 8, format: 1, from: (v: readonly number[]) => bytesOf(Uint8Array.from(v)) },
  uint16: { bits: 16, format: 1, from: (v: readonly number[]) => bytesOf(Uint16Array.from(v)) },
  int16: { bits: 16, format: 2, from: (v: readonly number[]) => bytesOf(Int16Array.from(v)) },
  float32: { bits: 32, format: 3, from: (v: readonly number[]) => bytesOf(Float32Array.from(v)) },
} as const;

export function elevationTiff(s: ElevationTiffSpec): Uint8Array<ArrayBuffer> {
  const { rows, type = 'float32', rowsPerStrip = rows.length, horizontal = 32610, vertical = 5703 } = s;
  const width = rows[0]!.length;
  const make = MAKE[type];
  const [x, y, cell] = s.place ?? [10, 20, 2];
  const t = s.transform === undefined ? [cell, 0, x, 0, -cell, y + rows.length * cell] : s.transform;
  const strips = Array.from({ length: Math.ceil(rows.length / rowsPerStrip) }, (_, i) => i);
  const of = <T>(source: ReadonlyArray<readonly T[]>, i: number): T[] => source.slice(i * rowsPerStrip, (i + 1) * rowsPerStrip).flat();
  const keys: number[][] = [[1024, 0, 1, 1], [1025, 0, 1, 1]];
  if (horizontal !== null) keys.push([3072, 0, 1, horizontal]);
  if (vertical !== null) keys.push([4096, 0, 1, vertical]);
  if (s.verticalUnit) keys.push([4099, 0, 1, s.verticalUnit]);
  if (s.epoch) keys.push([5120, 34736, 1, 0]);
  const directory = [1, 1, 1, keys.length, ...keys.flat()];
  const xml = s.items === undefined ? null : text(`<GDALMetadata>\n${s.items}\n</GDALMetadata>`);
  return plainTiff({
    width,
    height: rows.length,
    block: { rows: rowsPerStrip },
    bits: make.bits,
    format: make.format,
    ...(s.noData === undefined ? {} : { noData: s.noData }),
    blocks: strips.map((i) => (s.absent?.includes(i) ? new Uint8Array(0) : make.from(of(rows, i)))),
    ...(s.mask
      ? {
          maskBlocks: strips.map((i) => Uint8Array.from(s.mask!.slice(i * rowsPerStrip, (i + 1) * rowsPerStrip).flatMap((r) =>
            Array.from({ length: Math.ceil(width / 8) }, (_, b) => r.slice(b * 8, b * 8 + 8).reduce((n, on, k) => n | (on ? 0x80 >> k : 0), 0))))),
        }
      : {}),
    fields: [
      ...([
      ...(t === null ? [] : [[34264, 12, doubles([t[0]!, t[1]!, 0, t[2]!, t[3]!, t[4]!, 0, t[5]!, 0, 0, 0, 0, 0, 0, 0, 1]), 16] as const]),
      [34735, 3, shorts(directory), directory.length],
      ...(s.epoch ? [[34736, 12, doubles([s.epoch]), 1] as const] : []),
      ...(xml ? [[42112, 2, xml, xml.length] as const] : []),
      ] as NonNullable<PlainTiffSpec['fields']>).filter(([tag]) => !s.fields?.some((f) => f[0] === tag)),
      ...(s.fields ?? []),
    ],
    ...s.over,
  }).bytes;
}

export const fileOf = (name: string, data: Uint8Array | string): File => new File([data as BlobPart], name, { lastModified: 1 });

/** An Esri ASCII Grid from rows given north first. */
export function asciiGrid(rows: ReadonlyArray<readonly (number | string)[]>, header: Record<string, string | number> = {}): string {
  const fields = { ncols: rows[0]!.length, nrows: rows.length, xllcorner: 10, yllcorner: 20, cellsize: 2, NODATA_value: -9999, ...header };
  return [...Object.entries(fields), ...rows].map((line) => `${line.join(' ')}\n`).join('');
}
