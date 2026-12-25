/**
 * actionDescriptors.ts
 *
 * The name table keyed by registry id, and the descriptors of actions offered
 * by a control but not listed in the palette. The names themselves are the
 * constants in `actionNames.ts`; this module is read by the registry, the lazy
 * surfaces and the tests, so it stays out of the startup chunk.
 */

import type { ActionDescriptor } from './actionRegistry';
import { FRAME_ALL, ORTHOGRAPHIC, PLAN_VIEW, NAVIGATION_PANEL, MEASURE, INSPECT, PROBE, ANNOTATE, CLIP_BOX, SAVE_SNAPSHOT, COPY_VIEW_LINK, ANALYSE, COMMANDS, HELP, OPEN_SCAN, OPEN_FROM_URL, OPEN_PUBLIC_DATASET, OPEN_TILE_INDEX, FIND_SURVEYS, CLOSE_SCAN, SAVE_SESSION, OPEN_SESSION, REPORT_PDF, REPORT_SERIES, CREATE_REVIEW_PACKAGE, OPEN_REVIEW_PACKAGE } from './actionNames';
export { SAVE_SESSION_HINT, VIEW_LINK_FILE_ONLY } from './actionNames';
export const ACTION_TITLES = {
  'camera.frame-all': FRAME_ALL,
  'camera.orthographic': ORTHOGRAPHIC,
  'camera.plan-view': PLAN_VIEW,
  'camera.navigation-panel': NAVIGATION_PANEL,
  'tool.measure': MEASURE,
  'tool.inspect': INSPECT,
  'tool.probe': PROBE,
  'tool.annotate': ANNOTATE,
  'tool.clip': CLIP_BOX,
  'tool.snapshot': SAVE_SNAPSHOT,
  'tool.share': COPY_VIEW_LINK,
  'tool.analyse': ANALYSE,
  'palette.open': COMMANDS,
  'help.open': HELP,
  'scan.open': OPEN_SCAN,
  'open.url': OPEN_FROM_URL,
  'open.catalog': OPEN_PUBLIC_DATASET,
  'open.tileIndex': OPEN_TILE_INDEX,
  'catalog.searchBoundary': FIND_SURVEYS,
  'scan.close': CLOSE_SCAN,
  'session.export': SAVE_SESSION,
  'session.open': OPEN_SESSION,
  'report.pdf': REPORT_PDF,
  'review.create': CREATE_REVIEW_PACKAGE,
  'export.reportSeries': REPORT_SERIES,
  'review.open': OPEN_REVIEW_PACKAGE,
} as const;

export type NamedActionId = keyof typeof ACTION_TITLES;

/** The one visible name of an action. */
export function actionTitle(id: NamedActionId): string {
  return ACTION_TITLES[id];
}

/**
 * Descriptors for actions offered by a control but not listed in the palette.
 * Opening a scan, the session file and the PDF report are palette actions
 * (`app/actions/exportActions.ts`), so they are not here.
 */
export const SURFACE_DESCRIPTORS: readonly ActionDescriptor[] = [
  { id: 'tool.probe', title: ACTION_TITLES['tool.probe'], section: 'Tools', hint: 'Hover the scan to read each point live; click one to pin it in Inspect.' },
  { id: 'tool.analyse', title: ACTION_TITLES['tool.analyse'], section: 'Analyse', hint: 'Open the Analyse tab.' },
  { id: 'palette.open', title: ACTION_TITLES['palette.open'], section: 'Help', hint: 'Search every action.' },
  { id: 'help.open', title: ACTION_TITLES['help.open'], section: 'Help', hint: 'Workflows, navigation and scientific states.' },
  { id: 'scan.close', title: ACTION_TITLES['scan.close'], section: 'Data', hint: 'Close the scan and return to the start.' },
];
