/**
 * importedBoundary.ts: a boundary from a file, on the grid of the open scan.
 *
 * The outline is checked as the file gives it, projected to the scan's WGS 84
 * UTM zone, and checked again on the grid. Only EPSG 32601 to 32660 and 32701
 * to 32760 are read: another datum would need a shift this module does not
 * make, and would place the boundary up to metres away.
 *
 * Pure: no DOM, no I/O.
 */
import type { AnalysisBoundary, BoundaryRefusal } from '../io/analysisBoundary';
import { collectWktNodes, parseWkt, wktNodeName } from '../io/wktParser';
import { decodeUtmEpsg } from '../geo/UtmConverter';
import { projectRingToUtm, type ImportedOutline, type UtmGrid } from '../geo/utmRing';
import { describeValidity, firstConflictingEdges, validatePolygon } from '../render/measure/polygonHygiene';

export interface ProjectedBoundary {
  readonly label: string;
  /** Open outline in the scan's source coordinates, metres. */
  readonly ring: ReadonlyArray<readonly [number, number]>;
  readonly imported: ImportedOutline;
}

/** The WGS 84 UTM zone an EPSG code names, or null for any other system. */
export function wgs84UtmGrid(epsg: number | undefined): UtmGrid | null {
  return epsg !== undefined && ((epsg >= 32601 && epsg <= 32660) || (epsg >= 32701 && epsg <= 32760)) ? decodeUtmEpsg(epsg) : null;
}

/** Whether a horizontal datum name is WGS 84, in OGC or Esri spelling. An absent name leaves the EPSG code to state it. */
export const isWgs84Datum = (name: string | undefined): boolean =>
  name === undefined || (/^(WGS *(19)?84|World Geodetic System 1984)\b(?!.*sphere)/i.test(plainDatum(name)));

const plainDatum = (name: string): string => name.replaceAll('_', ' ').trim().replace(/^(GCS|D) /i, '');
const UNNAMED = /^(unknown|unnamed|undefined|not specified|user[ -]defined)\b/i;
const BASED_ON_ANOTHER = /^.*\bbased on (?!WGS *(19)?84\b)/i;
/** Names that state no datum. "Unknown based on GRS80 ellipsoid" does state something, and it is not WGS 84. */
function statesNoDatum(name: string): boolean {
  const plain = plainDatum(name);
  return plain === '' || (UNNAMED.test(plain) && !BASED_ON_ANOTHER.test(plain));
}

/**
 * The first datum name in a scan's coordinate system that is not WGS 84, or
 * null. The base system's name and the datum's own name are both read, since a
 * file can leave either one unnamed or let them disagree.
 */
export function otherDatum(crs: { readonly horizontalDatum?: string; readonly wkt?: string } | null): string | null {
  const root = crs?.wkt ? parseWkt(crs.wkt) : null;
  const frame = root && collectWktNodes(root).find((node) => /^(DATUM|GEODETICDATUM|TRF|ENSEMBLE)$/.test(node.keyword));
  return [crs?.horizontalDatum, frame ? wktNodeName(frame) : undefined]
    .find((name) => name !== undefined && !statesNoDatum(name) && !isWgs84Datum(name)) ?? null;
}

/** What is wrong with an outline, or null. Checked relative to its first vertex, so a large origin costs no precision. */
function outlineProblem(ring: ReadonlyArray<readonly [number, number]>, subject: string, where: string): string | null {
  const [x0, y0] = ring[0]!;
  const local = ring.map(([x, y]) => ({ x: x - x0, y: y - y0 }));
  const { validity } = validatePolygon(local);
  if (validity === 'ok') return null;
  const pair = validity === 'self-intersecting' ? firstConflictingEdges(local) : null;
  if (!pair) return `${subject} cannot be used${where}: ${describeValidity(validity)}`;
  const edge = (i: number): string => `the edge from vertex ${i + 1} to vertex ${((i + 1) % ring.length) + 1}`;
  return `${subject} crosses or touches itself${where}: ${edge(pair[0])} meets ${edge(pair[1])}.`;
}

/** Place a boundary on the grid `epsg` names, or say why it cannot be. */
export function projectBoundary(b: AnalysisBoundary, epsg: number): ProjectedBoundary | BoundaryRefusal {
  const grid = wgs84UtmGrid(epsg);
  if (!grid) return { code: 'frame.unsupported', refusal: `EPSG:${epsg} is not a WGS 84 UTM zone.` };
  const asWritten = outlineProblem(b.ring, b.subject, '');
  if (asWritten) return { code: 'geometry.invalid', refusal: asWritten };
  const projected = projectRingToUtm(b.ring, grid);
  if ('refusal' in projected) return projected;
  const onGrid = outlineProblem(projected.ring, b.subject, ' on the scan\'s grid, where long edges have added vertices');
  if (onGrid) return { code: 'geometry.invalid', refusal: onGrid };
  return {
    label: b.label,
    ring: projected.ring,
    imported: {
      geometrySha256: b.geometrySha256,
      from: 'WGS 84 longitude and latitude (OGC:CRS84)',
      toEpsg: epsg,
      fileVertices: b.ring.length,
      transform: projected.transform,
    },
  };
}
