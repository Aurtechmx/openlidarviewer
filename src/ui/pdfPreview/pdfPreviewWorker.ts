/**
 * pdfPreviewWorker.ts: the worker that reads a sheet's PDF for the export
 * preview. pdf.js starts its message handler when its worker module loads in
 * a worker, so importing it is all this file does. It is the legacy build for
 * the same reason as in pdfPreviewPane.ts, and the two must stay the same build.
 */
import 'pdfjs-dist/legacy/build/pdf.worker.mjs';
