/**
 * waitingWorkEdits.ts: the edits made to the work of a session imported with
 * no scan open, while it waits for its scan.
 *
 * The session is applied again from its file when the scan opens. The file
 * holds none of these edits, so they are read off the scene and put into the
 * session that is read again. The scene is in the session's own frame until
 * then, so an edited item is placed as the item in the file is.
 */

import type { InspectionSession } from '../io/session';
import type { Measurement } from '../render/measure/types';
import type { Annotation } from '../render/annotate/types';
import type { StoredView } from './appContext';
import type { AttachmentStore } from '../model/annotationAttachments';
import type { PlacedWork, SessionEdits, WorkCounts } from './pendingSessionRestore';

interface SceneWork {
  readonly measurements: readonly Measurement[];
  readonly annotations: readonly Annotation[];
  readonly views: readonly StoredView[];
}
type Item = { readonly id: string };

/**
 * What the app writes again on its own: the trust grade and the record of a profile when the coordinate system changes,
 * and the figures of a profile or a volume when points arrive under it, as those of a preview do.
 */
const DERIVED = new Set([
  'trust', 'profileProvenance', 'profileChart', 'profileChartResidentOnly', 'profileCorridorWidth', 'profileGroundPercentile', 'profileWithheld',
  'profileMethod', 'profileCoverageNote', 'profileFileRead', 'volume', 'volumeResidentOnly', 'derivedUpAxis', 'derivedWithheld',
]);
/** An item that reads otherwise was edited. */
const textOf = (x: unknown): string => JSON.stringify(x, (k, v: unknown) => (DERIVED.has(k) ? undefined : v)) ?? '';

/** The item of the file with what was edited. Figures follow the points, so a moved item is taken whole. */
function edited<T extends Item>(filed: T, was: string, now: T): T {
  const [before, after] = [JSON.parse(was), JSON.parse(textOf(now))] as Array<Record<string, unknown>>;
  if (textOf(before!.points) !== textOf(after!.points)) return now;
  const keys = [...new Set([...Object.keys(before!), ...Object.keys(after!)])].filter((k) => textOf(before![k]) !== textOf(after![k]));
  return { ...filed, ...Object.fromEntries(keys.map((k) => [k, now[k as keyof T]])) };
}

/**
 * Follow the work in the scene that an import of `file` placed: the items `placed` names, and every view in the list.
 * `read` is the session as that import read it. An item with no id in the file gets another id each time it is read.
 */
export function followWaitingWork(file: File, read: Pick<InspectionSession, 'measurements' | 'annotations'>, placed: ReadonlySet<string>, scene: () => SceneWork): { counts(): WorkCounts; placed(since?: string): PlacedWork; files(store: AttachmentStore): (() => void) | null; edits(): SessionEdits | null } {
  const textsOf = (list: readonly Item[]): Map<string, string> => new Map(list.filter((x) => placed.has(x.id)).map((x) => [x.id, textOf(x)]));
  const start = scene();
  const idsOf = (list: readonly Item[]): string[] => list.map((x) => x.id);
  const ids = { measurements: idsOf(read.measurements), annotations: idsOf(read.annotations) };
  const measurements = textsOf(start.measurements);
  const annotations = textsOf(start.annotations);
  const views = new Map(start.views.map((v) => [v, textOf(v)]));
  const itemsEdited = (was: ReadonlyMap<string, string>, now: readonly Item[]): number => {
    const here = new Set(idsOf(now));
    return now.filter((x) => was.get(x.id) !== textOf(x)).length + [...was.keys()].filter((id) => !here.has(id)).length;
  };
  const counts = (): WorkCounts => {
    const now = scene();
    return {
      measurements: itemsEdited(measurements, now.measurements),
      annotations: itemsEdited(annotations, now.annotations),
      views: now.views.filter((v) => views.get(v) !== textOf(v)).length + [...views.keys()].filter((v) => !now.views.includes(v)).length,
    };
  };
  const items = <T extends Item>(filed: readonly T[], readAs: readonly string[], was: ReadonlyMap<string, string>, now: readonly T[]): T[] => {
    const byId = new Map(now.map((x) => [x.id, x]));
    return [
      ...filed.flatMap((item, i) => {
        const f = { ...item, id: readAs[i] ?? item.id };
        const text = was.get(f.id);
        const x = byId.get(f.id);
        return text === undefined ? [f] : x ? [edited(f, text, x)] : [];
      }),
      ...now.filter((x) => !was.has(x.id)),
    ];
  };
  return {
    counts,
    placed: (since) => {
      const now = scene();
      const read = (was: ReadonlyMap<string, string>, list: readonly Item[]): Array<string | null> => {
        const byId = new Map(list.map((x) => [x.id, x]));
        return [...was.keys()].map((id) => (byId.has(id) ? textOf(byId.get(id)) : null));
      };
      const [m, a, v] = [read(measurements, now.measurements), read(annotations, now.annotations), [...views.keys()].map((x) => (now.views.includes(x) ? textOf(x) : null))];
      const then = since === undefined ? undefined : JSON.parse(since) as ReadonlyArray<ReadonlyArray<string | null>>;
      const changed = (was: ReadonlyMap<unknown, string>, list: ReadonlyArray<string | null>, before?: ReadonlyArray<string | null>): number => [...was.values()].filter((t, i) => t !== list[i] && (!before || before[i] !== list[i])).length;
      return { text: JSON.stringify([m, a, v]), counts: { measurements: changed(measurements, m, then?.[0]), annotations: changed(annotations, a, then?.[1]), views: changed(views, v, then?.[2]) } };
    },
    files: (store) => {
      const held = scene().annotations.flatMap((a) => a.attachments ?? []).flatMap((ref) => { const blob = store.get(ref); return blob ? [{ ref, blob }] : []; });
      return held.length > 0 ? () => { for (const { ref, blob } of held) store.put(ref, blob); } : null;
    },
    edits: () => {
      const n = counts();
      if (n.measurements + n.annotations + n.views === 0) return null;
      const live = scene();
      // Copies: the scene changes once the scan is in it.
      const now = structuredClone({ measurements: live.measurements, annotations: live.annotations });
      const placeOf = (v: StoredView): number => v.importedFrom?.find((o) => o.file === file)?.index ?? -1;
      const listed = new Set([...views.keys()].map(placeOf));
      const names = new Map(live.views.filter((v) => views.has(v)).map((v) => [placeOf(v), v.name]));
      const added = live.views.filter((v) => !views.has(v)).map(({ name, pose, state }) => ({ name, camera: pose, ...state, importedFrom: [] }));
      return (session: InspectionSession): InspectionSession => ({
        ...session,
        measurements: items(session.measurements, ids.measurements, measurements, now.measurements),
        annotations: items(session.annotations, ids.annotations, annotations, now.annotations),
        views: [
          ...session.views.flatMap((v, index) => (listed.has(index) && !names.has(index) ? [] : [{ ...v, name: names.get(index) ?? v.name, importedFrom: [{ file, index }] }])),
          ...added,
        ],
      });
    },
  };
}
