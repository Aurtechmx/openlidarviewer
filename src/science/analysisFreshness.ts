/**
 * analysisFreshness.ts — is a terrain result still current for the state that
 * would be stamped onto its exports?
 *
 * A terrain result is computed from five facts: the scan it ran on, the
 * classification in force, the spatial frame that gave its coordinates meaning,
 * how much of the cloud was actually analysed, and the clip box it read through. Every one of those can
 * change while the result stays on screen, and the panel deliberately keeps a
 * result when another scan becomes active.
 *
 * Before this, only the SCAN was checked. A classification edit, an auto
 * classify, or a CRS override left the result exportable, and the app said so
 * in a caveat — "Results reflect the previous classification; re-run Analyse" —
 * while the export went out anyway. A caveat is not a gate: the file leaves
 * with provenance asserting facts that did not produce it, and its recipient
 * has no way to tell.
 *
 * The asymmetry is what decides the strictness. A false refusal costs a re-run
 * of Analyse, which is seconds and always available. A false permit produces an
 * artifact that misattributes its own inputs, permanently and silently. So this
 * refuses on any mismatch and names which fact moved, because "re-run Analyse"
 * is only actionable if the reader knows what changed.
 *
 * Pure: no imports, no app state. The caller supplies both sides.
 */

/** What a terrain result records about the state it was computed under. */
export interface AnalysisFreshnessStamp {
  /**
   * The export-target id, not the raw active id — a streaming scan leaves the
   * latter null, so two streaming scans would compare equal.
   */
  readonly targetId: string | null;
  /** The cloud's classification edit epoch at computation time. */
  readonly classificationEpoch: number;
  /**
   * The class epoch of every loaded scan the run read, by id, at computation
   * time. A run over several visible scans reads each one's classes, so an
   * edit to any of them changes its ground. Absent when the run's sources are
   * not known, which leaves the active scan's epoch as the only check.
   */
  readonly sourceEpochs?: Readonly<Record<string, number>>;
  /** {@link CrsService.crsRevision} at computation time. */
  readonly crsRevision: number;
  /** Whether the analysis saw the whole cloud or only the resident set. */
  readonly coverageMode: string;
  /**
   * The clip box the analysis was limited by, as a key: '' for no clip.
   * Absent when the run did not read through the clip (a drawn polygon read
   * from the file), so a clip change cannot make it stale.
   */
  readonly clipKey?: string;
  /**
   * The class code edits of the active scan at computation time: its epoch
   * less the bumps a coordinate frame change gave its derived classes. Absent:
   * any move of the epoch reads as a class change.
   */
  readonly classificationCodes?: number;
  /** The same count for each scan in {@link sourceEpochs}, by id. */
  readonly sourceCodes?: Readonly<Record<string, number>>;
}

/** Which fact moved. `null` when the result is still current. */
export type FreshnessBreach = 'scan' | 'classification' | 'frame' | 'clip' | null;

/**
 * Compare a stamp against the state now in force.
 *
 * Scan identity is checked FIRST so a scan swap reports as a swap rather than
 * as whichever of its consequences happens to be noticed — a different scan
 * usually carries a different epoch and frame too, and naming the epoch there
 * would send the reader to re-classify when they need to re-run.
 */
export function analysisFreshnessBreach(
  stamp: AnalysisFreshnessStamp | null,
  now: Pick<AnalysisFreshnessStamp, 'targetId' | 'classificationEpoch' | 'crsRevision' | 'clipKey' | 'classificationCodes'> & {
    /** A scan's class epoch now. Omitted: the run's other sources are not checked. */
    readonly sourceEpoch?: (id: string) => number;
    /** A scan's class code edits now (see {@link AnalysisFreshnessStamp.classificationCodes}). */
    readonly sourceCodes?: (id: string) => number;
  },
  sameTarget: (a: string | null, b: string | null) => boolean,
): FreshnessBreach {
  // No stamp means no result to protect; the caller's own null checks decide.
  if (stamp === null) return null;
  if (!sameTarget(stamp.targetId, now.targetId)) return 'scan';
  const frameMoved = stamp.crsRevision !== now.crsRevision;
  const classesMoved = stamp.classificationEpoch !== now.classificationEpoch || sourceClassesMoved(stamp.sourceEpochs, now.sourceEpoch);
  // A frame change also moves the epoch of a scan with derived classes, while
  // its codes stay as they were. The frame is then the fact that moved.
  if (classesMoved && !(frameMoved && codesUnchanged(stamp, now))) return 'classification';
  if (frameMoved) return 'frame';
  if (stamp.clipKey !== undefined && stamp.clipKey !== (now.clipKey ?? '')) return 'clip';
  return null;
}

/**
 * Whether a class edit advanced the epoch of any scan the run read. An epoch
 * only grows while its scan is open, and a closed scan reads the epoch it
 * closed at: closing a scan leaves the result as it was, and an edit made
 * before the close still counts.
 */
function sourceClassesMoved(
  stamped: Readonly<Record<string, number>> | undefined,
  epochOf: ((id: string) => number) | undefined,
): boolean {
  if (!stamped || !epochOf) return false;
  return Object.entries(stamped).some(([id, epoch]) => epochOf(id) > epoch);
}

/**
 * Whether no class code edit was made on the active scan or on any scan the
 * run read since the stamp. Unknown counts read as an edit.
 */
function codesUnchanged(
  stamp: AnalysisFreshnessStamp,
  now: { readonly classificationCodes?: number; readonly sourceEpoch?: (id: string) => number; readonly sourceCodes?: (id: string) => number },
): boolean {
  if (stamp.classificationCodes === undefined || stamp.classificationCodes !== now.classificationCodes) return false;
  if (!stamp.sourceEpochs || !now.sourceEpoch) return true;
  const stamped = stamp.sourceCodes;
  const codesOf = now.sourceCodes;
  if (!stamped || !codesOf) return false;
  return Object.keys(stamp.sourceEpochs).every((id) => stamped[id] !== undefined && codesOf(id) === stamped[id]);
}

/** Whether the coordinate system changed since the stamp, whatever stale fact is named first. False with no stamp. */
export function frameMovedSince(stamp: AnalysisFreshnessStamp | null, crsRevision: number): boolean {
  return stamp !== null && stamp.crsRevision !== crsRevision;
}

/**
 * The class code edits to stamp with a result. The active scan's count is
 * read now, as its epoch is. A source's count is taken at its gathered epoch:
 * its frame bumps now, the epoch now less the codes now, are the ones it had
 * then, since a frame change during a run drops the run.
 */
export function classCodeStamp(
  sourceEpochs: Readonly<Record<string, number>> | undefined,
  read: {
    readonly activeClassCodeChanges?: () => number;
    readonly classCodeChangesOf?: (id: string) => number;
    readonly classificationEpochOf?: (id: string) => number;
  },
): Pick<AnalysisFreshnessStamp, 'classificationCodes' | 'sourceCodes'> {
  const active = read.activeClassCodeChanges?.();
  const codesOf = read.classCodeChangesOf;
  const epochOf = read.classificationEpochOf;
  return {
    ...(active !== undefined ? { classificationCodes: active } : {}),
    ...(sourceEpochs && codesOf && epochOf
      ? { sourceCodes: Object.fromEntries(Object.entries(sourceEpochs).map(([id, e]) => [id, e - (epochOf(id) - codesOf(id))])) }
      : {}),
  };
}

/**
 * Observatory's extension of the stamp above (`docs/observatory/SPEC.md` §4
 * OB-INT-03). It extends {@link AnalysisFreshnessStamp} rather than
 * duplicating it: an Observatory run is refused on every fact a terrain
 * result is refused on, plus five more an evidence ledger additionally
 * depends on. If SensorPrint introduces its own extended stamp type first,
 * that type is reused here instead of a second one being defined; no such
 * type exists in this tree yet.
 */
export interface ObservationFreshnessStamp extends AnalysisFreshnessStamp {
  /** Digest of the source scan(s)/stations the ledger was built from. */
  readonly sourceDigest: string;
  /**
   * The run's basis. Reuses the `full` / `resident-only` / `sampled`
   * vocabulary `TerrainCoverageMode` already carries (SPEC §1.1), as a plain
   * string for the same reason {@link AnalysisFreshnessStamp.coverageMode} is
   * one: this module stays import-free.
   */
  readonly basis: string;
  /** Digest of the declared ROI (domain box) the ledger was built over. */
  readonly roiDigest: string;
  /** Digest of the station set (ids, poses, statuses) the ledger addressed. */
  readonly stationSetDigest: string;
  /** Digest of the declared parameters (p_solid, p_empty, n_min, tau_abs, tau_rel). */
  readonly parameterDigest: string;
  /** The registered method tags this run's stages ran under. */
  readonly methodTags: readonly string[];
  /** Metres per source linear unit, or `null` when the unit is unknown (OB-INV-10). */
  readonly metresPerUnit: number | null;
}

/** Which additional fact moved, beyond what {@link FreshnessBreach} already names. */
export type ObservationFreshnessBreach = FreshnessBreach | 'source' | 'roi' | 'stationSet' | 'parameters';

/**
 * {@link analysisFreshnessBreach}, extended with Observatory's own four
 * facts. Checked in the same fixed order every time: the shared facts first
 * (scan, then classification, then frame — see that function's own doc
 * comment for why scan comes first), then source, then ROI, then station set,
 * then parameters, so two simultaneous changes always report the same one
 * (OB-INV-09: "the refusal names the fact that moved").
 */
export function observationFreshnessBreach(
  stamp: ObservationFreshnessStamp | null,
  now: Pick<
    ObservationFreshnessStamp,
    'targetId' | 'classificationEpoch' | 'crsRevision' | 'sourceDigest' | 'roiDigest' | 'stationSetDigest' | 'parameterDigest'
  >,
  sameTarget: (a: string | null, b: string | null) => boolean,
): ObservationFreshnessBreach {
  const shared = analysisFreshnessBreach(stamp, now, sameTarget);
  if (shared !== null) return shared;
  if (stamp === null) return null;
  if (stamp.sourceDigest !== now.sourceDigest) return 'source';
  if (stamp.roiDigest !== now.roiDigest) return 'roi';
  if (stamp.stationSetDigest !== now.stationSetDigest) return 'stationSet';
  if (stamp.parameterDigest !== now.parameterDigest) return 'parameters';
  return null;
}

/**
 * Why the export was refused, in the reader's terms. Each says what changed and
 * what to do, because a refusal a user cannot act on reads as a malfunction.
 */
export const FRESHNESS_REFUSALS: Record<Exclude<FreshnessBreach, null>, string> = {
  scan:
    'This terrain analysis was computed on a different scan than the one now '
    + 'active, so nothing was written: the contours, rasters and report would '
    + "have been stamped with the active scan's origin, coordinate system and "
    + 'name. Re-run the analysis on this scan to export it.',
  classification:
    'The classification changed after this terrain analysis ran, so nothing was '
    + 'written: the surface was built from the previous classes and the export '
    + 'would present it as current. Re-run Analyse to export it.',
  frame:
    'The coordinate reference system or up axis changed after this terrain analysis ran, so '
    + 'nothing was written: the surface was computed in the previous frame and '
    + 'the export would label it with the new one. Re-run Analyse to export it.',
  clip:
    'The clip box changed after this terrain analysis ran, so nothing was written: '
    + 'the surface covers the region the previous clip kept. Re-run Analyse to export it.',
};

/**
 * The same four facts as a standing reason, shown before any export is tried
 * (a disabled button's title, a stale notice). It says the exports wait for a
 * new run; it does not report a write that was refused.
 */
export const FRESHNESS_STANDING: Record<Exclude<FreshnessBreach, null>, string> = {
  scan:
    'This terrain analysis was computed on a different scan than the one now '
    + 'active. Its exports are unavailable until the analysis is run on this scan.',
  classification:
    'The classification changed after this terrain analysis ran. The surface was '
    + 'built from the previous classes, so its exports are unavailable until Analyse is run again.',
  frame:
    'The coordinate reference system or up axis changed after this terrain analysis ran. The '
    + 'surface was computed in the previous frame, so its exports are unavailable until Analyse is run again.',
  clip:
    'The clip box changed after this terrain analysis ran. The surface covers the '
    + 'region the previous clip kept, so its exports are unavailable until Analyse is run again.',
};

/** Observatory's refusal text, extending {@link FRESHNESS_REFUSALS} with its own four facts. */
export const OBSERVATION_FRESHNESS_REFUSALS: Record<Exclude<ObservationFreshnessBreach, null>, string> = {
  scan: FRESHNESS_REFUSALS.scan,
  classification: FRESHNESS_REFUSALS.classification,
  frame: FRESHNESS_REFUSALS.frame,
  clip: FRESHNESS_REFUSALS.clip,
  source:
    'The scan or station this observation run was built from changed after it ran, so nothing was '
    + 'committed: the evidence ledger would be stamped with a source that did not produce it. '
    + 'Re-run Observatory on the active source to commit it.',
  roi:
    'The region of interest changed after this observation run started, so nothing was committed: '
    + 'the ledger covers the previous domain and the export would label it with the new one. Re-run '
    + 'Observatory on the current ROI to commit it.',
  stationSet:
    'The set of scanner stations changed after this observation run started, so nothing was '
    + 'committed: the ledger was built against the previous stations. Re-run Observatory with the '
    + 'current stations to commit it.',
  parameters:
    'A declared parameter (p_solid, p_empty, n_min, tau_abs or tau_rel) changed after this '
    + 'observation run started, so nothing was committed: the ledger was scored under the previous '
    + 'values. Re-run Observatory with the current parameters to commit it.',
};

/** The stale caveat on screen, and the fact it was set for. */
export interface ShownStaleNotice {
  readonly text: string;
  readonly about: FreshnessBreach;
}

/**
 * What the stale caveat over a held result should read now, given the fact the
 * result is stale against. `undefined` keeps the caveat on screen.
 *
 * - Another scan is active: kept. The result is hidden there, and the caveat is
 *   decided again when the result's scan is active again.
 * - The result is current: a caveat that states one of these four facts goes,
 *   and any other caveat stays.
 * - A fact stands: a caveat set for that fact stays, with its own wording;
 *   otherwise the standing reason for that fact replaces it. So the caveat
 *   always names a fact that still holds.
 */
export function staleNoticeFor(breach: FreshnessBreach, shown: ShownStaleNotice | null): string | null | undefined {
  if (breach === 'scan') return undefined;
  const text = shown?.text ?? '';
  if (breach === null) {
    const facts = [...Object.values(FRESHNESS_STANDING), ...Object.values(FRESHNESS_REFUSALS)];
    return facts.includes(text) ? null : undefined;
  }
  return text !== '' && shown?.about === breach ? undefined : FRESHNESS_STANDING[breach];
}
