/**
 * viewRail.ts
 *
 * The right rail as View (spec CE-1, section 8): a one-line subtitle under its
 * title, shared with the phone's View tab. The rail itself (`Inspector`) keeps
 * its ids, classes, storage keys and module name; this only adds the line, so
 * the rail's own module does not grow.
 */
import { el } from '../../ui/dom';
import { VIEW_SUBTITLE } from '../../ui/MobileSheet';

export function decorateViewRail(root: HTMLElement): void {
  if (root.querySelector('.olv-view-subtitle')) return;
  root.querySelector('.olv-panel-head')?.after(el('p', { className: 'olv-view-subtitle', text: VIEW_SUBTITLE }));
}
