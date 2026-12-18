/**
 * packageViews.ts: give every packaged finding a saved view to open.
 *
 * A finding (annotation) records only its camera. Display settings (colour
 * mode, class filter, point filters, clip box, render settings) live in saved
 * views. When a package is made, each finding is linked to a saved view the
 * author chose, or to a new view built from the finding's camera and the
 * session's current display settings. The packaged copy of the session keeps
 * only the saved views the package uses, in their saved order, followed by the
 * new views, unless the author asks to keep every saved view. Each manifest
 * view's `sessionView` is its position in that copy.
 *
 * Pure: no DOM.
 */
import type { InspectionSession, SavedView } from '../io/session';
import type { ReviewFinding, ReviewView } from './packageManifest';

/** For one finding: the name of an existing saved view, or 'snapshot'. */
export type FindingViewChoice = { readonly kind: 'existing'; readonly viewName: string } | { readonly kind: 'snapshot' };

export interface PackageFindingInput {
  readonly id: string;
  readonly sourceId?: string;
  readonly choice: FindingViewChoice;
  readonly thumbnail?: string;
  readonly attachments?: readonly string[];
  readonly attachmentsLeftOut?: readonly string[];
}

export interface PlannedPackageViews {
  readonly session: InspectionSession;
  readonly views: readonly ReviewView[];
  readonly findings: readonly ReviewFinding[];
  /** Findings that could not be given a view, with the reason. */
  readonly withoutView: ReadonlyArray<{ readonly id: string; readonly reason: string }>;
  /** Names of the session's saved views that the packaged session leaves out, in saved order. */
  readonly viewsLeftOut: readonly string[];
}

export interface PlanPackageViewsOptions {
  /** Keep every saved view of the session, not only the ones the package uses. */
  readonly keepAllViews?: boolean;
}

function uniqueName(base: string, taken: Set<string>): string {
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base} (${n})`;
  taken.add(name);
  return name;
}

export function planPackageViews(
  session: InspectionSession,
  findings: readonly PackageFindingInput[],
  allSourceIds: readonly string[],
  extraViews: readonly string[] = [],
  options: PlanPackageViewsOptions = {},
): PlannedPackageViews {
  // A name that appears twice resolves to its last view, as the session's own lookup by name does.
  const savedByName = new Map(session.views.map((v, i) => [v.name, i]));
  const annotations = new Map(session.annotations.map((a) => [a.id, a]));

  // The saved views the package uses: those the chosen findings open, and the extra views asked for.
  const used = new Set<number>();
  for (const name of extraViews) {
    const index = savedByName.get(name);
    if (index !== undefined) used.add(index);
  }
  for (const f of findings) {
    if (!annotations.has(f.id)) throw new Error(`Finding "${f.id}" is not in the session.`);
    if (f.choice.kind !== 'existing') continue;
    const index = savedByName.get(f.choice.viewName);
    if (index === undefined) throw new Error(`The saved view "${f.choice.viewName}" is not in the session.`);
    used.add(index);
  }
  const keptSaved = session.views.map((_, i) => i).filter((i) => options.keepAllViews || used.has(i));
  const packagedIndexOf = new Map(keptSaved.map((saved, packaged) => [saved, packaged]));
  const views: SavedView[] = keptSaved.map((i) => ({ ...session.views[i]! }));
  const viewsLeftOut = session.views.filter((_, i) => !packagedIndexOf.has(i)).map((v) => v.name);
  const taken = new Set(views.map((v) => v.name));
  const out: ReviewView[] = [];
  const outByIndex = new Map<number, string>();
  const withoutView: Array<{ id: string; reason: string }> = [];

  /** `index` is a position in the packaged session's views. */
  const viewIdFor = (index: number, title: string, sourceIds: readonly string[], thumbnail?: string): string => {
    const known = outByIndex.get(index);
    if (known) return known;
    const id = `view-${out.length + 1}`;
    out.push({ id, title, sourceIds, sessionView: index, ...(thumbnail ? { thumbnail } : {}) });
    outByIndex.set(index, id);
    return id;
  };
  const packagedIndexOfName = (name: string): number | undefined => {
    const saved = savedByName.get(name);
    return saved === undefined ? undefined : packagedIndexOf.get(saved);
  };

  for (const name of extraViews) {
    const index = packagedIndexOfName(name);
    if (index !== undefined) viewIdFor(index, name, allSourceIds);
  }

  const result: ReviewFinding[] = [];
  for (const f of findings) {
    const ann = annotations.get(f.id);
    if (!ann) throw new Error(`Finding "${f.id}" is not in the session.`);
    const sourceIds = f.sourceId ? [f.sourceId] : allSourceIds;
    let viewId: string | undefined;
    if (f.choice.kind === 'existing') {
      viewId = viewIdFor(packagedIndexOfName(f.choice.viewName)!, f.choice.viewName, sourceIds);
    } else {
      const camera = ann.cameraState ?? session.camera;
      if (!camera) {
        withoutView.push({ id: f.id, reason: 'The finding has no recorded camera and the session has none.' });
      } else {
        const name = uniqueName(`Finding: ${ann.title}`, taken);
        const view: SavedView = {
          name,
          camera,
          ...(session.render ? { render: session.render } : {}),
          ...(session.colorMode ? { colorMode: session.colorMode } : {}),
          ...(session.classFilter ? { classFilter: [...session.classFilter] } : {}),
          ...(session.pointFilters ? { pointFilters: session.pointFilters } : {}),
          ...(session.clip ? { clip: session.clip } : {}),
        };
        views.push(view);
        viewId = viewIdFor(views.length - 1, name, sourceIds, f.thumbnail);
      }
    }
    result.push({
      id: f.id,
      title: ann.title,
      ...(f.sourceId ? { sourceId: f.sourceId } : {}),
      ...(viewId ? { viewId } : {}),
      ...(f.thumbnail ? { thumbnail: f.thumbnail } : {}),
      attachments: f.attachments ?? [],
      ...(f.attachmentsLeftOut && f.attachmentsLeftOut.length > 0 ? { attachmentsLeftOut: f.attachmentsLeftOut } : {}),
    });
  }
  return { session: { ...session, views }, views: out, findings: result, withoutView, viewsLeftOut };
}
