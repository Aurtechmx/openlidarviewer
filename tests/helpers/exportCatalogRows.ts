/**
 * Every phrase of the export-language catalogs as one list of rows: English
 * first, then Spanish, Portuguese, French and German, with where it came from.
 */
import { MAP_SHEET_TEXT } from '../../src/i18n/deliverables/mapSheet';
import { REPORT_SERIES_TEXT } from '../../src/i18n/deliverables/reportSeries';
import { PROFILE_SHEET_TEXT } from '../../src/i18n/deliverables/profileSheet';
import { TERRAIN_REPORT_TEXT, CRS_SOURCE_FROM } from '../../src/i18n/deliverables/terrainReport';
import { DRAINAGE_SHEET_ROWS } from '../../src/i18n/deliverables/drainageSheet';
import { SUPPORT_CAPTION_TEXT } from '../../src/i18n/deliverables/supportCaptions';
import { FLOOR_PLAN_TEXT } from '../../src/i18n/deliverables/floorPlan';
import { SPACE_REPORT_TEXT } from '../../src/i18n/deliverables/spaceReport';
import { STUDIO_CARD_TEXT } from '../../src/i18n/deliverables/studioCard';

export const TRANSLATED = ['es', 'pt', 'fr', 'de'] as const;
export type Translated = typeof TRANSLATED[number];

export interface CatalogRow {
  readonly catalog: string;
  readonly key: string;
  readonly en: string;
  readonly t: Readonly<Record<Translated, string | undefined>>;
}

type Tuple = readonly [string, string, string, string, string];

function fromTuples(catalog: string, rows: Readonly<Record<string, Tuple>> | readonly Tuple[]): CatalogRow[] {
  return Object.entries(rows).map(([key, r]) => ({ catalog, key, en: r[0], t: { es: r[1], pt: r[2], fr: r[3], de: r[4] } }));
}

function fromLanguages(catalog: string, byLang: Readonly<Record<string, Readonly<Record<string, unknown>>>>): CatalogRow[] {
  const out: CatalogRow[] = [];
  for (const [key, en] of Object.entries(byLang.en)) {
    if (typeof en !== 'string') continue;
    const pick = (l: Translated): string | undefined => {
      const v = byLang[l]?.[key];
      return typeof v === 'string' ? v : undefined;
    };
    out.push({ catalog, key, en, t: { es: pick('es'), pt: pick('pt'), fr: pick('fr'), de: pick('de') } });
  }
  return out;
}

export function exportCatalogRows(): CatalogRow[] {
  return [
    ...fromTuples('mapSheet', MAP_SHEET_TEXT as unknown as Record<string, Tuple>),
    ...fromTuples('reportSeries', REPORT_SERIES_TEXT as unknown as Record<string, Tuple>),
    ...fromTuples('profileSheet', PROFILE_SHEET_TEXT as unknown as Record<string, Tuple>),
    ...fromTuples('terrainReport', TERRAIN_REPORT_TEXT as unknown as Record<string, Tuple>),
    ...fromTuples('terrainReport.crsSource', CRS_SOURCE_FROM as unknown as Record<string, Tuple>),
    ...fromTuples('drainageSheet', DRAINAGE_SHEET_ROWS as unknown as Tuple[]),
    ...fromTuples('supportCaptions', SUPPORT_CAPTION_TEXT as unknown as Record<string, Tuple>),
    ...fromLanguages('floorPlan', FLOOR_PLAN_TEXT as unknown as Record<string, Record<string, unknown>>),
    ...fromLanguages('spaceReport', SPACE_REPORT_TEXT as unknown as Record<string, Record<string, unknown>>),
    ...fromLanguages('studioCard', STUDIO_CARD_TEXT as unknown as Record<string, Record<string, unknown>>),
  ];
}
