/**
 * viewLayerMatch.ts: which open layer each layer of a view is, by the evidence
 * a session's layers are matched on. Loaded with a session import, or when a
 * view names a layer this page did not save it with.
 */
import type { InspectionSession } from '../io/session';
import type { SessionLayerRecord, SessionLayerSource } from '../io/sessionFrame';
import { mapSessionLayers, type LiveLayerEvidence } from '../io/sessionOwnership';
import type { ViewDisplay } from '../io/viewDisplay';
import { isPreviewRecord } from '../io/previewRecord';
import { inWords } from './pendingSessionRestore';
import { isSummaryScan, sameFile, sameSource } from './sessionViewFrame';
import { sourceOf } from './viewLayerColors';

/**
 * The open layer of each source, by stable id, or the id of the open stream's
 * record. Null when no open scan matches, or more than one does. An open scan
 * is the match of one source at most.
 */
export function matchViewLayers(sources: readonly SessionLayerSource[], live: readonly LiveLayerEvidence[], stream: SessionLayerRecord | null): Array<string | null> {
  const found = new Map<SessionLayerSource, string>();
  for (const s of sources) if (live.some((l) => l.layerId === s.layerId)) found.set(s, s.layerId);
  const left = (): SessionLayerSource[] => sources.filter((s) => !found.has(s));
  const onStream = (is: (s: SessionLayerSource) => boolean): void => {
    if (!stream || [...found.values()].includes(stream.layerId)) return;
    const [one, another] = left().filter(is);
    if (one && !another) found.set(one, stream.layerId);
  };
  onStream((s) => isPreviewRecord(s.layerId) && sameFile(s, stream!));
  const rest = left();
  const taken = new Set(found.values());
  const { byId } = mapSessionLayers({ layers: rest }, live.filter((l) => !taken.has(l.layerId)));
  const claims = rest.flatMap((s) => { const m = byId.get(s.layerId); return m?.kind === 'resolved' ? [{ s, id: m.liveId }] : []; });
  for (const { s, id } of claims) if (claims.filter((c) => c.id === id).length === 1) found.set(s, id);
  // A layer whose file is the open stream here.
  onStream((s) => sameSource(s, stream!));
  return sources.map((s) => found.get(s) ?? null);
}

/** Most files the message names. */
const MAX_NAMED = 8;

/** The files as words, each once, and whether there is one. */
function filesOf(names: readonly string[]): { readonly named: string; readonly one: boolean } {
  const files = [...new Set(names)].map((n) => `“${n}”`);
  const more = files.length - MAX_NAMED;
  return { named: inWords(more > 0 ? [...files.slice(0, MAX_NAMED), `${more} more`] : files), one: files.length === 1 };
}

/** What is said of the layers whose colour mode was not brought back. */
export function unmatchedColourNote(names: readonly string[]): string {
  const { named, one } = filesOf(names);
  return `The colour mode of ${named} was not restored: no single open scan matches ${one ? 'it' : 'them'}.`;
}

/** What is said of the layers of a session whose colour mode waits for their scan. */
export function waitingColourNote(names: readonly string[]): string {
  const { named, one } = filesOf(names);
  return `The colour ${one ? 'mode' : 'modes'} of ${named} ${one ? 'is applied when that scan opens' : 'are applied when those scans open'}.`;
}

/** The sources whose scan is not open. The others match more than one open scan, share the one they match, or are two of one file, which no scan is matched to. */
export function closedSources(sources: readonly SessionLayerSource[], open: Pick<OpenScans, 'live' | 'stream'>): SessionLayerSource[] {
  const { byId } = mapSessionLayers({ layers: sources }, open.live);
  const twice = (s: SessionLayerSource): boolean => sources.some((o) => o !== s && o.sourceFingerprint === s.sourceFingerprint && sameFile(o, s));
  return sources.filter((s) => byId.get(s.layerId)?.kind === 'missing' && !twice(s) && !(open.stream && (sameSource(s, open.stream) || (isPreviewRecord(s.layerId) && sameFile(s, open.stream)))));
}

/** The scans open at an import. */
export interface OpenScans {
  readonly live: readonly LiveLayerEvidence[];
  readonly stream: SessionLayerRecord | null;
  /** The record of an open layer by its stable id. */
  readonly recordOf: (layerId: string) => SessionLayerRecord | null | undefined;
  /** The open scan accepted as the one the session's summary names. */
  readonly summaryScan: SessionLayerRecord | null | undefined;
}

/**
 * Restate the layers of a session's display records as the open layers they
 * are, so a view finds them by id. `missing` names the layers of a record that
 * are not open; they stay in it as the file states them.
 */
export function sessionDisplays(session: InspectionSession, open: OpenScans): (display: ViewDisplay) => { readonly display: ViewDisplay; readonly missing: readonly SessionLayerSource[] } {
  // Views of one session mostly name the same layers.
  const known = new Map<string, Array<SessionLayerSource | null>>();
  const lookUp = (sources: readonly SessionLayerSource[]): Array<SessionLayerSource | null> => {
    const ids = matchViewLayers(sources, open.live, open.stream);
    const at = ids.map((id, i) => {
      if (id === null) return null;
      const { stream } = open;
      // A record of the stream itself finds it by its file, so it stays as it is.
      if (stream && id === stream.layerId) return isPreviewRecord(sources[i]!.layerId) ? sources[i]! : sourceOf(stream);
      const record = open.recordOf(id);
      return record ? sourceOf(record) : null;
    });
    // A changed file accepted as the session's scan is that scan for its colours too.
    const { summaryScan } = open;
    if (!summaryScan || ids.includes(summaryScan.layerId)) return at;
    const ofSummary = sources.flatMap((s, i) => (at[i] === null && ((!session.projectFrame && sources.length === 1) || isSummaryScan(session, s)) ? [i] : []));
    if (ofSummary.length === 1) at[ofSummary[0]!] = sourceOf(summaryScan);
    return at;
  };
  return (display) => {
    if (!display.layers) return { display, missing: [] };
    const sources = display.layers.map((l) => l.source);
    const key = JSON.stringify(sources);
    let at = known.get(key);
    if (!at) known.set(key, at = lookUp(sources));
    return {
      display: { ...display, layers: display.layers.map((l, i) => ({ ...l, source: at[i] ?? l.source })) },
      missing: sources.filter((_, i) => at[i] === null),
    };
  };
}
