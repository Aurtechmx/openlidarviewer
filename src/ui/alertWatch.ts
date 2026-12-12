/**
 * alertWatch.ts: hear the next line the drop zone writes into its alert node.
 *
 * A remote open that fails is reported by the drop zone, which writes the
 * failure into its visually hidden role="alert" node on the page body. A panel
 * that started the open and was handed no promise for it can learn the
 * outcome here, the same way the Session log reads that node. Only writes into
 * that node count: another panel's own alert line (the clip box's error line,
 * say) is not about the open. A line already standing there when the watch
 * starts is not news.
 */

/** The drop zone's alert node; the Session log recorder matches the same node. */
export const DROP_ZONE_ALERT = '.olv-visually-hidden[role="alert"]';

/** Call `onAlert` once with the next non-empty drop zone alert text. Returns the stop. */
export function watchNextAlert(onAlert: (text: string) => void): () => void {
  const body = typeof document === 'undefined' ? null : document.body;
  if (!body || typeof MutationObserver !== 'function') return () => {};
  const regionOf = (n: Node): Element | null => {
    const e = n.nodeType === 1 ? (n as Element) : n.parentElement;
    return e?.closest?.(DROP_ZONE_ALERT) ?? null;
  };
  const mo = new MutationObserver((records) => {
    for (const r of records) {
      const text = regionOf(r.target)?.textContent?.trim();
      if (!text) continue;
      mo.disconnect();
      onAlert(text);
      return;
    }
  });
  mo.observe(body, { subtree: true, childList: true, characterData: true });
  return () => mo.disconnect();
}
