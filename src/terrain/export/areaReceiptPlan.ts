/**
 * areaReceiptPlan.ts: whether an area receipt states one whole run that agrees
 * with itself, so a repeat of it can be called verified.
 *
 * `parseAreaReceipt` checks what the receipt check needs to run. This checks
 * the rest before anything is read: every count, digest, factor and bound has
 * its type and range, the grid belongs to the ring and the settings, and the
 * read was complete. A receipt whose fields contradict each other is refused;
 * the receipt check, which also takes partial receipts, refuses it too.
 *
 * Pure: no DOM, no I/O.
 */
import { schemaProblem, SHA256_HEX, type ClosedSchema } from '../../process/closedSchema';
import type { RunStop } from '../../process/runRecord';
import { BOUNDARY_TRANSFORM } from '../../geo/utmRing';
import { gridSpan } from '../ground/areaReport';
import { AREA_HEIGHT_TOLERANCE, AREA_RECEIPT_RULES, type AreaReceipt } from './areaReceipt';

const text = (max: number): ClosedSchema => ({ type: 'text', max });
const nullable = (of: ClosedSchema): ClosedSchema => ({ type: 'nullable', of });
const list = (of: ClosedSchema, length: number): ClosedSchema => ({ type: 'list', of, length });
const record = (fields: Readonly<Record<string, ClosedSchema>>, optional: readonly string[] = []): ClosedSchema => ({ type: 'record', fields, optional });
const number: ClosedSchema = { type: 'number' };
const positive: ClosedSchema = { type: 'number', above: 0 };
const flag: ClosedSchema = { type: 'flag' };
const whole = (min: number, max?: number): ClosedSchema => ({ type: 'number', integer: true, min, ...(max === undefined ? {} : { max }) });
const count = whole(0);
const digest: ClosedSchema = { type: 'text', pattern: SHA256_HEX };
const only = (value: string): ClosedSchema => ({ type: 'text', oneOf: [value] });

/** Corners a repeated outline may have. */
const MAX_RING = 10_000;
/** Cells of margin a repeat may read. */
const MAX_MARGIN_CELLS = 4096;

const SCHEMA = record({
  kind: text(100),
  version: count,
  software: text(1000),
  area: record({
    name: text(1000),
    ring: { type: 'list', of: list(number, 2), max: MAX_RING },
    imported: record({
      geometrySha256: digest,
      from: only('WGS 84 longitude and latitude (OGC:CRS84)' satisfies NonNullable<AreaReceipt['area']['imported']>['from']),
      toEpsg: whole(1),
      fileVertices: whole(3),
      transform: record({ version: whole(1), maxDeviation: positive, maxChord: positive, maxDepth: count, maxVertices: count }),
    }),
    heightRange: list(number, 2),
    bounds: list(number, 4),
    reachesPastSource: flag,
  }, ['imported', 'heightRange']),
  frame: record({
    coordinates: only('source'),
    horizontalCrs: nullable(text(10_000)),
    horizontalEpsg: nullable(whole(1)),
    verticalDatum: nullable(text(10_000)),
    verticalEpsg: nullable(whole(1)),
    renderOrigin: list(number, 3),
  }),
  units: record({ horizontalToMetres: positive, horizontalKnown: flag, verticalToMetres: positive, verticalKnown: flag }),
  grid: record({ origin: list(number, 2), registration: only(AREA_RECEIPT_RULES.registration), cellSize: positive, cols: whole(1), rows: whole(1) }),
  margin: record({ cells: whole(0, MAX_MARGIN_CELLS), distance: { type: 'number', min: 0 }, use: only(AREA_RECEIPT_RULES.marginUse) }),
  selection: record({
    edge: text(100), edgeTolerance: positive, withheld: text(100),
    classesExcludedBeforeGround: { type: 'list', of: whole(0, 255), max: 256 }, thinned: flag, order: only(AREA_RECEIPT_RULES.order),
  }),
  source: record({ name: text(10_000), pointCount: whole(1), headFingerprint: nullable(text(1000)), sha256: nullable(digest), sha256Note: nullable(text(10_000)) }),
  read: record({ status: text(100), nodesRequired: count, nodesRead: count, problems: { type: 'list', of: text(10_000) } }),
  counts: record({ selected: count, withheldExcluded: count, sentToEstimator: whole(1), marginPoints: count, groundEligible: count, acceptedGround: count }),
  inputs: record({ xyz: digest, classes: digest, inside: digest }),
  result: record({ supportMask: digest, measuredCells: count, filledCells: count, heights: digest, heightTolerance: { type: 'number', min: AREA_HEIGHT_TOLERANCE, max: AREA_HEIGHT_TOLERANCE } }),
});

/** The fields of a receipt this version does not know, by path. The parser refuses an unknown setting. */
export function unknownFields({ settings: _known, ...rest }: AreaReceipt): string[] {
  const walk = (schema: ClosedSchema | undefined, value: unknown, at: string): string[] => {
    if (schema?.type !== 'record' || typeof value !== 'object' || value === null) return [];
    return Object.entries(value).flatMap(([key, v]) =>
      (Object.hasOwn(schema.fields, key) ? walk(schema.fields[key], v, `${at}${key}.`) : [`${at}${key.slice(0, 60)}`]));
  };
  return walk(SCHEMA, rest, '');
}

const near = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
const sameList = (a: readonly number[], b: readonly number[]): boolean => a.length === b.length && a.every((v, i) => v === b[i]);

/** The first field two parts of the receipt give different values for, or null. */
function contradiction(r: AreaReceipt): string | null {
  const { area, frame, units, grid, margin, selection, counts, result, settings: s } = r;
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of area.ring) {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  if (!sameList(area.bounds, [x0, y0, x1, y1])) return 'its bounds are not those of its outline';
  if (area.imported && area.imported.toEpsg !== frame.horizontalEpsg) return 'its boundary file was placed on another coordinate system than its scan has';
  if (area.imported && area.imported.fileVertices > area.ring.length) return 'its boundary file has more vertices than its outline';
  if (area.heightRange && area.heightRange[0] > area.heightRange[1]) return 'its height range runs downwards';

  const extent = s.gridExtent;
  if (!extent) return 'its settings give no grid extent';
  if (s.cellSizeM !== grid.cellSize) return 'its grid spacing is not the one in its settings';
  const [ox, oy] = frame.renderOrigin;
  if (!sameList(grid.origin, [extent.minH1 + ox, extent.minH2 + oy])) return 'its grid origin is not the one its settings give';
  if (grid.cols !== gridSpan(extent.maxH1 - extent.minH1, grid.cellSize) || grid.rows !== gridSpan(extent.maxH2 - extent.minH2, grid.cellSize)) {
    return 'its grid dimensions are not those its settings give';
  }
  const off = Math.max(...[[extent.minH1 + ox, x0], [extent.minH2 + oy, y0], [extent.maxH1 + ox, x1], [extent.maxH2 + oy, y1]].map(([a, b]) => Math.abs(a! - b!)));
  // The grid is wider than the outline by the edge tolerance, which a coarse coordinate step makes wider than a cell.
  if (off > grid.cellSize + selection.edgeTolerance) return 'its grid does not lie on its outline';
  if (!near(margin.distance, margin.cells * grid.cellSize)) return 'its margin distance is not its margin cells times its grid spacing';

  const stated: ReadonlyArray<readonly [string, unknown, unknown]> = [
    ['coordinate system', frame.horizontalCrs, s.crs ?? null],
    ['EPSG code', frame.horizontalEpsg, s.horizontalEpsg ?? null],
    ['vertical datum', frame.verticalDatum, s.verticalDatum ?? null],
    ['vertical EPSG code', frame.verticalEpsg, s.verticalEpsg ?? null],
    ['horizontal unit', units.horizontalToMetres, s.horizontalUnitToMetres ?? null],
    ['horizontal unit', units.horizontalKnown, s.horizontalScaleKnown === true],
    ['height unit', units.verticalToMetres, s.verticalUnitToMetres ?? null],
    ['height unit', units.verticalKnown, s.verticalScaleKnown === true],
    ['Withheld count', counts.withheldExcluded, s.withheldExcludedCount],
    ['rule for Withheld points', selection.withheld === 'excluded', s.withheldExcluded === true],
    ['read status', r.read.status !== 'complete', s.sampled === true],
  ];
  for (const [name, a, b] of stated) if (a !== b) return `its ${name} is not the one in its settings`;
  if (!sameList(selection.classesExcludedBeforeGround, s.excludeClasses ?? [])) return 'its excluded classes are not those in its settings';

  if (counts.sentToEstimator !== counts.selected - counts.withheldExcluded) return 'its point counts do not add up';
  // A partial read can come of a file whose own point total is wrong.
  if ((r.read.status === 'complete' && counts.selected > r.source.pointCount) || counts.groundEligible > counts.sentToEstimator || counts.acceptedGround > counts.groundEligible) return 'its point counts do not add up';
  // A point is inside the outline or in its margin, never both, so a whole read gives no more of them than the file holds.
  if (r.read.status === 'complete' && counts.selected + counts.marginPoints > r.source.pointCount) return 'its points inside and in the margin are more than its scan file holds';
  // Every counted point comes of a node that was read, and only needed nodes are read.
  if (r.read.nodesRead > r.read.nodesRequired) return 'it reads more nodes than it needs';
  if (r.read.nodesRead < 1 && counts.selected + counts.marginPoints > 0) return 'it counts points and no node read';
  if (result.measuredCells + result.filledCells > grid.cols * grid.rows) return 'it counts more cells than its grid holds';
  return null;
}

/** Why a receipt that contradicts itself is not repeated, or null. Expects a receipt `parseAreaReceipt` returned. */
export function receiptContradiction(receipt: AreaReceipt): string | null {
  const problem = contradiction(receipt);
  return problem && `This receipt cannot be repeated: ${problem}.`;
}

const refused = (code: string, detail: string): RunStop => ({ state: 'refused', code, detail });

/** Why this receipt cannot be repeated as a verified run, or null. Expects a receipt `parseAreaReceipt` returned. */
export function receiptPlanProblem(receipt: AreaReceipt): RunStop | null {
  const { settings, ...rest } = receipt;
  const shape = schemaProblem(SCHEMA, rest, 'receipt');
  if (shape) return refused('receipt.invalid', `This receipt cannot be repeated: ${shape}.`);
  const { read, selection, area: { imported } } = receipt;
  if (read.status !== 'complete' || read.nodesRead !== read.nodesRequired || read.problems.length > 0) {
    return refused('coverage.incomplete', 'This receipt records a read with parts of the scan missing, so there is no whole result to repeat.');
  }
  if (selection.edge !== 'included' || selection.withheld !== 'excluded' || selection.thinned
    || settings.withheldExcluded !== true || settings.residentOnly === true || settings.sampled === true || settings.isGeographic === true) {
    return refused('method.unsupported', 'This receipt selects or samples its points by a rule this build does not have.');
  }
  const rule = Object.entries(BOUNDARY_TRANSFORM) as Array<[keyof typeof BOUNDARY_TRANSFORM, number]>;
  if (imported && rule.some(([k, v]) => imported.transform[k] !== v)) {
    return refused('method.unsupported', 'This receipt places its boundary file on the scan\'s grid by a rule this build does not have.');
  }
  const problem = receiptContradiction(receipt);
  return problem ? refused('receipt.invalid', problem) : null;
}
