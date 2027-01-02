/**
 * spaceReport.ts: the words of the space and object report in each export
 * language.
 *
 * English is the source. Its entries are exactly the text the report printed
 * before it had a catalog, and a test holds the English report to frozen
 * digests. Sentences other modules own (the not-survey-grade note, the
 * panel's object hints) are imported, not copied, so there is one wording. The other languages are typed against the English keys, so a missing
 * entry fails the build, and a parity test checks every entry uses the same
 * `{parameters}`.
 *
 * Numbers reach these templates already written in the export's number style.
 * Text the report copies from the scan (its name, a truncation note) is not
 * translated.
 */
import type { ExportLanguage } from '../languages';
import { NOT_SURVEY_GRADE_NOTE } from '../../terrain/export/exportNotes';
import { SCAN_BASIS_TEXT } from './scanBasis';
import {
  ANGULAR_COVERAGE_HINT,
  ANGULAR_COVERAGE_LABEL,
  ANGULAR_SUBSET_CAVEAT,
  OBJECT_ENVELOPE_VOLUME_HINT,
  OBJECT_ORIENTED_UNVALIDATED_HINT,
  OBJECT_SURFACE_AREA_HINT,
} from '../../terrain/objectMetrics';

const EN = {
  scanInterior: 'Interior space',
  scanObject: 'Object',
  untitled: 'Untitled scan',
  unknown: 'unknown',

  secDimensions: 'Dimensions',
  secPlanes: 'Planes',
  secCapture: 'Capture quality',
  secMeasurements: 'Measurements',

  lxwxh: 'L x W x H',
  footprint: 'Footprint area',
  ceilingHeight: 'Ceiling height',
  enclosedVolume: 'Enclosed volume',
  storeys: 'Storeys / levels',
  storeysUnsure: 'Not determined: a second floor-like surface lies about {h} above the lowest one',
  floor: 'Floor',
  ceiling: 'Ceiling',
  walls: 'Walls',
  oriented: 'Oriented (L x W x H)',
  axisAligned: 'Axis-aligned (L x W x H)',
  largest: 'Largest dimension (unvalidated)',
  envelopeVolume: 'Envelope volume',
  boundingSurface: 'Bounding surface area',
  angularCoverage: ANGULAR_COVERAGE_LABEL,
  points: 'Points (measured / loaded)',
  density: 'Density',
  spacing: 'Spacing from density',
  boundingFilled: 'Bounding area filled',
  colour: 'Colour (RGB)',
  status: 'Status',

  present: 'Present  {area}',
  notDetected: 'Not detected',
  wallsValue: '{pct}% coverage / ~{n} direction(s)',
  pointsValue: '{measured} measured / {loaded} loaded',
  yes: 'Yes',
  no: 'No',
  angularValue: '{pct}% of directions about the centroid',
  noMeasurements: 'No measurements available yet.',
  percent: '{pct}%',

  hintLargest: OBJECT_ORIENTED_UNVALIDATED_HINT,
  hintEnvelopeVolume: OBJECT_ENVELOPE_VOLUME_HINT,
  hintBoundingSurface: OBJECT_SURFACE_AREA_HINT,
  hintAngular: ANGULAR_COVERAGE_HINT,

  sourceUnits: '(source units)',
  sourceUnitsSq: '(square source units)',
  sourceUnitsCu: '(cubic source units)',
  densityMetric: '{v} pts/m²',
  densitySource: '{v} pts per square source unit',

  unitsUnknown: 'source units (scale unverified: not asserted as metres)',
  unitsGrid: 'source units ({grid} grid units, not ground metres)',
  unitsMetres: 'metres',
  unitsFeet: 'feet (source) → metres',
  unitsUsFeet: 'US survey feet (source) → metres',
  unitsFactor: 'source units × {f} → metres',

  kSoftware: 'Software',
  kMetricVersion: 'Metric version',
  kGenerated: 'Generated',
  kSource: 'Source',
  sourceCombined: SCAN_BASIS_TEXT.sourceCombined[0],
  kScanType: 'Scan type',
  kUnits: 'Units',
  kPoints: 'Points',
  kCoverage: 'Coverage',
  kNote: 'Note',
  kEvidence: 'Evidence',
  kLanguage: 'Language',
  pointsLine: '{measured} measured / {loaded} loaded in viewer',
  coverageLine: SCAN_BASIS_TEXT.coverageLine[0],
  truncated: SCAN_BASIS_TEXT.truncated[0],
  truncatedHeader: SCAN_BASIS_TEXT.truncatedHeader[0],

  notSurveyGrade: NOT_SURVEY_GRADE_NOTE,
  evidence:
    'Unvalidated envelope estimate. The areas, volumes, angular ' +
    'coverage and density here are bounding-envelope and grid estimates from the ' +
    'loaded point sample. No registered claim covers them, so they carry no ' +
    'cross-implementation and no field validation. Do not present this as a ' +
    'validated deliverable.',

  noteStream: 'Based on the points loaded in the viewer.',
  noteStreamPartial: SCAN_BASIS_TEXT.noteStreamPartial[0],
  noteUnitUnverified:
    'Coordinate units are unverified, so dimensions, areas, volumes and densities are reported in the source file\'s own units, not in metres. Confirm the source CRS to state them in metres.',
  noteGridInterior:
    '{grid} grid units are not ground metres, so plan dimensions, areas, spacing and density are in source units and no enclosed volume is given. Heights are in metres.',
  noteGridInteriorAssumed:
    '{grid} grid units are not ground metres, so plan dimensions, areas, spacing and density are in source units and no enclosed volume is given. The file declares no height unit, so heights assume the unit of the grid and are given in metres.',
  noteGridObject:
    '{grid} grid units are not ground metres, so dimensions, areas, volumes, spacing and density are in source units.',
  noteTooFewPoints: 'Too few points to measure this space yet.',
  noteStrayExcluded:
    '{count} stray return(s) outside the dense footprint were excluded: dimensions describe the scanned space, matching the floor-plan sheet.',
  noteDensityScaled:
    'Density and spacing are scaled from a {measured}-point measured subset ' +
    'to the {loaded}-point loaded sample ' +
    '(uniform-stride assumption). Dimensions and footprint are measured on the same subset, so they can read slightly short of the full extent. The loaded sample is what the viewer holds, ' +
    'which may itself be a subset of the file.',
  // The measured subset stands for fewer than the loaded points: a clip box kept
  // only some, or Withheld points were read and left out.
  noteDensityScaledClip:
    'Density and spacing are scaled from a {measured}-point measured subset ' +
    'to {scaled} of the {loaded} loaded points: the ones the clip box keeps, less any marked Withheld ' +
    '(uniform-stride assumption). Dimensions and footprint are measured on the same subset, so they can read slightly short of the full extent. The loaded sample is what the viewer holds, ' +
    'which may itself be a subset of the file.',
  noteDensityScaledWithheld:
    'Density and spacing are scaled from a {measured}-point measured subset ' +
    'to {scaled} of the {loaded} loaded points: the ones not marked Withheld ' +
    '(uniform-stride assumption). Dimensions and footprint are measured on the same subset, so they can read slightly short of the full extent. The loaded sample is what the viewer holds, ' +
    'which may itself be a subset of the file.',
  noteMultipleLevels: 'More than one level was detected (for example storeys, a mezzanine, stair landings or high racks), so no single ceiling height or volume is given. Put a clip box around one level, or around an area with a clear view from floor to ceiling.',
  noteCloseSurface: 'Another broad surface lies a short way above the lowest one, as with a ground floor above outside ground, or a split level. Heights start at the lowest surface. To measure from the higher one, put a clip box around the part above it.',
  noteCeilingApproximate: 'Ceilings are often sparsely captured: ceiling height and enclosed volume are approximate.',
  noteCeilingMissing: 'No clear ceiling captured yet: height and volume are unavailable until the top surface is scanned.',
  noteLevelsUnsure: 'A second floor-like surface lies above the lowest one and no clear ceiling was found, so the number of levels was not determined. To measure one level, put a clip box around it.',
  noteWallsEstimate: 'Wall and plane figures are pragmatic estimates, not a certified survey.',
  noteOpenObject: 'Open object: enclosed volume is a bounding-box envelope, not a solid measurement.',
  noteAngularSubset: ANGULAR_SUBSET_CAVEAT,

  planTitle: 'Floor plan preview (walls traced from the scan)',
  notesTitle: 'Notes',
  provenanceTitle: 'Provenance',
  continued: ' (continued)',
  roomImperial: 'Room {i} {area} {sqft}',
  sqFt: 'sq ft',
  roomMetric: 'Room {i} {area} m2',
  planDimsImperial: 'Extent of traced walls: W {w} {ft} ({wAlt} m) x D {d} {ft} ({dAlt} m)',
  planDimsMetric: 'Extent of traced walls: W {w} m ({wAlt} {ft}) x D {d} m ({dAlt} {ft})',
  planCaptionGraph:
    'Experimental preview: wall-graph reconstruction from the scan, not a measured floor plan; requires visual validation.',
  planCaptionTrace:
    'Experimental preview: walls traced from the scan, not a measured floor plan; requires visual validation.',
  planCaptionLines:
    'Floor plan preview: walls fitted as straight lines. Experimental, not for construction.',
  planUnsureRooms:
    'A room marked ~ shares a wall with another scanned space, and only one side of that wall was scanned. Its area is an estimate.',
  planNeedsLevel:
    'Not drawn: the scan has more than one level. Choose a level, or clip the scan to one storey, for a report with its plan.',
  planNotDrawn: 'Not drawn: {reason}',
  planLowestLevel: SCAN_BASIS_TEXT.planLowestLevel[0],
} as const;

export type SpaceReportKey = keyof typeof EN;
type Catalog = Readonly<Record<SpaceReportKey, string>>;

const ES: Catalog = {
  scanInterior: 'Espacio interior',
  scanObject: 'Objeto',
  untitled: 'Escaneo sin título',
  unknown: 'desconocido',

  secDimensions: 'Dimensiones',
  secPlanes: 'Superficies planas',
  secCapture: 'Calidad de captura',
  secMeasurements: 'Mediciones',

  lxwxh: 'L x A x H',
  footprint: 'Área ocupada en planta',
  ceilingHeight: 'Altura de piso a techo',
  enclosedVolume: 'Volumen encerrado',
  storeys: 'Niveles',
  storeysUnsure: 'Sin determinar: hay una segunda superficie parecida a un piso a unos {h} sobre la más baja',
  floor: 'Piso',
  ceiling: 'Techo',
  walls: 'Muros',
  oriented: 'Orientada (L x A x H)',
  axisAligned: 'Alineada a los ejes (L x A x H)',
  largest: 'Dimensión mayor (sin validar)',
  envelopeVolume: 'Volumen de la envolvente',
  boundingSurface: 'Área de la superficie envolvente',
  angularCoverage: 'Cobertura angular',
  points: 'Puntos (medidos / cargados)',
  density: 'Densidad',
  spacing: 'Separación según densidad',
  boundingFilled: 'Área ocupada del rectángulo envolvente',
  colour: 'Color (RGB)',
  status: 'Estado',

  present: 'Presente  {area}',
  notDetected: 'No detectado',
  wallsValue: '{pct}% de cobertura / ~{n} dirección(es)',
  pointsValue: '{measured} medidos / {loaded} cargados',
  yes: 'Sí',
  no: 'No',
  angularValue: '{pct}% de las direcciones alrededor del centroide',
  noMeasurements: 'Todavía no hay mediciones disponibles.',
  percent: '{pct}%',

  hintLargest:
    'Lado más largo de la caja orientada, la cifra principal de tamaño. La caja se ajusta '
    + 'por ejes principales, que tienden a la diagonal en conjuntos de puntos planos o '
    + 'simétricos, así que tómela como una estimación sin validar y no como una extensión medida.',
  hintEnvelopeVolume: 'Envolvente: no es un volumen sólido. Una nube de puntos no tiene un interior cerrado.',
  hintBoundingSurface:
    'Área de la superficie de la caja envolvente (aproximada): la piel de la envolvente, '
    + 'no la superficie real (malla) del objeto.',
  hintAngular:
    'Proporción de los intervalos de dirección alrededor del centroide del conjunto de puntos que tienen '
    + 'retornos. Sigue la forma del escaneo: una superficie plana o laminar llena solo parte '
    + 'de la esfera, por completa que sea su captura.',

  sourceUnits: '(unidades de origen)',
  sourceUnitsSq: '(unidades de origen al cuadrado)',
  sourceUnitsCu: '(unidades de origen al cubo)',
  densityMetric: '{v} pts/m²',
  densitySource: '{v} pts por unidad de origen al cuadrado',

  unitsUnknown: 'unidades de origen (escala sin verificar, no se afirma que sean metros)',
  unitsGrid: 'unidades de origen (cuadrícula {grid}, no son metros sobre el terreno)',
  unitsMetres: 'metros',
  unitsFeet: 'pies (origen) → metros',
  unitsUsFeet: 'pies topográficos de EE. UU. (origen) → metros',
  unitsFactor: 'unidades de origen × {f} → metros',

  kSoftware: 'Software',
  kMetricVersion: 'Versión de métricas',
  kGenerated: 'Generado',
  kSource: 'Origen',
  sourceCombined: SCAN_BASIS_TEXT.sourceCombined[1],
  kScanType: 'Tipo de escaneo',
  kUnits: 'Unidades',
  kPoints: 'Puntos',
  kCoverage: 'Cobertura',
  kNote: 'Nota',
  kEvidence: 'Evidencia',
  kLanguage: 'Idioma',
  pointsLine: '{measured} medidos / {loaded} cargados en el visor',
  coverageLine: SCAN_BASIS_TEXT.coverageLine[1],
  truncated: SCAN_BASIS_TEXT.truncated[1],
  truncatedHeader: SCAN_BASIS_TEXT.truncatedHeader[1],

  notSurveyGrade: 'Aptitud: no tiene calidad topográfica salvo que se valide contra puntos de control en campo.',
  evidence:
    'Estimación de envolvente sin validar. Las áreas, los volúmenes, la cobertura angular y la '
    + 'densidad de este informe son estimaciones de envolvente y de cuadrícula a partir de la muestra de puntos '
    + 'cargada. Ninguna afirmación registrada las cubre, así que no tienen validación cruzada '
    + 'entre implementaciones ni validación en campo. No presente este documento como un '
    + 'entregable validado.',

  noteStream: 'Basado en los puntos cargados en el visor.',
  noteStreamPartial: SCAN_BASIS_TEXT.noteStreamPartial[1],
  noteUnitUnverified:
    'Las unidades de las coordenadas no están verificadas, así que dimensiones, áreas, volúmenes y '
    + 'densidades se dan en las unidades propias del archivo, no en metros. Confirme el SRC '
    + 'de origen para expresarlos en metros.',
  noteGridInterior:
    'Las unidades de la cuadrícula {grid} no son metros sobre el terreno, así que las dimensiones en planta, las áreas, el espaciado y la densidad se dan en unidades de origen y no se da un volumen encerrado. Las alturas están en metros.',
  noteGridInteriorAssumed:
    'Las unidades de la cuadrícula {grid} no son metros sobre el terreno, así que las dimensiones en planta, las áreas, el espaciado y la densidad se dan en unidades de origen y no se da un volumen encerrado. El archivo no declara la unidad de altura, así que las alturas suponen la unidad de la cuadrícula y se dan en metros.',
  noteGridObject:
    'Las unidades de la cuadrícula {grid} no son metros sobre el terreno, así que dimensiones, áreas, volúmenes, espaciado y densidad se dan en unidades de origen.',
  noteTooFewPoints: 'Todavía hay muy pocos puntos para medir este espacio.',
  noteStrayExcluded:
    'Retornos aislados fuera de la huella densa excluidos: {count}; las dimensiones describen '
    + 'el espacio escaneado, igual que la hoja del plano.',
  noteDensityScaled:
    'La densidad y la separación se escalan de un subconjunto medido de {measured} puntos a la muestra '
    + 'cargada de {loaded} puntos (suponiendo un submuestreo de paso uniforme, uno de cada n puntos). Las dimensiones y el área ocupada se miden en el mismo subconjunto, así que pueden quedar algo por debajo de la extensión completa. La muestra cargada es lo que tiene '
    + 'el visor, y puede ser a su vez un subconjunto del archivo.',
  noteDensityScaledClip:
    'La densidad y la separación se escalan de un subconjunto medido de {measured} puntos a {scaled} de los '
    + '{loaded} puntos cargados: los que conserva la caja de recorte, menos los marcados como Withheld '
    + '(suponiendo un submuestreo de paso uniforme, uno de cada n puntos). Las dimensiones y el área ocupada se miden en el mismo subconjunto, así que pueden quedar algo por debajo de la extensión completa. La muestra cargada es lo que tiene '
    + 'el visor, y puede ser a su vez un subconjunto del archivo.',
  noteDensityScaledWithheld:
    'La densidad y la separación se escalan de un subconjunto medido de {measured} puntos a {scaled} de los '
    + '{loaded} puntos cargados: los que no están marcados como Withheld '
    + '(suponiendo un submuestreo de paso uniforme, uno de cada n puntos). Las dimensiones y el área ocupada se miden en el mismo subconjunto, así que pueden quedar algo por debajo de la extensión completa. La muestra cargada es lo que tiene '
    + 'el visor, y puede ser a su vez un subconjunto del archivo.',
  noteMultipleLevels: 'Se detectó más de un nivel (por ejemplo plantas, un entrepiso, descansos de escalera o estanterías altas), así que no se da una única altura de piso a techo ni un volumen. Coloca una caja de recorte alrededor de un nivel, o de una zona sin nada entre el piso y el techo.',
  noteCloseSurface: 'Hay otra superficie amplia poco más arriba de la más baja, como una planta baja sobre el terreno exterior o un desnivel. Las alturas empiezan en la superficie más baja. Para medir desde la superior, coloca una caja de recorte alrededor de la parte que está sobre ella.',
  noteCeilingApproximate: 'Los techos suelen capturarse con pocos puntos: la altura de piso a techo y el volumen encerrado son aproximados.',
  noteCeilingMissing: 'Aún no se ha capturado un techo bien definido: la altura y el volumen no estarán disponibles hasta escanear la superficie superior.',
  noteLevelsUnsure: 'Hay una segunda superficie parecida a un piso sobre la más baja y no se encontró un techo bien definido, así que no se determinó el número de niveles. Para medir un nivel, coloca una caja de recorte alrededor de él.',
  noteWallsEstimate: 'Las cifras de muros y superficies planas son estimaciones prácticas, no un levantamiento certificado.',
  noteOpenObject: 'Objeto abierto: el volumen encerrado es una envolvente de caja, no una medición de un sólido.',
  noteAngularSubset:
    'La cobertura angular se cuenta en el mismo subconjunto y puede ser mucho menor que en todos los puntos cargados: ' +
    'las direcciones con pocos retornos desaparecen de una muestra reducida.',

  planTitle: 'Vista previa del plano (muros trazados a partir del escaneo)',
  notesTitle: 'Notas',
  provenanceTitle: 'Procedencia',
  continued: ' (continúa)',
  roomImperial: 'Cuarto {i} {area} {sqft}',
  sqFt: 'ft²',
  roomMetric: 'Cuarto {i} {area} m2',
  planDimsImperial: 'Extensión de los muros trazados: An {w} {ft} ({wAlt} m) x Fo {d} {ft} ({dAlt} m)',
  planDimsMetric: 'Extensión de los muros trazados: An {w} m ({wAlt} {ft}) x Fo {d} m ({dAlt} {ft})',
  planCaptionGraph:
    'Vista previa experimental: reconstrucción del grafo de muros a partir del escaneo, no un plano medido; requiere validación visual.',
  planCaptionTrace:
    'Vista previa experimental: muros trazados a partir del escaneo, no un plano medido; requiere validación visual.',
  planCaptionLines:
    'Vista previa del plano: muros ajustados como líneas rectas. Experimental, no apta para construcción.',
  planUnsureRooms:
    'Un cuarto con ~ comparte un muro con otro espacio escaneado, y solo se escaneó un lado de ese muro. Su área es una estimación.',
  planNeedsLevel:
    'No se dibuja: el escaneo tiene más de un nivel. Elija un nivel, o recorte el escaneo a un piso, para un reporte con su plano.',
  planNotDrawn: 'No se dibuja: {reason}',
  planLowestLevel: SCAN_BASIS_TEXT.planLowestLevel[1],
};

const PT: Catalog = {
  scanInterior: 'Espaço interno',
  scanObject: 'Objeto',
  untitled: 'Varredura sem título',
  unknown: 'desconhecido',

  secDimensions: 'Dimensões',
  secPlanes: 'Planos',
  secCapture: 'Qualidade da captura',
  secMeasurements: 'Medições',

  lxwxh: 'C x L x A',
  footprint: 'Área ocupada em planta',
  ceilingHeight: 'Pé-direito',
  enclosedVolume: 'Volume fechado',
  storeys: 'Pavimentos / níveis',
  storeysUnsure: 'Não determinado: há uma segunda superfície semelhante a um piso cerca de {h} acima da mais baixa',
  floor: 'Piso',
  ceiling: 'Teto',
  walls: 'Paredes',
  oriented: 'Orientada (C x L x A)',
  axisAligned: 'Alinhada aos eixos (C x L x A)',
  largest: 'Maior dimensão (não validada)',
  envelopeVolume: 'Volume do envelope',
  boundingSurface: 'Área da superfície envolvente',
  angularCoverage: 'Cobertura angular',
  points: 'Pontos (medidos / carregados)',
  density: 'Densidade',
  spacing: 'Espaçamento pela densidade',
  boundingFilled: 'Área ocupada do retângulo envolvente',
  colour: 'Cor (RGB)',
  status: 'Situação',

  present: 'Presente  {area}',
  notDetected: 'Não detectado',
  wallsValue: '{pct}% de cobertura / ~{n} direção(ões)',
  pointsValue: '{measured} medidos / {loaded} carregados',
  yes: 'Sim',
  no: 'Não',
  angularValue: '{pct}% das direções em torno do centroide',
  noMeasurements: 'Ainda não há medições disponíveis.',
  percent: '{pct}%',

  hintLargest:
    'Lado mais longo da caixa orientada, o valor principal de tamanho. A caixa é ajustada pelos '
    + 'eixos principais, que tendem à diagonal em conjuntos de pontos planos ou simétricos; trate-o '
    + 'como uma estimativa não validada, e não como uma extensão medida.',
  hintEnvelopeVolume: 'Envelope: não é um volume sólido. Uma nuvem de pontos não tem interior fechado.',
  hintBoundingSurface:
    'Área da superfície da caixa envolvente (aproximada): a pele do envelope, não a superfície '
    + 'real (malha) do objeto.',
  hintAngular:
    'Parcela dos intervalos de direção em torno do centroide do conjunto de pontos que têm retornos. Acompanha a '
    + 'forma da varredura: uma superfície plana ou laminar preenche só parte da esfera, por mais '
    + 'completa que seja a captura.',

  sourceUnits: '(unidades de origem)',
  sourceUnitsSq: '(unidades de origem ao quadrado)',
  sourceUnitsCu: '(unidades de origem ao cubo)',
  densityMetric: '{v} pts/m²',
  densitySource: '{v} pts por unidade de origem ao quadrado',

  unitsUnknown: 'unidades de origem (escala não verificada, não se afirma que sejam metros)',
  unitsGrid: 'unidades de origem (grade {grid}, não são metros no terreno)',
  unitsMetres: 'metros',
  unitsFeet: 'pés (origem) → metros',
  unitsUsFeet: 'pés topográficos dos EUA (origem) → metros',
  unitsFactor: 'unidades de origem × {f} → metros',

  kSoftware: 'Software',
  kMetricVersion: 'Versão das métricas',
  kGenerated: 'Gerado em',
  kSource: 'Origem',
  sourceCombined: SCAN_BASIS_TEXT.sourceCombined[2],
  kScanType: 'Tipo de varredura',
  kUnits: 'Unidades',
  kPoints: 'Pontos',
  kCoverage: 'Cobertura',
  kNote: 'Nota',
  kEvidence: 'Evidência',
  kLanguage: 'Idioma',
  pointsLine: '{measured} medidos / {loaded} carregados no visualizador',
  coverageLine: SCAN_BASIS_TEXT.coverageLine[2],
  truncated: SCAN_BASIS_TEXT.truncated[2],
  truncatedHeader: SCAN_BASIS_TEXT.truncatedHeader[2],

  notSurveyGrade: 'Adequação: sem qualidade de levantamento topográfico, salvo validação com pontos de controle em campo.',
  evidence:
    'Estimativa de envelope não validada. As áreas, os volumes, a cobertura angular e a densidade '
    + 'deste relatório são estimativas de envelope e de grade a partir da amostra de pontos carregada. Nenhuma '
    + 'afirmação registrada as cobre, portanto não têm validação cruzada entre implementações nem '
    + 'validação em campo. Não apresente este documento como um entregável validado.',

  noteStream: 'Com base nos pontos carregados no visualizador.',
  noteStreamPartial: SCAN_BASIS_TEXT.noteStreamPartial[2],
  noteUnitUnverified:
    'As unidades das coordenadas não foram verificadas, então dimensões, áreas, volumes e densidades '
    + 'são dados nas unidades do próprio arquivo, não em metros. Confirme o SRC de '
    + 'origem para expressá-los em metros.',
  noteGridInterior:
    'As unidades da grade {grid} não são metros no terreno, então as dimensões em planta, as áreas, o espaçamento e a densidade são dados em unidades de origem e nenhum volume fechado é dado. As alturas estão em metros.',
  noteGridInteriorAssumed:
    'As unidades da grade {grid} não são metros no terreno, então as dimensões em planta, as áreas, o espaçamento e a densidade são dados em unidades de origem e nenhum volume fechado é dado. O arquivo não declara a unidade de altura, então as alturas supõem a unidade da grade e são dadas em metros.',
  noteGridObject:
    'As unidades da grade {grid} não são metros no terreno, então dimensões, áreas, volumes, espaçamento e densidade são dados em unidades de origem.',
  noteTooFewPoints: 'Ainda não há pontos suficientes para medir este espaço.',
  noteStrayExcluded:
    'Retornos isolados fora da área densa em planta excluídos: {count}; as dimensões descrevem o '
    + 'espaço escaneado, como na folha da planta.',
  noteDensityScaled:
    'A densidade e o espaçamento são escalados de um subconjunto medido de {measured} pontos para a '
    + 'amostra carregada de {loaded} pontos (supondo subamostragem de passo uniforme, um a cada n pontos). As dimensões e a área ocupada são medidas no mesmo subconjunto, por isso podem ficar um pouco abaixo da extensão completa. A amostra carregada é o que '
    + 'o visualizador tem, e pode ela mesma ser um subconjunto do arquivo.',
  noteDensityScaledClip:
    'A densidade e o espaçamento são escalados de um subconjunto medido de {measured} pontos para {scaled} dos '
    + '{loaded} pontos carregados: os que a caixa de recorte mantém, menos os marcados como Withheld '
    + '(supondo subamostragem de passo uniforme, um a cada n pontos). As dimensões e a área ocupada são medidas no mesmo subconjunto, por isso podem ficar um pouco abaixo da extensão completa. A amostra carregada é o que '
    + 'o visualizador tem, e pode ela mesma ser um subconjunto do arquivo.',
  noteDensityScaledWithheld:
    'A densidade e o espaçamento são escalados de um subconjunto medido de {measured} pontos para {scaled} dos '
    + '{loaded} pontos carregados: os que não estão marcados como Withheld '
    + '(supondo subamostragem de passo uniforme, um a cada n pontos). As dimensões e a área ocupada são medidas no mesmo subconjunto, por isso podem ficar um pouco abaixo da extensão completa. A amostra carregada é o que '
    + 'o visualizador tem, e pode ela mesma ser um subconjunto do arquivo.',
  noteMultipleLevels: 'Foi detectado mais de um nível (por exemplo pavimentos, um mezanino, patamares de escada ou prateleiras altas), por isso não é dado um único pé-direito nem um volume. Coloque uma caixa de recorte em volta de um nível, ou de uma área sem nada entre o piso e o teto.',
  noteCloseSurface: 'Há outra superfície ampla pouco acima da mais baixa, como um térreo acima do terreno externo ou um desnível. As alturas começam na superfície mais baixa. Para medir a partir da superior, coloque uma caixa de recorte em volta da parte acima dela.',
  noteCeilingApproximate: 'Tetos costumam ser capturados com poucos pontos: o pé-direito e o volume fechado são aproximados.',
  noteCeilingMissing: 'Ainda não há um teto bem definido capturado: altura e volume ficam indisponíveis até a superfície superior ser escaneada.',
  noteLevelsUnsure: 'Há uma segunda superfície semelhante a um piso acima da mais baixa e nenhum teto bem definido foi encontrado, por isso o número de níveis não foi determinado. Para medir um nível, coloque uma caixa de recorte em volta dele.',
  noteWallsEstimate: 'Os valores de paredes e planos são estimativas práticas, não um levantamento certificado.',
  noteOpenObject: 'Objeto aberto: o volume fechado é um envelope de caixa, não a medição de um sólido.',
  noteAngularSubset:
    'A cobertura angular é contada no mesmo subconjunto e pode ficar muito abaixo da obtida com todos os pontos carregados: ' +
    'as direções com poucos retornos desaparecem de uma amostra reduzida.',

  planTitle: 'Prévia da planta (paredes traçadas a partir da varredura)',
  notesTitle: 'Notas',
  provenanceTitle: 'Proveniência',
  continued: ' (continua)',
  roomImperial: 'Ambiente {i} {area} {sqft}',
  sqFt: 'ft²',
  roomMetric: 'Ambiente {i} {area} m2',
  planDimsImperial: 'Extensão das paredes traçadas: L {w} {ft} ({wAlt} m) x P {d} {ft} ({dAlt} m)',
  planDimsMetric: 'Extensão das paredes traçadas: L {w} m ({wAlt} {ft}) x P {d} m ({dAlt} {ft})',
  planCaptionGraph:
    'Prévia experimental: reconstrução do grafo de paredes a partir da varredura, não uma planta medida; requer validação visual.',
  planCaptionTrace:
    'Prévia experimental: paredes traçadas a partir da varredura, não uma planta medida; requer validação visual.',
  planCaptionLines:
    'Prévia da planta: paredes ajustadas como linhas retas. Experimental, não destinada à construção.',
  planUnsureRooms:
    'Um ambiente com ~ divide uma parede com outro espaço escaneado, e só um lado dessa parede foi escaneado. Sua área é uma estimativa.',
  planNeedsLevel:
    'Não desenhada: a varredura tem mais de um nível. Escolha um nível, ou recorte a varredura a um pavimento, para um relatório com a planta.',
  planNotDrawn: 'Não desenhada: {reason}',
  planLowestLevel: SCAN_BASIS_TEXT.planLowestLevel[2],
};

const FR: Catalog = {
  scanInterior: 'Espace intérieur',
  scanObject: 'Objet',
  untitled: 'Scan sans titre',
  unknown: 'inconnue',

  secDimensions: 'Dimensions',
  secPlanes: 'Surfaces planes',
  secCapture: 'Qualité de capture',
  secMeasurements: 'Mesures',

  lxwxh: 'L x l x H',
  footprint: "Surface d'emprise",
  ceilingHeight: 'Hauteur sous plafond',
  enclosedVolume: 'Volume englobé',
  storeys: 'Niveaux',
  storeysUnsure: 'Non déterminé : une deuxième surface semblable à un sol se trouve environ {h} au-dessus de la plus basse',
  floor: 'Sol',
  ceiling: 'Plafond',
  walls: 'Murs',
  oriented: 'Orientée (L x l x H)',
  axisAligned: 'Alignée sur les axes (L x l x H)',
  largest: 'Plus grande dimension (non validée)',
  envelopeVolume: "Volume de l'enveloppe",
  boundingSurface: "Surface de l'enveloppe",
  angularCoverage: 'Couverture angulaire',
  points: 'Points (mesurés / chargés)',
  density: 'Densité',
  spacing: "Espacement d'après la densité",
  boundingFilled: 'Remplissage du rectangle englobant',
  colour: 'Couleur (RVB)',
  status: 'État',

  present: 'Présent  {area}',
  notDetected: 'Non détecté',
  wallsValue: '{pct} % de couverture / ~{n} direction(s)',
  pointsValue: '{measured} mesurés / {loaded} chargés',
  yes: 'Oui',
  no: 'Non',
  angularValue: '{pct} % des directions autour du centroïde',
  noMeasurements: 'Aucune mesure disponible pour le moment.',
  percent: '{pct} %',

  hintLargest:
    "Plus long côté de la boîte orientée, la principale valeur de taille. La boîte est ajustée sur les "
    + "axes principaux, qui dérivent vers la diagonale pour des nuages plats ou symétriques : à traiter "
    + "comme une estimation non validée, et non comme une étendue mesurée.",
  hintEnvelopeVolume: "Enveloppe : ce n'est pas un volume plein. Un nuage de points n'a pas d'intérieur étanche.",
  hintBoundingSurface:
    "Surface de la boîte englobante (approximative) : la peau de l'enveloppe, pas la surface réelle "
    + "(maillage) de l'objet.",
  hintAngular:
    "Part des directions autour du centroïde du nuage qui reçoivent des retours. Elle suit la forme du "
    + "scan : une surface plane ou en feuille ne remplit qu'une partie de la sphère, aussi complète "
    + "que soit la capture.",

  sourceUnits: '(unités source)',
  sourceUnitsSq: '(unités source carrées)',
  sourceUnitsCu: '(unités source cubes)',
  densityMetric: '{v} pts/m²',
  densitySource: '{v} pts par unité source carrée',

  unitsUnknown: 'unités source (échelle non vérifiée, non affirmée en mètres)',
  unitsGrid: 'unités source (grille {grid}, pas des mètres au sol)',
  unitsMetres: 'mètres',
  unitsFeet: 'pieds (source) → mètres',
  unitsUsFeet: "pieds d'arpentage US (source) → mètres",
  unitsFactor: 'unités source × {f} → mètres',

  kSoftware: 'Logiciel',
  kMetricVersion: 'Version des métriques',
  kGenerated: 'Généré le',
  kSource: 'Source',
  sourceCombined: SCAN_BASIS_TEXT.sourceCombined[3],
  kScanType: 'Type de scan',
  kUnits: 'Unités',
  kPoints: 'Points',
  kCoverage: 'Couverture',
  kNote: 'Note',
  kEvidence: "Éléments d'appui",
  kLanguage: 'Langue',
  pointsLine: '{measured} mesurés / {loaded} chargés dans la visionneuse',
  coverageLine: SCAN_BASIS_TEXT.coverageLine[3],
  truncated: SCAN_BASIS_TEXT.truncated[3],
  truncatedHeader: SCAN_BASIS_TEXT.truncatedHeader[3],

  notSurveyGrade: "Usage : pas de qualité topographique sans validation par des points de contrôle terrain.",
  evidence:
    "Estimation d'enveloppe non validée. Les surfaces, les volumes, la couverture angulaire et la densité "
    + "sont des estimations d'enveloppe et de grille à partir de l'échantillon de points chargé. Aucune "
    + "affirmation enregistrée ne les couvre : elles n'ont ni validation croisée entre "
    + "implémentations ni validation terrain. Ne présentez pas ce document comme un livrable validé.",

  noteStream: 'Calculé sur les points chargés dans la visionneuse.',
  noteStreamPartial: SCAN_BASIS_TEXT.noteStreamPartial[3],
  noteUnitUnverified:
    "Les unités des coordonnées ne sont pas vérifiées : dimensions, surfaces, volumes et densités "
    + "sont donnés dans les unités du fichier, pas en mètres. Confirmez le SCR source "
    + "pour les exprimer en mètres.",
  noteGridInterior:
    "Les unités de la grille {grid} ne sont pas des mètres au sol : dimensions en plan, surfaces, espacement et densité sont donnés en unités source et aucun volume clos n'est donné. Les hauteurs sont en mètres.",
  noteGridInteriorAssumed:
    "Les unités de la grille {grid} ne sont pas des mètres au sol : dimensions en plan, surfaces, espacement et densité sont donnés en unités source et aucun volume clos n'est donné. Le fichier ne déclare pas d'unité de hauteur : les hauteurs supposent l'unité de la grille et sont données en mètres.",
  noteGridObject:
    'Les unités de la grille {grid} ne sont pas des mètres au sol : dimensions, surfaces, volumes, espacement et densité sont donnés en unités source.',
  noteTooFewPoints: "Trop peu de points pour mesurer cet espace pour l'instant.",
  noteStrayExcluded:
    "Retours isolés hors de l'emprise dense exclus : {count} ; les dimensions décrivent "
    + "l'espace scanné, comme la feuille du plan.",
  noteDensityScaled:
    "La densité et l'espacement sont extrapolés d'un sous-ensemble mesuré de {measured} points à "
    + "l'échantillon chargé de {loaded} points (hypothèse d'un pas régulier). Les dimensions et l'emprise sont mesurées sur ce même sous-ensemble, et peuvent donc être un peu inférieures à l'étendue complète. L'échantillon chargé est "
    + "ce que contient la visionneuse, et peut lui-même n'être qu'une partie du fichier.",
  noteDensityScaledClip:
    "La densité et l'espacement sont extrapolés d'un sous-ensemble mesuré de {measured} points à {scaled} des "
    + "{loaded} points chargés : ceux que la boîte de découpe conserve, moins ceux marqués Withheld "
    + "(hypothèse d'un pas régulier). Les dimensions et l'emprise sont mesurées sur ce même sous-ensemble, et peuvent donc être un peu inférieures à l'étendue complète. L'échantillon chargé est "
    + "ce que contient la visionneuse, et peut lui-même n'être qu'une partie du fichier.",
  noteDensityScaledWithheld:
    "La densité et l'espacement sont extrapolés d'un sous-ensemble mesuré de {measured} points à {scaled} des "
    + "{loaded} points chargés : ceux qui ne sont pas marqués Withheld "
    + "(hypothèse d'un pas régulier). Les dimensions et l'emprise sont mesurées sur ce même sous-ensemble, et peuvent donc être un peu inférieures à l'étendue complète. L'échantillon chargé est "
    + "ce que contient la visionneuse, et peut lui-même n'être qu'une partie du fichier.",
  noteMultipleLevels: "Plusieurs niveaux détectés (par exemple étages, mezzanine, paliers d'escalier ou rayonnages hauts) : aucune hauteur sous plafond ni aucun volume unique n'est donné. Placez une boîte de découpe autour d'un niveau, ou d'une zone dégagée du sol au plafond.",
  noteCloseSurface: "Une autre surface étendue se trouve peu au-dessus de la plus basse, comme un rez-de-chaussée au-dessus du terrain extérieur ou un demi-niveau. Les hauteurs partent de la surface la plus basse. Pour mesurer depuis la plus haute, placez une boîte de découpe autour de la partie située au-dessus.",
  noteCeilingApproximate: 'Les plafonds sont souvent peu captés : la hauteur sous plafond et le volume englobé sont approximatifs.',
  noteCeilingMissing: "Aucun plafond net n'est encore capté : hauteur et volume restent indisponibles tant que la surface supérieure n'est pas scannée.",
  noteLevelsUnsure: "Une deuxième surface semblable à un sol se trouve au-dessus de la plus basse et aucun plafond net n'a été trouvé : le nombre de niveaux n'a pas été déterminé. Pour mesurer un niveau, placez une boîte de découpe autour de lui.",
  noteWallsEstimate: 'Les valeurs des murs et des surfaces planes sont des estimations pratiques, pas un levé certifié.',
  noteOpenObject: "Objet ouvert : le volume englobé est une enveloppe de boîte, pas la mesure d'un solide.",
  noteAngularSubset:
    "La couverture angulaire est comptée sur le même sous-ensemble et peut être bien plus faible que sur tous les points chargés : " +
    "les directions avec peu de retours disparaissent d'un échantillon allégé.",

  planTitle: 'Aperçu du plan (murs tracés à partir du scan)',
  notesTitle: 'Notes',
  provenanceTitle: 'Provenance',
  continued: ' (suite)',
  roomImperial: 'Pièce {i} {area} {sqft}',
  sqFt: 'ft²',
  roomMetric: 'Pièce {i} {area} m2',
  planDimsImperial: 'Étendue des murs tracés : l {w} {ft} ({wAlt} m) x P {d} {ft} ({dAlt} m)',
  planDimsMetric: 'Étendue des murs tracés : l {w} m ({wAlt} {ft}) x P {d} m ({dAlt} {ft})',
  planCaptionGraph:
    "Aperçu expérimental : reconstruction du graphe des murs à partir du scan, pas un plan mesuré ; à valider visuellement.",
  planCaptionTrace:
    "Aperçu expérimental : murs tracés à partir du scan, pas un plan mesuré ; à valider visuellement.",
  planCaptionLines:
    'Aperçu du plan : murs ajustés en lignes droites. Expérimental, ne pas utiliser pour la construction.',
  planUnsureRooms:
    'Une pièce avec ~ partage un mur avec un autre espace scanné, et un seul côté de ce mur a été scanné. Sa surface est estimée.',
  planNeedsLevel:
    'Non tracé : le scan a plus d\'un niveau. Choisissez un niveau, ou limitez le scan à un étage, pour un rapport avec son plan.',
  planNotDrawn: 'Non tracé : {reason}',
  planLowestLevel: SCAN_BASIS_TEXT.planLowestLevel[3],
};

const DE: Catalog = {
  scanInterior: 'Innenraum',
  scanObject: 'Objekt',
  untitled: 'Unbenannter Scan',
  unknown: 'unbekannt',

  secDimensions: 'Abmessungen',
  secPlanes: 'Ebene Flächen',
  secCapture: 'Erfassungsqualität',
  secMeasurements: 'Messungen',

  lxwxh: 'L x B x H',
  footprint: 'Belegte Grundfläche',
  ceilingHeight: 'Raumhöhe',
  enclosedVolume: 'Umschlossenes Volumen',
  storeys: 'Geschosse / Ebenen',
  storeysUnsure: 'Nicht bestimmt: Eine zweite bodenähnliche Fläche liegt etwa {h} über der untersten',
  floor: 'Boden',
  ceiling: 'Decke',
  walls: 'Wände',
  oriented: 'Orientiert (L x B x H)',
  axisAligned: 'Achsparallel (L x B x H)',
  largest: 'Größte Abmessung (nicht validiert)',
  envelopeVolume: 'Hüllvolumen',
  boundingSurface: 'Hüllflächeninhalt',
  angularCoverage: 'Winkelabdeckung',
  points: 'Punkte (gemessen / geladen)',
  density: 'Dichte',
  spacing: 'Punktabstand aus Dichte',
  boundingFilled: 'Gefüllter Anteil des Hüllrechtecks',
  colour: 'Farbe (RGB)',
  status: 'Status',

  present: 'Vorhanden  {area}',
  notDetected: 'Nicht erkannt',
  wallsValue: '{pct} % Abdeckung / ~{n} Richtung(en)',
  pointsValue: '{measured} gemessen / {loaded} geladen',
  yes: 'Ja',
  no: 'Nein',
  angularValue: '{pct} % der Richtungen um den Schwerpunkt',
  noMeasurements: 'Noch keine Messungen verfügbar.',
  percent: '{pct} %',

  hintLargest:
    'Längste Seite des orientierten Quaders, die maßgebliche Größenangabe. Der Quader wird über die '
    + 'Hauptachsen angepasst, die bei flachen oder symmetrischen Punktmengen zur Diagonale driften; '
    + 'als nicht validierte Schätzung behandeln, nicht als gemessene Ausdehnung.',
  hintEnvelopeVolume: 'Hülle: kein Festkörpervolumen. Eine Punktwolke hat kein dichtes Inneres.',
  hintBoundingSurface:
    'Oberfläche des Hüllquaders (näherungsweise): die Haut der Hülle, nicht die tatsächliche '
    + '(Netz-)Oberfläche des Objekts.',
  hintAngular:
    'Anteil der Richtungen um den Schwerpunkt der Punktmenge, aus denen Echos vorliegen. Er folgt '
    + 'der Form des Scans: Eine flache oder blattartige Fläche füllt nur einen Teil der Kugel, wie '
    + 'vollständig sie auch erfasst wurde.',

  sourceUnits: '(Quelleinheiten)',
  sourceUnitsSq: '(Quelleinheiten im Quadrat)',
  sourceUnitsCu: '(Quelleinheiten hoch drei)',
  densityMetric: '{v} Pkt./m²',
  densitySource: '{v} Pkt. pro Quelleinheit im Quadrat',

  unitsUnknown: 'Quelleinheiten (Maßstab nicht geprüft, nicht als Meter angegeben)',
  unitsGrid: 'Quelleinheiten (Raster {grid}, keine Meter im Gelände)',
  unitsMetres: 'Meter',
  unitsFeet: 'Fuß (Quelle) → Meter',
  unitsUsFeet: 'US-Vermessungsfuß (Quelle) → Meter',
  unitsFactor: 'Quelleinheiten × {f} → Meter',

  kSoftware: 'Software',
  kMetricVersion: 'Metrikversion',
  kGenerated: 'Erstellt',
  kSource: 'Quelle',
  sourceCombined: SCAN_BASIS_TEXT.sourceCombined[4],
  kScanType: 'Scantyp',
  kUnits: 'Einheiten',
  kPoints: 'Punkte',
  kCoverage: 'Abdeckung',
  kNote: 'Hinweis',
  kEvidence: 'Evidenz',
  kLanguage: 'Sprache',
  pointsLine: '{measured} gemessen / {loaded} im Viewer geladen',
  coverageLine: SCAN_BASIS_TEXT.coverageLine[4],
  truncated: SCAN_BASIS_TEXT.truncated[4],
  truncatedHeader: SCAN_BASIS_TEXT.truncatedHeader[4],

  notSurveyGrade: 'Eignung: nicht vermessungstauglich, sofern nicht anhand von Kontrollpunkten im Feld validiert.',
  evidence:
    'Nicht validierte Hüllschätzung. Flächen, Volumen, Winkelabdeckung und Dichte sind Hüll- und '
    + 'Rasterschätzungen aus der geladenen Punktstichprobe. Keine registrierte Aussage deckt sie ab, '
    + 'daher haben sie weder eine Kreuzvalidierung zwischen Implementierungen noch eine '
    + 'Feldvalidierung. Dieses Dokument nicht als validiertes Lieferergebnis darstellen.',

  noteStream: 'Beruht auf den im Viewer geladenen Punkten.',
  noteStreamPartial: SCAN_BASIS_TEXT.noteStreamPartial[4],
  noteUnitUnverified:
    'Die Koordinateneinheiten sind nicht geprüft, daher sind Abmessungen, Flächen, Volumen und Dichten '
    + 'in den eigenen Einheiten der Datei angegeben, nicht in Metern. Das Quell-KBS bestätigen, '
    + 'um sie in Metern anzugeben.',
  noteGridInterior:
    'Die Rastereinheiten von {grid} sind keine Meter im Gelände, daher sind Grundrissmaße, Flächen, Punktabstand und Dichte in Quelleinheiten angegeben und es wird kein umschlossenes Volumen angegeben. Höhen sind in Metern.',
  noteGridInteriorAssumed:
    'Die Rastereinheiten von {grid} sind keine Meter im Gelände, daher sind Grundrissmaße, Flächen, Punktabstand und Dichte in Quelleinheiten angegeben und es wird kein umschlossenes Volumen angegeben. Die Datei gibt keine Höheneinheit an, daher wird für Höhen die Einheit des Rasters angenommen; sie sind in Metern angegeben.',
  noteGridObject:
    'Die Rastereinheiten von {grid} sind keine Meter im Gelände, daher sind Abmessungen, Flächen, Volumen, Punktabstand und Dichte in Quelleinheiten angegeben.',
  noteTooFewPoints: 'Noch zu wenige Punkte, um diesen Raum zu messen.',
  noteStrayExcluded:
    'Ausgeschlossene vereinzelte Echos außerhalb der dichten Grundfläche: {count}; die '
    + 'Abmessungen beschreiben den gescannten Raum, wie das Grundrissblatt.',
  noteDensityScaled:
    'Dichte und Punktabstand werden von einer gemessenen Teilmenge mit {measured} Punkten auf die '
    + 'geladene Stichprobe mit {loaded} Punkten hochgerechnet (Annahme gleichmäßiger Ausdünnung). Abmessungen und Grundfläche werden an derselben Teilmenge gemessen und können daher etwas kürzer ausfallen als die volle Ausdehnung. Die '
    + 'geladene Stichprobe ist das, was der Viewer hält, und kann selbst eine Teilmenge der Datei sein.',
  noteDensityScaledClip:
    'Dichte und Punktabstand werden von einer gemessenen Teilmenge mit {measured} Punkten auf {scaled} der '
    + '{loaded} geladenen Punkte hochgerechnet: die, die die Zuschnittbox behält, abzüglich der als Withheld '
    + 'markierten (Annahme gleichmäßiger Ausdünnung). Abmessungen und Grundfläche werden an derselben Teilmenge gemessen und können daher etwas kürzer ausfallen als die volle Ausdehnung. Die geladene Stichprobe ist das, was der Viewer hält, '
    + 'und kann selbst eine Teilmenge der Datei sein.',
  noteDensityScaledWithheld:
    'Dichte und Punktabstand werden von einer gemessenen Teilmenge mit {measured} Punkten auf {scaled} der '
    + '{loaded} geladenen Punkte hochgerechnet: die nicht als Withheld markierten '
    + '(Annahme gleichmäßiger Ausdünnung). Abmessungen und Grundfläche werden an derselben Teilmenge gemessen und können daher etwas kürzer ausfallen als die volle Ausdehnung. Die geladene Stichprobe ist das, was der Viewer hält, '
    + 'und kann selbst eine Teilmenge der Datei sein.',
  noteMultipleLevels: 'Mehr als eine Ebene erkannt (zum Beispiel Geschosse, eine Zwischenebene, Treppenpodeste oder hohe Regale), daher werden keine einzelne Raumhöhe und kein Volumen angegeben. Legen Sie eine Schnittbox um eine Ebene oder um einen Bereich, der vom Boden bis zur Decke frei ist.',
  noteCloseSurface: 'Eine weitere ausgedehnte Fläche liegt knapp über der untersten, etwa ein Erdgeschoss über dem Außengelände oder ein Halbgeschoss. Die Höhen beginnen an der untersten Fläche. Um ab der höheren zu messen, legen Sie eine Schnittbox um den Teil darüber.',
  noteCeilingApproximate: 'Decken werden oft nur spärlich erfasst: Raumhöhe und umschlossenes Volumen sind Näherungswerte.',
  noteCeilingMissing: 'Noch keine klare Decke erfasst: Höhe und Volumen sind erst verfügbar, wenn die obere Fläche gescannt ist.',
  noteLevelsUnsure: 'Über der untersten Fläche liegt eine zweite bodenähnliche Fläche, und es wurde keine klare Decke gefunden, daher wurde die Zahl der Ebenen nicht bestimmt. Um eine Ebene zu messen, legen Sie eine Schnittbox um sie.',
  noteWallsEstimate: 'Werte für Wände und ebene Flächen sind pragmatische Schätzungen, keine zertifizierte Vermessung.',
  noteOpenObject: 'Offenes Objekt: Das umschlossene Volumen ist eine Quaderhülle, keine Festkörpermessung.',
  noteAngularSubset:
    'Die Winkelabdeckung wird auf derselben Teilmenge gezählt und kann deutlich niedriger ausfallen als auf allen geladenen Punkten: ' +
    'Richtungen mit wenigen Rückläufern fallen aus einer ausgedünnten Stichprobe heraus.',

  planTitle: 'Grundrissvorschau (Wände aus dem Scan nachgezeichnet)',
  notesTitle: 'Hinweise',
  provenanceTitle: 'Herkunft',
  continued: ' (Fortsetzung)',
  roomImperial: 'Raum {i} {area} {sqft}',
  sqFt: 'ft²',
  roomMetric: 'Raum {i} {area} m2',
  planDimsImperial: 'Ausdehnung der nachgezeichneten Wände: B {w} {ft} ({wAlt} m) x T {d} {ft} ({dAlt} m)',
  planDimsMetric: 'Ausdehnung der nachgezeichneten Wände: B {w} m ({wAlt} {ft}) x T {d} m ({dAlt} {ft})',
  planCaptionGraph:
    'Experimentelle Vorschau: Rekonstruktion des Wandgraphen aus dem Scan, kein gemessener Grundriss; visuelle Prüfung erforderlich.',
  planCaptionTrace:
    'Experimentelle Vorschau: Wände aus dem Scan nachgezeichnet, kein gemessener Grundriss; visuelle Prüfung erforderlich.',
  planCaptionLines:
    'Grundrissvorschau: Wände als gerade Linien eingepasst. Experimentell, nicht für den Bau.',
  planUnsureRooms:
    'Ein Raum mit ~ teilt eine Wand mit einem anderen gescannten Bereich, und nur eine Seite dieser Wand wurde gescannt. Seine Fläche ist ein Schätzwert.',
  planNeedsLevel:
    'Nicht gezeichnet: Der Scan hat mehr als eine Ebene. Wählen Sie eine Ebene, oder beschneiden Sie den Scan auf ein Geschoss, für einen Bericht mit Grundriss.',
  planNotDrawn: 'Nicht gezeichnet: {reason}',
  planLowestLevel: SCAN_BASIS_TEXT.planLowestLevel[4],
};

export const SPACE_REPORT_TEXT: Readonly<Record<ExportLanguage, Catalog>> = { en: EN, es: ES, pt: PT, fr: FR, de: DE };
