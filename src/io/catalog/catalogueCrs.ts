/**
 * catalogueCrs.ts — the coordinate system a catalogue source's product
 * specification states, for tiles that carry no CRS record of their own.
 *
 * swissSURFACE3D tiles are published without a WKT VLR or EVLR (the header
 * sets the WKT bit but no record follows), so the file alone cannot be placed
 * on a map. swisstopo's product page states one frame for the whole product,
 * LV95 / LN02, and this table carries that statement for the curated record
 * it applies to. The tests hold each entry's URL and horizontal EPSG to the
 * record's `streamUrl` and `nativeEpsg`.
 *
 * The Slovenian GURS CLSS tile has no CRS record either. The FLAI collection
 * catalogue lists EPSG:3794 for it and states no height reference, so its
 * entry is horizontal only and the vertical datum stays unknown.
 *
 * The assertion is labelled, never silent: it resolves to the `catalog-tile`
 * CRS source with its label, so the Inspector, the state strip and export
 * provenance all name it. A CRS the file carries and a CRS the user sets both
 * take precedence.
 *
 * Kept apart from `curatedLocations.ts`, and importing nothing at runtime, so
 * it loads with the streaming chunk rather than the entry chunk.
 */

import { canonicalSource } from '../../model/sourceCredit';
import type { CrsInfo } from '../crs';

export interface CatalogueCrsAssertion {
  /** The curated record (`CURATED_LOCATIONS`) this frame belongs to. */
  readonly id: string;
  readonly horizontalEpsg: number;
  /** Absent when the source states no height reference: the vertical datum stays unknown. */
  readonly verticalEpsg?: number;
  readonly verticalDatum?: string;
  /** CRS name and horizontal datum as the publisher writes them. */
  readonly name: string;
  readonly horizontalDatum: string;
  /** Names the assertion wherever the CRS source is shown. */
  readonly label: string;
  /** The product page the frame was read from. */
  readonly specUrl: string;
}

/** Curated stream URL → the frame its product specification states. */
export const CATALOGUE_CRS_ASSERTIONS: Readonly<Record<string, CatalogueCrsAssertion>> = {
  'https://open-lidar-data.s3.eu-central-1.amazonaws.com/data/CH/Swiss_federal_authorities/swisssurface3d_2022/copc/2485_1109.copc.laz': {
    id: 'flai-ch-swisssurface3d-2022',
    horizontalEpsg: 2056,
    verticalEpsg: 5728,
    verticalDatum: 'LN02 height',
    name: 'CH1903+ / LV95',
    horizontalDatum: 'CH1903+',
    label: 'swisstopo LV95',
    specUrl: 'https://www.swisstopo.admin.ch/en/height-model-swisssurface3d',
  },
  'https://open-lidar-data.s3.eu-central-1.amazonaws.com/data/SI/GURS/CLSS_2023/copc/GKOT_433_100.copc.laz': {
    id: 'flai-si-clss-2023',
    horizontalEpsg: 3794,
    name: 'Slovenia 1996 / Slovene National Grid',
    horizontalDatum: 'Slovenia Geodetic Datum 1996',
    label: 'FLAI catalog D96/TM',
    specUrl: 'https://github.com/flai-ai/open-lidar-data',
  },
  'https://open-lidar-data.s3.eu-central-1.amazonaws.com/data/SI/GURS/CLSS_2023/copc/GKOT_462_101.copc.laz': {
    id: 'flai-si-clss-2023-ljubljana',
    horizontalEpsg: 3794,
    name: 'Slovenia 1996 / Slovene National Grid',
    horizontalDatum: 'Slovenia Geodetic Datum 1996',
    label: 'FLAI catalog D96/TM',
    specUrl: 'https://github.com/flai-ai/open-lidar-data',
  },
};

/** The folder of a COPC tile address, or null for any other address. */
function copcFolder(key: string): string | null {
  return /^(https?:\/\/[^?#]*\/)[^/?#]+\.copc\.laz$/i.exec(key)?.[1] ?? null;
}

/** The assertion of a curated COPC tile in the same folder: another tile of the same product. */
function sameProductTile(key: string): CatalogueCrsAssertion | undefined {
  const folder = copcFolder(key);
  if (folder === null) return undefined;
  const hit = Object.keys(CATALOGUE_CRS_ASSERTIONS).find((u) => copcFolder(u) === folder);
  return hit === undefined ? undefined : CATALOGUE_CRS_ASSERTIONS[hit];
}

/**
 * The asserted CRS for a curated stream URL, or for another COPC tile in the
 * same folder, or null when the URL carries no
 * assertion. Projected, metres on both axes.
 */
export function catalogueCrsFor(url: string): CrsInfo | null {
  // The same tile with any query, a signature or an object version included.
  const key = canonicalSource(url).replace(/\?.*$/, '');
  const a = Object.hasOwn(CATALOGUE_CRS_ASSERTIONS, key) ? CATALOGUE_CRS_ASSERTIONS[key] : sameProductTile(key);
  if (!a) return null;
  return {
    source: 'epsg',
    name: a.name,
    epsg: a.horizontalEpsg,
    linearUnit: 'metre',
    linearUnitToMetres: 1,
    isGeographic: false,
    ...(a.verticalEpsg != null
      ? { verticalEpsg: a.verticalEpsg, verticalDatum: a.verticalDatum, verticalLinearUnit: 'metre' as const, verticalUnitToMetres: 1 }
      : {}),
    horizontalDatum: a.horizontalDatum,
    catalogue: a.label,
  };
}
