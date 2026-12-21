/**
 * flowPulsePackage.ts — the Flow Pulse deliverable: accumulation and
 * direction rasters, a depression table, the sealed run record, a
 * reproducible config, a processing manifest and README, and an artifact
 * passport, bundled into one ZIP.
 *
 * Follows the pattern `src/terrain/export/demPackage.ts` already established
 * for the DEM deliverable — a pure function from a result to ZIP bytes, a
 * README that is always self-documenting, a passport bound to the raster it
 * names — rather than inventing a second export shape. It reuses that DEM
 * package's own ASCII Grid writer for the two rasters rather than writing a
 * third geospatial serialiser.
 *
 * ── WHY THE RASTERS CARRY NO CRS BY DEFAULT ─────────────────────────────────
 * `FlowGrid` (see `flowTypes.ts`) is deliberately kept apart from the
 * georeferenced `DemRaster`/`DtmGrid` products: it knows cell sizes in
 * metres and nothing else, no world origin and no CRS. That is correct for
 * routing, which only needs physical distance, but it means this package
 * cannot honestly stamp a real-world origin or EPSG code unless the caller
 * supplies one. Omitted, the rasters are written at a local origin (0, 0) and
 * the README says so in the same words the figures use — never a silently
 * assumed real-world placement.
 *
 * ── WHY THE CATCHMENT SHIPS AS A RASTER, NOT A POLYGON ──────────────────────
 * A catchment is a per-cell membership mask. Turning that into a GeoJSON
 * polygon needs a boundary-tracing step this project does not have, and
 * approximating one would draw a boundary nobody computed. The mask itself is
 * already the CSV; `catchment.asc` is that quantity in the format the DEM
 * package's own writer produces, not a new one invented for this file.
 *
 * ── WHY THE PATH IS LOCAL COORDINATES, NOT LON/LAT ──────────────────────────
 * The downstream path is a genuine line, so it ships as GeoJSON — but writing
 * plain GeoJSON with no CRS member implies WGS84 lon/lat by the spec's own
 * default, which local grid coordinates are not. Rather than fabricate a
 * projection this module cannot resolve, the file carries an explicit
 * top-level `coordinateFrame` field and the README repeats the same warning:
 * do not load it into a lon/lat viewer without reprojecting it first.
 *
 * Pure-data: returns ZIP bytes; no DOM.
 */

import { creditLines, type SourceCredit } from '../model/sourceCredit';
import { rasterHorizontalWkt, type CrsLinearUnit } from '../io/crs';
import { wktForEpsg } from '../io/epsgWkt';
import { definitionForStatedUnit } from '../convert/epsgUnitConflict';
import { epsgFromCrsLabel } from '../export/crsIdentifier';
import { safeEntryName } from './safeText';
import { SOURCE_NOT_SUPPLIED_NOTE, sourceSha256Text, type ExportDigests } from '../science/exportDigestRecord';
import { crsOriginLine, verticalDatumNamed, type CrsOriginRecord } from '../science/crsOrigin';
import { writeAsciiGrid } from '../terrain/export/demAsciiGrid';
import { buildZip, type ZipEntry } from '../convert/zipStore';
import { sourceInterpretationLines, sourceInterpretationOf, type SourceInterpretationRecord } from '../science/sourceInterpretation';
import { buildSha256Manifest, sha256Hex } from '../terrain/export/sha256';
import {
  buildProcessingManifest,
  type ProcessingOpInput,
} from '../science/processingManifest';
import { buildScientificAnalysisRecord } from '../science/scientificAnalysisRecord';
import {
  buildScientificArtifactPassport,
  type PassportEvidence,
} from '../science/scientificArtifactPassport';
import { methodRef, methodTag } from '../science/methodRegistry';
import { BUILD_IDENTITY, buildIdentityProvenance, treeMarker, type BuildIdentity } from '../build/buildIdentity';
import type { FlowPulseResult } from '../simulation/flowPulse/flowPulseRunner';
import type { FlowGrid } from '../simulation/flowPulse/flowTypes';
import type { StorageWithheld } from '../simulation/flowPulse/depressionInventory';
import { edgeContamination, EDGE_CONTAMINATED_NOTE, largestDrainageReachesEdge } from '../simulation/flowPulse/edgeContamination';
import { POUR_POINT_SNAP_RADIUS_CELLS } from '../simulation/flowPulse/pourPointSnap';
import {
  areaLimitWarning, formatRunoffC, peakFlowEstimate, peakFlowText, presetOf, rationalAssumptions,
  type PeakFlowEstimate, type RainfallSetting,
} from '../simulation/flowPulse/rationalDischarge';
import { mayReportMetricArea } from '../simulation/simulationInputBasis';
import { cellPlacement } from '../simulation/flowPulse/cellPlacement';
import { interpolatedShareText, PARTIAL_BASIS_CAUSE, PARTIAL_BASIS_NOTE, terrainVerdictText, type FlowTerrainCaveat } from '../process/flowTerrainCaveat';
import { mainChannel } from '../simulation/flowPulse/watershed/mainChannel';
import { channelStationsCsv } from './channelStationsCsv';
import { UNIT_FACTORS } from '../units/units';

/** A caller-supplied downstream path (from `pulseFrom`), for the optional GeoJSON. */
export interface FlowPulsePathInput {
  /** Cell indices from the start cell to where the trace ended, in order. */
  readonly cells: Int32Array;
}

/** A caller-supplied catchment mask (from `catchmentFrom`), for the optional raster. */
export interface FlowPulseCatchmentInput {
  readonly mask: Uint8Array;
  /** The outlet cell the catchment was queried for, named in the README and the catchment JSON. */
  readonly outletCell: number;
  /** The cell a pointer click picked, when the outlet was snapped from it to a stronger channel. */
  readonly snappedFrom?: number | null;
}

/** No CRS is known for the rasters/GeoJSON; every coordinate is local grid metres. */
export interface FlowPulsePackageOptions {
  /** Base filename (no extension) for the package's entries. Default 'flow-pulse'. */
  readonly basename?: string;
  /** ISO generation timestamp. Default `new Date().toISOString()`. */
  readonly generationDateIso?: string;
  readonly softwareName?: string;
  readonly softwareVersion?: string;
  /** World offset added to local grid coordinates in the rasters/GeoJSON, when known. */
  readonly worldOrigin?: { readonly x: number; readonly y: number } | null;
  /** A CRS name for the README/passport, when the caller can supply one. Never invented here. */
  readonly crsName?: string | null;
  /**
   * CRS WKT for a `.prj` sidecar, when the caller can resolve one — same
   * seam `demPackage.ts` reads for its own `.prj`. Omitted or null writes no
   * `.prj` at all, rather than one with an empty or guessed CRS.
   */
  readonly wkt?: string | null;
  /**
   * The resolved horizontal unit of the scan, 'unknown' when its own statements
   * disagree. A `.prj` is built from the EPSG code only when the code is defined
   * in this unit. Omitted or null makes no statement.
   */
  readonly linearUnit?: CrsLinearUnit | null;
  /**
   * The resolved vertical unit every fill-depth/elevation figure in this
   * package (the summary and depression CSVs, and the Lab's own limitation
   * text) is stated in. Defaults to `'units'` — fail closed to "in source
   * units" rather than assume metres — so an unresolved frame never has a
   * false metre stamped on it.
   */
  readonly verticalUnitLabel?: 'm' | 'ft' | 'units';
  /** SHA-256 of the source scan, when the loader verified one. */
  readonly sourceSha256?: string | null;
  /** Source-file digest and CRS origin (`exportDigestRecord.ts`). */
  readonly digests?: ExportDigests | null;
  /** Build identity. Default the stamped {@link BUILD_IDENTITY}. */
  readonly build?: BuildIdentity;
  /**
   * Interpretation level of the source file and the data basis the analysed
   * surface was built on. Omitted records `not-recorded` / `unknown`.
   */
  readonly sourceInterpretation?: SourceInterpretationRecord | null;
  /** The downstream path from a click-to-pulse, when the caller ran one. */
  readonly path?: FlowPulsePathInput | null;
  /** The upstream catchment from a catchment query, when the caller ran one. */
  readonly catchment?: FlowPulseCatchmentInput | null;
  /**
   * World Z of the load-time recentring origin. When known, outlet elevations
   * are written with it added back, in the same source elevation the Lab's
   * readout shows; when not, the columns are named `...Local` and the README
   * states the frame.
   */
  readonly elevationOrigin?: number | null;
  /** The terrain verdict and interpolated share, when the surface is Blocked or Preview. */
  readonly terrainCaveat?: FlowTerrainCaveat | null;
  /**
   * The DTM's own raster frame in source units: the lower-left corner offset
   * from `worldOrigin` (`originH1` east, `originH2` north) and the square cell
   * size. Supplied, the rasters and the path are placed at their true position;
   * omitted, the grid's corner sits at `worldOrigin` and cells are in metres.
   */
  readonly gridFrame?: FlowGridFrame | null;
  /**
   * Whether the vertical unit resolved. The Lab readout shows an elevation
   * only when it did, so outlet elevations add `elevationOrigin` back only then.
   */
  readonly verticalResolved?: boolean;
  /**
   * The rainfall intensity and runoff coefficient set in the Lab. With a
   * catchment or a path, the package records the rational-method peak flow at
   * the outlet or the path's end; without either, the setting alone.
   */
  readonly rainfall?: RainfallSetting | null;
  /**
   * The original DTM heights and coverage, on the flow grid. With a catchment,
   * the package lists the main channel station by station, ground beside the
   * filled drainage surface.
   */
  readonly ground?: { readonly z: ArrayLike<number>; readonly coverage: Uint8Array } | null;
  /**
   * Metres per vertical unit for the station heights. Defaults from
   * `verticalUnitLabel`: 1 for metres, the international foot for feet,
   * none (heights left empty) for unresolved units.
   */
  readonly verticalToMetres?: number | null;
}

/** A DTM raster frame: corner offset and cell size, in source units. */
export interface FlowGridFrame {
  readonly originH1: number;
  readonly originH2: number;
  readonly cellSize: number;
}

const NO_DATA = -9999;

/**
 * The path GeoJSON's `coordinateFrame`, in the names the Terrain Access
 * export uses: `scan-crs` when placed with a resolved CRS name,
 * `scan-source-coordinates` when placed with no CRS name, and
 * `local-planar-metres` when not placed (no world origin or no raster frame).
 * The CRS name is the resolved-frame label; the WKT only feeds the .prj.
 */
/** The README CRS line: a CRS name is stated as applied only when the export is placed. */
function crsLine(crsName: string | null, placed: boolean, hasWkt = false): string {
  if (crsName == null) {
    if (!placed) return 'not georeferenced: rasters use a local (0, 0) origin';
    return hasWkt
      ? 'not named: rasters use the scan\'s source coordinates; the .prj carries the source CRS definition'
      : 'not resolved: rasters use the scan\'s source coordinates';
  }
  return placed ? crsName : `${crsName} (not applied: rasters are in local metres from (0, 0))`;
}

const PATH_FRAME_TEXT: Readonly<Record<string, string>> = {
  'scan-crs': 'planar coordinates in the scan\'s resolved CRS (the CRS line above).',
  'scan-source-coordinates': 'the scan\'s own source coordinates; no CRS resolved.',
  'local-planar-metres': 'planar metres from the grid\'s own (0, 0) corner; not placed in the scan frame.',
};

function pathFrameName(worldOrigin: { readonly x: number; readonly y: number } | null, crsResolved: boolean): string {
  if (!worldOrigin) return 'local-planar-metres';
  return crsResolved ? 'scan-crs' : 'scan-source-coordinates';
}

/**
 * The README's verdict line: the partial basis as the cause when it alone held
 * the run, otherwise the share, with any partial basis as a further fact.
 */
function terrainVerdictLine(caveat: FlowTerrainCaveat): string {
  if (caveat.heldByBasis) return terrainVerdictText(caveat);
  return `${caveat.verdict} (${interpolatedShareText(caveat)})${caveat.partialBasis ? `; ${PARTIAL_BASIS_NOTE}` : ''}`;
}

/** A README figure at `digits` decimals, trailing zeros dropped. */
function fig(value: number, digits: number): string {
  return String(Number(value.toFixed(digits)));
}

/** An outlet elevation in source elevation when the origin is known, else in the local frame. */
function outletValue(local: number | null, origin: number | null): number | '' {
  if (local == null) return '';
  return origin == null ? local : local + origin;
}

/** The outlet-elevation column name: `Local` marks the load-time recentred frame. */
function outletColumn(base: string, origin: number | null): string {
  return origin == null ? `${base}Local` : base;
}

/**
 * Direction-index legend, matching `D8_NEIGHBOURS` in `flowTypes.ts`. Grid row
 * 0 is the southern row, so a step to row + 1 is a step north.
 */
const DIRECTION_LEGEND = ['E', 'NE', 'N', 'NW', 'W', 'SW', 'S', 'SE'];

/** cols/rows-only coverage: every cell the flow grid marks valid. */
function coverageOf(grid: FlowGrid): Uint8Array {
  return grid.valid;
}

/** Every registered method's params from the sealed record, for the manifest. */
function manifestOps(result: FlowPulseResult, extra: readonly ProcessingOpInput[] = []): ProcessingOpInput[] {
  const p = result.record.parameters;
  const ops: ProcessingOpInput[] = [];
  for (const id of result.record.methods) {
    if (id.startsWith('olv.simulation.terrain-flow.priority-flood')) {
      ops.push({
        method: methodTag(methodRef(id)),
        params: {
          fillEpsilon: (p.fillEpsilon as number | 'float64-step' | null) ?? null,
          fillNoData: (p.fillNoData as string | null) ?? null,
        },
      });
    } else if (id === 'olv.simulation.terrain-flow.d8') {
      ops.push({
        method: methodTag(methodRef(id)),
        params: { interpolated: (p.interpolated as string | null) ?? null },
      });
    } else if (id === 'olv.simulation.terrain-flow.accumulation') {
      ops.push({ method: methodTag(methodRef(id)), params: {} });
    } else if (id === 'olv.simulation.terrain-flow.depression-inventory') {
      ops.push({ method: methodTag(methodRef(id)), params: {} });
    }
  }
  if (result.record.parameters.__hasPath) {
    ops.push({
      method: methodTag(methodRef('olv.simulation.terrain-flow.d8')),
      params: {},
      note: 'Downstream trace from the routed field, over the same receivers as the D8 step above.',
    });
  }
  if (result.record.parameters.__hasCatchment) {
    ops.push({
      method: methodTag(methodRef('olv.simulation.terrain-flow.catchment')),
      params: {},
    });
  }
  ops.push(...extra);
  return ops;
}

/** A cell as the README and the JSON name it: column from the west, row from the south. */
interface NamedCell {
  readonly col: number;
  readonly row: number;
}

/** What the package states about one selected cell's drainage. */
export interface FlowSelectionFacts {
  readonly cell: NamedCell & { readonly index: number; readonly x: number; readonly y: number };
  readonly cells: number;
  readonly areaM2: number | null;
  readonly edgeContaminated: boolean;
  readonly peakFlow: PeakFlowEstimate | null;
}

/**
 * Cells, area, edge contamination and peak flow for the drainage of `cell`.
 * The area is cells times the cell area, withheld when the basis forbids
 * square metres; edge contamination makes it, and the peak flow, a lower bound.
 */
export function selectionFacts(
  result: FlowPulseResult,
  cell: number,
  cells: number,
  contaminated: Uint8Array,
  place: (col: number, row: number) => [number, number],
  rainfall: RainfallSetting | null,
): FlowSelectionFacts {
  const g = result.grid;
  const col = cell % g.cols, row = (cell - col) / g.cols;
  const [x, y] = place(col, row);
  const metric = mayReportMetricArea(result.basis) && result.contributingAreaM2 != null;
  const areaM2 = metric ? cells * g.cellMetresX * g.cellMetresY : null;
  const edge = contaminated[cell] === 1;
  return {
    cell: { col, row, index: cell, x, y },
    cells,
    areaM2,
    edgeContaminated: edge,
    peakFlow: rainfall ? peakFlowEstimate(areaM2, rainfall, edge) : null,
  };
}

/** The peak flow as JSON: the setting, the figure, its flags and the assumptions, or why it is withheld. */
function peakFlowJson(e: PeakFlowEstimate | null, conditioning: 'raw' | 'priority-flood'): Record<string, unknown> | null {
  if (!e) return null;
  if (!e.ok) return { withheld: e.reason };
  const preset = presetOf(e.setting);
  return {
    method: methodTag(methodRef('olv.simulation.terrain-flow.rational-peak')),
    intensityMmH: e.setting.intensityMmH,
    runoffC: e.setting.runoffC,
    runoffPreset: preset ? { id: preset.id, label: preset.label, range: preset.range, source: preset.source } : null,
    areaM2: e.areaM2,
    qM3s: e.qM3s,
    qLitresPerSecond: e.qM3s * 1000,
    lowerBound: e.lowerBound,
    aboveAreaLimit: e.aboveAreaLimit,
    assumptions: rationalAssumptions(conditioning),
  };
}

/** README lines for one selection's peak flow; each sentence ends with a full stop. */
function peakFlowLines(label: string, e: PeakFlowEstimate | null): string[] {
  if (!e) return [];
  if (!e.ok) return [`  ${label}  not estimated: ${e.reason.replace(/^Withheld: /, '')}.`];
  const warn = areaLimitWarning(e);
  return [
    `  ${label}  ${peakFlowText(e)} (${fig(e.qM3s, 6)} m3/s)${e.lowerBound ? ', a lower bound, as its area is' : ''}.`,
    ...(warn ? [`    ${warn}`] : []),
  ];
}

/** The reproducible `*.olv-field-sim.json` config: re-running it reproduces `fieldDigest`. */
export function buildFlowPulseConfig(result: FlowPulseResult): Record<string, unknown> {
  const p = result.record.parameters;
  return {
    schemaVersion: 1,
    kind: 'terrain-flow',
    conditioning: p.conditioning,
    routing: p.routing,
    interpolated: p.interpolated,
    fillEpsilon: p.fillEpsilon,
    fillNoData: p.fillNoData,
    maxCells: p.maxCells,
    withheldExcluded: result.basis.withheldExcluded,
  };
}

/** `largestLowerBound`: the largest drainage reaches the survey edge, so its area is a lower bound. */
function summaryCsv(result: FlowPulseResult, origin: number | null, largestLowerBound: boolean): string {
  const s = result.summary;
  const d = result.depressions;
  const rows: [string, string][] = [
    ['cells', String(s.cells)],
    ['readableCells', String(s.readableCells)],
    ['sinkCount', String(s.sinkCount)],
    ['flatCount', String(s.flatCount)],
    ['outletCount', String(s.outletCount)],
    ['maxUpstreamCells', String(s.maxUpstreamCells)],
    ['maxContributingAreaM2', s.maxContributingAreaM2 == null ? '' : String(s.maxContributingAreaM2)],
    ['maxContributingAreaIsLowerBound', s.maxContributingAreaM2 == null ? '' : String(largestLowerBound)],
    ['cellsRaised', s.cellsRaised == null ? '' : String(s.cellsRaised)],
    ['maxFillDepth', s.maxFillDepth == null ? '' : String(s.maxFillDepth)],
    ['epsilonAbsorbed', s.epsilonAbsorbed == null ? '' : String(s.epsilonAbsorbed)],
    ['cellsUnreachable', s.cellsUnreachable == null ? '' : String(s.cellsUnreachable)],
    ['depressionCount', String(d.depressions.length)],
    ['largestDepressionCells', String(d.largestCells)],
    ['largestDepressionAreaM2', d.largestAreaM2 == null ? '' : String(d.largestAreaM2)],
    ['largestDepressionMaxFillDepth', d.largestMaxFillDepth == null ? '' : String(d.largestMaxFillDepth)],
    [outletColumn('largestDepressionOutletElevation', origin), String(outletValue(d.largestOutletElevation, origin))],
    ['fieldDigest', String(result.record.result.fieldDigest)],
  ];
  return ['metric,value', ...rows.map(([k, v]) => `${k},${v}`)].join('\n') + '\n';
}

function depressionsCsv(result: FlowPulseResult, origin: number | null): string {
  const cols = result.grid.cols;
  // Storage is the last column, so every earlier column keeps its position.
  const header = `rank,cells,areaM2,maxFillDepth,${outletColumn('outletElevation', origin)},seedCol,seedRow,terrainStorageToSpillM3`;
  const lines = result.depressions.depressions.map((dep) => {
    const col = dep.seedCell % cols;
    const row = (dep.seedCell - col) / cols;
    return [
      dep.rank, dep.cells, dep.areaM2 ?? '', dep.maxFillDepth ?? '', outletValue(dep.outletElevation, origin), col, row,
      dep.storageM3 ?? '',
    ].join(',');
  });
  return [header, ...lines].join('\n') + '\n';
}

const STORAGE_WITHHELD_TEXT: Readonly<Record<StorageWithheld, string>> = {
  raw: 'raw mode fills no hollow',
  'horizontal-unresolved': 'the horizontal scale is not resolved',
  'vertical-unresolved': 'the vertical unit is not known in metres',
};

/** README lines on the storage column: what it is, or why it is empty. */
function storageLines(result: FlowPulseResult): string[] {
  const deps = result.depressions.depressions;
  if (deps.length === 0) return [];
  const reason = deps[0]!.storageWithheld;
  if (reason) return [`  Terrain storage   empty: ${STORAGE_WITHHELD_TEXT[reason]}.`];
  return [
    '  Terrain storage   terrainStorageToSpillM3 is the terrain storage to spill (m3): the summed fill',
    '                    depth to the spill level times the cell area. It assumes the mapped ground',
    '                    holds the water; a culvert or buried drain can change what ponds.',
  ];
}

/** The reproduction steps and honest limitations a reader needs, per §23. */
function buildFlowReadme(result: FlowPulseResult, opts: {
  readonly basename: string;
  readonly generationDateIso: string;
  readonly softwareName: string;
  readonly softwareVersion: string;
  readonly build: BuildIdentity;
  readonly credits?: readonly SourceCredit[];
  readonly crsName: string | null;
  readonly hasWkt: boolean;
  /** Why no .prj was built from the EPSG code, or null. */
  readonly prjWithheld: string | null;
  readonly verticalUnitLabel: 'm' | 'ft' | 'units';
  readonly hasPath: boolean;
  readonly hasCatchment: boolean;
  readonly sourceInterpretation: SourceInterpretationRecord;
  readonly sourceSha256Text: string;
  readonly elevationOrigin: number | null;
  readonly terrainCaveat: FlowTerrainCaveat | null;
  readonly rasterCellSize: number | null;
  readonly pathFrame: string;
  readonly placed: boolean;
  readonly catchment: (FlowSelectionFacts & { readonly snappedFrom: NamedCell | null }) | null;
  readonly pathEnd: FlowSelectionFacts | null;
  readonly rainfall: RainfallSetting | null;
  /** Whether the station table was written, and whether its heights are known. */
  readonly stations: 'heights' | 'no-heights' | null;
  /** The largest drainage reaches the survey edge, so its area is a lower bound. */
  readonly largestLowerBound: boolean;
}): string {
  const r = result.record;
  const s = result.summary;
  const grid = result.grid;
  const lines: (string | null)[] = [
    'OpenLiDARViewer: Terrain Flow Pulse export',
    '',
    'SIMULATED. A topographic routing graph over the declared surface: not rainfall,',
    'runoff, infiltration or flood modelling. Accumulation counts cells, not water.',
    ...(opts.rainfall ? [
      'The peak-flow section applies the rational method to the routed contributing area:',
      'a steady-state estimate, not a model of runoff over time.',
    ] : []),
    '',
    ...(opts.terrainCaveat ? [
      'TERRAIN RUN NOT USABLE: read this result as illustration only.',
      `  Terrain verdict  ${opts.terrainCaveat.verdict}`,
      ...(opts.terrainCaveat.heldByBasis ? [`  Cause            ${PARTIAL_BASIS_CAUSE}`] : []),
      `  Interpolated     ${interpolatedShareText(opts.terrainCaveat)}`,
      ...(opts.terrainCaveat.partialBasis && !opts.terrainCaveat.heldByBasis ? [`  Coverage         ${PARTIAL_BASIS_CAUSE}`] : []),
      '',
    ] : []),
    'Files',
    `  ${opts.basename}-accumulation.asc   Upstream cell count per cell (Esri ASCII Grid)`,
    `  ${opts.basename}-direction.asc      D8 receiver direction index per cell (-1 to 7)`,
    `  ${opts.basename}-sinks-depressions.csv   Depression inventory, largest first; seedCol counts from the west column and seedRow from the south row, both from 0`,
    opts.hasPath ? `  ${opts.basename}-flow-path.geojson   Downstream path from a click-to-pulse` : null,
    opts.hasCatchment ? `  ${opts.basename}-catchment.asc      Upstream catchment mask (1 = contributing)` : null,
    opts.hasCatchment ? `  ${opts.basename}-catchment-outlet.json   The catchment's outlet cell and position, cells, area, edge contamination and any peak-flow estimate` : null,
    opts.stations ? `  ${opts.basename}-main-channel-stations.csv   The catchment's main channel from the divide end to the outlet: distance, ground and filled heights above the outlet's filled level, conditioning rise, support` : null,
    opts.stations === 'no-heights' ? '    Its heights are empty: the vertical unit is not known in metres.' : null,
    opts.hasWkt ? `  ${opts.basename}.prj                 Coordinate reference system (WKT)` : null,
    `  ${opts.basename}-summary.csv         The figures above, flat`,
    `  ${opts.basename}-simulation-run.json The sealed run record`,
    `  ${opts.basename}.olv-field-sim.json  Reproducible config: re-run it, get the same fieldDigest`,
    `  ${opts.basename}-processing-manifest.json   Ordered processing steps, hash-chained (a self-consistency check, not a signature)`,
    `  ${opts.basename}-scientific-artifact-passport.json   Provenance record for the accumulation raster; its digests recompute over the files they cover (a self-consistency check, not a signature)`,
    `  SHA256SUMS.txt               SHA-256 of every file above`,
    '',
    'Identity',
    `  OLV version    ${opts.build.version} (${opts.build.commit}${treeMarker(opts.build)})`,
    `  Generated      ${opts.generationDateIso}`,
    ...sourceInterpretationLines(opts.sourceInterpretation),
    `  Layer          ${r.source.layerId ?? 'unknown'}`,
    `  Source file    ${r.source.filename ?? 'unknown'}`,
    ...creditLines(opts.credits).map((c) => `  Source credit  ${c}`),
    `  Source SHA-256 ${opts.sourceSha256Text}`,
    `  Input digest   ${r.source.analysisInputDigest}`,
    `  Input coverage ${r.source.basis.coverage} (${r.source.basis.complete ? 'complete' : 'partial'})`,
    `  Cells read     ${r.source.basis.readableCells} of ${r.source.basis.totalCells}`,
    `  Withheld excluded   ${r.source.basis.withheldExcluded === null ? 'not recorded' : String(r.source.basis.withheldExcluded)}`,
    `  CRS            ${crsLine(opts.crsName, opts.placed, opts.hasWkt)}`,
    opts.prjWithheld ? `  .prj           not written. ${opts.prjWithheld}` : null,
    ...(opts.sourceInterpretation.crsOrigin ? [`  ${crsOriginLine(opts.sourceInterpretation.crsOrigin)}`] : []),
    `  Vertical unit  ${opts.verticalUnitLabel === 'units' ? 'unresolved: every fill-depth/elevation figure below is in source units' : opts.verticalUnitLabel}`,
    `  Terrain verdict    ${opts.terrainCaveat ? terrainVerdictLine(opts.terrainCaveat) : 'not flagged Blocked or Preview'}`,
    opts.elevationOrigin == null
      ? '  Outlet elevations  outletElevationLocal columns are in the load-time recentred frame (source elevation minus an origin this export does not apply)'
      : '  Outlet elevations  source elevation, the same figure the Lab readout shows',
    '',
    'Grid',
    `  Size           ${grid.cols} x ${grid.rows} cells`,
    `  Cell size      ${fig(grid.cellMetresX, 3)} m (east-west) x ${fig(grid.cellMetresY, 3)} m (north-south)`,
    opts.rasterCellSize != null
      ? `  Raster cell size   ${fig(opts.rasterCellSize, 6)} (${opts.crsName != null ? 'CRS' : 'source'} units, as written in the .asc files)`
      : `  Raster cell size   ${fig(grid.cellMetresX, 6)} m (local metres, as written in the .asc files)`,
    `  NODATA value   ${NO_DATA}`,
    `  Direction legend   ${DIRECTION_LEGEND.map((d, i) => `${i}=${d}`).join(', ')}, -1 = sink/outlet/no data`,
    ...(opts.rasterCellSize == null && grid.cellMetresX !== grid.cellMetresY ? [
      '  Anisotropic grid: the Esri ASCII Grid format has one cell size field, so',
      `  the two .asc rasters are written at the X cell size (${fig(grid.cellMetresX, 3)} m) and`,
      `  will appear stretched along Y in GIS software (true Y is ${fig(grid.cellMetresY, 3)} m).`,
      '  Routing itself used the true per-axis sizes; only these two raster files are',
      '  affected. The CSV and JSON files carry the true cell sizes throughout.',
    ] : []),
    '',
    'Method',
    `  Model          ${r.model.id}@${r.model.version}`,
    `  Methods run    ${r.methods.map((id) => methodTag(methodRef(id))).join(', ')}`,
    `  Conditioning   ${r.parameters.conditioning}`,
    '',
    'Results',
    `  Cells read             ${s.readableCells} of ${s.cells}`,
    `  Sinks on raw terrain   ${s.sinkCount}`,
    `  Flats (unresolved)     ${s.flatCount}`,
    `  Outlets                ${s.outletCount}`,
    `  Largest upstream count ${s.maxUpstreamCells} cells`,
    `  Largest contributing area   ${s.maxContributingAreaM2 == null ? 'withheld (horizontal scale unresolved)'
      : opts.largestLowerBound ? `at least ${fig(s.maxContributingAreaM2, 1)} m2 (reaches the survey edge)` : `${fig(s.maxContributingAreaM2, 1)} m2`}`,
    `  Depressions catalogued ${result.depressions.depressions.length}`,
    ...storageLines(result),
    `  Field digest            ${r.result.fieldDigest}`,
    `  Run record digest       ${r.digest}`,
    '',
    ...catchmentSection(opts),
    ...rainfallSection(opts, r.parameters.conditioning === 'raw' ? 'raw' : 'priority-flood'),
    'Assumptions',
    '  D8 single-flow-direction routing: each cell drains to the one neighbour with the',
    '  steepest descent per unit of physical distance. Real water divides across a',
    '  divergent hillslope; D8 cannot, and reports one receiver per cell regardless.',
    '',
    'Limitations',
    ...r.limitations.map((l) => `  - ${l}`),
    '',
    'Reproduction',
    `  1. Load ${opts.basename}.olv-field-sim.json's conditioning/routing/interpolated/`,
    '     fillEpsilon/fillNoData/maxCells into a Flow Pulse run over the identical DTM',
    `     (input digest ${r.source.analysisInputDigest}).`,
    `  2. Re-run. The result's fieldDigest must equal ${r.result.fieldDigest}.`,
    '  3. A different digest means the terrain, the parameters or the method version',
    '     changed: the config or the README says which was declared.',
    '',
    'What this is not',
    '  Not rainfall-runoff, hydraulic, storm-sewer or infiltration modelling. Not a',
    '  flood forecast or a water-depth prediction. A conditioned surface is a drainage',
    '  aid for routing, never a corrected terrain.',
    '',
  ];
  if (opts.hasPath) {
    lines.push(
      'flow-path.geojson coordinates',
      `  coordinateFrame ${opts.pathFrame}: ${PATH_FRAME_TEXT[opts.pathFrame] ?? ''}`,
      '  Vertices are cell centres, in the same frame as the rasters\' xllcorner and',
      '  yllcorner, NOT longitude/latitude. Reproject before loading into a lon/lat viewer.',
      '',
    );
  }
  return lines.filter((l): l is string => l !== null).join('\n');
}

/** The README's catchment-outlet section, or nothing without a catchment. */
function catchmentSection(opts: {
  readonly catchment: (FlowSelectionFacts & { readonly snappedFrom: NamedCell | null }) | null;
  readonly pathFrame: string;
}): string[] {
  const c = opts.catchment;
  if (!c) return [];
  return [
    'Catchment outlet',
    `  Outlet cell        col ${c.cell.col}, row ${c.cell.row} (col counts from the west column, row from the south row, both from 0).`,
    `  Outlet position    ${fig(c.cell.x, 3)}, ${fig(c.cell.y, 3)}: the cell centre, coordinateFrame ${opts.pathFrame}.`,
    c.snappedFrom
      ? `  Snapped            from the picked cell col ${c.snappedFrom.col}, row ${c.snappedFrom.row}, to the highest upstream count within ${POUR_POINT_SNAP_RADIUS_CELLS} cells.`
      : '  Snapped            no: the outlet is the cell that was picked.',
    `  Cells              ${c.cells}.`,
    `  Contributing area  ${c.areaM2 == null ? 'withheld (horizontal scale unresolved).' : `${c.edgeContaminated ? 'at least ' : ''}${fig(c.areaM2, 1)} m2.`}`,
    c.edgeContaminated
      ? `  Edge contaminated  yes: ${EDGE_CONTAMINATED_NOTE.replace(/^at least: /, '')}; the area is a lower bound.`
      : '  Edge contaminated  no: no survey-edge cell routes into this catchment.',
    '',
  ];
}

/** The README's rainfall section: the setting, the peak flows, the assumptions. */
function rainfallSection(opts: {
  readonly rainfall: RainfallSetting | null;
  readonly catchment: FlowSelectionFacts | null;
  readonly pathEnd: FlowSelectionFacts | null;
}, conditioning: 'raw' | 'priority-flood'): string[] {
  const s = opts.rainfall;
  if (!s) return [];
  const preset = presetOf(s);
  const lines = [
    'Peak flow estimate (rational method, Q = C x i x A)',
    `  Rainfall intensity   ${s.intensityMmH} mm/h, uniform over the catchment.`,
    `  Coefficient C        ${formatRunoffC(s.runoffC)}${preset ? `: ${preset.label}, the midpoint of ${preset.range[0]} to ${preset.range[1]} (${preset.source})` : ', set by hand'}; a lumped loss factor, not a measured value.`,
    ...peakFlowLines('At the outlet  ', opts.catchment?.peakFlow ?? null),
    ...(opts.pathEnd ? peakFlowLines(`At the path end (col ${opts.pathEnd.cell.col}, row ${opts.pathEnd.cell.row})`, opts.pathEnd.peakFlow) : []),
    ...(!opts.catchment && !opts.pathEnd ? ['  No outlet or path was selected, so no peak flow was estimated.'] : []),
    '  Assumptions',
    ...rationalAssumptions(conditioning).map((a) => `    - ${a}`),
    '  A textbook estimate on top of the routing graph: not a measurement, not a hydrograph and not a flood prediction.',
    '',
  ];
  return lines;
}

/** Build the Flow Pulse ZIP package from a completed run. */
export function buildFlowPulsePackage(
  result: FlowPulseResult,
  options: FlowPulsePackageOptions = {},
): Uint8Array {
  const basename = safeEntryName(options.basename ?? 'flow-pulse', 'flow-pulse');
  const generationDateIso = options.generationDateIso ?? new Date().toISOString();
  const build = options.build ?? BUILD_IDENTITY;
  const softwareName = options.softwareName ?? 'OpenLiDARViewer';
  const softwareVersion = options.softwareVersion ?? buildIdentityProvenance(build);
  const sourceInterpretation = {
    ...(options.sourceInterpretation ?? sourceInterpretationOf(undefined, undefined)),
    ...(options.digests ? { crsOrigin: options.digests.crsOrigin } : {}),
  };
  const grid = result.grid;
  // The raster frame is in source units, so it applies only with a world
  // origin; without one the export stays in local planar metres from (0, 0).
  // The export is placed only with both a world origin and the raster frame;
  // with either missing it stays in local planar metres from (0, 0).
  const placement = cellPlacement(options.worldOrigin, options.gridFrame, grid.cellMetresX, grid.cellMetresY);
  const placedOrigin = placement.placed ? options.worldOrigin ?? null : null;
  const frame = placedOrigin ? options.gridFrame ?? null : null;
  // The true lower-left corner: the scan's world origin plus the DTM's own
  // raster offset. H1 is east and H2 north for either scene up-axis; a Y-up
  // scene only negates north when it places the overlay (flowOverlayFrame).
  const { ox, oy } = placement;
  const rasterCell = placement.cellX;
  const pathCellX = placement.cellX;
  const pathCellY = placement.cellY;
  const coverage = coverageOf(grid);
  const hasPath = !!options.path;
  const hasCatchment = !!options.catchment;
  const rainfall = options.rainfall ?? null;
  const placeCell = placement.place;
  // Every package reads it: the largest drainage, and any path end or catchment, may reach the survey edge.
  const contaminated = edgeContamination(grid, result.routed).contaminated;
  const largestLowerBound = largestDrainageReachesEdge(result, contaminated);
  let catchmentCells = 0;
  if (options.catchment) for (let i = 0; i < options.catchment.mask.length; i++) if (options.catchment.mask[i] === 1) catchmentCells++;
  const snappedFrom = options.catchment?.snappedFrom != null && options.catchment.snappedFrom !== options.catchment.outletCell
    ? { col: options.catchment.snappedFrom % grid.cols, row: Math.floor(options.catchment.snappedFrom / grid.cols) }
    : null;
  const catchmentFacts = options.catchment
    ? { ...selectionFacts(result, options.catchment.outletCell, catchmentCells, contaminated, placeCell, rainfall), snappedFrom }
    : null;
  const pathEndCell = options.path && options.path.cells.length > 0 ? options.path.cells[options.path.cells.length - 1]! : -1;
  const pathEndFacts = pathEndCell >= 0
    ? selectionFacts(result, pathEndCell, result.accumulation.upstreamCells[pathEndCell]!, contaminated, placeCell, rainfall)
    : null;
  const elevationOrigin = options.verticalResolved === false ? null : options.elevationOrigin ?? null;

  const entries: ZipEntry[] = [];

  // Accumulation: upstream cell count, always available regardless of scale.
  entries.push({
    name: `${basename}-accumulation.asc`,
    bytes: new TextEncoder().encode(writeAsciiGrid({
      values: result.accumulation.upstreamCells, coverage,
      cols: grid.cols, rows: grid.rows, cellSize: rasterCell,
      xllCorner: ox, yllCorner: oy, noData: NO_DATA, precision: 0,
    })),
  });

  // Direction: the receiver index into D8_NEIGHBOURS, -1 where flow does not
  // route (sink, flat, outlet or NoData). This is a code, not an elevation,
  // so it rides through the same writer with zero decimal places.
  entries.push({
    name: `${basename}-direction.asc`,
    bytes: new TextEncoder().encode(writeAsciiGrid({
      values: result.routed.direction, coverage,
      // Esri ASCII Grid has one `cellsize` field: square cells only. Both
      // rasters use the X cell size; see the README note on anisotropic grids.
      cols: grid.cols, rows: grid.rows, cellSize: rasterCell,
      xllCorner: ox, yllCorner: oy, noData: NO_DATA, precision: 0,
    })),
  });

  entries.push({
    name: `${basename}-sinks-depressions.csv`,
    bytes: new TextEncoder().encode(depressionsCsv(result, elevationOrigin)),
  });

  if (options.path) {
    const coords = Array.from(options.path.cells, (c) => {
      const col = c % grid.cols;
      const row = (c - col) / grid.cols;
      return [ox + (col + 0.5) * pathCellX, oy + (row + 0.5) * pathCellY];
    });
    const geojson = {
      type: 'FeatureCollection',
      coordinateFrame: pathFrameName(placedOrigin, options.crsName != null),
      features: [{
        type: 'Feature',
        properties: {
          cells: options.path.cells.length,
          ...(pathEndFacts ? {
            endCol: pathEndFacts.cell.col,
            endRow: pathEndFacts.cell.row,
            endUpstreamCells: pathEndFacts.cells,
            endContributingAreaM2: pathEndFacts.areaM2,
            endEdgeContaminated: pathEndFacts.edgeContaminated,
            ...(pathEndFacts.peakFlow ? { endPeakFlow: peakFlowJson(pathEndFacts.peakFlow, result.record.parameters.conditioning === 'raw' ? 'raw' : 'priority-flood') } : {}),
          } : {}),
        },
        geometry: { type: 'LineString', coordinates: coords },
      }],
    };
    entries.push({
      name: `${basename}-flow-path.geojson`,
      bytes: new TextEncoder().encode(`${JSON.stringify(geojson, null, 2)}\n`),
    });
  }

  if (options.catchment) {
    entries.push({
      name: `${basename}-catchment.asc`,
      bytes: new TextEncoder().encode(writeAsciiGrid({
        values: options.catchment.mask, coverage,
        cols: grid.cols, rows: grid.rows, cellSize: rasterCell,
        xllCorner: ox, yllCorner: oy, noData: NO_DATA, precision: 0,
      })),
    });
  }

  if (catchmentFacts) {
    const conditioning = result.record.parameters.conditioning === 'raw' ? 'raw' : 'priority-flood';
    const outletJson = {
      schemaVersion: 1,
      outlet: {
        col: catchmentFacts.cell.col,
        row: catchmentFacts.cell.row,
        index: catchmentFacts.cell.index,
        x: catchmentFacts.cell.x,
        y: catchmentFacts.cell.y,
        coordinateFrame: pathFrameName(placedOrigin, options.crsName != null),
        cellConvention: 'col counts from the west column and row from the south row, both from 0; x, y is the cell centre',
      },
      snappedFrom: catchmentFacts.snappedFrom
        ? { ...catchmentFacts.snappedFrom, radiusCells: POUR_POINT_SNAP_RADIUS_CELLS, method: methodTag(methodRef('olv.simulation.terrain-flow.pour-point-snap')) }
        : null,
      cells: catchmentFacts.cells,
      areaM2: catchmentFacts.areaM2,
      areaIsLowerBound: catchmentFacts.areaM2 != null && catchmentFacts.edgeContaminated,
      edgeContaminated: catchmentFacts.edgeContaminated,
      edgeContaminationMethod: methodTag(methodRef('olv.simulation.terrain-flow.edge-contamination')),
      peakFlow: peakFlowJson(catchmentFacts.peakFlow, conditioning),
      rainfall: rainfall ? { intensityMmH: rainfall.intensityMmH, runoffC: rainfall.runoffC } : null,
    };
    entries.push({
      name: `${basename}-catchment-outlet.json`,
      bytes: new TextEncoder().encode(`${JSON.stringify(outletJson, null, 2)}\n`),
    });
  }

  // The main channel, station by station, ground beside the filled surface.
  let stations: 'heights' | 'no-heights' | null = null;
  const ground = options.ground ?? null;
  if (options.catchment && ground && ground.z.length === grid.cols * grid.rows) {
    const label = options.verticalUnitLabel ?? 'units';
    const vToM = options.verticalResolved === false || label === 'units' ? null
      : options.verticalToMetres ?? (label === 'm' ? 1 : UNIT_FACTORS.M_PER_FT);
    const outlet = options.catchment.outletCell;
    const channel = mainChannel({
      grid, routed: result.routed, outlet, mask: options.catchment.mask, complete: contaminated[outlet] === 0,
      verticalToMetres: vToM, coverage: ground.coverage, ground: { z: ground.z, spill: result.conditioned?.spillLevel ?? null },
    });
    stations = vToM === null ? 'no-heights' : 'heights';
    entries.push({
      name: `${basename}-main-channel-stations.csv`,
      bytes: new TextEncoder().encode(channelStationsCsv(channel, grid.cols)),
    });
  }

  entries.push({
    name: `${basename}-summary.csv`,
    bytes: new TextEncoder().encode(summaryCsv(result, elevationOrigin, largestLowerBound)),
  });

  entries.push({
    name: `${basename}-simulation-run.json`,
    bytes: new TextEncoder().encode(`${JSON.stringify(result.record, null, 2)}\n`),
  });

  const config = buildFlowPulseConfig(result);
  entries.push({
    name: `${basename}.olv-field-sim.json`,
    bytes: new TextEncoder().encode(`${JSON.stringify(config, null, 2)}\n`),
  });

  // A marker read only by manifestOps above, to add the optional path/
  // catchment steps without smuggling non-parameter state through the sealed
  // record's own `parameters` object (which stays exactly what the runner
  // built, so its digest is unaffected by what the export happens to include).
  const opsSource: FlowPulseResult = {
    ...result,
    record: {
      ...result.record,
      parameters: { ...result.record.parameters, __hasPath: hasPath, __hasCatchment: hasCatchment },
    },
  };
  const extraOps: ProcessingOpInput[] = [];
  if (catchmentFacts?.snappedFrom) {
    extraOps.push({
      method: methodTag(methodRef('olv.simulation.terrain-flow.pour-point-snap')),
      params: { radiusCells: POUR_POINT_SNAP_RADIUS_CELLS },
    });
  }
  extraOps.push({ method: methodTag(methodRef('olv.simulation.terrain-flow.edge-contamination')), params: {} });
  if (catchmentFacts?.peakFlow?.ok || pathEndFacts?.peakFlow?.ok) {
    extraOps.push({
      method: methodTag(methodRef('olv.simulation.terrain-flow.rational-peak')),
      params: { intensityMmH: rainfall!.intensityMmH, runoffC: rainfall!.runoffC },
    });
  }
  const manifest = buildProcessingManifest({
    build: softwareVersion,
    source: result.record.source.filename,
    ops: manifestOps(opsSource, extraOps),
    sourceInterpretation,
  });
  entries.push({
    name: `${basename}-processing-manifest.json`,
    bytes: new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`),
  });

  // A .prj beside rasters in local metres would make a GIS place them at the CRS origin.
  // Same rule as the DEM: with no source WKT, build it from the EPSG code.
  // Withheld where the scan states another unit than the code's own.
  const code = epsgFromCrsLabel(options.crsName);
  const fromCode = placedOrigin && options.wkt == null
    ? definitionForStatedUnit(wktForEpsg(code), code, { unit: options.linearUnit })
    : { wkt: null, conflict: null };
  const wkt = placedOrigin ? (options.wkt ?? fromCode.wkt) : null;
  if (placedOrigin && wkt) {
    entries.push({ name: `${basename}.prj`, bytes: new TextEncoder().encode(wkt) });
    const horizontal = rasterHorizontalWkt(wkt);
    if (horizontal) {
      const bytes = new TextEncoder().encode(horizontal);
      for (const grid of entries.filter((entry) => entry.name.endsWith('.asc'))) {
        entries.push({ name: grid.name.slice(0, -4) + '.prj', bytes });
      }
    }
  }

  const readme = buildFlowReadme(result, {
    basename, generationDateIso, softwareName, softwareVersion, build, credits: options.digests?.credits,
    crsName: options.crsName ?? null, hasWkt: placedOrigin != null && !!wkt, prjWithheld: fromCode.conflict,
    verticalUnitLabel: options.verticalUnitLabel ?? 'units', hasPath, hasCatchment, sourceInterpretation,
    elevationOrigin, terrainCaveat: options.terrainCaveat ?? null, rasterCellSize: frame?.cellSize ?? null,
    pathFrame: pathFrameName(placedOrigin, options.crsName != null),
    placed: placedOrigin != null,
    catchment: catchmentFacts,
    pathEnd: pathEndFacts,
    rainfall,
    stations,
    largestLowerBound,
    sourceSha256Text: options.sourceSha256 ?? (options.digests ? sourceSha256Text(options.digests) : (result.record.source.sourceDigest ?? SOURCE_NOT_SUPPLIED_NOTE)),
  });
  entries.push({
    name: `${basename}-README.txt`,
    bytes: new TextEncoder().encode(readme),
  });

  // The passport binds to the accumulation raster: the one file in this
  // package a GIS is most likely to be handed on its own.
  const accumulationEntry = entries.find((e) => e.name === `${basename}-accumulation.asc`);
  if (accumulationEntry) {
    const analysis = buildScientificAnalysisRecord({
      kind: 'terrain-flow-pulse',
      source: result.record.source.filename,
      crs: {
        horizontal: options.crsName ?? 'not georeferenced',
        horizontalKnown: options.crsName != null,
        // The datum the README and the .prj of this package state.
        ...passportVerticalDatum(sourceInterpretation.crsOrigin),
      },
      methodIds: [...result.record.methods],
      // A simulation is never a scored evidence claim; see the module doc.
      evidenceExploratory: true,
      summary: {
        sinkCount: result.summary.sinkCount,
        flatCount: result.summary.flatCount,
        outletCount: result.summary.outletCount,
        maxUpstreamCells: result.summary.maxUpstreamCells,
        depressionCount: result.depressions.depressions.length,
        fieldDigest: String(result.record.result.fieldDigest),
      },
      generatedAt: generationDateIso,
      build,
    });
    const evidence: PassportEvidence = {
      baseline: null,
      effective: null,
      resolutionState: 'not applicable',
      matchedStudy: null,
      applicabilityVerdict: 'Simulated result; not a claim scored on the evidence ladder.',
    };
    const passport = buildScientificArtifactPassport({
      source: { name: result.record.source.filename, sha256: options.sourceSha256 ?? options.digests?.sourceSha256 ?? null },
      analysis,
      processing: manifest,
      evidence,
      artifact: {
        filename: accumulationEntry.name,
        mediaType: 'text/plain',
        bytes: accumulationEntry.bytes,
      },
      build,
    });
    entries.push({
      name: `${basename}-scientific-artifact-passport.json`,
      bytes: new TextEncoder().encode(`${JSON.stringify(passport, null, 2)}\n`),
    });
  }

  entries.push({
    name: 'SHA256SUMS.txt',
    bytes: new TextEncoder().encode(buildSha256Manifest(entries)),
  });

  return buildZip(entries);
}

/** SHA-256 of `bytes`, re-exported so a caller can verify a package entry without a second import. */
export { sha256Hex };

/**
 * The vertical datum the passport states: the one the README's CRS origin
 * line names ("vertical datum NAVD88 (EPSG:5703)"), or 'unknown' when the
 * record declares none, as the README then says "vertical datum not declared".
 */
function passportVerticalDatum(origin: CrsOriginRecord | undefined): { verticalDatum: string; verticalDatumKnown: boolean } {
  const datum = origin?.verticalDatum;
  if (!datum || datum === 'unknown') return { verticalDatum: 'unknown', verticalDatumKnown: false };
  return { verticalDatum: verticalDatumNamed(datum), verticalDatumKnown: true };
}
