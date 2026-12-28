/**
 * download.ts — the single browser-download helper.
 *
 * Every export path funnels through here so the object-URL revoke is ALWAYS
 * deferred. Revoking immediately after `a.click()` is flaky on Safari / iOS and
 * for large blobs (PDF / DEM / PNG / batch ZIP / signed report), where the
 * download can be cancelled mid-flight because the URL is freed before the
 * transfer starts. A short deferred revoke lets the download begin first, then
 * releases the memory.
 */

import { ownedExactBuffer } from './range/boundedRead';

/**
 * How long the object URL outlives the click. iOS Safari shows a download
 * sheet first and reads the URL only when the user taps it; one second freed
 * it before a slow tap. A minute holds one copy of the file in memory that long.
 */
export const DOWNLOAD_URL_LIFETIME_MS = 60_000;
import { safeEntryName } from '../export/safeText';
import { spreadsheetCsvBlob } from './spreadsheetCsv';
import { inAppDownloadNotice } from '../app/inAppBrowser';
import { appToast } from '../ui/panelChrome';
import { WAIT_CLASS } from '../ui/transientLane';

export { spreadsheetCsvBlob } from './spreadsheetCsv';

/** Shows the in-app browser notice on the first download of the page load. */
const noteInAppDownload = inAppDownloadNotice(
  () => (typeof navigator === 'undefined' ? '' : navigator.userAgent ?? ''),
  (message) => appToast().show(message),
  () => {
    const toast = globalThis.document?.querySelector?.('.olv-lasso-toast');
    const waiting = !!toast?.classList.contains(WAIT_CLASS);
    return toast ? {
      text: toast.querySelector('.olv-lasso-toast-msg')?.textContent ?? '',
      visible: toast.classList.contains('olv-visible') && !waiting,
      waiting,
    } : null;
  },
);

/** Trigger a browser download of `blob` as `filename`, deferring the URL revoke. */
export function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  // A name built from a scan or layer name can carry a separator or a control
  // character; the browser gets one plain file name.
  a.download = safeEntryName(filename, 'download');
  // Appended + clicked + removed in one synchronous tick, so it never paints
  // (no display:none needed); the in-DOM anchor is what Firefox requires for a
  // programmatic click to fire.
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Defer past the click so large / Safari / iOS downloads complete.
  setTimeout(() => URL.revokeObjectURL(url), DOWNLOAD_URL_LIFETIME_MS);
  // The notice never stops a download.
  try {
    noteInAppDownload();
  } catch {
    // No toast surface: the file is already on its way.
  }
}

/** Download raw bytes with an explicit MIME type. */
export function downloadBytes(filename: string, bytes: Uint8Array, mime: string): void {
  // Only copy when `bytes` is a partial view: `new Blob([typedArray])` serialises
  // the WHOLE backing ArrayBuffer, so a subarray (non-zero offset or shorter
  // length) must be copied to its own bytes. A typed array that owns its whole
  // buffer passes straight through — no copy of a multi-MB export payload.
  triggerDownload(new Blob([ownedExactBuffer(bytes)], { type: mime }), filename);
}

/** Download UTF-8 text (defaults to `text/plain`). */
export function downloadText(filename: string, text: string, mime = 'text/plain'): void {
  triggerDownload(new Blob([text], { type: mime }), filename);
}

/** Download a CSV meant for people and spreadsheets: UTF-8 with a byte-order mark. */
export function downloadSpreadsheetCsv(filename: string, text: string): void {
  triggerDownload(spreadsheetCsvBlob(text), filename);
}
