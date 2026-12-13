/**
 * watershedStrings.test.ts: the catalog of the watershed study in every
 * language of the drainage sheet, its number formatting and its compass words.
 */
import { describe, expect, it } from 'vitest';
import {
  CATALOG,
  FIXED_NUMBER_KEYS,
  compassOf,
  formatArea,
  formatNumber,
  t,
  type StringKey,
} from '../src/simulation/flowPulse/watershed/watershedStrings';

const keys = Object.keys(CATALOG.en) as StringKey[];
const LANGS = ['en', 'es', 'pt', 'fr', 'de'] as const;
const FORBIDDEN = /validated|certified|design flow|survey-grade|validad|certificad|caudal de diseño|vazão de projeto|débit de projet|Bemessungsabfluss|validé|validiert|certifi|zertifiz|—/i;

describe('watershed catalog', () => {
  it('has the five export languages', () => {
    expect(Object.keys(CATALOG).sort()).toEqual([...LANGS].sort());
  });

  it('has every key in every language', () => {
    expect(keys.length).toBeGreaterThan(50);
    for (const lang of LANGS) {
      expect(Object.keys(CATALOG[lang]).sort(), lang).toEqual([...keys].sort());
      for (const k of keys) expect(CATALOG[lang][k].trim().length, `${lang}:${k}`).toBeGreaterThan(0);
    }
  });

  it('uses the same parameters in every language', () => {
    const params = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const lang of LANGS) for (const k of keys) expect(params(CATALOG[lang][k]), `${lang}:${k}`).toEqual(params(CATALOG.en[k]));
  });

  it('never emits a number in a template that is not a parameter', () => {
    for (const lang of LANGS) {
      for (const k of keys) {
        if (FIXED_NUMBER_KEYS.has(k)) continue;
        const names = [...CATALOG[lang][k].matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
        const params: Record<string, string> = {};
        names.forEach((n) => { params[n] = 'PARAM'; });
        const out = t(lang, k, params);
        expect(out, `${lang}:${k}`).not.toMatch(/\d/);
        expect(out, `${lang}:${k}`).not.toMatch(/\{\w+\}/);
      }
    }
  });

  it('keeps certainty and design language and em dashes out of every string', () => {
    for (const lang of LANGS) {
      for (const k of keys) expect(CATALOG[lang][k], `${lang}:${k}`).not.toMatch(FORBIDDEN);
    }
  });

  it('says a culvert or pipe may pass here on the check-on-site text', () => {
    expect(t('en', 'checkOnSite.body', { area: 'A', depth: 'D' })).toContain('a culvert or pipe may pass here');
    expect(t('es', 'checkOnSite.body', { area: 'A', depth: 'D' })).toMatch(/alcantarilla o tubo/);
  });

  it('throws on a missing parameter', () => {
    expect(() => t('en', 'checkOnSite.body', {})).toThrow();
  });

  it('counts the small watersheds on the cover beside the large ones', () => {
    expect(t('en', 'cover.counts', { watersheds: 20, share: 1, minor: 132, catchments: 0 }))
      .toBe('Watersheds over 1 % of the area: 20; smaller: 132 · studied catchments: 0');
  });

  it('labels the verdicts', () => {
    expect([t('en', 'verdict.supported'), t('en', 'verdict.limited'), t('en', 'verdict.not-supported')])
      .toEqual(['Supported', 'Limited', 'Not supported']);
    expect([t('es', 'verdict.supported'), t('es', 'verdict.limited'), t('es', 'verdict.not-supported')])
      .toEqual(['Respaldado', 'Limitado', 'Sin respaldo']);
  });
});

describe('formatNumber', () => {
  it('formats 2067.4 as "2 067,4" in the comma style and "2,067.4" in the point style', () => {
    expect(formatNumber('comma', 2067.4, 1)).toBe('2 067,4');
    expect(formatNumber('point', 2067.4, 1)).toBe('2,067.4');
  });
  it('rounds and keeps small numbers ungrouped', () => {
    expect(formatNumber('comma', 0.031, 3)).toBe('0,031');
    expect(formatNumber('point', 412, 0)).toBe('412');
    expect(formatNumber('point', -1234567.891, 2)).toBe('-1,234,567.89');
  });
});

describe('formatArea', () => {
  it('uses hectares above 1 ha and square metres below', () => {
    expect(formatArea('point', 48_200)).toBe('4.82\u00a0ha');
    expect(formatArea('comma', 48_200)).toBe('4,82\u00a0ha');
    expect(formatArea('point', 310)).toBe('310\u00a0m²');
    expect(formatArea('comma', 4_310, 'minimum')).toBe('≥ 4\u00a0310\u00a0m²');
  });
});

describe('compassOf', () => {
  it('names eight points with north up', () => {
    expect(compassOf(0, 1, 'en')).toBe('north');
    expect(compassOf(1, 1, 'en')).toBe('north-east');
    expect(compassOf(-1, -1, 'es')).toBe('suroeste');
    expect(compassOf(-1, 0, 'es')).toBe('oeste');
    expect(compassOf(1, -0.1, 'en')).toBe('east');
    expect(compassOf(-1, -1, 'pt')).toBe('sudoeste');
    expect(compassOf(-1, 0, 'fr')).toBe("l'ouest");
    expect(compassOf(0, 1, 'fr')).toBe('le nord');
    expect(compassOf(1, 1, 'de')).toBe('Nordosten');
  });
});

describe('Portuguese, French and German terms', () => {
  it('names a catchment and a watershed apart, in the hydrology terms of each language', () => {
    expect(['pt', 'fr', 'de'].map((l) => t(l as 'pt', 'glossary.catchment.term'))).toEqual(['Bacia hidrográfica', 'Bassin versant', 'Einzugsgebiet']);
    expect(['pt', 'fr', 'de'].map((l) => t(l as 'pt', 'glossary.watershed.term'))).toEqual(['Bacia do levantamento', 'Bassin du levé', 'Einzugsgebiet der Aufnahme']);
    expect(['pt', 'fr', 'de'].map((l) => t(l as 'pt', 'map.legend.outlet'))).toEqual(['Exutório', 'Exutoire', 'Auslass']);
  });

  it('says a culvert or pipe may pass here', () => {
    expect(t('pt', 'checkOnSite.body', { area: 'A', depth: 'D' })).toMatch(/bueiro ou tubo/);
    expect(t('fr', 'checkOnSite.body', { area: 'A', depth: 'D' })).toMatch(/buse ou une conduite/);
    expect(t('de', 'checkOnSite.body', { area: 'A', depth: 'D' })).toMatch(/Durchlass oder ein Rohr/);
  });

  it('keeps the screening and no peak flow limits', () => {
    expect(t('pt', 'limits.notComputed')).toMatch(/vazão de pico/);
    expect(t('fr', 'limits.notComputed')).toMatch(/débit de pointe/);
    expect(t('de', 'limits.notComputed')).toMatch(/Spitzenabfluss/);
  });
});

describe('Spanish terms', () => {
  it('pairs cuenca de aportación with cuenca del levantamiento', () => {
    expect(t('es', 'glossary.catchment.term')).toBe('Cuenca de aportación');
    expect(t('es', 'glossary.watershed.term')).toBe('Cuenca del levantamiento');
    for (const k of keys) expect(CATALOG.es[k], k).not.toMatch(/cuenca(s)? (de drenaje|estudiada)/i);
  });
});
