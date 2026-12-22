/**
 * attachmentViewer.ts: show an attached photo in a dialog, or open a PDF in a
 * new tab (the page cannot embed PDFs). If the browser blocks the tab, the PDF
 * downloads instead.
 */
import { el } from './dom';
import { openModal } from './Modal';

const REVOKE_AFTER_MS = 60_000;

export function openAttachmentBlob(name: string, mediaType: string, blob: Blob): void {
  const url = URL.createObjectURL(new Blob([blob], { type: mediaType }));
  if (mediaType === 'application/pdf') {
    const tab = window.open(url, '_blank');
    if (tab) tab.opener = null;
    else {
      const a = el('a', { href: url });
      a.download = name;
      a.click();
    }
    setTimeout(() => URL.revokeObjectURL(url), REVOKE_AFTER_MS);
    return;
  }
  const img = el('img', { className: 'olv-attachment-image' });
  img.src = url;
  img.alt = name;
  const close = el('button', { className: 'olv-modal-btn olv-modal-cancel', text: 'Close', title: 'Close the attachment' });
  const handle = openModal({
    title: name,
    body: el('div', { className: 'olv-attachment-body' }, [img]),
    footer: el('div', { className: 'olv-modal-actions' }, [close]),
    onClose: () => URL.revokeObjectURL(url),
  });
  close.addEventListener('click', () => handle.close());
}
