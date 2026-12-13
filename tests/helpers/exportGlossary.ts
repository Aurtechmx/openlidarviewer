/**
 * The export-language glossary: for each English term, the words each
 * translation uses for it. A catalog row whose English holds the term must
 * use one of the listed words in every language, so a term reads the same on
 * every sheet and report.
 */
export interface GlossaryTerm {
  /** Matched against the English row; case-sensitive when it is an abbreviation. */
  readonly en: RegExp;
  readonly es: readonly string[];
  readonly pt: readonly string[];
  readonly fr: readonly string[];
  readonly de: readonly string[];
}

export const EXPORT_GLOSSARY: readonly GlossaryTerm[] = [
  { en: /\bCRS\b/, es: ['SRC'], pt: ['SRC'], fr: ['SCR'], de: ['KBS'] },
  { en: /\bvertical datum\b/i, es: ['datum vertical'], pt: ['datum vertical'], fr: ['datum vertical'], de: ['Höhendatum'] },
  { en: /\bpoint cloud\b/i, es: ['nube de puntos'], pt: ['nuvem de pontos'], fr: ['nuage de points'], de: ['Punktwolke'] },
  { en: /\bcatchment\b/i, es: ['cuenca'], pt: ['bacia'], fr: ['bassin'], de: ['Einzugsgebiet'] },
  { en: /\bcontour interval\b/i, es: ['equidistancia'], pt: ['equidistância'], fr: ['équidistance'], de: ['Äquidistanz'] },
  { en: /\bindex contour/i, es: ['curva maestra', 'curvas maestras'], pt: ['curva mestra', 'curvas mestras'], fr: ['courbe maîtresse', 'courbes maîtresses'], de: ['Zähllinie'] },
];
