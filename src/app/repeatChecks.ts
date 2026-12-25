/**
 * repeatChecks.ts: what a verified repeat must give again.
 *
 * The receipt check's list covers the points, the support and the heights.
 * This adds the grid's origin, extent and spacing, the units and coordinate
 * system the open scan gives, the facts of its file, the cell counts and the
 * nodes read, so a grid of the same shape and heights at another place or in
 * another unit does not pass.
 */
import { canonicalJson } from '../canonicalHash';
import { areaResultDigests, type AreaReceipt } from '../terrain/export/areaReceipt';
import type { TerrainCoreParams } from '../terrain/contour/analyseContours';
import type { StreamingPointCloud } from '../render/streaming/StreamingPointCloud';
import type { AreaReplay, ReplayCheck } from './areaReceiptReplay';
import { groundEligible, reachesPastSource } from './areaAnalysis';

function text(v: unknown): string {
  if (v === null || v === undefined) return 'not stated';
  return Object.is(v, -0) ? '0' : String(v);
}

function check(name: string, stated: unknown, repeated: unknown): ReplayCheck {
  return { name, stated: text(stated), repeated: text(repeated), same: (stated ?? null) === (repeated ?? null) };
}

/** The coordinate system and units the receipt states against those the open scan gives. */
export function referenceChecks(receipt: AreaReceipt, scan: TerrainCoreParams): ReplayCheck[] {
  const { frame, units } = receipt;
  const unit = (factor: number | null | undefined, known: boolean | undefined): string => (known ? `${text(factor)} m` : `${text(factor)} m, not stated by the scan`);
  return [
    check('coordinate system', frame.horizontalCrs, scan.crs),
    check('EPSG code', frame.horizontalEpsg, scan.horizontalEpsg),
    check('vertical datum', frame.verticalDatum, scan.verticalDatum),
    check('vertical EPSG code', frame.verticalEpsg, scan.verticalEpsg),
    check('horizontal unit', unit(units.horizontalToMetres, units.horizontalKnown), unit(scan.horizontalUnitToMetres, scan.horizontalScaleKnown)),
    check('height unit', unit(units.verticalToMetres, units.verticalKnown), unit(scan.verticalUnitToMetres, scan.verticalScaleKnown)),
  ];
}

/** What the receipt states of its scan file against the open one. */
export function sourceChecks({ source, area }: AreaReceipt, cloud: StreamingPointCloud): ReplayCheck[] {
  return [
    check('points in the scan file', source.pointCount, cloud.sourcePointCount),
    check('area reaches past the scan', area.reachesPastSource, reachesPastSource({ cloud, ring: area.ring })),
  ];
}

/** The whole table: the receipt check's own list, then what it leaves out. `scan` holds the settings a new analysis takes. */
export function repeatChecks(receipt: AreaReceipt, { checks, dtm, read }: AreaReplay, scan: TerrainCoreParams, cloud: StreamingPointCloud): ReplayCheck[] {
  const { frame, grid, counts, result, settings } = receipt;
  const digests = areaResultDigests(dtm);
  const size = (e: TerrainCoreParams['gridExtent']): string | null => (e ? `${e.maxH1 - e.minH1} x ${e.maxH2 - e.minH2}` : null);
  return [
    ...checks,
    check('grid origin', grid.origin.join(', '), `${dtm.originH1 + frame.renderOrigin[0]}, ${dtm.originH2 + frame.renderOrigin[1]}`),
    check('grid extent', size(settings.gridExtent), size(scan.gridExtent)),
    check('grid spacing', grid.cellSize, dtm.cellSizeM),
    ...referenceChecks(receipt, scan),
    ...sourceChecks(receipt, cloud),
    check('nodes needed', receipt.read.nodesRequired, read.nodesRequired),
    check('nodes read', receipt.read.nodesRead, read.nodesRead),
    check('parts not read', receipt.read.problems.length, read.problems.length),
    check('Withheld points left out', counts.withheldExcluded, read.withheldExcluded),
    check('points offered to the ground filter', counts.groundEligible, groundEligible(read, settings.excludeClasses ?? [])),
    check('edge tolerance', receipt.selection.edgeTolerance, read.edgeTolerance),
    check('measured cells', result.measuredCells, digests.measuredCells),
    check('filled cells', result.filledCells, digests.filledCells),
  ];
}

/**
 * What each setting of a receipt is held to. `checked`: the receipt states it a
 * second time or the table above repeats it. `noted`: a new analysis may take
 * another value; the repeat uses the receipt's and says so. `app`: an area
 * analysis of the open scan has one value for it, and a receipt with another is
 * refused, because some of these change a density or accuracy figure and
 * nothing the receipt states. Keyed by the type, so a new setting is placed here.
 */
const SETTINGS: { readonly [K in keyof Required<AreaReceipt['settings']>]: 'checked' | readonly [held: 'noted' | 'app', name: string] } = {
  cellSizeM: ['noted', 'grid spacing'],
  excludeClasses: ['noted', 'excluded classes'],
  ground: ['app', 'ground filter'],
  trustGroundClassification: ['app', 'use of ground classes'],
  aggregation: ['app', 'height of a cell'],
  interpolation: ['app', 'gap filling'],
  geodesicNodeBudget: ['app', 'gap filling limit'],
  holdoutSeed: ['app', 'held-out sample'],
  samplePointScale: ['app', 'density scale'],
  residentOnly: ['app', 'choice of points'],
  localFrameName: ['app', 'local frame'],
  isGeographic: ['app', 'use of degrees'],
  latitudeDeg: ['app', 'latitude'],
  verticalAxis: ['app', 'up axis'],
  gridExtent: 'checked',
  crs: 'checked',
  horizontalEpsg: 'checked',
  verticalEpsg: 'checked',
  horizontalUnitToMetres: 'checked',
  horizontalScaleKnown: 'checked',
  verticalUnitToMetres: 'checked',
  verticalScaleKnown: 'checked',
  verticalDatum: 'checked',
  sampled: 'checked',
  withheldExcluded: 'checked',
  withheldExcludedCount: 'checked',
};

/** The names of the settings held to `rule` that the receipt and `params` give different values. */
function differentSettings(rule: 'noted' | 'app', receipt: AreaReceipt, params: TerrainCoreParams): string[] {
  return (Object.keys(SETTINGS) as Array<keyof typeof SETTINGS>).flatMap((key) => {
    const [held, name] = SETTINGS[key];
    return held === rule && canonicalJson(receipt.settings[key] ?? null) !== canonicalJson(params[key] ?? null) ? [name] : [];
  });
}

/** The first setting that is not the one an area analysis of the open scan takes, or null. */
export const foreignSetting = (receipt: AreaReceipt, scan: TerrainCoreParams): string | null => differentSettings('app', receipt, scan)[0] ?? null;

/** Said when a new analysis of this area would take other settings than the receipt's, or null. */
export function changedSettingsNote(receipt: AreaReceipt, fresh: TerrainCoreParams): string | null {
  const names = differentSettings('noted', receipt, fresh);
  return names.length === 0
    ? null
    : `A new analysis of this area takes other settings in this version (${names.join(', ')}). The repeat used the receipt's.`;
}
