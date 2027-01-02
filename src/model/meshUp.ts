/**
 * meshUp.ts: what is known about the up axis of a PLY or OBJ with no coordinate
 * system. The loader records what the points show (`metadata.upReading`); the
 * user can choose the axis, and that choice wins (`geo/frame/layerUpFrame.ts`).
 *
 * A choice belongs to the file, so it is kept by content fingerprint: the same
 * file opened again, or opened after its session, is read the same way. A scan
 * with no fingerprint keeps its choice while it is open.
 */

export type MeshUpAxis = 'y' | 'z';

/** One saved choice: the file's content fingerprint and the axis. */
export interface MeshUpChoice {
  readonly content: string;
  readonly axis: MeshUpAxis;
}

/** The facts of a scan this module reads. */
export interface MeshUpSource {
  readonly sourceDigest?: string | null;
  readonly metadata?: { readonly upReading?: MeshUpAxis | 'unclear' };
}

/** Most choices a session may hold, as many as it may hold layers. */
export const MAX_UP_CHOICES = 512;
const MAX_CONTENT_CHARS = 256;

const byScan = new WeakMap<object, MeshUpAxis>();
const byContent = new Map<string, MeshUpAxis>();
/** Files whose choice came with the open session, written back while they are closed. */
const fromSession = new Set<string>();

/** The axis the user chose for this scan, or null. */
export function chosenMeshUp(scan: MeshUpSource): MeshUpAxis | null {
  return (scan.sourceDigest ? byContent.get(scan.sourceDigest) : undefined) ?? byScan.get(scan) ?? null;
}

/** What settles the scan's up axis, for `resolveLayerUpFrame`. */
export function meshUpOf(scan: MeshUpSource | null | undefined): { chosen?: MeshUpAxis; detected?: MeshUpAxis } {
  if (!scan) return {};
  const chosen = chosenMeshUp(scan);
  const reading = scan.metadata?.upReading;
  return { ...(chosen ? { chosen } : {}), ...(reading === 'y' || reading === 'z' ? { detected: reading } : {}) };
}

/** Set the axis of a scan, or with null go back to what its points show. */
export function chooseMeshUp(scan: MeshUpSource, axis: MeshUpAxis | null): void {
  const content = scan.sourceDigest;
  if (axis) {
    byScan.set(scan, axis);
    if (content) byContent.set(content, axis);
  } else {
    byScan.delete(scan);
    if (content) { byContent.delete(content); fromSession.delete(content); }
  }
}

/**
 * Keep on the scan itself the choice held for its file. That choice applies as
 * soon as the scan has its fingerprint, which the open sets before the scan is
 * added, so this moves no axis. True when the scan did not hold it yet.
 */
export function settleMeshUp(scan: MeshUpSource): boolean {
  const saved = scan.sourceDigest ? byContent.get(scan.sourceDigest) : undefined;
  if (!saved || byScan.get(scan) === saved) return false;
  byScan.set(scan, saved);
  return true;
}

/** Give a scan made from another one (a clip) the same choice. */
export function carryMeshUp<T extends MeshUpSource>(derived: T, from: MeshUpSource): T {
  const chosen = chosenMeshUp(from);
  if (chosen) byScan.set(derived, chosen);
  return derived;
}

/** The choices a session saves: those of the open scans, and those it was opened with. */
export function meshUpChoicesToSave(open: Iterable<MeshUpSource | undefined>): MeshUpChoice[] {
  const files = new Map<string, MeshUpAxis | null>();
  for (const scan of open) if (scan?.sourceDigest) files.set(scan.sourceDigest, chosenMeshUp(scan));
  for (const content of fromSession) files.set(content, byContent.get(content) ?? null);
  return [...files].flatMap(([content, axis]) => (axis ? [{ content, axis }] : [])).slice(0, MAX_UP_CHOICES);
}

/** Take the choices of a session. True when one of them differs from what was set. */
export function restoreMeshUpChoices(choices: readonly MeshUpChoice[] | undefined): boolean {
  let changed = false;
  for (const { content, axis } of choices ?? []) {
    if (byContent.get(content) !== axis) changed = true;
    byContent.set(content, axis);
    fromSession.add(content);
  }
  return changed;
}

/** Stop writing back the choices a session brought for files that are closed. Each file keeps its choice in this page. */
export function forgetSessionMeshUps(): void {
  fromSession.clear();
}

/** A session's `upChoices`, or undefined when absent or with no valid entry. */
export function parseMeshUpChoices(raw: unknown): MeshUpChoice[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out = raw.slice(0, MAX_UP_CHOICES).flatMap((e: unknown): MeshUpChoice[] => {
    const { content, axis } = (e ?? {}) as { content?: unknown; axis?: unknown };
    const valid = typeof content === 'string' && content.length > 0 && content.length <= MAX_CONTENT_CHARS && (axis === 'y' || axis === 'z');
    return valid ? [{ content, axis }] : [];
  });
  return out.length > 0 ? out : undefined;
}
