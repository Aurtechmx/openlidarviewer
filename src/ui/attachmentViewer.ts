/**
 * attachmentViewer.ts: show an attached photo in a dialog, or open a PDF in a
 * new tab (the page cannot embed PDFs). If the browser blocks the tab, the PDF
 * downloads instead.
 *
 * The name and the type can come from a package someone else made. The first
 * bytes must be of the stated type, and a saved PDF gets a plain file name that
 * ends in .pdf.
 */
import { safeEntryName, singleLine } from '../export/safeText';
import { triggerDownload } from '../io/download';
import { AttachmentRefusal, sniffAttachmentType } from '../model/annotationAttachments';
import { el } from './dom';
import { openModal } from './Modal';

const REVOKE_AFTER_MS = 60_000;

/** The file name a PDF is saved under. */
function pdfFileName(name: string): string {
  const safe = safeEntryName(name, 'attachment');
  return /\.pdf$/i.test(safe) ? safe : safeEntryName(`${safe}.pdf`);
}

/**
 * Open an attached file. `head` holds its first 16 bytes or more, read by the
 * caller, so that nothing here waits before `window.open`: a browser can block
 * a tab that opens long after the click. Throws {@link AttachmentRefusal} when
 * the bytes are not of the stated type.
 */
export function openAttachmentBlob(name: string, mediaType: string, blob: Blob, head: Uint8Array): void {
  const shown = singleLine(name);
  if (sniffAttachmentType(head) !== mediaType) throw new AttachmentRefusal(`"${shown}" is not the file type it is listed as and is not opened.`);
  const typed = new Blob([blob], { type: mediaType });
  const url = URL.createObjectURL(typed);
  if (mediaType === 'application/pdf') {
    const tab = window.open(url, '_blank');
    if (tab) tab.opener = null;
    else triggerDownload(typed, pdfFileName(name));
    setTimeout(() => URL.revokeObjectURL(url), REVOKE_AFTER_MS);
    return;
  }
  const img = el('img', { className: 'olv-attachment-image' });
  img.src = url;
  img.alt = shown;
  const close = el('button', { className: 'olv-modal-btn olv-modal-cancel', text: 'Close', title: 'Close the attachment' });
  const handle = openModal({
    title: shown,
    body: el('div', { className: 'olv-attachment-body' }, [img]),
    footer: el('div', { className: 'olv-modal-actions' }, [close]),
    onClose: () => URL.revokeObjectURL(url),
  });
  close.addEventListener('click', () => handle.close());
}
