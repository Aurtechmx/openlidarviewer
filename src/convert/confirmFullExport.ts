/**
 * confirmFullExport.ts
 *
 * Lazy gate for full-resolution export. Kept out of the eager startup chunk —
 * it pulls the styled confirm dialog and the byte formatter, and full-res
 * export is a deliberate, lazy action, so its memory confirmation only loads
 * when the user actually asks for it.
 */

import { assessFullExportMemory } from './exportMemoryGuard';
import { formatByteSize } from '../io/formatByteSize';
import { exceedsWholeFileCap, WHOLE_FILE_TOO_LARGE_MESSAGE } from '../io/loadPlan';
import { openConfirm } from '../ui/Modal';

/**
 * Why the whole source file is read: a full-resolution export, or the stored
 * 16-bit RGB, NIR, extra bytes or acquisition fields a LAS export of the
 * loaded scan keeps.
 */
export type FullReadPurpose = 'full-resolution' | 'stored-values';

/**
 * Whether a full-resolution export of `file` should proceed: trivially true for
 * routine sizes, or the user's decision for a file large enough that the
 * re-decode could exhaust the tab's memory.
 */
export async function confirmFullExport(file: File, purpose: FullReadPurpose = 'full-resolution'): Promise<boolean> {
  const mem = assessFullExportMemory(file.size);
  if (!mem.needsConfirm) return true;
  if (purpose === 'stored-values') {
    return openConfirm({
      title: 'Large source re-read',
      message:
        `This LAS export reads ${file.name} again for its stored 16-bit RGB, NIR, extra bytes or acquisition fields. ` +
        `The whole ${formatByteSize(file.size)} file goes into memory (roughly ` +
        `${formatByteSize(mem.estimatedPeakBytes)} at peak) and may crash the tab. Export anyway?`,
      confirmLabel: 'Export anyway',
      risk: true,
    });
  }
  return openConfirm({
    title: 'Large full-resolution export',
    message:
      `Re-decoding ${file.name} at full resolution reads the whole ${formatByteSize(file.size)} ` +
      `file into memory (roughly ${formatByteSize(mem.estimatedPeakBytes)} at peak) and may ` +
      `crash the tab. For multi-GB datasets, convert to COPC or EPT for progressive loading. ` +
      `Export anyway?`,
    confirmLabel: 'Export anyway',
    risk: true,
  });
}

/**
 * Read `file` for a full-resolution re-decode, or null when the user declines.
 * A file over the whole-file cap is refused before the confirm and before any
 * byte is read: the confirm is a courtesy, not the memory guard.
 */
export async function readFullExportSource(file: File, purpose: FullReadPurpose = 'full-resolution'): Promise<ArrayBuffer | null> {
  if (exceedsWholeFileCap(file.size)) throw new Error(WHOLE_FILE_TOO_LARGE_MESSAGE);
  if (!(await confirmFullExport(file, purpose))) return null;
  return file.arrayBuffer();
}
