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
import type { Annotation } from '../render/annotate/types';
import { frameLayer, recordBase, shiftClip, shiftSavedView, streamedBesideLayers } from '../io/sessionFrame';
import { summaryRecordOf } from '../app/sessionViewFrame';
import { compareCodeUnits } from '../canonicalHash';
import { REVIEW_TITLE_MAX, type ReviewFinding, type ReviewView } from './packageManifest';

/**
 * For one finding: an existing saved view, or 'snapshot'. `viewIndex` is the
 * view's place in the session's list. Without it the name decides, and of
 * several views with one name the last is taken.
 */
export type FindingViewChoice = { readonly kind: 'existing'; readonly viewName: string; readonly viewIndex?: number } | { readonly kind: 'snapshot' };

/** For each saved view, its place among the views with its name in list order and how many there are; null when it is the only one. */
export function savedViewPlaces(viewNames: readonly string[]): (readonly [place: number, of: number] | null)[] {
  const total = new Map<string, number>();
  for (const n of viewNames) total.set(n, (total.get(n) ?? 0) + 1);
  const seen = new Map<string, number>();
  return viewNames.map((n) => {
    const k = (seen.get(n) ?? 0) + 1;
    seen.set(n, k);
    return total.get(n)! > 1 ? [k, total.get(n)!] : null;
  });
}

/** The line for each saved view in a list to choose from. Views with one name are numbered in list order. */
export function savedViewLabels(viewNames: readonly string[]): string[] {
  const places = savedViewPlaces(viewNames);
  return viewNames.map((n, i) => `Saved view: ${n}${places[i] ? ` (${places[i][0]} of ${places[i][1]} with this name)` : ''}`);
}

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

/** `text` in at most `max` UTF-16 units, ending in an ellipsis when cut. A surrogate pair is kept whole or dropped. */
export function shortened(text: string, max: number): string {
  if (text.length <= max) return text;
  let cut = Math.max(0, max - 1);
  const last = text.charCodeAt(cut - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut--;
  return `${text.slice(0, cut)}…`;
}

/** `base`, numbered when it is taken, within the length a package holds for a view title. The number is never cut. */
function uniqueName(base: string, taken: Set<string>): string {
  let name = shortened(base, REVIEW_TITLE_MAX);
  for (let n = 2; taken.has(name); n++) {
    const suffix = ` (${n})`;
    name = `${shortened(base, REVIEW_TITLE_MAX - suffix.length)}${suffix}`;
  }
  taken.add(name);
  return name;
}

/** The view of a finding with no saved view of its own, less its name, or why there is none. */
function viewFromFinding(session: InspectionSession, ann: Annotation): Omit<SavedView, 'name'> | { readonly refused: string } {
  const camera = ann.cameraState ?? session.camera;
  if (!camera) return { refused: 'The finding has no recorded camera and the session has none.' };
  // The camera of a finding is on the scan of the finding, else on that of the session's camera. No layer means the summary's scan.
  const rec = ann.cameraState && session.projectFrame ? frameLayer(session.projectFrame, ann.owner?.layerId) : undefined;
  const layerId = ann.cameraState ? rec?.layerId : session.cameraLayerId;
  const local = rec && ann.owner?.frame === 'source-local';
  const clip = clipFor(session, layerId);
  if (clip && 'refused' in clip) return clip;
  const display = session.display && session.clip && !clip && !session.display.cleared.includes('clip')
    ? { ...session.display, cleared: [...session.display.cleared, 'clip' as const] } : session.display;
  return {
    camera: local ? shiftSavedView({ name: '', camera }, rec.sourceToProject).camera : camera,
    ...(layerId ? { layerId } : {}),
    ...(session.render ? { render: session.render } : {}),
    ...(session.colorMode ? { colorMode: session.colorMode } : {}),
    ...(session.classFilter ? { classFilter: [...session.classFilter] } : {}),
    ...(session.pointFilters ? { pointFilters: session.pointFilters } : {}),
    ...clip,
    ...(display ? { display } : {}),
  };
}

/** The session's clip box for a view whose camera is on `layerId`, with its own scan when that is another. None while the clip is off. */
function clipFor(session: InspectionSession, layerId: string | undefined): Pick<SavedView, 'clip' | 'clipLayerId'> | { readonly refused: string } | null {
  const { clip, clipLayerId } = session;
  if (!clip?.enabled) return null;
  if (clipLayerId || !layerId) return { clip, ...(clipLayerId && clipLayerId !== layerId ? { clipLayerId } : {}) };
  // A clip box that names no scan is on the one the summary names.
  const streamed = streamedBesideLayers(session);
  const [only, another] = session.projectFrame?.layers ?? [];
  const rec = summaryRecordOf(session) ?? (streamed || another ? undefined : only);
  if (!rec) return { refused: 'The session does not record which scan the clip box is on.' };
  if (!streamed) return { clip, ...(rec.layerId === layerId ? {} : { clipLayerId: rec.layerId }) };
  const [from, to] = [session.scanSummary?.streamOrigin ?? rec.sourceOrigin, recordBase(rec)];
  return { clip: shiftClip(clip, [from[0] - to[0], from[1] - to[1], from[2] - to[2]]), ...(rec.layerId === layerId ? {} : { clipLayerId: rec.layerId }) };
}

export function planPackageViews(
  session: InspectionSession,
  findings: readonly PackageFindingInput[],
  allSourceIds: readonly string[],
  extraViews: readonly string[] = [],
  options: PlanPackageViewsOptions = {},
): PlannedPackageViews {
  // Without a place in the list, a name that appears twice resolves to its last view.
  const savedByName = new Map(session.views.map((v, i) => [v.name, i]));
  /** The place of a chosen view in the session's list. A place that holds a view of another name is refused. */
  const savedIndexOf = ({ viewName, viewIndex }: Extract<FindingViewChoice, { kind: 'existing' }>): number => {
    const index = viewIndex ?? savedByName.get(viewName);
    if (index === undefined || session.views[index]?.name !== viewName) throw new Error(`The saved view "${viewName}" is not in the session.`);
    return index;
  };
  const annotations = new Map(session.annotations.map((a) => [a.id, a]));

  // The saved views the package uses: those the chosen findings open, and the extra views asked for.
  const used = new Set<number>();
  for (const name of extraViews) {
    const index = savedByName.get(name);
    if (index !== undefined) used.add(index);
  }
  for (const f of findings) {
    if (!annotations.has(f.id)) throw new Error(`Finding "${f.id}" is not in the session.`);
    if (f.choice.kind === 'existing') used.add(savedIndexOf(f.choice));
  }
  const keptSaved = session.views.map((_, i) => i).filter((i) => options.keepAllViews || used.has(i));
  const packagedIndexOf = new Map(keptSaved.map((saved, packaged) => [saved, packaged]));
  const views: SavedView[] = keptSaved.map((i) => ({ ...session.views[i]! }));
  const viewsLeftOut = session.views.filter((_, i) => !packagedIndexOf.has(i)).map((v) => v.name);
  const taken = new Set(views.map((v) => v.name));
  const out: ReviewView[] = [];
  const outByIndex = new Map<number, string>();
  const withoutView: Array<{ id: string; reason: string }> = [];

  /** For each view id, the scans of the findings that open it; null when it is on every packaged scan. */
  const scansOf = new Map<string, Set<string> | null>();
  /** `index` is a position in the packaged session's views. `sourceId` is the finding's scan; without one the view is on every scan. */
  const viewIdFor = (index: number, title: string, sourceId: string | undefined, thumbnail?: string): string => {
    let id = outByIndex.get(index);
    if (!id) {
      id = `view-${out.length + 1}`;
      out.push({ id, title: shortened(title, REVIEW_TITLE_MAX), sourceIds: allSourceIds, sessionView: index, ...(thumbnail ? { thumbnail } : {}) });
      outByIndex.set(index, id);
      scansOf.set(id, new Set());
    }
    if (sourceId === undefined) scansOf.set(id, null);
    else scansOf.get(id)?.add(sourceId);
    return id;
  };

  for (const name of extraViews) {
    const saved = savedByName.get(name);
    if (saved !== undefined) viewIdFor(packagedIndexOf.get(saved)!, name, undefined);
  }

  const result: ReviewFinding[] = [];
  for (const f of findings) {
    const ann = annotations.get(f.id);
    if (!ann) throw new Error(`Finding "${f.id}" is not in the session.`);
    let viewId: string | undefined;
    if (f.choice.kind === 'existing') {
      viewId = viewIdFor(packagedIndexOf.get(savedIndexOf(f.choice))!, f.choice.viewName, f.sourceId);
    } else {
      const made = viewFromFinding(session, ann);
      if ('refused' in made) {
        withoutView.push({ id: f.id, reason: made.refused });
      } else {
        const name = uniqueName(`Finding: ${ann.title}`, taken);
        views.push({ name, ...made });
        viewId = viewIdFor(views.length - 1, name, f.sourceId, f.thumbnail);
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
  // A view's scans are listed in source order, so the order of the findings does not change them.
  const listed = out.map((v) => {
    const scans = scansOf.get(v.id);
    if (!scans) return v;
    return { ...v, sourceIds: [...allSourceIds.filter((id) => scans.has(id)), ...[...scans].filter((id) => !allSourceIds.includes(id)).sort(compareCodeUnits)] };
  });
  return { session: { ...session, views }, views: listed, findings: result, withoutView, viewsLeftOut };
}
