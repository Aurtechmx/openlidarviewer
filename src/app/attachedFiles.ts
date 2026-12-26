/**
 * attachedFiles.ts: what a question or a message says of the files attached to
 * the notes. Their bytes are held in memory only: a session file and the
 * recovery journal keep each file's name, type, size and SHA-256, and a review
 * package keeps the file.
 */
import type { AttachmentRef, AttachmentStore } from '../model/annotationAttachments';

interface NotesView {
  readonly annotate: {
    getAnnotations(): ReadonlyArray<{ readonly attachments?: readonly AttachmentRef[] }>;
    readonly attachments: Pick<AttachmentStore, 'has'>;
  };
}

export const ATTACHED_FILES_NOTE = 'Attached files are not in the session file. Create a review package to keep them.';

/** How many files attached to `notes` have their bytes held. A file listed as not held has nothing left to keep. */
export function heldFileCount(notes: ReadonlyArray<{ readonly attachments?: readonly AttachmentRef[] }>, store: Pick<AttachmentStore, 'has'>): number {
  return notes.reduce((n, a) => n + (a.attachments ?? []).filter((ref) => store.has(ref)).length, 0);
}

/** The held attached files of every open note. */
export function attachedFileCount(viewer: NotesView | null | undefined): number {
  return viewer ? heldFileCount(viewer.annotate.getAnnotations(), viewer.annotate.attachments) : 0;
}

/** The sentence for the saved-session message, or none. */
export function attachedFilesSaveNote(viewer: NotesView | null | undefined): string[] {
  return attachedFileCount(viewer) > 0 ? [ATTACHED_FILES_NOTE] : [];
}
