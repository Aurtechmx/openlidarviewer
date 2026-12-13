/**
 * annotationNoteLength.test.ts: a note's length is said, never cut. The count
 * appears past 100,000 characters, a new or edited note above 1,000,000 is
 * refused with the reason, and a longer note opened from a session saves as
 * it is while it stays unedited.
 */
import { describe, it, expect } from 'vitest';
import { MAX_NOTE_CHARS, NOTE_COUNT_FROM, noteCountText, noteSaveRefusal } from '../src/ui/annotationNoteLength';

describe('annotation note length', () => {
  it('shows no count for an ordinary note and a count past 100,000 characters', () => {
    expect(noteCountText('x'.repeat(NOTE_COUNT_FROM))).toBeNull();
    expect(noteCountText('x'.repeat(NOTE_COUNT_FROM + 1))).toBe('100,001 of 1,000,000 characters');
  });

  it('saves a note of exactly 1,000,000 characters and refuses one more', () => {
    expect(noteSaveRefusal('x'.repeat(MAX_NOTE_CHARS), '')).toBeNull();
    expect(noteSaveRefusal('x'.repeat(MAX_NOTE_CHARS + 1), '')).toBe(
      'Not saved: this note has 1,000,001 characters and a note holds up to 1,000,000. Shorten it, then save.',
    );
  });

  it('keeps a longer note from a session while it is unedited, and refuses it once edited', () => {
    const opened = 'y'.repeat(MAX_NOTE_CHARS + 10);
    expect(noteSaveRefusal(opened, opened)).toBeNull();
    expect(noteSaveRefusal(`${opened}z`, opened)).toMatch(/^Not saved/);
  });
});
