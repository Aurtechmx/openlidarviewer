/**
 * toolHomeState.ts
 *
 * What the Tools home says about the pointer tool in use. The tool's row is
 * marked on, and the Continue row names that tool's page instead of the page
 * the router remembers, so the home never offers a different tool than the
 * one that owns the clicks.
 *
 * Reads the viewer's own mode flags and holds nothing. Pure.
 */

/** The slice of the viewer this reads. */
export interface PointerToolModes {
  readonly measureMode?: boolean;
  readonly inspectMode?: boolean;
  readonly annotateMode?: boolean;
  readonly probeMode?: boolean;
}

const ROW_MODE: Readonly<Record<string, keyof PointerToolModes>> = {
  'tool.measure': 'measureMode',
  'tool.inspect': 'inspectMode',
  'tool.annotate': 'annotateMode',
  'tool.probe': 'probeMode',
};

/** The state line of a tool's row on the Tools home: "On" while it owns the pointer, else null. */
export function toolRowState(actionId: string, v: PointerToolModes | null | undefined): string | null {
  const mode = ROW_MODE[actionId];
  return mode && v?.[mode] === true ? 'On' : null;
}

/** The Tools page of the pointer tool in use, or null when none is on or it has no page. */
export function activeToolPage(v: PointerToolModes | null | undefined): string | null {
  if (v?.measureMode) return 'measure';
  if (v?.annotateMode) return 'annotate';
  return null;
}
