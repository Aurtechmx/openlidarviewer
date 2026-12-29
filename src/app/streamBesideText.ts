/**
 * streamBesideText.ts: what the page says while a large LAS or LAZ is streamed
 * beside loaded scans.
 *
 * The streamed scan is drawn from its own origin and keeps its own coordinate
 * system. The Coordinate system card describes the active loaded scan.
 */
import type { ResolvedCrs } from '../geo/CoordinateTypes';
import { STREAMED_SHARE_NOTE } from '../model/classShareBasis';
import type { Viewer } from '../render/Viewer';

type LoadedScans = Pick<Viewer, 'clouds' | 'getCloud'>;

/** Where the streamed scan `name` is drawn, as the end of a sentence that names it. */
function ownOrigin(viewer: LoadedScans): string {
  const ids = viewer.clouds();
  const only = ids.length === 1 ? viewer.getCloud(ids[0]!)?.name : undefined;
  return `drawn from its own origin, so it is not lined up with ${only ?? 'the loaded scans'}.`;
}

/** Said once when the streamed scan `name` opens beside loaded scans. Null with none open. */
export function ownOriginNotice(viewer: LoadedScans, name: string): string | null {
  return viewer.clouds().length > 0 ? `${name} is ${ownOrigin(viewer)}` : null;
}

/** What `name` states of its system, as the start of a sentence that {@link ownOrigin} ends. */
function systemOf(crs: ResolvedCrs): string {
  if (crs.source === 'default-assumption') return 'states no coordinate system and is';
  if (crs.kind === 'unknown') return 'has no known coordinate system and is';
  if (crs.kind === 'local') return 'is streamed in local coordinates and';
  const code = crs.epsg != null ? `EPSG:${crs.epsg}` : '';
  return `is streamed in ${crs.name.includes(code) ? crs.name : `${crs.name} (${code})`} and`;
}

/**
 * The line of the Coordinate system card: the loaded scan the card describes,
 * and the system `crs` and the place of the streamed scan. Null unless a scan
 * is streamed beside a loaded one.
 */
export function besideStreamLine(viewer: LoadedScans & Pick<Viewer, 'streamingCloud'>, active: { readonly name: string } | null, crs: ResolvedCrs | null): string | null {
  const stream = active ? viewer.streamingCloud : null;
  if (!active || !stream || !crs) return null;
  return `Coordinate system of ${active.name}. ${stream.name} ${systemOf(crs)} ${ownOrigin(viewer)} To set its system, open it alone.`;
}

/**
 * The note under the class shares on the Data page. The heading there names a
 * loaded scan, so when the shares are of a streamed scan's points the note
 * names the streamed scan.
 */
export function classSharesNote(note: string | null, heading: string | undefined, streamed: string | undefined): string | null {
  return heading && streamed && note === STREAMED_SHARE_NOTE ? `Classes of ${streamed}. ${note}` : note;
}
