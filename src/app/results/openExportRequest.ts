/**
 * openExportRequest.ts: a way for a surface with no route to the Export tab
 * (Contour Studio's launcher card) to ask for one product there. The results
 * shelf owns that route (resultsShelfMount.ts) and listens while it is
 * mounted.
 */
import type { ResultExportProduct } from './resultsIndex';

type Listener = (product: ResultExportProduct) => void;
const listeners = new Set<Listener>();

/** Open the Export tab at `product`. False when nothing is listening. */
export function requestOpenExport(product: ResultExportProduct): boolean {
  for (const l of listeners) l(product);
  return listeners.size > 0;
}

/** Whether anything listens now, so a surface offers the way to Export only where it opens. */
export function hasOpenExportListener(): boolean {
  return listeners.size > 0;
}

/** Listen for requests; the returned function stops listening. */
export function onOpenExportRequest(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
