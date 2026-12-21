/** packedScans.ts: a LAS of varied records, and the archives that hold one, for the unpack tests. */
import { crc32 } from '../../src/convert/zipStore';
import { buildLas } from './rawLas';

/** A LAS 1.2 file (format 0) of `points` records whose bytes vary, so it packs like a scan. */
export function variedLas(points: number): Uint8Array {
  const las = buildLas({ version: '1.2', pdrf: 0, points: Array.from({ length: points }, () => ({ cls: 2 })) });
  const view = new DataView(las.buffer, las.byteOffset, las.byteLength);
  const start = view.getUint32(96, true);
  let seed = 1;
  for (let i = 0; i < points; i++) {
    for (let axis = 0; axis < 3; axis++) {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      view.setInt32(start + i * 20 + axis * 4, seed % 100_000, true);
    }
  }
  return las;
}

async function pack(bytes: Uint8Array, format: CompressionFormat): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new CompressionStream(format));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export const gzipBytes = (bytes: Uint8Array): Promise<Uint8Array> => pack(bytes, 'gzip');

/** A ZIP with one deflated entry; `size` and `crc` replace the true values in both headers. */
export async function deflatedZip(name: string, data: Uint8Array, over: { size?: number; crc?: number } = {}): Promise<Uint8Array> {
  const packed = await pack(data, 'deflate-raw');
  const nameBytes = new TextEncoder().encode(name);
  const at = { local: 0, data: 30 + nameBytes.length, dir: 30 + nameBytes.length + packed.length };
  const end = at.dir + 46 + nameBytes.length;
  const out = new Uint8Array(end + 22);
  const v = new DataView(out.buffer);
  const sizes = (p: number): void => {
    v.setUint32(p, over.crc ?? crc32(data), true);
    v.setUint32(p + 4, packed.length, true);
    v.setUint32(p + 8, over.size ?? data.length, true);
    v.setUint16(p + 12, nameBytes.length, true);
  };
  v.setUint32(0, 0x04034b50, true);
  v.setUint16(8, 8, true);
  sizes(14);
  out.set(nameBytes, 30);
  out.set(packed, at.data);
  v.setUint32(at.dir, 0x02014b50, true);
  v.setUint16(at.dir + 10, 8, true);
  sizes(at.dir + 16);
  out.set(nameBytes, at.dir + 46);
  v.setUint32(end, 0x06054b50, true);
  v.setUint16(end + 8, 1, true);
  v.setUint16(end + 10, 1, true);
  v.setUint32(end + 12, end - at.dir, true);
  v.setUint32(end + 16, at.dir, true);
  return out;
}
