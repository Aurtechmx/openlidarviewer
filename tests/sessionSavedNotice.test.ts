import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { sessionSavedNotice, sessionSavedWorkFromText } from '../src/export/exportScanIdentity';
import { attachedFileCount, attachedFilesSaveNote } from '../src/app/attachedFiles';
import { AttachmentStore, type AttachmentRef } from '../src/model/annotationAttachments';

describe('the session-saved notice', () => {
  it('counts what the file holds', () => {
    const text = JSON.stringify({ measurements: [{ id: 'a' }], annotations: [], views: [{ name: 'v1' }, { name: 'v2' }] });
    expect(sessionSavedWorkFromText(text)).toEqual({ measurements: 1, annotations: 0, views: 2 });
    expect(sessionSavedWorkFromText('not json')).toEqual({ measurements: 0, annotations: 0, views: 0 });
  });

  it('says that attached files are not in the file, when their bytes are held', () => {
    const ref = (sha: string): AttachmentRef => ({ id: `att_${sha}`, name: 'site.jpg', mediaType: 'image/jpeg', bytes: 3, sha256: sha.repeat(64) });
    const attachments = new AttachmentStore();
    const viewer = { annotate: { attachments, getAnnotations: () => [{ attachments: [ref('a'), ref('b')] }, {}] } };
    // Listed as not held: there is nothing left to keep.
    expect(attachedFilesSaveNote(viewer)).toEqual([]);
    attachments.put(ref('a'), new Blob(['abc']));
    expect(attachedFileCount(viewer)).toBe(1);
    const work = { measurements: 0, annotations: 1, views: 0 };
    expect(sessionSavedNotice(work, false, attachedFilesSaveNote(viewer).join(' '))).toMatch(/same scan file\. Attached files are not in the session file\. Create a review package to keep them\.$/);
    expect(attachedFileCount(null)).toBe(0);
    // The shell gives both the save message and the questions that count.
    const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
    expect(main).toContain('...attachedFilesSaveNote(viewer)].join(');
    expect(main.slice(main.indexOf('function discardableWork()'))).toContain('attachedFiles: attachedFileCount(viewerReady ? viewer : null)');
  });

  it('carries the sentence about work left out, so one toast does not replace the other', () => {
    const notice = sessionSavedNotice({ measurements: 1, annotations: 0, views: 2 }, false, '1 measurement or annotation left out of the session: its scan is closed.');
    expect(notice).toMatch(/^Session saved: 1 measurement, 0 annotations, 2 saved views\./);
    expect(notice).toMatch(/1 measurement or annotation left out of the session: its scan is closed\.$/);
    expect(sessionSavedNotice({ measurements: 1, annotations: 0, views: 2 }, false)).not.toMatch(/left out/);
  });
});
