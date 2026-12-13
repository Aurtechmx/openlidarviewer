/**
 * profileDockFollow.ts
 *
 * Which profile the open Profile Workbench moves to when the measurements
 * change. A profile finished while the dock is open is the one the reader is
 * working on, so the dock shows it. Nothing else moves the dock: a session
 * import that adds several results, an edit, a rename or a delete leave it on
 * the profile it has.
 *
 * Pure: the mount holds the ids it saw last and the docked id.
 */

interface FollowSummary {
  readonly id: string;
  readonly kind: string;
  readonly profileChart?: readonly unknown[];
}

/**
 * The id of the profile to open in the dock, or null. It is the one new
 * result since `known`, when it is the newest, a profile with a chart, and
 * not the profile already docked.
 */
export function profileToFollow(
  known: ReadonlySet<string>,
  summaries: readonly FollowSummary[],
  dockedId: string | null,
): string | null {
  if (dockedId === null) return null;
  const fresh = summaries.filter((s) => !known.has(s.id));
  const last = summaries[summaries.length - 1];
  if (fresh.length !== 1 || !last || fresh[0] !== last) return null;
  if (last.kind !== 'profile' || (last.profileChart?.length ?? 0) < 2 || last.id === dockedId) return null;
  return last.id;
}
