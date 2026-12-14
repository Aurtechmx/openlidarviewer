/**
 * packageViews.ts: give every packaged finding a saved view to open.
 *
 * A finding (annotation) records only its camera. Display settings (colour
 * mode, class filter, point filters, clip box, render settings) live in saved
 * views. When a package is made, each finding is linked to a saved view the
 * author chose, or to a new view built from the finding's camera and the
 * session's current display settings. New views are appended to a copy of the
 * session; existing views keep their positions.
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
): PlannedPackageViews {
  const views: SavedView[] = session.views.map((v) => ({ ...v }));
  const taken = new Set(views.map((v) => v.name));
  const byName = new Map(views.map((v, i) => [v.name, i]));
  const annotations = new Map(session.annotations.map((a) => [a.id, a]));
  const out: ReviewView[] = [];
  const outByIndex = new Map<number, string>();
  const withoutView: Array<{ id: string; reason: string }> = [];

  const viewIdFor = (index: number, title: string, sourceIds: readonly string[], thumbnail?: string): string => {
    const known = outByIndex.get(index);
    if (known) return known;
    const id = `view-${out.length + 1}`;
    out.push({ id, title, sourceIds, sessionView: index, ...(thumbnail ? { thumbnail } : {}) });
    outByIndex.set(index, id);
    return id;
  };

  for (const name of extraViews) {
    const index = byName.get(name);
    if (index !== undefined) viewIdFor(index, name, allSourceIds);
  }

  const result: ReviewFinding[] = [];
  for (const f of findings) {
    const ann = annotations.get(f.id);
    if (!ann) throw new Error(`Finding "${f.id}" is not in the session.`);
    const sourceIds = f.sourceId ? [f.sourceId] : allSourceIds;
    let viewId: string | undefined;
    if (f.choice.kind === 'existing') {
      const index = byName.get(f.choice.viewName);
      if (index === undefined) throw new Error(`The saved view "${f.choice.viewName}" is not in the session.`);
      viewId = viewIdFor(index, f.choice.viewName, sourceIds);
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
        byName.set(name, views.length - 1);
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
  return { session: { ...session, views }, views: out, findings: result, withoutView };
}
