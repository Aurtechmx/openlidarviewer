/**
 * Quality checks over every export-language catalog: Spanish, Portuguese,
 * French and German. Each phrase is translated, differs from its English
 * source unless the shared word is listed below, keeps the same placeholders
 * and units, and uses the glossary's words. Numbers follow each language's
 * usual style.
 */
import { describe, expect, it } from 'vitest';
import { exportCatalogRows, TRANSLATED, type CatalogRow } from './helpers/exportCatalogRows';
import { EXPORT_GLOSSARY } from './helpers/exportGlossary';
import { EXPORT_LANGUAGES, languageInfo } from '../src/i18n/languages';
import { fixed, grouped, restyleNumbers } from '../src/i18n/numberStyle';

const ROWS = exportCatalogRows();

/**
 * Text a translation may share with English: units, symbols, codes, names,
 * placeholders and punctuation, and words spelled the same in that language.
 */
const SHARED_WORDS: Readonly<Record<string, readonly string[]>> = {
  es: ['Horizontal', 'local', 'No', 'Software', 'Vertical', 'compatible', 'probable', 'vertical', 'no', 'streaming', 'opaque'],
  pt: ['Horizontal', 'local', 'Software', 'Vertical', 'probable', 'vertical', 'streaming', 'opaque'],
  fr: [
    'A3 portrait', 'A4 portrait', 'Letter portrait', 'Annotations', 'Classification', 'Client', 'Convention', 'Date',
    'Dense', 'Description', 'Dimensions', 'Document', 'Note', 'Notes', 'Plan', 'Points', 'Position', 'Provenance', 'Relief',
    'Scan', 'Source', 'Station', 'Style', 'Surface', 'Type', 'Validation', 'Verdict', 'Vertical', 'compatible', 'vertical',
    'probable', 'streaming', 'opaque', 'points', 'portrait',
  ],
  de: ['Build', 'Interpretation', 'Manifest', 'Relief', 'Revision', 'Scan', 'Software', 'Station', 'Status', 'Zone', 'streaming', 'opaque'],
};

/** Strip what any language shares: placeholders, figures, units, symbols, codes. */
function wordsOf(s: string): string {
  return s
    .replace(/\bUS ft\b/g, ' ')
    .replace(/\{[A-Za-z_0-9]+\}/g, '')
    .replace(/\bA[345]\b|pts\/m²|mm\/h|m²/g, '')
    .replace(/\b(m|km|ft|ha|USGS|RMSE|N|X|Y|Z|C)\b/g, '')
    .replace(/[\s\d.,;:()%≈×·/@>=<+-]+/g, ' ')
    .trim();
}

/** Rows left in English on purpose: the label of a report that fell back to English. */
const ENGLISH_BY_DESIGN = new Set(['terrainReport.X_languageFallback']);

function sharedAllowed(row: CatalogRow, lang: string): boolean {
  if (ENGLISH_BY_DESIGN.has(`${row.catalog}.${row.key}`)) return true;
  const words = wordsOf(row.en);
  if (words === '') return true;
  const allowed = SHARED_WORDS[lang] ?? [];
  return words.split(/\s+/).every((w) => allowed.some((a) => a.split(/\s+/).includes(w))) || allowed.includes(words);
}

const placeholders = (s: string): string => (s.match(/\{[A-Za-z_0-9]+\}/g) ?? []).sort().join(',');
/** A unit after a figure or a placeholder; density and square feet in either spelling. */
const UNIT = /(?:\d|\})[\s-]?(pts\/m²|mm\/h|m²|ft²|km|ft|ha|m|%)(?![\p{L}²])/gu;
const units = (s: string): string =>
  [...`0 ${s}`.replace(/Pkt\.\/m²/g, 'pts/m²').replace(/\bsq ft\b/g, '0 ft²').matchAll(UNIT)].map((m) => m[1]).sort().join(',');

describe('export-language catalogs', () => {
  it('cover every phrase in every language', () => {
    expect(ROWS.length).toBeGreaterThan(1000);
    const missing = ROWS.flatMap((r) => TRANSLATED.filter((l) => !r.t[l]?.trim()).map((l) => `${r.catalog}.${r.key} ${l}`));
    expect(missing).toEqual([]);
  });

  it('translate every phrase unless the shared text is listed', () => {
    const same = ROWS.flatMap((r) => TRANSLATED.filter((l) => r.t[l] === r.en && !sharedAllowed(r, l)).map((l) => `${r.catalog}.${r.key} ${l}: ${r.en}`));
    expect(same).toEqual([]);
  });

  it('keep every placeholder', () => {
    const bad = ROWS.flatMap((r) => TRANSLATED.filter((l) => placeholders(r.t[l] ?? '') !== placeholders(r.en)).map((l) => `${r.catalog}.${r.key} ${l}`));
    expect(bad).toEqual([]);
  });

  it('keep every unit', () => {
    const bad = ROWS.flatMap((r) => TRANSLATED.filter((l) => units(r.t[l] ?? '') !== units(r.en)).map((l) => `${r.catalog}.${r.key} ${l}: ${units(r.en)} / ${units(r.t[l] ?? '')}`));
    expect(bad).toEqual([]);
  });

  it('use the glossary words for each term', () => {
    const bad: string[] = [];
    for (const term of EXPORT_GLOSSARY) {
      for (const r of ROWS) {
        if (!term.en.test(r.en)) continue;
        for (const l of TRANSLATED) {
          const v = (r.t[l] ?? '').toLowerCase();
          if (!term[l].some((w) => v.includes(w.toLowerCase()))) bad.push(`${term.en} ${l} ${r.catalog}.${r.key}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it('carry no review status on any language', () => {
    for (const l of EXPORT_LANGUAGES) expect(Object.keys(l), l.id).not.toContain('reviewed');
  });
});

describe('number style of each export language', () => {
  it('starts Mexican Spanish on a point and the others on a comma', () => {
    expect(TRANSLATED.map((l) => languageInfo(l).numberStyle)).toEqual(['point', 'comma', 'comma', 'comma']);
  });

  it('writes figures in that style', () => {
    const write = (l: string) => {
      const style = languageInfo(l).numberStyle;
      return [fixed(style, 1234.5, 2), grouped(style, 1234567), restyleNumbers('1,234.5 m', style)];
    };
    expect(write('es')).toEqual(['1234.50', '1,234,567', '1,234.5 m']);
    for (const l of ['pt', 'fr', 'de']) expect(write(l), l).toEqual(['1234,50', '1 234 567', '1 234,5 m']);
  });

  it('tags each language with its region', () => {
    expect(TRANSLATED.map((l) => languageInfo(l).tag)).toEqual(['es-MX', 'pt-BR', 'fr-FR', 'de-DE']);
  });
});
