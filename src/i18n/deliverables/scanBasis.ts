/**
 * scanBasis.ts: what a space report and its floor plan were made from, in each
 * export language: several scans, part of a file, part of a stream, or the
 * points a clip box keeps. The space report and the floor plan sheet print
 * them, and the map sheet and the terrain report take the clip box rows.
 */
type Row = readonly [en: string, es: string, pt: string, fr: string, de: string];

export const CLIP_BASIS_TEXT = {
  bClipIn: ['limited to the clip box: {n} of {m} loaded points kept, inside the box', 'limitado a la caja de recorte: {n} de {m} puntos cargados conservados, dentro de la caja', 'limitado à caixa de recorte: {n} de {m} pontos carregados mantidos, dentro da caixa', "limité à la boîte de découpe : {n} des {m} points chargés conservés, à l'intérieur de la boîte", 'auf die Zuschnittbox beschränkt: {n} von {m} geladenen Punkten behalten, innerhalb der Box'],
  bClipOut: ['limited to the clip box: {n} of {m} loaded points kept, outside the box', 'limitado a la caja de recorte: {n} de {m} puntos cargados conservados, fuera de la caja', 'limitado à caixa de recorte: {n} de {m} pontos carregados mantidos, fora da caixa', "limité à la boîte de découpe : {n} des {m} points chargés conservés, à l'extérieur de la boîte", 'auf die Zuschnittbox beschränkt: {n} von {m} geladenen Punkten behalten, außerhalb der Box'],
} as const satisfies Record<string, Row>;

export const SCAN_BASIS_TEXT = {
  sourceCombined: ['{name}, combined with {others}', '{name}, combinado con {others}', '{name}, combinado com {others}', '{name}, combiné avec {others}', '{name}, kombiniert mit {others}'],
  truncated: ['Truncated: {read} of {declared} points read', 'Truncado: {read} de {declared} puntos leídos', 'Truncado: {read} de {declared} pontos lidos', 'Tronqué : {read} points lus sur {declared}', 'Abgeschnitten: {read} von {declared} Punkten gelesen'],
  truncatedHeader: ['Truncated: {read} points read before an incomplete block header', 'Truncado: {read} puntos leídos antes de un encabezado de bloque incompleto', 'Truncado: {read} pontos lidos antes de um cabeçalho de bloco incompleto', 'Tronqué : {read} points lus avant un en-tête de bloc incomplet', 'Abgeschnitten: {read} Punkte vor einem unvollständigen Blockkopf gelesen'],
  coverageLine: ['{coverage}. Figures are from the points read.', '{coverage}. Las cifras provienen de los puntos leídos.', '{coverage}. Os valores vêm dos pontos lidos.', '{coverage}. Les valeurs proviennent des points lus.', '{coverage}. Die Werte stammen aus den gelesenen Punkten.'],
  noteStreamPartial: ['Preliminary: only the streamed-in part of the scan has been measured so far; dimensions, areas and volumes will change as more loads. Let the full cloud stream in, then re-run.', 'Preliminar: hasta ahora solo se ha medido la parte del escaneo ya transmitida; las dimensiones, áreas y volúmenes cambiarán al cargar más. Deje que se transmita la nube completa y vuelva a calcular.', 'Preliminar: até agora só foi medida a parte da varredura já transmitida; dimensões, áreas e volumes vão mudar à medida que mais dados carregarem. Deixe a nuvem completa ser transmitida e calcule de novo.', 'Provisoire : seule la partie déjà diffusée du scan a été mesurée ; dimensions, surfaces et volumes changeront à mesure du chargement. Laissez le nuage complet se charger, puis relancez.', 'Vorläufig: Bisher ist nur der bereits gestreamte Teil des Scans gemessen; Abmessungen, Flächen und Volumen ändern sich, wenn mehr geladen wird. Die ganze Wolke laden lassen und dann neu berechnen.'],
  planLowestLevel: ['This plan shows the lowest level. The scan may hold another level above it.', 'Este plano muestra el nivel más bajo. El escaneo puede contener otro nivel encima.', 'Esta planta mostra o nível mais baixo. A varredura pode conter outro nível acima dele.', 'Ce plan montre le niveau le plus bas. Le scan peut contenir un autre niveau au-dessus.', 'Dieser Grundriss zeigt die unterste Ebene. Der Scan kann darüber eine weitere Ebene enthalten.'],
} as const satisfies Record<string, Row>;
