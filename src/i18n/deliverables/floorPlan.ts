/**
 * floorPlan.ts: the words of the floor plan preview sheet in each export
 * language, including the extraction notes its footer prints.
 *
 * English is the source. A test holds the English sheet to frozen digests, and
 * another checks that every coded note, said in English, is the sentence the
 * extractor wrote. The other languages are typed against the English keys.
 *
 * Numbers reach these templates already written in the export's number style.
 */
import type { ExportLanguage } from '../languages';
import { OPENINGS_NOTE, SUITABILITY_NOTE } from '../../terrain/space/floorplan/extractFloorPlan';

const EN = {
  defaultTitle: 'Floor plan preview',
  subtitle: 'Floor Plan Preview: {kind} (top-down)',
  kindGraph: 'wall-graph reconstruction',
  kindTrace: 'approximate wall-trace sketch',
  noWalls: 'No wall structure could be traced from this scan.',
  roomLabel: 'Room {i} · {area}',
  openSpaceLabel: 'Open space · ~{area}',
  overall: 'Extent of traced walls: W {w} x D {d}',
  floorAreaInline: ' · Floor area {area}',
  orientation: 'Orientation: local scan frame, not aligned to true north.',
  scaleRatio: 'Scale ~1:{ratio} (nominal)',
  scaleSeeBar: 'Scale: see bar',
  scaleBar: ' · bar {bar}',
  floorArea: 'Floor area {area} (approx.)',
  floorAreaNone: 'Floor area: not measured',
  previewNote: '{date} · Floor plan preview: not for construction',
  sqft: 'sq ft',

  experimental: 'Experimental: requires visual validation.',
  pocheMin: 'Wall poché drawn at the {min} m architectural minimum for legibility: measured thickness ~{measured} m.',
  regions: 'Approx. region areas (scanned-floor extents, not wall-measured rooms): {list}.',
  schedule: 'Room schedule (flood-fill of the wall graph, approx.): {list}.',
  scheduleItem: 'Room {i} {area}',
  openSpace: 'Single open space (no interior partitions reliably segmented): ~{area}.',
  tinted: 'Tinted walls: interpolated from sparse evidence. Under {pct}% of their outline is backed by raw wall returns (morphological gap-closing filled the rest).',

  tooFew: 'Too few points ({n} < {min}) to trace walls: no plan extracted.',
  gridNotGround:
    '{grid} grid units are not ground metres, so no floor plan was extracted. Its walls, rooms and areas would be drawn at the wrong size. Reproject the scan to a local projected system, then export again.',
  unitUnverified:
    'Coordinate units are unverified, so no floor plan was extracted. The wall '
    + 'slice is a physical band {low}-{high} m above the floor; without a resolved '
    + 'linear unit those metres would be applied to raw source coordinates and '
    + 'the trace would sample the wrong height. Confirm the source CRS, then '
    + 'export again.',
  noWallHeight: 'No wall-height structure found in the scan.',
  sliceSparse: 'Wall slice too sparse or degenerate to rasterise.',
  noOutline: 'No coherent wall outline could be traced.',
  suitability: SUITABILITY_NOTE,
  openings: OPENINGS_NOTE,
  bandNone: 'No floor-anchored wall band could be cut: walls traced from the full-height point density instead.',
  bandFloor: 'Walls traced from the point slice {low}–{high} m above the detected floor{adapted}.',
  bandEstimated: 'No dominant floor plane: floor level estimated from the lowest dense returns; walls traced from the {low}–{high} m slice above it{adapted}.',
  bandAdapted: ' (band re-centred on the densest wall-return height)',
  stray: '{count} stray return(s) outside the dense footprint were excluded as outliers.',
  snapOff: 'Axis snapping disabled (SNAP_MODE off): wall directions left exactly as traced.',
  snapForced: 'Wall directions forced onto the strongest axis pair (SNAP_MODE strong): the automatic bimodal checks did not pass, so right angles may be assumed where the scan shows none.',
  snapAxes: 'Wall directions snapped to the two dominant perpendicular axes (within ±7°).',
  snapNone: 'Wall directions left as traced: no two dominant perpendicular directions found, so no right angles were assumed.',
  echo: 'Echo-fattened wall mass (a wall scanned from both sides reads double) was collapsed onto its centerline at the measured ~{thickness} m wall thickness ({removed} m² removed).',
  demoted: "{count} free-standing mass(es) far thicker than the building's walls (likely large furniture) were demoted from the wall poché to contents hints.",
  contentsFound: '{found} compact island(s) at wall height (likely furniture or room contents, not walls) were lifted out of the wall poché',
  contentsNone: '{lead}; all are too small to draw and are left off the sheet.',
  contentsSome: '{lead}; the {drawn} largest are drawn as light grey hints (simplified to their convex outline), the {undrawn} smallest omitted to keep the sheet legible.',
  contentsAll: '{lead} and drawn as light grey hints (simplified to their convex outline).',
  wallGraph: 'Walls reconstructed from the centerline wall graph ({nodes} node(s), {edges} edge(s)): one measured thickness per wall run, corners joined at junctions; only runs the skeleton traced are drawn.',
  rooms: '{count} room(s) segmented by flood fill bounded by the walls{doorways}. Gaps of unknown type are left open, so an unscanned divider merges its regions and no wall is drawn for it. Room areas are measured on the region mask.',
  roomsDoorways: ' and {n} closed doorway span(s)',
  openPlan: 'Open-plan interior: the free space floods into one connected region (~{area} m²). No interior partitions were reliably segmented, so the plan shows a single open space with no numbered rooms.',
  unsegmented: 'Rooms could not be reliably segmented from the wall returns: the open floor leaks past unscanned boundary runs, leaving only wall-fragment pockets too small to be rooms. The sheet gives no room schedule; the wall poché, the extent of the traced walls and the floor area are unaffected.',
  gaps: 'Of the wall gaps, {doorways} show squared jamb evidence on both sides and read as doorways (left open); {unknown} other facing gap(s) lack that evidence: unscanned or unclassifiable, drawn as dashed lines{tail}',
  gapsShown: ' (the {shown} widest are shown).',
  gapsEnd: '.',
} as const;

export type FloorPlanKey = keyof typeof EN;
type Catalog = Readonly<Record<FloorPlanKey, string>>;

const ES: Catalog = {
  defaultTitle: 'Vista previa del plano',
  subtitle: 'Vista previa del plano: {kind} (vista superior)',
  kindGraph: 'reconstrucción del grafo de muros',
  kindTrace: 'croquis aproximado de muros',
  noWalls: 'No se pudo trazar ninguna estructura de muros a partir de este escaneo.',
  roomLabel: 'Cuarto {i} · {area}',
  openSpaceLabel: 'Espacio abierto · ~{area}',
  overall: 'Extensión de los muros trazados: An {w} x Fo {d}',
  floorAreaInline: ' · Área de piso {area}',
  orientation: 'Orientación: marco local del escaneo, no alineado al norte verdadero.',
  scaleRatio: 'Escala ~1:{ratio} (nominal)',
  scaleSeeBar: 'Escala: ver barra',
  scaleBar: ' · barra {bar}',
  floorArea: 'Área de piso {area} (aprox.)',
  floorAreaNone: 'Área de piso: no medida',
  previewNote: '{date} · Vista previa del plano, no apta para construcción',
  sqft: 'ft²',

  experimental: 'Experimental: requiere validación visual.',
  pocheMin: 'Muros dibujados con el grosor mínimo arquitectónico de {min} m para que se lean; grosor medido ~{measured} m.',
  regions: 'Áreas aproximadas de regiones (extensión del piso escaneado, no cuartos medidos por muros): {list}.',
  schedule: 'Cuadro de cuartos (relleno por inundación del grafo de muros, aprox.): {list}.',
  scheduleItem: 'Cuarto {i} {area}',
  openSpace: 'Un solo espacio abierto (no se segmentaron divisiones interiores de forma fiable): ~{area}.',
  tinted: 'Muros con tinte: interpolados a partir de evidencia escasa; menos del {pct}% de su contorno está respaldado por retornos de muro sin procesar (el cierre morfológico rellenó el resto).',

  tooFew: 'Muy pocos puntos ({n} < {min}) para trazar muros; no se extrajo un plano.',
  gridNotGround:
    'Las unidades de la cuadrícula {grid} no son metros sobre el terreno, así que no se extrajo un plano. Sus muros, espacios y áreas se dibujarían con un tamaño equivocado. Reproyecte el escaneo a un sistema proyectado local y vuelva a exportar.',
  unitUnverified:
    'Las unidades de las coordenadas no están verificadas, así que no se extrajo un plano. El corte de '
    + 'muros es una franja física de {low} a {high} m sobre el piso; sin una unidad lineal resuelta esos metros '
    + 'se aplicarían a las coordenadas de origen sin convertir y el trazo tomaría la altura equivocada. '
    + 'Confirme el SRC de origen y vuelva a exportar.',
  noWallHeight: 'No se encontró estructura a la altura de los muros en el escaneo.',
  sliceSparse: 'El corte de muros es demasiado escaso o degenerado para rasterizarlo.',
  noOutline: 'No se pudo trazar un contorno de muros coherente.',
  suitability: 'Derivado de la nube de puntos: sirve como referencia de orientación y distribución, no para construcción, levantamiento ni fines jurídicos.',
  openings: 'Los huecos en los muros son zonas sin retornos de muro: vanos de puerta o tramos sin escanear; los huecos más anchos que el umbral de puerta nunca se cierran.',
  bandNone: 'No se pudo cortar una franja de muros anclada al piso; los muros se trazaron con la densidad de puntos de toda la altura.',
  bandFloor: 'Muros trazados del corte de puntos de {low} a {high} m sobre el piso detectado{adapted}.',
  bandEstimated: 'No hay un plano de piso dominante; el nivel del piso se estimó con los retornos densos más bajos y los muros se trazaron del corte de {low} a {high} m sobre él{adapted}.',
  bandAdapted: ' (franja recentrada en la altura con más retornos de muro)',
  stray: 'Retornos aislados fuera de la huella densa excluidos como valores atípicos: {count}.',
  snapOff: 'Ajuste a ejes desactivado (SNAP_MODE off): las direcciones de los muros quedan exactamente como se trazaron.',
  snapForced: 'Direcciones de muros forzadas al par de ejes más fuerte (SNAP_MODE strong): las pruebas bimodales automáticas no pasaron, así que pueden suponerse ángulos rectos donde el escaneo no los muestra.',
  snapAxes: 'Direcciones de muros ajustadas a los dos ejes perpendiculares dominantes (con un margen de ±7°).',
  snapNone: 'Direcciones de muros tal como se trazaron: no se hallaron dos direcciones perpendiculares dominantes, así que no se supusieron ángulos rectos.',
  echo: 'La masa de muro engrosada por eco (un muro escaneado por ambos lados se lee doble) se redujo a su eje con el grosor medido de ~{thickness} m ({removed} m² eliminados).',
  demoted: 'Masas aisladas mucho más gruesas que los muros del edificio (probablemente muebles grandes) pasadas de muro a indicio de contenido: {count}.',
  contentsFound: 'Islas compactas a la altura de los muros (probablemente muebles o contenido, no muros) separadas de los muros: {found}',
  contentsNone: '{lead}; ninguna es lo bastante grande para dibujarse, así que no aparecen en la hoja.',
  contentsSome: '{lead}; las mayores ({drawn}) se dibujan como indicios gris claro (simplificadas a su contorno convexo) y las menores ({undrawn}) se omiten para que la hoja se lea.',
  contentsAll: '{lead}; todas se dibujan como indicios gris claro (simplificadas a su contorno convexo).',
  wallGraph: 'Muros reconstruidos a partir del grafo de ejes de muro ({nodes} nodo(s), {edges} arista(s)): un grosor medido por tramo, esquinas unidas en los cruces; no se añadió ningún tramo que el esqueleto no trazara.',
  rooms: '{count} cuarto(s) segmentado(s) por relleno por inundación limitado por los muros{doorways}; los huecos desconocidos nunca se cierran, así que una división sin escanear une sus regiones en lugar de inventar un muro. Las áreas de los cuartos se miden en la máscara de regiones.',
  roomsDoorways: ' y {n} vano(s) de puerta cerrado(s)',
  openPlan: 'Interior de planta libre: el espacio libre forma una sola región conectada (~{area} m²); no se segmentaron divisiones interiores de forma fiable, así que el plano se presenta como un solo espacio abierto y no como cuartos numerados.',
  unsegmented: 'No se pudieron segmentar cuartos de forma fiable a partir de los retornos de muro: el piso abierto se escapa por tramos de borde sin escanear y solo deja bolsas entre fragmentos de muro, demasiado pequeñas para ser cuartos. No se presenta un cuadro de cuartos; los muros, la extensión de los muros trazados y el área de piso se mantienen.',
  gaps: 'De los huecos en los muros, {doorways} con indicios de jambas en escuadra en ambos lados, interpretado(s) como vano(s) de puerta (se deja(n) abierto(s)); {unknown} más, entre extremos de muro enfrentados, sin esos indicios: no escaneado(s) o no clasificable(s), dibujado(s) con línea discontinua{tail}',
  gapsShown: ' (se muestran solo los más anchos: {shown}).',
  gapsEnd: '.',
};

const PT: Catalog = {
  defaultTitle: 'Prévia da planta',
  subtitle: 'Prévia da planta: {kind} (vista superior)',
  kindGraph: 'reconstrução do grafo de paredes',
  kindTrace: 'esboço aproximado das paredes',
  noWalls: 'Não foi possível traçar nenhuma estrutura de paredes a partir desta varredura.',
  roomLabel: 'Ambiente {i} · {area}',
  openSpaceLabel: 'Espaço aberto · ~{area}',
  overall: 'Extensão das paredes traçadas: L {w} x P {d}',
  floorAreaInline: ' · Área do piso {area}',
  orientation: 'Orientação: referencial local da varredura, não alinhado ao norte verdadeiro.',
  scaleRatio: 'Escala ~1:{ratio} (nominal)',
  scaleSeeBar: 'Escala: ver barra',
  scaleBar: ' · barra {bar}',
  floorArea: 'Área do piso {area} (aprox.)',
  floorAreaNone: 'Área do piso: não medida',
  previewNote: '{date} · Prévia da planta, não usar para construção',
  sqft: 'ft²',

  experimental: 'Experimental: requer validação visual.',
  pocheMin: 'Paredes desenhadas com a espessura mínima arquitetônica de {min} m para legibilidade; espessura medida ~{measured} m.',
  regions: 'Áreas aproximadas das regiões (extensão do piso escaneado, não ambientes medidos pelas paredes): {list}.',
  schedule: 'Quadro de ambientes (preenchimento por inundação do grafo de paredes, aprox.): {list}.',
  scheduleItem: 'Ambiente {i} {area}',
  openSpace: 'Um único espaço aberto (nenhuma divisória interna segmentada de forma confiável): ~{area}.',
  tinted: 'Paredes coloridas: interpoladas a partir de evidência escassa; menos de {pct}% do contorno é sustentado por retornos de parede brutos (o fechamento morfológico preencheu o resto).',

  tooFew: 'Pontos insuficientes ({n} < {min}) para traçar paredes; nenhuma planta foi extraída.',
  gridNotGround:
    'As unidades da grade {grid} não são metros no terreno, então nenhuma planta foi extraída. Suas paredes, seus ambientes e suas áreas seriam desenhados no tamanho errado. Reprojete a varredura para um sistema projetado local e exporte de novo.',
  unitUnverified:
    'As unidades das coordenadas não foram verificadas, então nenhuma planta foi extraída. O corte de '
    + 'paredes é uma faixa física de {low} a {high} m acima do piso; sem uma unidade linear resolvida esses metros '
    + 'seriam aplicados às coordenadas de origem sem conversão e o traçado pegaria a altura errada. '
    + 'Confirme o SRC de origem e exporte de novo.',
  noWallHeight: 'Nenhuma estrutura na altura das paredes foi encontrada na varredura.',
  sliceSparse: 'O corte de paredes é escasso ou degenerado demais para ser rasterizado.',
  noOutline: 'Não foi possível traçar um contorno de paredes coerente.',
  suitability: 'Derivado da nuvem de pontos: serve como referência de orientação e layout, não para construção, levantamento ou uso jurídico.',
  openings: 'As lacunas nas paredes são onde a varredura não tem retornos de parede: vãos de porta ou trechos não escaneados; lacunas mais largas que o limite de porta nunca são fechadas.',
  bandNone: 'Não foi possível cortar uma faixa de paredes ancorada no piso; as paredes foram traçadas pela densidade de pontos em toda a altura.',
  bandFloor: 'Paredes traçadas a partir do corte de pontos de {low} a {high} m acima do piso detectado{adapted}.',
  bandEstimated: 'Não há um plano de piso dominante; o nível do piso foi estimado pelos retornos densos mais baixos e as paredes foram traçadas do corte de {low} a {high} m acima dele{adapted}.',
  bandAdapted: ' (faixa recentrada na altura com mais retornos de parede)',
  stray: 'Retornos isolados fora da área densa em planta excluídos como valores discrepantes: {count}.',
  snapOff: 'Ajuste aos eixos desativado (SNAP_MODE off): as direções das paredes ficam exatamente como traçadas.',
  snapForced: 'Direções das paredes forçadas ao par de eixos mais forte (SNAP_MODE strong): os testes bimodais automáticos não passaram, então ângulos retos podem ser supostos onde a varredura não os mostra.',
  snapAxes: 'Direções das paredes ajustadas aos dois eixos perpendiculares dominantes (com margem de ±7°).',
  snapNone: 'Direções das paredes como traçadas: não foram encontradas duas direções perpendiculares dominantes, então nenhum ângulo reto foi suposto.',
  echo: 'A massa de parede engrossada por eco (uma parede escaneada dos dois lados aparece duplicada) foi reduzida ao seu eixo com a espessura medida de ~{thickness} m ({removed} m² removidos).',
  demoted: 'Massas isoladas muito mais grossas que as paredes do prédio (provavelmente móveis grandes) passadas de parede a indício de conteúdo: {count}.',
  contentsFound: 'Ilhas compactas na altura das paredes (provavelmente móveis ou conteúdo, não paredes) retiradas das paredes: {found}',
  contentsNone: '{lead}; nenhuma é grande o bastante para ser desenhada, por isso não aparecem na folha.',
  contentsSome: '{lead}; as maiores ({drawn}) são desenhadas como indícios em cinza-claro (simplificadas ao contorno convexo) e as menores ({undrawn}) são omitidas para manter a folha legível.',
  contentsAll: '{lead}; todas desenhadas como indícios em cinza-claro (simplificadas ao contorno convexo).',
  wallGraph: 'Paredes reconstruídas a partir do grafo de eixos de parede ({nodes} nó(s), {edges} aresta(s)): uma espessura medida por trecho, cantos unidos nos cruzamentos; nenhum trecho foi acrescentado que o esqueleto não tenha traçado.',
  rooms: '{count} ambiente(s) segmentado(s) por preenchimento por inundação limitado pelas paredes{doorways}; lacunas desconhecidas nunca são fechadas, então uma divisória não escaneada une suas regiões em vez de inventar uma parede. As áreas dos ambientes são medidas na máscara de regiões.',
  roomsDoorways: ' e {n} vão(s) de porta fechado(s)',
  openPlan: 'Interior de planta livre: o espaço livre forma uma única região conectada (~{area} m²); nenhuma divisória interna foi segmentada de forma confiável, então a planta é apresentada como um único espaço aberto e não como ambientes numerados.',
  unsegmented: 'Não foi possível segmentar ambientes de forma confiável a partir dos retornos de parede: o piso aberto escapa por trechos de borda não escaneados e deixa só bolsões entre fragmentos de parede, pequenos demais para serem ambientes. Nenhum quadro de ambientes é apresentado; as paredes, a extensão das paredes traçadas e a área do piso são mantidas.',
  gaps: 'Das lacunas nas paredes, {doorways} com indícios de batentes em esquadro dos dois lados, interpretada(s) como vão(s) de porta (deixada(s) aberta(s)); {unknown} a mais, entre extremidades de parede opostas, sem esses indícios: não escaneada(s) ou não classificável(is), desenhada(s) em tracejado{tail}',
  gapsShown: ' (são mostradas só as mais largas: {shown}).',
  gapsEnd: '.',
};

const FR: Catalog = {
  defaultTitle: 'Aperçu du plan',
  subtitle: 'Aperçu du plan : {kind} (vue de dessus)',
  kindGraph: 'reconstruction du graphe des murs',
  kindTrace: 'croquis approximatif des murs',
  noWalls: "Aucune structure de murs n'a pu être tracée à partir de ce scan.",
  roomLabel: 'Pièce {i} · {area}',
  openSpaceLabel: 'Espace ouvert · ~{area}',
  overall: 'Étendue des murs tracés : l {w} x P {d}',
  floorAreaInline: ' · Surface au sol {area}',
  orientation: 'Orientation : repère local du scan, non aligné sur le nord géographique.',
  scaleRatio: 'Échelle ~1:{ratio} (nominale)',
  scaleSeeBar: 'Échelle : voir la barre',
  scaleBar: ' · barre {bar}',
  floorArea: 'Surface au sol {area} (approx.)',
  floorAreaNone: 'Surface au sol : non mesurée',
  previewNote: '{date} · Aperçu du plan, pas pour la construction',
  sqft: 'ft²',

  experimental: 'Expérimental : à valider visuellement.',
  pocheMin: "Murs dessinés à l'épaisseur minimale architecturale de {min} m pour la lisibilité ; épaisseur mesurée ~{measured} m.",
  regions: 'Surfaces approximatives des zones (étendue du sol scanné, pas des pièces mesurées par les murs) : {list}.',
  schedule: 'Tableau des pièces (remplissage du graphe des murs, approx.) : {list}.',
  scheduleItem: 'Pièce {i} {area}',
  openSpace: 'Un seul espace ouvert (aucune cloison intérieure segmentée de façon fiable) : ~{area}.',
  tinted: "Murs teintés : interpolés à partir d'indices épars ; moins de {pct} % de leur contour repose sur des retours de mur bruts (la fermeture morphologique a comblé le reste).",

  tooFew: "Trop peu de points ({n} < {min}) pour tracer les murs ; aucun plan n'a été extrait.",
  gridNotGround:
    "Les unités de la grille {grid} ne sont pas des mètres au sol : aucun plan n'a été extrait. Ses murs, ses pièces et ses surfaces seraient dessinés à la mauvaise taille. Reprojetez le scan dans un système projeté local, puis exportez de nouveau.",
  unitUnverified:
    "Les unités des coordonnées ne sont pas vérifiées : aucun plan n'a été extrait. La tranche de "
    + "murs est une bande physique de {low} à {high} m au-dessus du sol ; sans unité linéaire résolue, ces "
    + "mètres s'appliqueraient aux coordonnées source et le tracé prendrait la mauvaise hauteur. "
    + 'Confirmez le SCR source, puis exportez de nouveau.',
  noWallHeight: "Aucune structure à hauteur de mur n'a été trouvée dans le scan.",
  sliceSparse: 'La tranche de murs est trop clairsemée ou dégénérée pour être rastérisée.',
  noOutline: "Aucun contour de murs cohérent n'a pu être tracé.",
  suitability: "Dérivé du nuage de points : utile comme référence d'orientation et d'agencement, pas pour la construction, le levé topographique ni un usage juridique.",
  openings: "Les interruptions des murs sont les zones sans retours de mur : baies de porte ou portions non scannées ; les interruptions plus larges que la largeur limite de conservation des portes ne sont jamais comblées.",
  bandNone: "Aucune bande de murs ancrée au sol n'a pu être découpée ; les murs ont été tracés à partir de la densité de points sur toute la hauteur.",
  bandFloor: 'Murs tracés à partir de la tranche de points de {low} à {high} m au-dessus du sol détecté{adapted}.',
  bandEstimated: 'Aucun plan de sol dominant : le niveau du sol a été estimé à partir des retours denses les plus bas et les murs tracés à partir de la tranche de {low} à {high} m au-dessus{adapted}.',
  bandAdapted: ' (bande recentrée sur la hauteur la plus riche en retours de mur)',
  stray: "Retours isolés hors de l'emprise dense exclus comme valeurs aberrantes : {count}.",
  snapOff: "Alignement sur les axes désactivé (SNAP_MODE off) : les directions des murs restent telles que tracées.",
  snapForced: "Directions des murs forcées sur la paire d'axes la plus forte (SNAP_MODE strong) : les tests bimodaux automatiques n'ont pas réussi, des angles droits peuvent donc être supposés là où le scan n'en montre pas.",
  snapAxes: 'Directions des murs alignées sur les deux axes perpendiculaires dominants (à ±7° près).',
  snapNone: "Directions des murs telles que tracées : aucune paire de directions perpendiculaires dominantes n'a été trouvée, aucun angle droit n'a donc été supposé.",
  echo: "La masse de mur épaissie par l'écho (un mur scanné des deux côtés apparaît double) a été ramenée à son axe à l'épaisseur mesurée de ~{thickness} m ({removed} m² retirés).",
  demoted: 'Masses isolées bien plus épaisses que les murs du bâtiment (probablement de grands meubles) déclassées de mur en indice de contenu : {count}.',
  contentsFound: 'Îlots compacts à hauteur de mur (probablement des meubles ou du contenu, pas des murs) retirés des murs : {found}',
  contentsNone: '{lead} ; aucun assez grand pour être dessiné, donc absents de la feuille.',
  contentsSome: '{lead} ; les plus grands ({drawn}) sont dessinés en indices gris clair (simplifiés à leur enveloppe convexe), les plus petits ({undrawn}) sont omis pour garder la feuille lisible.',
  contentsAll: '{lead} ; tous dessinés en indices gris clair (simplifiés à leur enveloppe convexe).',
  wallGraph: "Murs reconstruits à partir du graphe des axes de murs ({nodes} sommet(s), {edges} arête(s)) : une épaisseur mesurée par tronçon, angles joints aux intersections ; aucun tronçon n'a été ajouté que le squelette n'avait pas tracé.",
  rooms: "{count} pièce(s) segmentée(s) par remplissage limité par les murs{doorways} ; les interruptions inconnues ne sont jamais refermées, une cloison non scannée fusionne donc ses zones au lieu d'inventer un mur. Les surfaces des pièces sont mesurées sur le masque des zones.",
  roomsDoorways: ' et {n} baie(s) de porte fermée(s)',
  openPlan: "Intérieur en plan ouvert : l'espace libre forme une seule zone connectée (~{area} m²) ; aucune cloison intérieure n'a été segmentée de façon fiable, le plan est donc présenté comme un seul espace ouvert et non comme des pièces numérotées.",
  unsegmented: "Les pièces n'ont pas pu être segmentées de façon fiable à partir des retours de mur : le sol ouvert fuit par des portions de bord non scannées et ne laisse que des poches entre fragments de murs, trop petites pour être des pièces. Aucun tableau des pièces n'est présenté ; les murs, l'étendue des murs tracés et la surface au sol sont conservés.",
  gaps: "Parmi les interruptions des murs, {doorways} avec des indices de jambages d'équerre des deux côtés, interprétée(s) comme baie(s) de porte (laissée(s) ouverte(s)) ; {unknown} autre(s) interruption(s) en vis-à-vis sans ces indices : non scannée(s) ou non classable(s), dessinée(s) en tirets{tail}",
  gapsShown: ' (seules les plus larges sont montrées : {shown}).',
  gapsEnd: '.',
};

const DE: Catalog = {
  defaultTitle: 'Grundrissvorschau',
  subtitle: 'Grundrissvorschau: {kind} (Draufsicht)',
  kindGraph: 'Rekonstruktion aus dem Wandgraphen',
  kindTrace: 'ungefähre Wandskizze',
  noWalls: 'Aus diesem Scan ließ sich keine Wandstruktur nachzeichnen.',
  roomLabel: 'Raum {i} · {area}',
  openSpaceLabel: 'Offener Raum · ~{area}',
  overall: 'Ausdehnung der nachgezeichneten Wände: B {w} x T {d}',
  floorAreaInline: ' · Bodenfläche {area}',
  orientation: 'Ausrichtung: lokales Koordinatensystem des Scans, nicht nach geografisch Nord ausgerichtet.',
  scaleRatio: 'Maßstab ~1:{ratio} (nominell)',
  scaleSeeBar: 'Maßstab: siehe Balken',
  scaleBar: ' · Balken {bar}',
  floorArea: 'Bodenfläche {area} (ca.)',
  floorAreaNone: 'Bodenfläche: nicht gemessen',
  previewNote: '{date} · Grundrissvorschau, nicht für die Bauausführung',
  sqft: 'ft²',

  experimental: 'Experimentell: visuelle Prüfung erforderlich.',
  pocheMin: 'Wände in der architektonischen Mindeststärke von {min} m gezeichnet, damit sie lesbar sind; gemessene Stärke ~{measured} m.',
  regions: 'Ungefähre Bereichsflächen (Ausdehnung des gescannten Bodens, keine durch Wände gemessenen Räume): {list}.',
  schedule: 'Raumliste (Flutfüllung des Wandgraphen, ca.): {list}.',
  scheduleItem: 'Raum {i} {area}',
  openSpace: 'Ein einziger offener Raum (keine Innenwände zuverlässig segmentiert): ~{area}.',
  tinted: 'Getönte Wände: aus spärlichen Hinweisen interpoliert; weniger als {pct} % ihres Umrisses sind durch rohe Wandechos belegt (morphologisches Schließen hat den Rest gefüllt).',

  tooFew: 'Zu wenige Punkte ({n} < {min}), um Wände nachzuzeichnen; kein Grundriss erstellt.',
  gridNotGround:
    'Die Rastereinheiten von {grid} sind keine Meter im Gelände, daher wurde kein Grundriss erstellt. Wände, Räume und Flächen würden in falscher Größe gezeichnet. Den Scan in ein lokales projiziertes System umprojizieren und erneut exportieren.',
  unitUnverified:
    'Die Koordinateneinheiten sind nicht geprüft, daher wurde kein Grundriss erstellt. Der Wandschnitt '
    + 'ist ein physisches Band {low} bis {high} m über dem Boden; ohne aufgelöste Längeneinheit würden diese Meter '
    + 'auf die Quellkoordinaten angewandt und der Schnitt die falsche Höhe erfassen. Das Quell-KBS '
    + 'bestätigen und erneut exportieren.',
  noWallHeight: 'Im Scan wurde keine Struktur in Wandhöhe gefunden.',
  sliceSparse: 'Der Wandschnitt ist zu spärlich oder entartet, um ihn zu rastern.',
  noOutline: 'Es ließ sich kein zusammenhängender Wandumriss nachzeichnen.',
  suitability: 'Aus der Punktwolke abgeleitet: geeignet als Orientierungs- und Grundrisshilfe, nicht für Bau, Vermessung oder rechtliche Zwecke.',
  openings: 'Wandlücken sind Stellen ohne Wandechos: Türöffnungen oder nicht gescannte Abschnitte; Lücken, die breiter als der Grenzwert für das Offenhalten von Türen sind, werden nie geschlossen.',
  bandNone: 'Es ließ sich kein am Boden verankertes Wandband schneiden; die Wände wurden stattdessen aus der Punktdichte über die ganze Höhe nachgezeichnet.',
  bandFloor: 'Wände aus dem Punktschnitt {low} bis {high} m über dem erkannten Boden nachgezeichnet{adapted}.',
  bandEstimated: 'Keine dominante Bodenebene: Bodenhöhe aus den tiefsten dichten Echos geschätzt; Wände aus dem Schnitt {low} bis {high} m darüber nachgezeichnet{adapted}.',
  bandAdapted: ' (Band auf die Höhe mit den meisten Wandechos neu zentriert)',
  stray: 'Als Ausreißer ausgeschlossene vereinzelte Echos außerhalb der dichten Grundfläche: {count}.',
  snapOff: 'Achsausrichtung ausgeschaltet (SNAP_MODE off): Wandrichtungen bleiben genau wie nachgezeichnet.',
  snapForced: 'Wandrichtungen auf das stärkste Achsenpaar erzwungen (SNAP_MODE strong): Die automatischen Bimodalitätsprüfungen schlugen fehl, daher können rechte Winkel angenommen sein, wo der Scan keine zeigt.',
  snapAxes: 'Wandrichtungen auf die zwei dominanten rechtwinkligen Achsen ausgerichtet (innerhalb von ±7°).',
  snapNone: 'Wandrichtungen wie nachgezeichnet: Es wurden keine zwei dominanten rechtwinkligen Richtungen gefunden, daher wurden keine rechten Winkel angenommen.',
  echo: 'Durch Echo verdickte Wandmasse (eine von beiden Seiten gescannte Wand erscheint doppelt) wurde mit der gemessenen Wandstärke von ~{thickness} m auf ihre Mittellinie reduziert ({removed} m² entfernt).',
  demoted: 'Von Wand zu Inhaltshinweis herabgestufte freistehende Massen, weit dicker als die Gebäudewände (wahrscheinlich große Möbel): {count}.',
  contentsFound: 'Aus den Wänden herausgenommene kompakte Inseln in Wandhöhe (wahrscheinlich Möbel oder Rauminhalt, keine Wände): {found}',
  contentsNone: '{lead}; keine ist groß genug zum Zeichnen, daher fehlen sie auf dem Blatt.',
  contentsSome: '{lead}; die größten ({drawn}) sind als hellgraue Hinweise gezeichnet (auf ihre konvexe Hülle vereinfacht), die kleinsten ({undrawn}) fehlen, damit das Blatt lesbar bleibt.',
  contentsAll: '{lead}; alle sind als hellgraue Hinweise gezeichnet (auf ihre konvexe Hülle vereinfacht).',
  wallGraph: 'Wände aus dem Mittellinien-Wandgraphen rekonstruiert ({nodes} Knoten, {edges} Kante(n)): eine gemessene Stärke je Wandzug, Ecken an Knoten verbunden; kein Zug wurde ergänzt, den das Skelett nicht nachgezeichnet hat.',
  rooms: '{count} Raum/Räume per Flutfüllung innerhalb der Wände segmentiert{doorways}; unbekannte Lücken werden nie geschlossen, daher verbindet eine nicht gescannte Trennwand ihre Bereiche, statt eine Wand zu erfinden. Raumflächen werden auf der Bereichsmaske gemessen.',
  roomsDoorways: ' und {n} geschlossene Türöffnung(en)',
  openPlan: 'Offener Grundriss: Der freie Raum bildet einen einzigen zusammenhängenden Bereich (~{area} m²); keine Innenwände wurden zuverlässig segmentiert, daher wird der Plan als ein offener Raum dargestellt, nicht als nummerierte Räume.',
  unsegmented: 'Räume ließen sich aus den Wandechos nicht zuverlässig segmentieren: Der offene Boden läuft an nicht gescannten Randabschnitten aus und hinterlässt nur Taschen zwischen Wandfragmenten, zu klein für Räume. Es wird keine Raumliste angegeben; Wände, die Ausdehnung der nachgezeichneten Wände und die Bodenfläche bleiben davon unberührt.',
  gaps: 'Von den Wandlücken {doorways} mit Hinweisen auf rechtwinklige Laibungen auf beiden Seiten, als Türöffnung(en) gedeutet (offen gelassen); {unknown} weitere gegenüberliegende Lücke(n) ohne diese Hinweise: nicht gescannt oder nicht klassifizierbar, gestrichelt gezeichnet{tail}',
  gapsShown: ' (nur die breitesten sind dargestellt: {shown}).',
  gapsEnd: '.',
};

export const FLOOR_PLAN_TEXT: Readonly<Record<ExportLanguage, Catalog>> = { en: EN, es: ES, pt: PT, fr: FR, de: DE };
