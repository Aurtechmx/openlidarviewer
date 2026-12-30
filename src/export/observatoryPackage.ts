/**
 * observatoryPackage.ts — the Observatory deliverable (docs/observatory/SPEC.md
 * §8 OB-EXP-01/02, phase O7).
 *
 * Follows `src/export/flowPulsePackage.ts`'s own pattern — a pure function
 * from a completed run to ZIP bytes, a self-documenting README, a passport
 * bound to the artifact it names — rather than inventing a second export
 * shape. Reuses `buildProcessingManifest`, `buildScientificAnalysisRecord`
 * and `buildScientificArtifactPassport` directly (OB-INT-05: "extended, not
 * paralleled").
 *
 * ── FIELD.BIN'S COLUMNAR LAYOUT, AND WHY IT CARRIES presence/perSource ──────
 * OB-EXP-02 requires the exported `field.bin` to "re-hash to `fieldDigest`".
 * `ledger.ts#computeFieldDigest` folds in each row's `presence` mask and its
 * full sparse `perSource` list, not only the four aggregate counters — so a
 * `field.bin` that kept only the aggregate counters could never reproduce
 * that digest from itself. `writeObservationFieldBinary`/
 * `parseObservationFieldBinary` therefore round-trip the WHOLE
 * `ObservationLedgerRow[]`: fixed-width columns for `key`/aggregate counters/
 * `saturated`/`presence`, then one variable-length region for the sparse
 * `perSource` entries (a per-row count column plus a flat concatenation, in
 * `sourceIndex` order per row — the same order `computeFieldDigest` itself
 * sorts to before hashing, so this file's own row order need not match).
 *
 * Every multi-byte field is written with an explicit `littleEndian: true`
 * `DataView` call, never a `Float64Array`/`Uint16Array` cast, so the bytes
 * are portable across a big-endian reader (SPEC's own "little-endian" header
 * requirement).
 *
 * ── WHY COORDINATES ARE NEVER RECENTRED ─────────────────────────────────────
 * Unlike Flow Pulse's `FlowGrid` (local grid metres only), Observatory's
 * `ObservationDomain` and `AcquisitionStation.pose.worldTranslation` are
 * already Float64 values in the dataset's own declared world/CRS frame
 * (`docs/coordinate-precision.md`) — nothing in `src/observation` subtracts a
 * scene-recentring origin (OB-INT-01: no raw `.positions` reads, no
 * `pointFrames.ts` import). This module carries every domain corner and
 * station position through unchanged, so a far UTM-scale origin (hundreds of
 * thousands of metres) survives to the metre, the exact failure mode the
 * Flow Pulse browser review found and this package is written not to repeat.
 *
 * Pure-data: returns ZIP bytes; no DOM.
 */

import { creditLines, type SourceCredit } from '../model/sourceCredit';
import { safeEntryName } from './safeText';
import { observationInputDigest } from '../observation/runRecord';
import { INPUT_NOT_RECORDED_NOTE, SOURCE_NOT_SUPPLIED_NOTE, sourceSha256Text } from '../science/exportDigestRecord';
import { buildZip, type ZipEntry } from '../convert/zipStore';
import { sourceInterpretationLines, sourceInterpretationOf } from '../science/sourceInterpretation';
import { crsOriginLine, crsOriginOf, horizontalStatement, passportVerticalDatum, type CrsOriginInput } from '../science/crsOrigin';
import { buildSha256Manifest, sha256Hex } from '../terrain/export/sha256';
import { buildProcessingManifest, type ManifestParamValue, type ProcessingOpInput } from '../science/processingManifest';
import { buildScientificAnalysisRecord } from '../science/scientificAnalysisRecord';
import { buildScientificArtifactPassport, type PassportEvidence } from '../science/scientificArtifactPassport';
import { methodRef, methodTag } from '../science/methodRegistry';
import { BUILD_IDENTITY, buildIdentityProvenance, treeMarker, type BuildIdentity } from '../build/buildIdentity';
import {
  computeFieldDigest,
  domainGrid,
  type ObservationDomain,
  type ObservationLedgerRow,
  type RayPartitionChunkEntry,
} from '../observation/ledger';
import { OBSERVATION_STATE_RULE_SET, RESIDENT_ONLY_STATION_ENVELOPE, presenceMaskWordCount } from '../observation/types';
import type { ObservationRunRecord, ObservationRunStation } from '../observation/runRecord';
import { buildObservationConfig } from '../observation/runRecord';
import type { StationPlanningResult } from '../observation/stationSuggestion';

/** A caller-supplied origin, for `stations.json`. */
export interface ObservatoryPackageOptions {
  readonly basename?: string;
  readonly generationDateIso?: string;
  readonly softwareName?: string;
  readonly softwareVersion?: string;
  readonly build?: BuildIdentity;
  /**
   * The source file's probe interpretation level
   * (`PointCloud.metadata.interpretationLevel`): null when it opened without a
   * probe, omitted when the caller did not read it. The data basis comes from
   * the run record.
   */
  readonly interpretationLevel?: string | null;
  /** The resolved CRS at run time, recorded as where the CRS came from; omitted when the caller did not read it. */
  readonly crs?: CrsOriginInput | null;
  readonly sourceSha256?: string | null;
  /** Credits of the source layer. */
  readonly sourceCredits?: readonly SourceCredit[];
  /** Why `sourceSha256` is null, when it is. */
  readonly sourceSha256Note?: string | null;
  /** The traversal step budget the run declared (`ObservatoryRunOutcome.declaredStepBudget`); omitted records null in the manifest. */
  readonly declaredStepBudget?: number | null;
  /** The run's Coverage Gain result, written to `candidates.csv` with every term; `null` or omitted writes a header-only file. */
  readonly planning?: StationPlanningResult | null;
}

// ---------------------------------------------------------------------------
// field.bin / field.json — the whole ObservationLedgerRow[], columnar
// ---------------------------------------------------------------------------

const FIELD_SCHEMA_VERSION = 1;

export interface ObservationFieldColumnDescriptor {
  readonly name: string;
  readonly dtype: 'float64' | 'uint16' | 'uint8' | 'uint32';
  readonly count: number;
  readonly sha256: string;
}

export interface ObservationFieldHeader {
  readonly schemaVersion: 1;
  readonly byteOrder: 'little-endian';
  readonly domain: ObservationDomain;
  readonly voxelEdge: number;
  readonly grid: { readonly nx: number; readonly ny: number; readonly nz: number };
  readonly rowCount: number;
  readonly presenceWordsPerRow: number;
  readonly keyLayout: string;
  readonly columns: readonly ObservationFieldColumnDescriptor[];
}

function le(byteLength: number): DataView {
  return new DataView(new ArrayBuffer(byteLength));
}

/**
 * `field.bin`: every `ObservationLedgerRow`, sorted by `key` ascending (a
 * fixed, reproducible file order — not itself part of `fieldDigest`, which
 * sorts independently before hashing). Layout, in order:
 *
 *   key            Float64 x rowCount
 *   hit/pass/behind/noReturn   Uint16 x rowCount each
 *   saturated      Uint8 x rowCount
 *   presence       Uint32 x (rowCount * presenceWordsPerRow)
 *   perSourceCount Uint16 x rowCount
 *   perSource      flat, row-major, `sourceIndex`-ascending within a row:
 *                  sourceIndex Uint16, hit/pass/behind/noReturn Uint16 x4,
 *                  saturated Uint8, notDecoded Uint8 (16 bytes per entry)
 */
export function writeObservationFieldBinary(
  domain: ObservationDomain,
  voxelEdge: number,
  grid: { readonly nx: number; readonly ny: number; readonly nz: number },
  stationCount: number,
  rows: readonly ObservationLedgerRow[],
): { readonly bytes: Uint8Array; readonly header: ObservationFieldHeader } {
  const sorted = rows.slice().sort((a, b) => a.key - b.key);
  const rowCount = sorted.length;
  const wordsPerRow = presenceMaskWordCount(stationCount);

  const keyBuf = le(8 * rowCount);
  const hitBuf = le(2 * rowCount);
  const passBuf = le(2 * rowCount);
  const behindBuf = le(2 * rowCount);
  const noReturnBuf = le(2 * rowCount);
  const saturatedBuf = le(1 * rowCount);
  const presenceBuf = le(4 * rowCount * wordsPerRow);
  const perSourceCountBuf = le(2 * rowCount);

  const perSourceParts: number[] = []; // flattened bytes, appended below
  for (let i = 0; i < rowCount; i++) {
    const row = sorted[i]!;
    keyBuf.setFloat64(i * 8, row.key, true);
    hitBuf.setUint16(i * 2, row.counters.hit, true);
    passBuf.setUint16(i * 2, row.counters.pass, true);
    behindBuf.setUint16(i * 2, row.counters.behind, true);
    noReturnBuf.setUint16(i * 2, row.counters.noReturn, true);
    saturatedBuf.setUint8(i, row.counters.saturated ? 1 : 0);
    for (let w = 0; w < wordsPerRow; w++) {
      presenceBuf.setUint32((i * wordsPerRow + w) * 4, row.presence[w] ?? 0, true);
    }
    const perSource = row.perSource.slice().sort((a, b) => a.sourceIndex - b.sourceIndex);
    perSourceCountBuf.setUint16(i * 2, perSource.length, true);
    for (const s of perSource) {
      perSourceParts.push(
        s.sourceIndex & 0xff, (s.sourceIndex >>> 8) & 0xff,
        s.hit & 0xff, (s.hit >>> 8) & 0xff,
        s.pass & 0xff, (s.pass >>> 8) & 0xff,
        s.behind & 0xff, (s.behind >>> 8) & 0xff,
        s.noReturn & 0xff, (s.noReturn >>> 8) & 0xff,
        s.saturated ? 1 : 0,
        s.notDecoded ? 1 : 0,
      );
    }
  }
  const perSourceBuf = new Uint8Array(perSourceParts);

  const columnsData: readonly [string, DataView | Uint8Array][] = [
    ['key', keyBuf], ['hit', hitBuf], ['pass', passBuf], ['behind', behindBuf], ['noReturn', noReturnBuf],
    ['saturated', saturatedBuf], ['presence', presenceBuf], ['perSourceCount', perSourceCountBuf], ['perSource', perSourceBuf],
  ];
  const bytesOf = (v: DataView | Uint8Array): Uint8Array => (v instanceof Uint8Array ? v : new Uint8Array(v.buffer));
  const bytes = new Uint8Array(columnsData.reduce((n, [, v]) => n + bytesOf(v).byteLength, 0));
  let offset = 0;
  for (const [, v] of columnsData) {
    const b = bytesOf(v);
    bytes.set(b, offset);
    offset += b.byteLength;
  }

  const dtypeOf: Record<string, ObservationFieldColumnDescriptor['dtype']> = {
    key: 'float64', hit: 'uint16', pass: 'uint16', behind: 'uint16', noReturn: 'uint16',
    saturated: 'uint8', presence: 'uint32', perSourceCount: 'uint16', perSource: 'uint8',
  };
  const columns: ObservationFieldColumnDescriptor[] = columnsData.map(([name, v]) => {
    const b = bytesOf(v);
    return { name, dtype: dtypeOf[name]!, count: name === 'presence' ? rowCount * wordsPerRow : name === 'perSource' ? b.byteLength : rowCount, sha256: sha256Hex(b) };
  });

  const header: ObservationFieldHeader = {
    schemaVersion: FIELD_SCHEMA_VERSION,
    byteOrder: 'little-endian',
    domain, voxelEdge, grid, rowCount,
    presenceWordsPerRow: wordsPerRow,
    keyLayout: 'packVoxelKey(ix,iy,iz,nx,ny) ascending; see src/observation/ledger.ts',
    columns,
  };
  return { bytes, header };
}

/** The inverse of {@link writeObservationFieldBinary}: reconstructs every `ObservationLedgerRow`, for OB-EXP-02's round trip. */
export function parseObservationFieldBinary(bytes: Uint8Array, header: ObservationFieldHeader): readonly ObservationLedgerRow[] {
  const { rowCount, presenceWordsPerRow: wordsPerRow } = header;
  let offset = 0;
  const take = (n: number): Uint8Array => {
    const slice = bytes.subarray(offset, offset + n);
    offset += n;
    return slice;
  };
  const view = (buf: Uint8Array): DataView => new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

  const keyBuf = view(take(8 * rowCount));
  const hitBuf = view(take(2 * rowCount));
  const passBuf = view(take(2 * rowCount));
  const behindBuf = view(take(2 * rowCount));
  const noReturnBuf = view(take(2 * rowCount));
  const saturatedBuf = view(take(1 * rowCount));
  const presenceBuf = view(take(4 * rowCount * wordsPerRow));
  const perSourceCountBuf = view(take(2 * rowCount));
  const perSourceBuf = take(bytes.length - offset);
  const perSourceView = new DataView(perSourceBuf.buffer, perSourceBuf.byteOffset, perSourceBuf.byteLength);

  const rows: ObservationLedgerRow[] = [];
  let cursor = 0;
  for (let i = 0; i < rowCount; i++) {
    const presence = new Uint32Array(wordsPerRow);
    for (let w = 0; w < wordsPerRow; w++) presence[w] = presenceBuf.getUint32((i * wordsPerRow + w) * 4, true);
    const count = perSourceCountBuf.getUint16(i * 2, true);
    const perSource = [];
    for (let j = 0; j < count; j++) {
      const sourceIndex = perSourceView.getUint16(cursor, true); cursor += 2;
      const hit = perSourceView.getUint16(cursor, true); cursor += 2;
      const pass = perSourceView.getUint16(cursor, true); cursor += 2;
      const behind = perSourceView.getUint16(cursor, true); cursor += 2;
      const noReturn = perSourceView.getUint16(cursor, true); cursor += 2;
      const saturated = perSourceView.getUint8(cursor) === 1; cursor += 1;
      const notDecoded = perSourceView.getUint8(cursor) === 1; cursor += 1;
      perSource.push({ sourceIndex, hit, pass, behind, noReturn, saturated, notDecoded });
    }
    rows.push({
      key: keyBuf.getFloat64(i * 8, true),
      counters: {
        hit: hitBuf.getUint16(i * 2, true),
        pass: passBuf.getUint16(i * 2, true),
        behind: behindBuf.getUint16(i * 2, true),
        noReturn: noReturnBuf.getUint16(i * 2, true),
        saturated: saturatedBuf.getUint8(i) === 1,
      },
      presence,
      perSource,
    });
  }
  return rows;
}

/**
 * Rebuilds the minimal `Pick<RayPartitionInput, 'domain'|'voxelEdge'|'stations'|'returnedChunks'>`
 * `computeFieldDigest` needs, from an exported run record's own stations
 * (which carry `tauAbs`/`tauRel` and `worldTranslation` — OB-EXP-02 needs no
 * access to the original ray chunks to re-verify `fieldDigest`).
 */
export function recomputeFieldDigestFromExport(
  domain: ObservationDomain,
  voxelEdge: number,
  stations: readonly ObservationRunStation[],
  rows: readonly ObservationLedgerRow[],
): string {
  const emptyChunk = { originIndex: new Uint16Array(0), direction: new Float32Array(0), range: new Float32Array(0), returnOffset: new Uint32Array(0) };
  const returnedChunks: readonly RayPartitionChunkEntry[] = stations.map((s) => ({
    sourceIndex: s.sourceIndex, tauAbs: s.tauAbs, tauRel: s.tauRel, chunk: emptyChunk,
  }));
  const fakeStations = stations
    .slice()
    .sort((a, b) => a.sourceIndex - b.sourceIndex)
    .map((s) => ({ id: s.id, source: s.source, originStatus: s.originStatus, pose: { worldTranslation: s.worldTranslation } }));
  return computeFieldDigest(
    { domain, voxelEdge, stations: fakeStations as unknown as Parameters<typeof computeFieldDigest>[0]['stations'], returnedChunks },
    rows,
  );
}

// ---------------------------------------------------------------------------
// CSV bodies
// ---------------------------------------------------------------------------

/**
 * A run record's `methods` entry, given as a registered id or as its
 * `id@version` tag (the live run writes tags), resolved to the registered tag.
 * A tag whose version the registry does not declare is refused.
 */
function registeredTag(idOrTag: string): string {
  const at = idOrTag.indexOf('@');
  const tag = methodTag(methodRef(at === -1 ? idOrTag : idOrTag.slice(0, at)));
  if (at !== -1 && tag !== idOrTag) throw new Error(`method tag ${idOrTag} does not match the registered ${tag}`);
  return tag;
}

function stateSummaryCsv(record: ObservationRunRecord): string {
  const rows = Object.entries(record.stateCounts).map(([state, count]) => `${state},${count}`);
  return ['state,count', ...rows].join('\n') + '\n';
}

function frontierCsv(record: ObservationRunRecord, frontierVoxelKeys: readonly number[]): string {
  const f = record.frontier;
  const summary = f
    ? `# frontierVoxelCount=${f.frontierVoxelCount} areaSquareMetres=${f.areaSquareMetres ?? ''} `
      + `adjacentToShadowed=${f.adjacentToShadowed} adjacentToUnaddressed=${f.adjacentToUnaddressed} `
      + `adjacentToNoReturnPath=${f.adjacentToNoReturnPath}`
    : '# frontier not computed for this run';
  const lines = ['voxelKey', ...frontierVoxelKeys.map((k) => String(k))];
  return [summary, ...lines].join('\n') + '\n';
}

const CANDIDATE_COLUMNS = 'candidateIndex,x,y,z,suggestedRank,gainAtSelection,visibleVoxelCount,weightedVisibilitySum,'
  + 'shadowed,unaddressed,noReturnPath,conflict,weakSurface,redundantCount,redundantPenalty,gain,excludedVoxelCount';

/**
 * OB-EXP-01 `candidates.csv`: every candidate with every Coverage Gain term
 * against the canonical field (OB-GAIN-03), its rank and gain at selection
 * when the greedy pass picked it (OB-GAIN-04), and a header naming the
 * authority, the instrument model and the weights. A picked row is a
 * suggested station, not an observation (OB-INV-05).
 */
function candidatesCsv(planning: StationPlanningResult | null): string {
  if (planning === null) {
    return ['# Coverage Gain was not run for this field; no candidates were generated.', CANDIDATE_COLUMNS].join('\n') + '\n';
  }
  const m = planning.instrumentModel;
  const p = planning.parameters;
  const w = p.stateWeights;
  const s = planning.suggestion;
  const reasons = planning.authority.reasons.length ? ` (${planning.authority.reasons.join('; ')})` : '';
  const header = [
    `# methods: ${planning.methods.map((id) => registeredTag(id)).join(', ')}`,
    `# authority: ${planning.authority.authority}${reasons}`,
    `# instrument model: heightAboveSurface=${m.heightAboveSurface} minRange=${m.minRange} maxRange=${m.maxRange} `
      + `verticalFieldOfViewDegrees=${m.verticalFieldOfViewDegrees} angularStepDegrees=${m.angularStepDegrees} sameAsSourceIndex=${m.sameAsSourceIndex ?? ''} planningRays=${planning.planningRayCount}`,
    `# weights: SHADOWED=${w.SHADOWED} UNADDRESSED=${w.UNADDRESSED} NO_RETURN_PATH=${w.NO_RETURN_PATH} CONFLICT=${w.CONFLICT} WEAK_SURFACE=${w.WEAK_SURFACE} `
      + `redundancyWeight=${p.redundancyWeight} weakSurfaceFloors.sources=${p.weakSurfaceFloors.sources} weakSurfaceFloors.consistency=${p.weakSurfaceFloors.consistency} p_solid=${p.p_solid}`,
    `# candidates: spacing=${p.candidateSpacing} cap=${planning.candidateCap} qualifying=${planning.qualifyingCount} droppedByCap=${planning.droppedByCap} notReadVoxels=${planning.notReadVoxelCount}`,
    `# rows with a suggestedRank are SUGGESTED STATION (not observed); declared count ${s.declaredStationCount}, stop reason ${s.stopReason}`,
  ];
  const lines = planning.candidateTerms.map((t) => {
    const c = planning.candidates.find((k) => k.candidateIndex === t.candidateIndex)!;
    const rank = s.selectedCandidateIndices.indexOf(t.candidateIndex);
    const k = t.weightedCounts;
    return [
      t.candidateIndex, ...c.position, rank >= 0 ? rank + 1 : '', rank >= 0 ? s.gainAtSelection[rank] : '',
      t.visibleVoxelCount, t.weightedVisibilitySum, k.SHADOWED, k.UNADDRESSED, k.NO_RETURN_PATH, k.CONFLICT, k.WEAK_SURFACE,
      t.redundantCount, t.redundantPenalty, t.gain, t.excludedVoxelCount,
    ].join(',');
  });
  return [...header, CANDIDATE_COLUMNS, ...lines].join('\n') + '\n';
}

function stationsJson(record: ObservationRunRecord): string {
  return `${JSON.stringify(
    record.stations.map((s) => ({
      id: s.id, source: s.source, originStatus: s.originStatus,
      position: Array.from(s.worldTranslation), sourceIndex: s.sourceIndex, tauAbs: s.tauAbs, tauRel: s.tauRel,
    })),
    null, 2,
  )}\n`;
}

function readmeText(record: ObservationRunRecord, opts: {
  readonly basename: string; readonly generationDateIso: string; readonly build: BuildIdentity;
  readonly softwareVersion: string; readonly crsName: string | null;
  readonly sourceInterpretation: ReturnType<typeof sourceInterpretationOf>;
  readonly sourceSha256: string | null; readonly sourceSha256Note: string | null;
  readonly sourceCredits?: readonly SourceCredit[];
}): string {
  const f = record.frontier;
  const lines = [
    'OpenLiDARViewer: Observatory export',
    '',
    'Observation states, in this bundle\'s own words:',
    '  SURFACE            A source found a surface here.',
    '  OBSERVED_EMPTY      A ray passed through and found nothing.',
    '  CONFLICT           Two distinct sources disagree about this space.',
    '  PARTIAL             One source disagrees with itself across returns.',
    '  SHADOWED             This space sat behind a found surface, from every addressing source.',
    '  NO_RETURN_PATH       A ray fired here and returned nothing.',
    '  UNADDRESSED         No source\'s declared domain reaches this space.',
    '  NOT_READ            This session did not decode enough to classify this space.',
    '  OUTSIDE_DOMAIN       Outside the declared region of interest.',
    '',
    'Files',
    '  observation-record.json     The sealed run record (parameters, methods, digests)',
    `  ${opts.basename}.olv-observation.json   Reproducible config: re-run it, get the same fieldDigest`,
    '  stations.json                Every participating station: id, origin status, declared position',
    '  field.bin + field.json       Every voxel\'s counters (header: layout, columns, little-endian, SHA-256 per column)',
    '  state-summary.csv            Per-state voxel counts',
    '  frontier.csv                 The shadow frontier\'s voxel keys and summary',
    '  candidates.csv               Coverage Gain candidates, every term; suggested stations are not observations',
    '  processing-manifest.json     Ordered processing steps, hash-chained (a self-consistency check, not a signature)',
    '  scientific-passport.json     Provenance record for field.bin; its digests recompute over the files they cover (a self-consistency check, not a signature)',
    '  SHA256SUMS.txt                SHA-256 of every file above',
    '',
    'Identity',
    `  OLV version    ${opts.build.version} (${opts.build.commit}${treeMarker(opts.build)})`,
    `  Generated      ${opts.generationDateIso}`,
    ...sourceInterpretationLines(opts.sourceInterpretation),
    ...(opts.sourceInterpretation.crsOrigin ? [`  ${crsOriginLine(opts.sourceInterpretation.crsOrigin)}`] : []),
    `  Source file    ${record.source.filename ?? 'unknown'}`,
    ...creditLines(opts.sourceCredits).map((c) => `  Source credit  ${c}`),
    `  Analysis input SHA-256  ${observationInputDigest(record.source) ?? INPUT_NOT_RECORDED_NOTE}`,
    '                 SHA-256 of every resident position the run read (little-endian float32), not of the source file',
    `  Source SHA-256  ${sourceSha256Text({ sourceSha256: opts.sourceSha256, sourceSha256Note: opts.sourceSha256Note })}`,
    `  Basis          ${record.source.basis}`,
    `  CRS            ${opts.crsName ?? 'not recorded by this package'}`,
    `  Metres/unit    ${record.source.metresPerUnit ?? (record.source.metresWithheld ? `none (${record.source.metresWithheld}; metric figures withheld)` : 'unknown (metric figures withheld)')}`,
    '',
    'Method',
    `  Methods run    ${record.methods.map((id) => registeredTag(id)).join(', ')}`,
    `  Parameters     p_solid=${record.parameters.p_solid} p_empty=${record.parameters.p_empty} n_min=${record.parameters.n_min} ` +
      `tau_abs=${record.parameters.tau_abs} tau_rel=${record.parameters.tau_rel}`,
    '',
    'Results',
    `  Field digest        ${record.fieldDigest}`,
    `  Run record digest   ${record.digest}`,
    `  Rejection ratio     ${record.rejectionRatio}`,
    f ? `  Shadow frontier      ${f.frontierVoxelCount} voxels, area ${f.areaSquareMetres ?? `withheld (${record.source.metresWithheld ?? 'unit unknown'})`}` : '  Shadow frontier      not computed for this run',
    '',
    'Limitations',
    ...record.limitations.map((l) => `  - ${l}`),
    '',
    'Reproduction',
    `  1. Load ${opts.basename}.olv-observation.json's domain/voxelEdge/parameters/stations against the identical`,
    `     source and station set (analysis input SHA-256 ${observationInputDigest(record.source) ?? 'unavailable'}).`,
    `  2. Re-run. The result's fieldDigest must equal ${record.fieldDigest}.`,
    '  3. A different digest means the source, the ROI, the stations or the parameters changed.',
    '',
    'What this is not',
    '  Not occupancy probability, not sensor simulation, not survey-grade accuracy, and no state above',
    '  other than OBSERVED_EMPTY represents empty space (OB-INV-01).',
    '',
  ];
  return lines.join('\n');
}

type Params = Record<string, ManifestParamValue>;

/** A JSON value with object keys in code-unit order, so the manifest bytes do not depend on construction order. */
function canonicalParams(value: unknown): ManifestParamValue {
  if (Array.isArray(value)) return value.map(canonicalParams);
  if (value === null || typeof value !== 'object') return value as ManifestParamValue;
  const obj = value as Record<string, unknown>;
  const out: Record<string, ManifestParamValue> = {};
  for (const k of Object.keys(obj).filter((key) => obj[key] !== undefined).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    out[k] = canonicalParams(obj[k]);
  }
  return out;
}

/**
 * Each method's manifest params, from the run record (and, for the ledger's
 * step budget and the planning methods, the run's own outcome). Enough to
 * re-run the same evidence field: the ledger params plus the source's
 * resident positions and stations reproduce `fieldDigest`.
 */
function observationManifestOps(
  record: ObservationRunRecord,
  planning: StationPlanningResult | null,
  declaredStepBudget: number | null,
): ProcessingOpInput[] {
  const envelope = {
    azimuthDeg: [...RESIDENT_ONLY_STATION_ENVELOPE.azimuthDeg],
    elevationDeg: [...RESIDENT_ONLY_STATION_ENVELOPE.elevationDeg],
    rangeLimit: RESIDENT_ONLY_STATION_ENVELOPE.rangeLimit,
  };
  const p = record.parameters;
  const planningParams: Params | null = planning
    ? {
        instrumentModel: canonicalParams(planning.instrumentModel),
        candidateCap: planning.parameters.candidateCap,
        candidateSpacing: planning.parameters.candidateSpacing,
        stateWeights: canonicalParams(planning.parameters.stateWeights),
        redundancyWeight: planning.parameters.redundancyWeight,
        weakSurfaceFloors: canonicalParams(planning.parameters.weakSurfaceFloors),
        p_solid: planning.parameters.p_solid,
        maxNormalAngleFromVerticalDegrees: planning.parameters.maxNormalAngleFromVerticalDegrees,
        metresPerUnit: record.source.metresPerUnit,
      }
    : null;
  const byId: Record<string, Params> = {
    'olv.observation.rays': { basis: record.source.basis, stationCount: record.stations.length, stationEnvelope: envelope },
    'olv.observation.ledger': {
      domain: canonicalParams(record.domain),
      voxelEdge: record.voxelEdge,
      tauAbs: p.tau_abs,
      tauRel: p.tau_rel,
      declaredStepBudget,
    },
    'olv.observation.states': { ruleSet: OBSERVATION_STATE_RULE_SET, p_solid: p.p_solid, p_empty: p.p_empty, n_min: p.n_min, stationEnvelope: envelope },
    'olv.observation.shadow-frontier': { adjacency: 6, metresPerUnit: record.source.metresPerUnit },
    'olv.observation.coverage-gain': planningParams ?? { planning: 'not recorded by this package' },
    'olv.observation.station-suggestion': planning
      ? { stationCount: planning.suggestion.declaredStationCount, candidateCap: planning.candidateCap, tieBreak: 'lower candidate index' }
      : { planning: 'not recorded by this package' },
  };
  return record.methods.map((id) => {
    const method = registeredTag(id);
    const params = byId[method.split('@')[0]!];
    return { method, params: params ? (canonicalParams(params) as Params) : {} };
  });
}

/** Build the Observatory ZIP package from a sealed run record and its rows. */
export function buildObservatoryPackage(
  record: ObservationRunRecord,
  rows: readonly ObservationLedgerRow[],
  frontierVoxelKeys: readonly number[],
  options: ObservatoryPackageOptions = {},
): Uint8Array {
  const basename = safeEntryName(options.basename ?? 'observatory', 'observatory');
  const generationDateIso = options.generationDateIso ?? new Date().toISOString();
  const build = options.build ?? BUILD_IDENTITY;
  const softwareVersion = options.softwareVersion ?? buildIdentityProvenance(build);

  const entries: ZipEntry[] = [];

  entries.push({ name: `${basename}/observation-record.json`, bytes: new TextEncoder().encode(`${JSON.stringify(record, null, 2)}\n`) });
  entries.push({ name: `${basename}/${basename}.olv-observation.json`, bytes: new TextEncoder().encode(`${JSON.stringify(buildObservationConfig(record), null, 2)}\n`) });
  entries.push({ name: `${basename}/stations.json`, bytes: new TextEncoder().encode(stationsJson(record)) });

  const { bytes: fieldBytes, header: fieldHeader } = writeObservationFieldBinary(
    record.domain, record.voxelEdge,
    domainGrid(record.domain, record.voxelEdge),
    record.stations.length, rows,
  );
  entries.push({ name: `${basename}/field.bin`, bytes: fieldBytes });
  entries.push({ name: `${basename}/field.json`, bytes: new TextEncoder().encode(`${JSON.stringify(fieldHeader, null, 2)}\n`) });

  entries.push(
    { name: `${basename}/state-summary.csv`, bytes: new TextEncoder().encode(stateSummaryCsv(record)) },
    { name: `${basename}/frontier.csv`, bytes: new TextEncoder().encode(frontierCsv(record, frontierVoxelKeys)) },
    { name: `${basename}/candidates.csv`, bytes: new TextEncoder().encode(candidatesCsv(options.planning ?? null)) },
  );

  const ops = observationManifestOps(record, options.planning ?? null, options.declaredStepBudget ?? null);
  const sourceInterpretation = {
    ...sourceInterpretationOf(options.interpretationLevel, record.source.basis),
    ...(options.crs !== undefined ? { crsOrigin: crsOriginOf(options.crs) } : {}),
  };
  const manifest = buildProcessingManifest({ build: softwareVersion, source: record.source.filename, ops, sourceInterpretation });
  entries.push({ name: `${basename}/processing-manifest.json`, bytes: new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`) });

  const horizontal = horizontalStatement(options.crs);
  const readme = readmeText(record, { basename, generationDateIso, build, sourceCredits: options.sourceCredits, softwareVersion, crsName: horizontal?.name ?? null, sourceInterpretation, sourceSha256: options.sourceSha256 ?? null, sourceSha256Note: options.sourceSha256 ? null : (options.sourceSha256Note ?? SOURCE_NOT_SUPPLIED_NOTE) });
  entries.push({ name: `${basename}/README.md`, bytes: new TextEncoder().encode(readme) });

  const fieldBinEntry = entries.find((e) => e.name === `${basename}/field.bin`)!;
  const analysis = buildScientificAnalysisRecord({
    kind: 'observation-evidence-ledger',
    source: record.source.filename,
    crs: { horizontal: horizontal?.name ?? 'not recorded', horizontalKnown: horizontal?.known ?? false, ...passportVerticalDatum(sourceInterpretation.crsOrigin) },
    methodIds: record.methods.map((m) => registeredTag(m).split('@')[0]!),
    evidenceExploratory: true,
    summary: { fieldDigest: record.fieldDigest, ...record.stateCounts },
    generatedAt: generationDateIso,
    build,
  });
  const evidence: PassportEvidence = {
    baseline: null, effective: null, resolutionState: 'not applicable', matchedStudy: null,
    applicabilityVerdict: 'Deterministic evidence ledger; not a claim scored on the evidence ladder.',
  };
  const passport = buildScientificArtifactPassport({
    source: { name: record.source.filename, sha256: options.sourceSha256 ?? null },
    analysis, processing: manifest, evidence,
    artifact: { filename: 'field.bin', mediaType: 'application/octet-stream', bytes: fieldBinEntry.bytes },
    build,
  });
  entries.push({ name: `${basename}/scientific-passport.json`, bytes: new TextEncoder().encode(`${JSON.stringify(passport, null, 2)}\n`) });

  entries.push({ name: `${basename}/SHA256SUMS.txt`, bytes: new TextEncoder().encode(buildSha256Manifest(entries)) });

  return buildZip(entries);
}

export { sha256Hex };
