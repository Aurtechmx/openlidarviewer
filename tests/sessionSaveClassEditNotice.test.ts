/**
 * Every session save says what the file holds and that the scan is not in it,
 * and what became of class changes. A save that collected them says they are
 * stored, or that they were too large and how to keep them. A save that did
 * not collect them keeps the plain sentence that they are not stored.
 */
import { describe, it, expect } from 'vitest';
import { SESSION_CLASS_EDITS_NOT_STORED, sessionSavedNotice } from '../src/export/exportScanIdentity';
import { classificationDiffersFromSource } from '../src/export/fullResClassGuard';
import { classChangesSavedSentence } from '../src/app/session/classChanges';

const work = { measurements: 2, annotations: 1, views: 3 };

describe('session saved notice', () => {
  it('states the counts and that the file holds no points', () => {
    expect(sessionSavedNotice(work, false)).toBe(
      'Session saved: 2 measurements, 1 annotation, 3 saved views. It holds no points; open it with the same scan file.',
    );
    expect(sessionSavedNotice({ measurements: 0, annotations: 0, views: 1 }, false)).toMatch(/^Session saved: 0 measurements, 0 annotations, 1 saved view\./);
  });

  it('says the class changes are stored when the save collected them', () => {
    const classNote = classChangesSavedSentence({ stored: ['a.las'], tooLarge: [] }, false);
    const text = sessionSavedNotice({ ...work, classNote }, true);
    expect(text).toBe(
      'Session saved: 2 measurements, 1 annotation, 3 saved views. It holds no points; open it with the same scan file. '
      + 'Class changes on a.las are stored in it and return when the same file is opened the same way.',
    );
    expect(text).not.toContain('not stored');
  });

  it('says the class changes were too large, and points to a LAS export, when they passed the cap', () => {
    const classNote = classChangesSavedSentence({ stored: [], tooLarge: ['a.las'] }, false);
    const text = sessionSavedNotice({ ...work, classNote }, true, 'Something else was left out.');
    expect(text).toContain('Class changes on a.las were too large to store in the session file. To keep them, export a.las as LAS at display resolution.');
    expect(text.endsWith('Something else was left out.')).toBe(true);
  });

  it('adds nothing when the save collected class changes and there were none', () => {
    expect(sessionSavedNotice({ ...work, classNote: classChangesSavedSentence({ stored: [], tooLarge: [] }, false) }, false)).not.toMatch(/[Cc]lass/);
  });

  it('keeps the not-stored warning, and points to a LAS export, when the save did not collect them', () => {
    const edited = classificationDiffersFromSource('source', 1);
    const text = sessionSavedNotice(work, edited);
    expect(text.startsWith('Session saved: 2 measurements')).toBe(true);
    expect(text.endsWith(SESSION_CLASS_EDITS_NOT_STORED)).toBe(true);
    expect(SESSION_CLASS_EDITS_NOT_STORED).toMatch(/not stored in the session/);
    expect(SESSION_CLASS_EDITS_NOT_STORED).toMatch(/export the scan as LAS/);
  });

  it('leaves the warning off for an unedited scan', () => {
    expect(sessionSavedNotice(work, classificationDiffersFromSource('source', 0))).not.toContain('Class edits');
    expect(sessionSavedNotice(work, classificationDiffersFromSource('none', 0))).not.toContain('Class edits');
  });
});
