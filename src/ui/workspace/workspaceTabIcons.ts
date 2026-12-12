/**
 * workspaceTabIcons.ts
 *
 * One small line icon per workspace tab, shown in the tab's dot on the tab
 * track. House style from dockIcons.ts (24 by 24, currentColor, round caps),
 * kept to a few strokes so each still reads at 14 px.
 */

import { svg } from '../dockIcons';

/** Data: a stack of records. */
export const ICON_TAB_DATA = svg(
  '<ellipse cx="12" cy="6" rx="7" ry="3"/>' +
    '<path d="M5 6v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6"/><path d="M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3"/>',
);

/** Tools: a ruler laid across the scene. */
export const ICON_TAB_TOOLS = svg('<path d="M3 17 17 3l4 4L7 21z"/>');

/** Analyse: a surface line. */
export const ICON_TAB_ANALYSE = svg('<path d="M2 18c3-5 5-7 8-7s4 3 7 3 3-2 5-4"/>');

/** Export: an arrow down onto a base line. */
export const ICON_TAB_EXPORT = svg('<path d="M12 4v11"/><path d="m7 10 5 5 5-5"/><path d="M5 20h14"/>');

/** View (the phone sheet's fifth tab): an eye. */
export const ICON_TAB_VIEW = svg(
  '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
);
