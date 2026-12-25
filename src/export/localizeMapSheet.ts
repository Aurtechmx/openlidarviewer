/**
 * localizeMapSheet.ts: the contour map sheet's words and numbers in the export
 * language, through the localizer the sheets share.
 */
import { MAP_SHEET_TEXT, type MapSheetKey } from '../i18n/deliverables/mapSheet';
import { ENGLISH, type ExportLocale } from '../i18n/exportLocale';
import { generatedFrom } from '../i18n/generatedText';
import { fill } from '../i18n/message';
import type { AnalysedArea } from '../terrain/export/analysedBasis';
import { areaBasisIn } from '../terrain/export/localizeAreaBasis';
import { SHEET_TEXT_COLUMN, sheetLocalizer, type SheetWords } from './localizeSheet';

export interface MapSheetWords extends SheetWords<MapSheetKey> {
  /** True when the sheet is not in English, so its boxes must make room for longer words. */
  readonly translated: boolean;
  /** A title or note the app made, in the export language; text the user typed as typed. */
  made(text: string): string;
  /** A measurement's figure: clauses joined by middle dots, each with its own row or figures alone. */
  value(text: string): string;
  /** The "Analysed basis" line. A run read inside `area` is written from that record, any other from its rows. */
  basis(line: string, area: AnalysedArea | undefined): string;
}

const words = sheetLocalizer<MapSheetKey>(MAP_SHEET_TEXT, { unverified: 'vUnverified' });

export function mapSheetWords(locale: ExportLocale = ENGLISH, onMiss?: (text: string) => void): MapSheetWords {
  const w = words(locale, onMiss);
  return {
    ...w,
    translated: locale.lang !== 'en',
    made: (text) => {
      const g = locale.lang === 'en' && locale.numberStyle === 'point' ? null : generatedFrom(text);
      if (!g) return text;
      if (g.interval === undefined) return g.base ? w.say('genTitle', { u_base: g.base }) : w.say('genTitleBare');
      return w.say('genNotes', { u_base: g.base, t_interval: g.interval, u_crs: g.crs ?? w.say('genNoCrs') });
    },
    value: (text) => text.split(/((?<!\s)\s+·\s+)/).map((part, i) => (i % 2 === 1 ? part : w.translate(part))).join(''),
    basis: (line, area) => (area
      ? fill(MAP_SHEET_TEXT.basis[SHEET_TEXT_COLUMN[locale.lang]], { t_basis: areaBasisIn(area, w) }, 'basis')
      : w.translate(`Analysed basis: ${line}`)),
  };
}
