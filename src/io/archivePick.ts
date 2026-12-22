/**
 * archivePick.ts: the exactly-one-scan rule shared by the ZIP and tar
 * readers (unzipScan.ts, untarScan.ts).
 *
 * Directory entries and macOS metadata (`__MACOSX/`, `._` files, `.DS_Store`)
 * are ignored. An archive with no LAS, LAZ or COPC file, or with more than
 * one, is refused with a reason naming what it holds.
 */
import { displayEntryName } from '../export/safeText';
import { LoadError } from './loadErrors';

const SCAN_NAME = /\.(las|laz)$/i;
const NAMES_SHOWN = 5;

export type ArchiveRefusalCategory = 'unsupported-format' | 'memory-constraint' | 'malformed-file';

export function archiveRefusal(message: string, category: ArchiveRefusalCategory = 'unsupported-format', cause?: unknown): LoadError {
  return new LoadError(category, message, undefined, { userFacing: true, ...(cause ? { cause } : {}) });
}

export function archiveBaseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

/** Longest name, in UTF-16 code units, given to the scan opened from an archive. */
export const MAX_SCAN_FILE_NAME_CHARS = 120;
/** Characters kept from the end of a cut name, before its extension. */
const SCAN_NAME_END_CHARS = 24;

/**
 * The name of the File opened from an archive entry: its base name, cut to
 * {@link MAX_SCAN_FILE_NAME_CHARS} with an ellipsis inside it. The end of the
 * name and its extension (".copc.laz" whole) stay, so the format is still read
 * from it and names that differ only at the end stay apart.
 */
export function scanFileName(path: string, max = MAX_SCAN_FILE_NAME_CHARS): string {
  const base = archiveBaseName(path);
  if (base.length <= max) return base;
  const ext = /(\.copc)?\.[^.]{1,15}$/i.exec(base)?.[0] ?? '';
  const stem = base.slice(0, base.length - ext.length);
  // Keep whole code points: drop half a surrogate pair left at either cut.
  const end = stem.slice(-SCAN_NAME_END_CHARS).replace(/^[\udc00-\udfff]/, '');
  const start = stem.slice(0, max - ext.length - end.length - 1).replace(/[\ud800-\udbff]$/, '');
  return `${start}\u2026${end}${ext}`;
}

/** True for macOS metadata and names that end in a slash (directories). */
export function isArchiveMetadata(path: string): boolean {
  const base = archiveBaseName(path);
  return path.startsWith('__MACOSX/') || base.startsWith('._') || base === '.DS_Store' || base === '';
}

/** True for a name the archive readers open as a scan: `.las` or `.laz`, COPC included. */
export function isScanName(path: string): boolean {
  return SCAN_NAME.test(path);
}

function listNames(names: readonly string[]): string {
  const shown = names.slice(0, NAMES_SHOWN).map((n) => displayEntryName(n)).join(', ');
  return names.length > NAMES_SHOWN ? `${shown} and ${names.length - NAMES_SHOWN} more` : shown;
}

/**
 * The one scan among `files` (metadata already removed). `label` names the
 * archive in the refusal: `ZIP` or `tar archive`.
 */
export function pickOneScan<T extends { readonly name: string }>(files: readonly T[], label: string): T {
  const scans = files.filter((e) => isScanName(e.name));
  if (scans.length === 0) {
    throw archiveRefusal(files.length === 0
      ? `This ${label} holds no LAS, LAZ or COPC file. It is empty.`
      : `This ${label} holds no LAS, LAZ or COPC file. It holds: ${listNames(files.map((e) => e.name))}.`);
  }
  if (scans.length > 1) {
    throw archiveRefusal(`This ${label} holds ${scans.length} scans (${listNames(scans.map((e) => e.name))}). Only a ${label} with one LAS, LAZ or COPC file is opened; extract the scans and open them.`);
  }
  return scans[0]!;
}
