/**
 * sidePanelRoom.ts: puts a side panel on the page and asks the ones already
 * there to make room for it. A phone shows one at a time, so a panel that can
 * fold hands in how.
 */
const fold = new Set<() => void>();

/** Show `element`. `makeRoom` is called whenever another side panel is shown later. Returns what forgets it. */
export function showSidePanel(element: HTMLElement, makeRoom?: () => void): () => void {
  for (const fn of fold) fn();
  document.body.append(element);
  if (!makeRoom) return () => {};
  fold.add(makeRoom);
  return () => { fold.delete(makeRoom); };
}
