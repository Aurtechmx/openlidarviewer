/**
 * annotationNoteLength.ts: how long an annotation note may be, said rather
 * than cut. The count appears past 100,000 characters; a new or edited note
 * above 1,000,000 is not saved. A longer note already in a session is kept as
 * it is until someone edits it.
 */

export const NOTE_COUNT_FROM = 100_000;
export const MAX_NOTE_CHARS = 1_000_000;

const fmt = (n: number): string => n.toLocaleString('en-US');

/** The count line for a note, or null while it is short enough not to need one. */
export function noteCountText(note: string): string | null {
  return note.length > NOTE_COUNT_FROM ? `${fmt(note.length)} of ${fmt(MAX_NOTE_CHARS)} characters` : null;
}

/** Why the note cannot be saved, or null. `opened` is the note as the editor opened it. */
export function noteSaveRefusal(note: string, opened: string): string | null {
  if (note.length <= MAX_NOTE_CHARS || note === opened) return null;
  return `Not saved: this note has ${fmt(note.length)} characters and a note holds up to ${fmt(MAX_NOTE_CHARS)}. Shorten it, then save.`;
}
