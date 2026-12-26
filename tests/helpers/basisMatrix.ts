/**
 * basisMatrix.ts: one analysed basis per form the basis line can take, with
 * and without a clip box on either side, every form of an area read from the
 * file, and every up axis a run can record, shared by the report and map sheet
 * language tests.
 */
import { CLIP_AREA_NAME, type AnalysedArea, type AnalysedBasis, type AnalysedClip } from '../../src/terrain/export/analysedBasis';
import { BOUNDARY_TRANSFORM } from '../../src/geo/utmRing';

const CLIPS: ReadonlyArray<AnalysedClip | undefined> = [
  undefined,
  { kept: 400, total: 1000, mode: 'keep-inside' },
  { kept: 400, total: 1000, mode: 'keep-outside' },
];

export const BASIS_MATRIX: AnalysedBasis[] = (['full', 'partial', 'resident-only', 'sampled'] as const).flatMap((coverage) =>
  [null, 90_000].flatMap((declaredPointCount) =>
    [undefined, 4000].flatMap((residentPointCount) =>
      [null, 6].flatMap((loadStride) =>
        CLIPS.map((clip) => ({
          analysedPointCount: 1200, declaredPointCount, coverage, loadStride,
          ...(residentPointCount ? { residentPointCount } : {}),
          ...(clip ? { clip } : {}),
        }))))));

/** What the file reader says of a part it could not read; a document copies it. */
export const READ_FAULTS = ['node 3-1-2-0 could not be read: HTTP 503', 'hierarchy page 2-0-0-0 came back short', 'node 4-2-4-0 could not be read: HTTP 503'];

const area = (over: Partial<AnalysedArea> = {}): AnalysedArea => ({
  name: 'Area 1', polygon: [[0, 0], [10, 0], [10, 10]], pointsInside: 12_345, pointsUsed: 12_000, withheldExcluded: 0,
  marginPoints: 4321, marginCells: 24, marginDistance: 24, source: { name: 'site.copc.laz', digest: null, pointCount: 90_000 },
  bounds: [0, 0, 10, 10], pastSource: false, excludedClasses: [7, 18], edgeTolerance: 0.001, gridOrigin: [0, 0], cellSize: 1,
  nodesRequired: 12, nodesRead: 12, complete: true, problems: [], ...over,
});
const box = (over: Partial<AnalysedArea> = {}): AnalysedArea => area({ name: CLIP_AREA_NAME, heightRange: [12.5, 1234.567], ...over });

/** Every form of an area read from the file: a drawn polygon, a boundary file and the clip box. */
export const AREAS: Readonly<Record<string, AnalysedArea>> = {
  drawn: area(),
  drawnWithheld: area({ withheldExcluded: 345 }),
  drawnEveryClass: area({ excludedClasses: [] }),
  drawnPastScan: area({ pastSource: true }),
  drawnPart: area({ complete: false, nodesRead: 11, problems: READ_FAULTS.slice(0, 1) }),
  drawnParts: area({ complete: false, nodesRead: 9, problems: READ_FAULTS, pastSource: true, withheldExcluded: 345 }),
  drawnHeights: area({ heightRange: [12.5, 1234.567] }),
  boundary: area({ name: 'Parcel 7', imported: { geometrySha256: 'c3'.repeat(32), from: 'WGS 84 longitude and latitude (OGC:CRS84)', toEpsg: 6345, fileVertices: 3, transform: BOUNDARY_TRANSFORM } }),
  clipBox: box(),
  clipBoxPastScan: box({ pastSource: true }),
  clipBoxPart: box({ complete: false, nodesRead: 11, problems: READ_FAULTS.slice(0, 1) }),
  clipBoxParts: box({ complete: false, nodesRead: 9, problems: READ_FAULTS, pastSource: true }),
};

/** Every up axis a run can record, with what settled it. */
export const UP_AXES = (['z', 'y'] as const).flatMap((up) => (['specification', 'crs', 'detected'] as const).map((basis) => ({ up, basis })));
