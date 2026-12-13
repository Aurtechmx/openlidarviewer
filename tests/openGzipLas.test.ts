/**
 * A gzip-compressed LAS (`.las.gz`, as the Compress export writes) opens as
 * the LAS it holds. A gzip that holds anything else, or that would decompress
 * past the whole-file limit, is refused with the reason, and an archive stays
 * refused.
 */
import { describe, expect, it } from 'vitest';
import { gunzipIfGzip, GZIP_NOT_LAS, gzipTooLargeMessage, isGzipHead } from '../src/io/gunzipFile';
import { LoadError } from '../src/io/loadErrors';
import { sniffFormat } from '../src/io/sniffFormat';

async function gzip(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function lasHead(size = 400): Uint8Array {
  const b = new Uint8Array(size);
  b.set([0x4c, 0x41, 0x53, 0x46]); // LASF
  b[104] = 1; // point format 1, uncompressed
  return b;
}

describe('opening a .las.gz', () => {
  it('detects the gzip magic bytes', () => {
    expect(isGzipHead(new Uint8Array([0x1f, 0x8b, 8, 0]).buffer)).toBe(true);
    expect(isGzipHead(new Uint8Array([0x50, 0x4b, 3, 4]).buffer)).toBe(false);
    expect(isGzipHead(new Uint8Array([0x1f]).buffer)).toBe(false);
  });

  it('opens the LAS a .las.gz holds, under the LAS name', async () => {
    const las = lasHead();
    const file = new File([await gzip(las) as BlobPart], 'site.las.gz');
    const out = await gunzipIfGzip(file);
    expect(out.name).toBe('site.las');
    const bytes = new Uint8Array(await out.arrayBuffer());
    expect(bytes).toEqual(las);
    expect(sniffFormat(bytes.buffer, out.name)).toBe('las');
  });

  it('names a .gz with no inner extension as LAS', async () => {
    const out = await gunzipIfGzip(new File([await gzip(lasHead()) as BlobPart], 'scan.gz'));
    expect(out.name).toBe('scan.las');
  });

  it('passes a file that is not gzip through unchanged', async () => {
    const file = new File([lasHead() as BlobPart], 'site.las');
    expect(await gunzipIfGzip(file)).toBe(file);
  });

  it('refuses a gzip that holds something other than LAS or LAZ', async () => {
    const tar = new Uint8Array(1024).fill(65);
    const err = await gunzipIfGzip(new File([await gzip(tar) as BlobPart], 'bundle.tar.gz')).catch((e) => e);
    expect(err).toBeInstanceOf(LoadError);
    expect((err as Error).message).toBe(GZIP_NOT_LAS);
  });

  it('refuses a gzip that decompresses past the limit, with the limit', async () => {
    const big = lasHead(300_000);
    const err = await gunzipIfGzip(new File([await gzip(big) as BlobPart], 'big.las.gz'), { maxBytes: 100_000 }).catch((e) => e);
    expect(err).toBeInstanceOf(LoadError);
    expect((err as Error).message).toBe(gzipTooLargeMessage(100_000));
  });

  it('refuses a damaged gzip as malformed', async () => {
    const good = await gzip(lasHead(5000));
    const cut = good.slice(0, Math.floor(good.length / 2));
    const err = await gunzipIfGzip(new File([cut as BlobPart], 'cut.las.gz')).catch((e) => e);
    expect(err).toBeInstanceOf(LoadError);
    expect((err as LoadError).category).toBe('malformed-file');
  });

  it('leaves a zip archive to the usual refusal', async () => {
    const zip = new File([new Uint8Array([0x50, 0x4b, 3, 4, 0, 0])], 'scan.zip');
    expect(await gunzipIfGzip(zip)).toBe(zip);
  });
});
