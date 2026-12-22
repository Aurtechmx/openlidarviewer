/**
 * A scan past the in-memory limit inside a .las.gz, a deflated .zip or a
 * .tar.gz is unpacked into browser storage and opened from there. The limit is
 * injected, so the archives here are a few megabytes.
 */
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { archiveNameOf } from '../src/io/archiveSource';
import { gunzipLasOrTar, gzipTooLargeMessage } from '../src/io/gunzipFile';
import { gzipSizeFloor } from '../src/io/gzipSize';
import { runStartupOocJanitor, sweepStoredScans } from '../src/io/heavy/opfsStoreJanitor';
import type { LockManagerLike } from '../src/io/heavy/oocStoreLiveness';
import type { StorageEstimateReading } from '../src/io/heavy/storagePreflight';
import { formatByteSize } from '../src/io/formatByteSize';
import { LoadError } from '../src/io/loadErrors';
import { answerUnpack, indexBytesFor, type UnpackEnv } from '../src/io/scanUnpack';
import type { runScanUnpack } from '../src/io/scanUnpackWorkerClient';
import { storeArchivedScan, type StoreScanOptions } from '../src/io/scanStore';
import { holdStoredScan, releaseStoredScan, STORED_SCAN_PREFIX, type StoreScan } from '../src/io/storedScans';
import { scanFromTarGz } from '../src/io/untarScan';
import { scanFromZip, zipScanTooLargeMessage } from '../src/io/unzipScan';
import { fakeOpfs, type FakeOpfs, type FakeOpfsOptions } from './support/fakeOpfs';
import { fakeLocks } from './helpers/fakeLocks';
import { deflatedZip, gzipBytes, variedLas } from './helpers/packedScans';
import { tarOf } from './helpers/tarBuild';

const LIMIT = 100_000;
const las = variedLas(150_000);
const MIB = 1024 * 1024;
const WHEN = 1_700_000_000_000;

const fileOf = (bytes: Uint8Array, name: string): File => new File([bytes as BlobPart], name, { lastModified: WHEN });
const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const bytesOf = async (file: File): Promise<Uint8Array> => new Uint8Array(await file.arrayBuffer());
const roomy: StorageEstimateReading = { available: true, quotaBytes: 100 * 1024 * MIB, usageBytes: 0 };

/** Storage, locks and an unpack that runs in this thread, as the worker runs it. */
function harness(opfs: FakeOpfsOptions = {}, env: Partial<UnpackEnv> & { reading?: StorageEstimateReading } = {}, opts: Partial<StoreScanOptions> = {}) {
  const fake: FakeOpfs = fakeOpfs({ syncAccess: true, blobFiles: true, ...opfs });
  const locks: LockManagerLike = fakeLocks();
  const holder = {};
  const progress: number[] = [];
  const run: typeof runScanUnpack = async (message, { onProgress }) =>
    (await answerUnpack(message, {
      getRoot: async () => fake.root,
      estimate: async () => env.reading ?? roomy,
      onProgress,
      memoryBytes: LIMIT,
      ...env,
    })) as Awaited<ReturnType<typeof runScanUnpack>>;
  const store = vi.fn<StoreScan>((request, lastModified) =>
    storeArchivedScan(request, { getRoot: async () => fake.root, locks, run, holder, lastModified, onProgress: (f) => progress.push(f), ...opts }));
  return { fake, locks, holder, store, progress };
}

async function refusal(p: Promise<unknown>): Promise<LoadError> {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(LoadError);
  expect((err as LoadError).userFacing).toBe(true);
  return err as LoadError;
}

const settled = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/** Each archive kind, holding `las` as `site.las`. */
const kinds: { kind: string; open: (h: { store: StoreScan }, max?: number, signal?: AbortSignal) => Promise<File | 'tar'>; archive?: string; refusal: string }[] = [
  {
    kind: '.las.gz',
    open: async ({ store }, maxBytes = LIMIT, signal) => gunzipLasOrTar(fileOf(await gzipBytes(las), 'site.las.gz'), { maxBytes, store, signal }),
    refusal: gzipTooLargeMessage(LIMIT, 'las'),
  },
  {
    kind: '.zip',
    open: async ({ store }, maxBytes = LIMIT) => scanFromZip(fileOf(await deflatedZip('job/site.las', las), 'job.zip'), { maxBytes, store }),
    archive: 'job.zip',
    refusal: zipScanTooLargeMessage('site.las', LIMIT),
  },
  {
    kind: '.tar.gz',
    open: async ({ store }, maxBytes = LIMIT, signal) => {
      const tar = tarOf([{ name: 'a.txt', data: new Uint8Array(700) }, { name: 'job/site.las', data: las }, { name: 'z.txt', data: new Uint8Array(5) }]);
      return scanFromTarGz(fileOf(await gzipBytes(tar), 'job.tar.gz'), { maxBytes, store, signal });
    },
    archive: 'job.tar.gz',
    refusal: gzipTooLargeMessage(LIMIT, 'tar'),
  },
];

afterEach(() => vi.unstubAllGlobals());

describe.each(kinds)('a scan past the limit in a $kind', ({ open, archive, refusal: present }) => {
  it('opens from browser storage as the inner file, and is deleted when released', async () => {
    const h = harness();
    const file = (await open(h)) as File;
    expect(file.name).toBe('site.las');
    expect(file.lastModified).toBe(WHEN);
    expect(sha(await bytesOf(file))).toBe(sha(las));
    expect(archiveNameOf(file)).toBe(archive);
    expect(h.fake.topLevel()).toHaveLength(1);
    expect(h.fake.topLevel()[0]!.startsWith(STORED_SCAN_PREFIX)).toBe(true);
    expect(h.fake.totalBytes()).toBe(las.length);

    // A layer takes the file over from the open; only the last to let go deletes it.
    const layer = {};
    holdStoredScan(file, layer);
    releaseStoredScan(file, h.holder);
    await settled();
    expect(h.fake.topLevel()).toHaveLength(1);
    releaseStoredScan(file, layer);
    await settled();
    expect(h.fake.topLevel()).toEqual([]);
  });

  it('writes in bounded pieces and reports progress to the end', async () => {
    const h = harness();
    await open(h);
    expect(h.fake.stats.bytesWritten).toBe(las.length);
    expect(h.fake.stats.largestWrite).toBeLessThanOrEqual(MIB);
    expect(h.progress.at(-1)).toBe(1);
  });

  it('stays in memory at the limit', async () => {
    const h = harness();
    const file = (await open(h, las.length + 10_240)) as File;
    expect(sha(await bytesOf(file))).toBe(sha(las));
    expect(h.store).not.toHaveBeenCalled();
    expect(h.fake.topLevel()).toEqual([]);
  });

  it.each([
    ['no storage root', {}, { getRoot: async () => null }],
    ['no Web Locks', {}, { locks: null }],
    ['a storage root that refuses', {}, { run: (async () => ({ type: 'unavailable' })) as typeof runScanUnpack }],
    ['no way to write a file', { syncAccess: false, noWritable: true }, {}],
  ] as [string, FakeOpfsOptions, Partial<StoreScanOptions>][])('keeps the refusal with %s', async (_what, opfs, opts) => {
    const h = harness(opfs, {}, opts);
    expect((await refusal(open(h))).message).toBe(present);
    expect(h.fake.topLevel()).toEqual([]);
  });

  it('is refused before the output is opened when the scan and its index do not fit', async () => {
    const index = indexBytesFor(las);
    expect(index).toBeGreaterThan(las.length / 2);
    // Room for the scan with the reserve, but not for the index as well.
    const free = las.length + index / 2 + 256 * MIB;
    const h = harness({}, { reading: { available: true, quotaBytes: free + 5, usageBytes: 5 } });
    const err = await refusal(open(h));
    expect(err.message).toMatch(/"site\.las" needs about .* of browser storage \(.* for the scan and up to .* for its streaming index\), and about .* can be used\. Extract the file/);
    expect(h.fake.stats.syncOpens).toBe(0);
    expect(h.fake.topLevel()).toEqual([]);
  });

  it('unpacks when the browser gives no storage figure', async () => {
    const h = harness({}, { reading: { available: false } });
    expect(sha(await bytesOf((await open(h)) as File))).toBe(sha(las));
  });

  it('is refused and deleted when storage runs out part way', async () => {
    const h = harness({ quotaBytes: 2 * MIB });
    expect((await refusal(open(h))).message).toBe('Browser storage ran out while "site.las" was being unpacked. Extract the file and open it, which streams from disk, or free disk space and open the archive again.');
    expect(h.fake.stats.bytesWritten).toBeGreaterThan(0);
    expect(h.fake.topLevel()).toEqual([]);
  });

  it('is refused past the size ceiling and past the ratio', async () => {
    let h = harness({}, { maxBytes: MIB });
    expect((await refusal(open(h))).message).toMatch(/unpacks to more than 1(\.0)? M(i)?B, the most an archive is unpacked to/);
    expect(h.fake.topLevel()).toEqual([]);
    h = harness({}, { maxRatio: 1.01 });
    expect((await refusal(open(h))).message).toMatch(/unpacks to more than 1\.01 times its compressed size/);
    expect(h.fake.topLevel()).toEqual([]);
  });

  it('writes through createWritable where there is no sync access handle', async () => {
    const h = harness({ syncAccess: false });
    expect(sha(await bytesOf((await open(h)) as File))).toBe(sha(las));
    expect(h.fake.stats.writableOpens).toBe(1);
  });
});

describe('damaged archives past the limit', () => {
  it('refuses a ZIP entry whose bytes or size differ from what it declares', async () => {
    const open = async (over: { size?: number; crc?: number }) => {
      const h = harness();
      const err = await refusal(scanFromZip(fileOf(await deflatedZip('site.las', las, over), 'job.zip'), { maxBytes: LIMIT, store: h.store }));
      expect(h.store).toHaveBeenCalledTimes(1);
      expect(h.fake.topLevel()).toEqual([]);
      return err.message;
    };
    expect(await open({ crc: 1 })).toBe('This ZIP cannot be read: "site.las" is damaged (checksum mismatch).');
    expect(await open({ size: las.length - 1 })).toBe('This ZIP cannot be read: "site.las" unpacks to more than its declared size.');
    expect(await open({ size: las.length + 1 })).toBe('This ZIP cannot be read: "site.las" unpacks to less than its declared size.');
  });

  it('refuses a gzip with a wrong trailer, a cut end or bytes after it', async () => {
    const gz = await gzipBytes(las);
    const changed = (at: number): Uint8Array => {
      const out = gz.slice();
      out[out.length + at]! ^= 1;
      return out;
    };
    const trailing = new Uint8Array(gz.length + 9);
    trailing.set(gz);
    for (const bytes of [changed(-8), changed(-4), gz.slice(0, -100), trailing]) {
      const h = harness();
      // The request openers make once a file is known to be past the limit.
      const err = await refusal(h.store({ kind: 'gzip-las', file: fileOf(bytes, 'site.las.gz'), name: 'site.las' }, WHEN));
      expect(err.message).toBe('This gzip file is damaged and cannot be decompressed.');
      expect(h.fake.topLevel()).toEqual([]);
    }
  });

  it('refuses a tar.gz whose archive is refused after its scan was stored', async () => {
    const h = harness();
    const tar = tarOf([{ name: 'a.las', data: las }, { name: 'b.las', data: las.subarray(0, 2000) }]);
    const err = await refusal(scanFromTarGz(fileOf(await gzipBytes(tar), 'job.tar.gz'), { maxBytes: LIMIT, store: h.store }));
    expect(err.message).toContain('This tar archive holds 2 scans');
    expect(h.fake.topLevel()).toEqual([]);
  });
});

/** Too little storage for any scan past the limit. */
const low: StorageEstimateReading = { available: true, quotaBytes: 1024 * MIB, usageBytes: 0 };

/** Cuts of `gz` whose last four bytes state a size past the real 1 GiB limit that the packed size allows. */
function cutsStatingPastLimit(gz: Uint8Array, count: number): Uint8Array[] {
  const view = new DataView(gz.buffer, gz.byteOffset, gz.byteLength);
  const cuts: Uint8Array[] = [];
  for (let end = gz.length - 1000; end > gz.length * 0.75 && cuts.length < count; end--) {
    if (gzipSizeFloor(end, view.getUint32(end - 4, true)) > 1024 * MIB) cuts.push(gz.slice(0, end));
  }
  expect(cuts).toHaveLength(count);
  return cuts;
}

describe('a small archive cut short whose last bytes state gigabytes', () => {
  const DAMAGED = 'This gzip file is damaged and cannot be decompressed.';
  // The real 1 GiB limit applies here, so none of these archives is past it.
  const real = { memoryBytes: undefined };
  const noise = new Uint8Array(3 * MIB);
  for (let i = 0, seed = 7; i < noise.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    noise[i] = seed >>> 24;
  }
  const cases = [
    { kind: '.las.gz', inner: las, open: (bytes: Uint8Array, store: StoreScan) => gunzipLasOrTar(fileOf(bytes, 'site.las.gz'), { store }) },
    // The cut falls in the entry after the scan.
    { kind: '.tar.gz', inner: tarOf([{ name: 'site.las', data: las.subarray(0, 200_000) }, { name: 'z.bin', data: noise }]), open: (bytes: Uint8Array, store: StoreScan) => scanFromTarGz(fileOf(bytes, 'job.tar.gz'), { store }) },
  ];
  it.each(cases)('is refused as damaged for a $kind, whatever storage there is', async ({ inner, open }) => {
    const cuts = cutsStatingPastLimit(await gzipBytes(inner), 4);
    for (const bytes of cuts) {
      const tries = [
        harness({}, real, { getRoot: async () => null }),
        harness({}, real, { locks: null }),
        harness({}, { ...real, reading: low }),
        harness({}, { ...real, reading: { available: true, quotaBytes: 0, usageBytes: 0 } }),
        harness({ quotaBytes: 1000 }, { ...real, reading: { available: false } }),
        harness({}, real),
      ];
      for (const h of tries) {
        expect((await refusal(open(bytes, h.store))).message).toBe(DAMAGED);
        expect(h.store).toHaveBeenCalledTimes(1);
        expect(h.fake.topLevel()).toEqual([]);
      }
    }
  });

  it('is refused as damaged when it unpacks to more than the ratio below the limit', async () => {
    const h = harness({}, { ...real, maxRatio: 1.01 });
    const [bytes] = cutsStatingPastLimit(await gzipBytes(las), 1);
    expect((await refusal(cases[0]!.open(bytes!, h.store))).message).toBe(DAMAGED);
  });
});

describe('the size a storage refusal states', () => {
  /** The refusal, and how many times the gzip was read. */
  const read = async (bytes: Uint8Array, h: { store: StoreScan }): Promise<{ message: string; reads: number }> => {
    const file = fileOf(bytes, 'site.las.gz');
    const stream = vi.spyOn(file, 'stream');
    const { message } = await refusal(h.store({ kind: 'gzip-las', file, name: 'site.las' }, WHEN));
    return { message, reads: stream.mock.calls.length };
  };

  it('is the measured size when the LAS header does not match the gzip trailer', async () => {
    const longer = new Uint8Array(las.length + 2 * MIB);
    longer.set(las);
    const h = harness({}, { reading: { available: true, quotaBytes: 256 * MIB, usageBytes: 0 } });
    const { message, reads } = await read(await gzipBytes(longer), h);
    expect(message).toContain(`(${formatByteSize(longer.length)} for the scan`);
    // Read a second time to measure it, and nothing was written.
    expect(reads).toBe(2);
    expect(h.fake.stats.syncOpens).toBe(0);
  });

  it('is the size in the LAS header past 4 GiB, without measuring the gzip', async () => {
    // 32-byte records, and 2^27 more of them in the header than in the file: 4 GiB, which the trailer drops.
    const records = 262_144;
    const big = new Uint8Array(227 + records * 32);
    big.set(las.subarray(0, 227));
    for (let i = 227, seed = 3; i < big.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      big[i] = seed >>> 24;
    }
    const view = new DataView(big.buffer);
    expect(view.getUint32(96, true)).toBe(227);
    view.setUint16(105, 32, true);
    view.setUint32(107, records + 2 ** 27, true);
    const gz = await gzipBytes(big);
    const h = harness({}, { reading: low });
    const { message, reads } = await read(gz, h);
    expect(message).toContain(`(${formatByteSize(227 + (records + 2 ** 27) * 32)} for the scan`);
    expect(reads).toBe(1);
    expect(h.fake.stats.syncOpens).toBe(0);
  });

  it('does not say storage ran out when the space kept for the index and the reserve is reached', async () => {
    const gz = (await gzipBytes(las)).slice();
    new DataView(gz.buffer).setUint32(gz.length - 4, 3000, true);
    const quotaBytes = 256 * MIB + indexBytesFor(las) + 1.5 * MIB;
    const h = harness({}, { reading: { available: true, quotaBytes, usageBytes: 0 } });
    expect((await read(gz, h)).message).toMatch(/^"site\.las" unpacks to more than the 1\.5 Mi?B of browser storage that can be used for it\. Extract the file/);
    expect(h.fake.stats.bytesWritten).toBeGreaterThan(0);
    expect(h.fake.topLevel()).toEqual([]);
  });
});

describe('cancel', () => {
  it('ends the worker, deletes what it wrote and rejects with the reason', async () => {
    const fake = fakeOpfs({ syncAccess: true, blobFiles: true });
    const terminate = vi.fn();
    const controller = new AbortController();
    vi.stubGlobal('Worker', class {
      onmessage: unknown = null;
      onerror: unknown = null;
      terminate = terminate;
      async postMessage(message: { store: string }): Promise<void> {
        const dir = await fake.root.getDirectoryHandle(message.store, { create: true });
        await dir.getFileHandle('scan', { create: true });
        controller.abort();
      }
    });
    const err = await storeArchivedScan({ kind: 'gzip-las', file: fileOf(las, 'site.las.gz'), name: 'site.las' }, {
      getRoot: async () => fake.root, locks: fakeLocks(), holder: {}, lastModified: WHEN, signal: controller.signal,
    }).then(() => null, (e: unknown) => e);
    expect((err as { name?: string }).name).toBe('AbortError');
    expect(terminate).toHaveBeenCalledTimes(1);
    expect(fake.topLevel()).toEqual([]);
  });

  it('reports a worker that fails as a refusal that names the file', async () => {
    const fake = fakeOpfs({ syncAccess: true, blobFiles: true });
    vi.stubGlobal('Worker', class {
      onerror: ((e: { message: string }) => void) | null = null;
      terminate = vi.fn();
      postMessage(): void {
        this.onerror?.({ message: 'out of memory' });
      }
    });
    const err = await refusal(storeArchivedScan({ kind: 'gzip-las', file: fileOf(las, 'site.las.gz'), name: 'site.las' }, {
      getRoot: async () => fake.root, locks: fakeLocks(), holder: {}, lastModified: WHEN,
    }));
    expect(err.message).toBe('"site.las" could not be unpacked into browser storage. Extract the file and open it, which streams from disk.');
  });
});

describe('the start-up sweep', () => {
  it('deletes what a crashed tab left and keeps what an open tab holds', async () => {
    const h = harness();
    const file = (await kinds[0]!.open(h)) as File;
    const live = h.fake.topLevel();
    await h.fake.root.getDirectoryHandle(`${STORED_SCAN_PREFIX}crashed`, { create: true });
    const sweep = () => runStartupOocJanitor({ getOpfsRoot: async () => h.fake.root, locks: h.locks });
    expect(await sweep()).toEqual([`${STORED_SCAN_PREFIX}crashed`]);
    expect(h.fake.topLevel()).toEqual(live);
    expect((await bytesOf(file)).length).toBe(las.length);
  });

  it('waits for the file a worker of the last page still has open', async () => {
    vi.useFakeTimers();
    try {
      const fake = fakeOpfs({ syncAccess: true });
      await fake.root.getDirectoryHandle(`${STORED_SCAN_PREFIX}left`, { create: true });
      const openUntil = Date.now() + 2_100;
      const root = new Proxy(fake.root, {
        get(target, key) {
          if (key !== 'removeEntry') return Reflect.get(target, key);
          return (name: string, opts?: { recursive?: boolean }) => (Date.now() < openUntil
            ? Promise.reject(new DOMException('the file is open', 'NoModificationAllowedError'))
            : target.removeEntry(name, opts));
        },
      });
      const swept = sweepStoredScans(root, fakeLocks());
      await vi.advanceTimersByTimeAsync(6_000);
      expect(await swept).toEqual([`${STORED_SCAN_PREFIX}left`]);
      expect(fake.topLevel()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('deletes nothing without Web Locks', async () => {
    const fake = fakeOpfs();
    await fake.root.getDirectoryHandle(`${STORED_SCAN_PREFIX}x`, { create: true });
    expect(await sweepStoredScans(fake.root, null)).toEqual([]);
    expect(fake.topLevel()).toHaveLength(1);
  });

  it('frees a crashed tab\'s space before the next unpack', async () => {
    const h = harness();
    await h.fake.root.getDirectoryHandle(`${STORED_SCAN_PREFIX}crashed`, { create: true });
    await kinds[0]!.open(h);
    expect(h.fake.topLevel()).toHaveLength(1);
    expect(h.fake.topLevel()[0]).not.toBe(`${STORED_SCAN_PREFIX}crashed`);
  });
});

describe('the size a gzip states', () => {
  const GIB = 1024 ** 3;
  it('takes the trailer as it is for a small file', () => {
    expect(gzipSizeFloor(700, 3000)).toBe(3000);
    // A LAZ hardly packs: its content can be a little smaller than the gzip.
    expect(gzipSizeFloor(700_000_400, 700_000_000)).toBe(700_000_000);
  });
  it('adds the 4 GiB steps the packed size or the LAS header calls for', () => {
    expect(gzipSizeFloor(5 * GIB, GIB + 100)).toBe(5 * GIB + 100);
    expect(gzipSizeFloor(GIB / 2, 100, 4 * GIB)).toBe(4 * GIB + 100);
  });
  it('does not follow a LAS header the trailer contradicts', () => {
    // A LAS cut at 500 MB whose header still describes 5 GiB.
    expect(gzipSizeFloor(200_000_000, 500_000_000, 5 * GIB)).toBe(500_000_000);
  });
  it('gives no size for a trailer the packed size rules out', () => {
    expect(gzipSizeFloor(1000, 3 * GIB)).toBe(0);
  });
});

describe('the index a stored scan needs', () => {
  it('is none for a COPC file, which streams from the file itself', () => {
    const copc = las.slice(0, 1000);
    copc.set(new TextEncoder().encode('copc'), 377);
    new DataView(copc.buffer).setUint16(393, 1, true);
    expect(indexBytesFor(copc)).toBe(0);
    expect(indexBytesFor(las.slice(0, 1000))).toBeGreaterThan(150_000 * 19);
  });
});
