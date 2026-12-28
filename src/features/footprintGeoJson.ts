/**
 * footprintGeoJson.ts — export building footprints as RFC 7946 GeoJSON.
 *
 * Each footprint's traced ring becomes a Polygon feature carrying its area,
 * centroid and, honestly, its DERIVED status: these are candidates extracted
 * from classified points, not surveyed building outlines, and the property set
 * says so.
 *
 * Coordinates are WGS 84 longitude/latitude, which is what RFC 7946 means, and
 * there is no `crs` member because the RFC removed it. This used to write the
 * ring's RENDER-LOCAL coordinates while a `metadata.crs` declared them to be in
 * the source projected frame. They were neither: extraction runs on the
 * recentred buffer, so a UTM scan exported a building at coordinates near the
 * grid origin labelled as easting/northing, and a reader placed it hundreds of
 * kilometres from the site. The caller reprojects, and refuses when it cannot —
 * the same rule the contour writer and the scan-footprint KML already follow.
 * Pure, no IO.
 */

import type { Pt2 } from './footprintTrace';
import type { WithheldReadCounts } from '../science/withheldCounts';

export interface FootprintFeatureInput {
  /**
   * Closed outer ring in WGS 84 lon/lat (first vertex not repeated). The caller
   * converts; passing render-local or projected points here writes a file whose
   * coordinates do not mean what the format says they mean.
   */
  readonly ring: readonly Pt2[];
  /** Cell-count area in the source frame's own unit squared. Always present. */
  readonly areaSource: number;
  /**
   * The same area in m², or null when the source's linear unit is not known.
   *
   * Callers used to collapse these two with `areaM2 ?? areaSource`, which wrote
   * a foot-unit magnitude into a property named for metres, in a file that
   * leaves the application. A reader cannot tell that apart from a real m²
   * value, so the metric property is omitted entirely when it is not known.
   */
  readonly areaM2: number | null;
  /** Side of the grid cells the area counts, in the source frame's own unit. */
  readonly cellSizeSource: number;
  /** The same side in metres, or null when the source's linear unit is not known. */
  readonly cellSizeM: number | null;
  readonly centroidX: number;
  readonly centroidY: number;
  /** Optional stable id for the footprint. */
  readonly id?: string | number;
}

export interface FootprintGeoJsonOptions {
  /**
   * Source CRS label (e.g. "EPSG:3301"), recorded as provenance ONLY — the
   * coordinates are lon/lat. RFC 7946 removed the `crs` member precisely so a
   * reader never has to ask which frame a position is in, so this must never
   * be written back as one.
   */
  readonly sourceCrsLabel?: string | null;
  /** Method/version stamp for the extraction. */
  readonly method?: string;
  /**
   * Building and wire points read, with the Withheld exclusion. Recorded in
   * the collection metadata only when a Withheld point was left out.
   */
  readonly withheld?: WithheldReadCounts;
  /**
   * The lon/lat mapper's datum caveat when the source is not exact WGS 84
   * (NAD83, ETRS89, GDA94, GDA2020, NZGD2000, RGF93). The note then states the
   * approximation instead of WGS 84.
   */
  readonly datumCaveat?: string | null;
}

/** Shoelace area of a closed ring; positive when counter-clockwise. */
function signedClosedRingArea(ring: readonly number[][]): number {
  let a = 0;
  for (let i = 0; i + 1 < ring.length; i++) a += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  return a / 2;
}

/**
 * Build a GeoJSON FeatureCollection from footprints. A ring with fewer than
 * three vertices is skipped (not a polygon). Rings are closed on output (RFC
 * 7946 requires the first and last position to coincide).
 */
export function footprintsToGeoJson(
  footprints: readonly FootprintFeatureInput[],
  options: FootprintGeoJsonOptions = {},
): {
  type: 'FeatureCollection';
  metadata: {
    extractedFromCrs?: string;
    product: string;
    note: string;
    datumCaveat?: string;
    withheld?: WithheldReadCounts;
  };
  features: Array<Record<string, unknown>>;
} {
  const features = footprints
    .filter((f) => f.ring.length >= 3)
    .map((f, i) => {
      const coords = f.ring.map((p) => [p.x, p.y]);
      // Close the ring per RFC 7946 §3.1.6.
      const first = coords[0], last = coords[coords.length - 1];
      if (first[0] !== last[0] || first[1] !== last[1]) coords.push([first[0], first[1]]);
      // RFC 7946 §3.1.6: an exterior ring is counter-clockwise.
      if (signedClosedRingArea(coords) < 0) coords.reverse();
      return {
        type: 'Feature',
        id: f.id ?? i,
        geometry: { type: 'Polygon', coordinates: [coords] },
        properties: {
          areaSource: round(f.areaSource, 3),
          // Present only when the linear unit is known. See FootprintFeatureInput.
          ...(f.areaM2 == null ? {} : { areaM2: round(f.areaM2, 3) }),
          cellSizeSource: round(f.cellSizeSource, 6),
          ...(f.cellSizeM == null ? {} : { cellSizeM: round(f.cellSizeM, 6) }),
          // Degrees, written with the digits of the ring.
          centroidX: f.centroidX,
          centroidY: f.centroidY,
          // Honesty: what this feature actually is.
          source: 'derived',
          featureType: 'building-footprint-candidate',
          method: options.method ?? 'occupancy-connected-components',
        },
      };
    });
  return {
    type: 'FeatureCollection',
    metadata: {
      // Provenance, not a coordinate declaration: which frame the footprints
      // were EXTRACTED in, before reprojection.
      ...(options.sourceCrsLabel ? { extractedFromCrs: options.sourceCrsLabel } : {}),
      product: 'building-footprint-candidates',
      note: 'Derived footprint candidates from classified building points; not surveyed outlines. '
        + 'An area counts whole grid cells, so it can be far from the true area when a footprint is only a few cells wide; '
        + 'cellSizeSource is the side of a cell in source units and cellSizeM, where the unit is known, in metres. '
        + (options.datumCaveat
          ? 'Coordinates are longitude/latitude from a source datum other than WGS 84, so they are approximate; '
            + 'datumCaveat names the datum transformation applied, if any, and by how much.'
          : 'Coordinates are WGS 84 longitude/latitude per RFC 7946.'),
      ...(options.datumCaveat ? { datumCaveat: options.datumCaveat } : {}),
      ...(options.withheld && typeof options.withheld.withheldExcluded === 'number' && options.withheld.withheldExcluded > 0
        ? { withheld: { ...options.withheld } }
        : {}),
    },
    features,
  };
}

function round(v: number, dp: number): number {
  const f = 10 ** dp;
  return Math.round(v * f) / f;
}
