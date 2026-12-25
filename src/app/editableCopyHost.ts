/**
 * editableCopyHost.ts: the editable copy controls bound to the open scan. The
 * copy itself (`editableClipCopy.ts`) loads on the first click.
 */
import type { EditableCopyHost } from '../ui/editableCopyControls';
import type { EditableCopyDeps } from './editableClipCopy';
import { cloudFileOf } from '../io/sourceFiles';
import { loadEditableClipCopy } from '../lazyChunks';
import { subscribeClipScope } from '../render/clip/clipScope';
import { markMemoryCopySaved, memoryCopyLine, memoryCopyOf, noteMemoryCopyExport, onMemoryCopySaved, openUnsavedCopy, unsavedCopyParent } from './memoryCopies';

export { openUnsavedCopy } from './memoryCopies';

/** What the host reads from the shell. The viewer is null until its chunk has loaded. */
export interface EditableCopyShell extends Omit<EditableCopyDeps, 'viewer'> {
  viewer(): EditableCopyDeps['viewer'] | null;
  activeCloud(): (object & { readonly pointCount: number; readonly declaredPointCount?: number }) | null | undefined;
}

/** Call `refresh` when the clip box or the saved state of a copy changes. */
export function watchEditableCopy(refresh: () => void): void {
  subscribeClipScope(refresh);
  onMemoryCopySaved(refresh);
}

/** What the saved-session notice adds while an open layer is an unsaved copy. */
export function unsavedCopySaveNote(viewer: Parameters<typeof openUnsavedCopy>[0]): string[] {
  const name = openUnsavedCopy(viewer);
  return name ? [memoryCopyLine(name)] : [];
}

export function editableCopyHost(shell: EditableCopyShell): EditableCopyHost {
  let asked = false;
  return {
    offered: () => {
      const v = shell.viewer();
      return (v?.streamingCloud as { kind?: string } | null | undefined)?.kind === 'copc' && v!.streamingDecoder !== null && v!.clouds().length === 0;
    },
    open: () => {
      const viewer = shell.viewer();
      // One question at a time. While a file loads, the open itself says so.
      if (!viewer || (asked && !shell.isLoading())) return;
      asked = true;
      void loadEditableClipCopy()
        .then((m) => m.openEditableCopy({ ...shell, viewer }))
        .catch(() => shell.toast('The editable copy could not be opened. The open scan is unchanged.'))
        .finally(() => { asked = false; });
    },
    unsaved: () => unsavedCopyParent(shell.activeCloud()),
    exported: () => memoryCopyOf(shell.activeCloud())?.exported === true,
    noteExport: (points) => { noteMemoryCopyExport(shell.activeCloud(), points); },
    save: () => {
      const cloud = shell.activeCloud();
      const file = cloud && unsavedCopyParent(cloud) !== null ? cloudFileOf(cloud) : undefined;
      if (!file) return;
      shell.save(file);
      markMemoryCopySaved(file);
    },
  };
}
