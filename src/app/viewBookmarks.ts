/**
 * viewBookmarks.ts — saved-view (camera bookmark) list management.
 *
 * Owns the `viewBookmarks` cluster on {@link AppContext}: the saved-view array,
 * the monotonic name counter, and the add / get / remove / restore operations
 * that used to sit as free logic in main.ts. This is pure data management with
 * no viewer or UI dependency, so it is unit-tested directly; the viewer-coupled
 * capture and apply (which read the render state) live in
 * `viewStateCoordinator.ts`, which routes its list operations through here.
 * Part of the v0.6 decomposition of main.ts into per-cluster services.
 */

import type { AppContext, StoredView } from './appContext';
import type { SessionLayerRecord } from '../io/sessionFrame';

export interface ViewBookmarksService {
  /** Assign the next `View N` name, append the view, and return the name. */
  add(view: Omit<StoredView, 'name'>): string;
  /** The stored view at `index`, or undefined when out of range. */
  get(index: number): StoredView | undefined;
  /** Remove the view at `index` (a no-op when out of range). */
  remove(index: number): void;
  /** Rename the view at `index` (a no-op when out of range). */
  rename(index: number, name: string): void;
  /** The saved-view names in creation order, for the panel lists. */
  names(): string[];
  /** The place in the list of the view read from place `index` of the session file `file`, or -1. */
  importedFrom(file: File, index: number): number;
  /** How many views are saved. */
  count(): number;
  /** Replace the whole list (session restore) and reseed the name counter. */
  restore(views: readonly StoredView[]): void;
  /** Drop every saved view and reset the name counter (scan close / reset). */
  clear(): void;
  /** Set how the scan of a new view is found, and the record of an open layer by its stable id. */
  setScanResolver(resolve: ScanResolver): void;
  /** The record of the open layer `layerId`, or null. */
  scanOf(layerId: string): SessionLayerRecord | null;
}

/** The record of the open layer with this stable id, or with none given that of the scan a view made here is of (`StoredView.scan`). */
export type ScanResolver = (layerId?: string) => SessionLayerRecord | null | undefined;

/** The highest number in a restored `View N` name that the name counter continues from. */
const MAX_SEED = 999_999;

export function createViewBookmarks(context: AppContext): ViewBookmarksService {
  const state = context.viewBookmarks;
  let resolveScan: ScanResolver = () => undefined;
  return {
    add(view) {
      // Skip past any name already in use, not just past the counter: a user can
      // rename a view TO `View 7`, or a restored session can carry one, and a
      // bare counter would hand out that name a second time.
      const taken = new Set(state.savedViews.map((v) => v.name));
      // At the largest safe integer adding one gives the same number, so the
      // count starts over there. Each name tried is a different one, and the
      // list is finite, so a free name is found.
      const next = (): string => {
        if (!(state.viewCounter >= 0 && state.viewCounter < Number.MAX_SAFE_INTEGER)) state.viewCounter = 0;
        return `View ${++state.viewCounter}`;
      };
      let name = next();
      while (taken.has(name)) name = next();
      const current = resolveScan();
      // The camera and the clip box are each on the scan named for it, else on the current one.
      const { scan = current, clipScans = current ? [current] : [], ...rest } = view;
      const together = clipScans.length === (scan ? 1 : 0) && clipScans[0]?.layerId === scan?.layerId;
      state.savedViews.push({ name, ...(scan !== undefined ? { scan } : {}), ...(rest.state?.clip && !together ? { clipScans } : {}), ...rest });
      return name;
    },
    get(index) {
      return state.savedViews[index];
    },
    remove(index) {
      if (index >= 0 && index < state.savedViews.length) {
        state.savedViews.splice(index, 1);
      }
    },
    rename(index, name) {
      const view = state.savedViews[index];
      if (view) view.name = name;
    },
    names() {
      return state.savedViews.map((v) => v.name);
    },
    importedFrom(file, index) {
      return state.savedViews.findIndex((v) => v.importedFrom?.some((o) => o.file === file && o.index === index));
    },
    count() {
      return state.savedViews.length;
    },
    restore(views) {
      state.savedViews = [...views];
      // Seed from the highest `View N` present, NOT the count. A restored set of
      // ["View 3", "North"] has length 2, so counting would regenerate "View 3"
      // and collide with the view already sitting in the list. Non-matching
      // names (renamed views) simply do not raise the floor. A longer number
      // is a label such as a date or a time stamp: it stays as written and
      // does not seed the counter.
      let highest = 0;
      for (const v of state.savedViews) {
        const m = /^View (\d+)$/.exec(v.name);
        const n = m ? Number(m[1]) : 0;
        if (n <= MAX_SEED) highest = Math.max(highest, n);
      }
      state.viewCounter = highest;
    },
    clear() {
      state.savedViews = [];
      state.viewCounter = 0;
    },
    setScanResolver(resolve) {
      resolveScan = resolve;
    },
    scanOf(layerId) {
      return resolveScan(layerId) ?? null;
    },
  };
}
