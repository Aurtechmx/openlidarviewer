/**
 * trueNorth.ts: why a sheet gives no angle of true north, in each export
 * language. The contour map sheet and the profile sheet print it, from this one
 * set of rows.
 */
export const TRUE_NORTH_TEXT = {
  trueNorthUnit: ['True N unknown: unit and EPSG code disagree', 'N verdadero desconocido: la unidad y el código EPSG no coinciden', 'N verdadeiro desconhecido: a unidade e o código EPSG não coincidem', "N vrai inconnu : l'unité et le code EPSG ne concordent pas", 'Geogr. N unbekannt: Einheit und EPSG-Code widersprechen sich'],
  trueNorthZone: ['True N unknown: outside the UTM zone', 'N verdadero desconocido: fuera de la zona UTM', 'N verdadeiro desconhecido: fora do fuso UTM', 'N vrai inconnu : hors du fuseau UTM', 'Geogr. N unbekannt: außerhalb der UTM-Zone'],
} as const satisfies Record<string, readonly [en: string, es: string, pt: string, fr: string, de: string]>;
