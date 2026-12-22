/**
 * untarScan.ts: open the one LAS, LAZ or COPC file a tar archive holds.
 *
 * Tar entries are stored uncompressed, so a scan in a .tar opens as a slice of
 * the archive. A .tar.gz is read once as it decompresses (gunzipFile.ts):
 * every header is checked, the bytes of the first scan are kept and the bytes
 * of every other entry are dropped, so only the scan stays in memory. Past the
 * whole-file limit the scan goes to browser storage (scanUnpack.ts). The rule
 * for which file opens is the ZIP rule (archivePick.ts): exactly one scan,
 * metadata and directories ignored. Links, devices and FIFOs are ignored too,
 * unless one is named as a scan, which is refused: its data is not in the
 * archive. The opened File is named by the inner file and holds only its
 * bytes; the archive's name is recorded beside it (archiveSource.ts).
 */
import { LoadError } from './loadErrors';
import { MAX_WHOLE_FILE_BYTES } from './loadPlan';
import { displayEntryName } from '../export/safeText';
import { rememberArchiveName } from './archiveSource';
import { archiveRefusal, isArchiveMetadata, isScanName, pickOneScan, scanFileName } from './archivePick';
import { DEFAULT_TAR_READ_LIMITS, notRegularError, readTarEntries, readTarStream, tarEntryBlob, TarReadError, type TarEntry, type TarReadLimits, type TarPart, type TarStreamRead } from './tarRead';
import { gzipSizeFloor, readGzipIsize } from './gzipSize';
import { gzipTooLargeMessage, GzipTarStream, inMemoryOrStored, StatedPastLimit } from './gunzipFile';
import type { StoreScan } from './storedScans';

function fromTarError(e: TarReadError): LoadError {
  switch (e.code) {
    case 'not-tar': return archiveRefusal('This file is not a readable tar archive.', 'malformed-file', e);
    case 'unsupported': return archiveRefusal(`${e.message} Extract the scan and open it.`, 'unsupported-format', e);
    default: return archiveRefusal(`This tar archive cannot be read: ${e.message}`, 'malformed-file', e);
  }
}

/**
 * The one scan `file` (a tar archive) holds, as a File named by the inner
 * file. Refuses an archive with no scan, more than one, a scan that is a
 * link, device or FIFO, or a header or entry it cannot read. `archiveName` is
 * the name recorded as the source; it defaults to `file.name`. `signal` stops
 * the header walk; an aborted walk rejects with the signal's reason.
 */
export async function scanFromTar(
  file: File,
  opts: { archiveName?: string; limits?: TarReadLimits; signal?: AbortSignal } = {},
): Promise<File> {
  let entries: TarEntry[];
  try {
    entries = await readTarEntries(file, opts.limits ?? DEFAULT_TAR_READ_LIMITS, opts.signal);
  } catch (e) {
    throw e instanceof TarReadError ? fromTarError(e) : e;
  }
  const entry = pickScanEntry(entries);
  const inner = new File([tarEntryBlob(file, entry)], scanFileName(entry.name), { lastModified: file.lastModified });
  rememberArchiveName(inner, opts.archiveName ?? file.name);
  return inner;
}

/** The one regular scan among `entries`, by the archivePick.ts rule. */
function pickScanEntry(entries: readonly TarEntry[]): TarEntry {
  const notRegularScan = entries.find((e) => (e.kind === 'link' || e.kind === 'special') && isScanName(e.name) && !isArchiveMetadata(e.name));
  if (notRegularScan) throw fromTarError(notRegularError(notRegularScan));
  const files = entries.filter((e) => e.kind === 'file' && !isArchiveMetadata(e.name));
  return pickOneScan(files, 'tar archive');
}

/**
 * Read the gzip-compressed tar in `stream` to its end and return the entry of
 * the one scan it holds, with the checks and refusals of scanFromTar. `keep`
 * is asked once, for the first scan, and takes its bytes (tarRead.ts): an
 * archive with a second scan is refused after the read. A damaged gzip end is
 * refused. The stream is cancelled on any failure.
 */
export async function readTarGzScan(
  stream: GzipTarStream,
  opts: { limits?: TarReadLimits; signal?: AbortSignal; keep: (entry: TarEntry, name: string) => boolean | TarPart },
): Promise<{ entry: TarEntry; parts: Uint8Array[] | undefined }> {
  let read: TarStreamRead;
  let scanKept = false;
  const keep = (e: TarEntry): boolean | TarPart => {
    if (scanKept || !isScanName(e.name) || isArchiveMetadata(e.name)) return false;
    scanKept = true;
    return opts.keep(e, scanFileName(e.name));
  };
  try {
    read = await readTarStream(stream, { limits: opts.limits ?? DEFAULT_TAR_READ_LIMITS, signal: opts.signal, keep });
    await stream.drain();
  } catch (e) {
    stream.cancel();
    throw e instanceof TarReadError ? fromTarError(e) : e;
  }
  const entry = pickScanEntry(read.entries);
  return { entry, parts: read.kept.get(entry) };
}

/**
 * The one scan the gzip-compressed tar `file` holds, as a File named by the
 * inner file that holds only the scan's bytes. The tar is read once as it
 * decompresses, with the checks and refusals of scanFromTar; the gzip stream
 * is read to its end, so a damaged gzip is refused. A tar that decompresses
 * past `maxBytes` (the whole-file limit by default) is unpacked by `store`, or
 * refused without it. `archiveName` defaults to `file.name`. `signal` stops
 * the read; an aborted read rejects with the signal's reason.
 */
export async function scanFromTarGz(
  file: File,
  opts: { archiveName?: string; limits?: TarReadLimits; maxBytes?: number; signal?: AbortSignal; store?: StoreScan } = {},
): Promise<File> {
  const { store } = opts;
  const inner = await inMemoryOrStored(
    (stopEarly) => tarGzScanInMemory(file, { ...opts, maxBytes: opts.maxBytes ?? MAX_WHOLE_FILE_BYTES }, stopEarly),
    store && (() => store({ kind: 'gzip-tar', file }, file.lastModified)),
  );
  rememberArchiveName(inner, opts.archiveName ?? file.name);
  return inner;
}

/**
 * The in-memory half of scanFromTarGz. With `stopEarly`, a tar past the limit
 * by its gzip trailer or by the size of its scan is refused before the scan is
 * gathered.
 */
async function tarGzScanInMemory(
  file: File,
  opts: { limits?: TarReadLimits; maxBytes: number; signal?: AbortSignal },
  stopEarly: boolean,
): Promise<File> {
  if (stopEarly && gzipSizeFloor(file.size, await readGzipIsize(file)) > opts.maxBytes) throw new StatedPastLimit();
  const { entry, parts } = await readTarGzScan(new GzipTarStream(file, opts.maxBytes, opts.signal), {
    limits: opts.limits,
    signal: opts.signal,
    keep: (e) => {
      // The size is from a tar header whose checksum matched.
      if (stopEarly && e.size > opts.maxBytes) {
        throw new LoadError('memory-constraint', gzipTooLargeMessage(opts.maxBytes, 'tar'), undefined, { userFacing: true });
      }
      return true;
    },
  });
  if (!parts) throw new Error(`The bytes of "${displayEntryName(entry.name)}" were not kept from the tar archive.`);
  return new File(parts as BlobPart[], scanFileName(entry.name), { lastModified: file.lastModified });
}
