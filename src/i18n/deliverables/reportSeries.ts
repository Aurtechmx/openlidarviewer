/**
 * reportSeries.ts: the words a report series adds to the contour map sheet's,
 * in each export language: English, Spanish (Mexico), Portuguese (Brazil),
 * French, German.
 *
 * Parameters: `{n}` is a figure, rewritten in the number style; `{u_x}` is
 * copied exactly (a name, a scale, or a phrase already in the language).
 */
type Row = readonly [en: string, es: string, pt: string, fr: string, de: string];
const rows = <K extends string>(r: Record<K, Row>): Readonly<Record<K, Row>> => r;

export const REPORT_SERIES_TEXT = rows({
  // ── document, heads and references ─────────────────────────────────────
  title: ['Report series', 'Serie de informe', 'Série de relatório', 'Série de rapport', 'Berichtsreihe'],
  kicker: ['REPORT SERIES  ·  ITEM {n} OF {m}', 'SERIE DE INFORME  ·  ELEMENTO {n} DE {m}', 'SÉRIE DE RELATÓRIO  ·  ITEM {n} DE {m}', 'SÉRIE DE RAPPORT  ·  ÉLÉMENT {n} SUR {m}', 'BERICHTSREIHE  ·  ELEMENT {n} VON {m}'],
  foot: ['OpenLiDARViewer - report series', 'OpenLiDARViewer - serie de informe', 'OpenLiDARViewer - série de relatório', 'OpenLiDARViewer - série de rapport', 'OpenLiDARViewer - Berichtsreihe'],
  subPlan: ['Map in plan, from the analysed ground surface', 'Mapa en planta, de la superficie de terreno analizada', 'Mapa em planta, da superfície de terreno analisada', 'Carte en plan, à partir de la surface de sol analysée', 'Karte im Grundriss, aus der ausgewerteten Geländeoberfläche'],
  subZone: ['Zone summary, from the analysed ground surface', 'Resumen de zona, de la superficie de terreno analizada', 'Resumo da zona, da superfície de terreno analisada', 'Résumé de zone, à partir de la surface de sol analysée', 'Zonenübersicht, aus der ausgewerteten Geländeoberfläche'],
  subPerspective: ['Perspective view, not to scale', 'Vista en perspectiva, sin escala', 'Vista em perspectiva, sem escala', "Vue en perspective, pas à l'échelle", 'Perspektivische Ansicht, nicht maßstäblich'],
  subParallel: ['Parallel view, not to scale', 'Vista paralela, sin escala', 'Vista paralela, sem escala', "Vue parallèle, pas à l'échelle", 'Parallelansicht, nicht maßstäblich'],
  annex: ['ANNEX  ·  ITEM {n}', 'ANEXO  ·  ELEMENTO {n}', 'ANEXO  ·  ITEM {n}', 'ANNEXE  ·  ÉLÉMENT {n}', 'ANHANG  ·  ELEMENT {n}'],
  annexPart: ['Part {n} of {m}', 'Parte {n} de {m}', 'Parte {n} de {m}', 'Partie {n} sur {m}', 'Teil {n} von {m}'],
  annexFrom: ['Full text of the item on page {n}.', 'Texto completo del elemento de la página {n}.', 'Texto completo do item da página {n}.', "Texte complet de l'élément de la page {n}.", 'Vollständiger Text des Elements auf Seite {n}.'],
  annexTo: ['The full text is on page {n}.', 'El texto completo está en la página {n}.', 'O texto completo está na página {n}.', 'Le texte complet est à la page {n}.', 'Der vollständige Text steht auf Seite {n}.'],
  method: ['Method and accuracy of the terrain', 'Método y exactitud del terreno', 'Método e exatidão do terreno', 'Méthode et exactitude du terrain', 'Verfahren und Genauigkeit des Geländes'],

  // ── the item ───────────────────────────────────────────────────────────
  finding: ['Finding', 'Hallazgo', 'Constatação', 'Constat', 'Befund'],
  zone: ['Zone summary', 'Resumen de zona', 'Resumo da zona', 'Résumé de zone', 'Zonenübersicht'],
  facts: ['Source and basis', 'Fuente y base', 'Fonte e base', 'Source et base', 'Quelle und Grundlage'],
  zoneTitle: ['Zone: {u_name}', 'Zona: {u_name}', 'Zona: {u_name}', 'Zone : {u_name}', 'Zone: {u_name}'],
  note: ['Note', 'Nota', 'Nota', 'Note', 'Notiz'],
  kType: ['Type', 'Tipo', 'Tipo', 'Type', 'Art'],
  tNote: ['Note', 'Nota', 'Nota', 'Note', 'Notiz'],
  tInfo: ['Info', 'Información', 'Informação', 'Information', 'Information'],
  tWarning: ['Warning', 'Advertencia', 'Aviso', 'Avertissement', 'Warnung'],
  tIssue: ['Issue', 'Incidencia', 'Problema', 'Anomalie', 'Mangel'],
  kSeverity: ['Severity', 'Gravedad', 'Gravidade', 'Gravité', 'Schweregrad'],
  sLow: ['Low', 'Baja', 'Baixa', 'Faible', 'Gering'],
  sMedium: ['Medium', 'Media', 'Média', 'Moyenne', 'Mittel'],
  sHigh: ['High', 'Alta', 'Alta', 'Élevée', 'Hoch'],
  sCritical: ['Critical', 'Crítica', 'Crítica', 'Critique', 'Kritisch'],
  kStatus: ['Status', 'Estado', 'Situação', 'État', 'Status'],
  open: ['Open', 'Abierta', 'Aberta', 'Ouverte', 'Offen'],
  resolved: ['Resolved', 'Resuelta', 'Resolvida', 'Résolue', 'Behoben'],
  kPosition: ['Position', 'Posición', 'Posição', 'Position', 'Lage'],
  kCreated: ['Created', 'Creado', 'Criado', 'Créé', 'Angelegt'],
  kUpdated: ['Last edited', 'Última edición', 'Última edição', 'Dernière modification', 'Zuletzt bearbeitet'],
  kObserved: ['Observed', 'Observado', 'Observado', 'Observé', 'Beobachtet'],
  measured: ['Linked measurement: {u_name}', 'Medición vinculada: {u_name}', 'Medição vinculada: {u_name}', 'Mesure liée : {u_name}', 'Verknüpfte Messung: {u_name}'],
  markKey: ['Position of the finding', 'Posición del hallazgo', 'Posição da constatação', 'Position du constat', 'Lage des Befunds'],
  zoneKey: ['Outline of the zone', 'Contorno de la zona', 'Contorno da zona', 'Contour de la zone', 'Umriss der Zone'],

  // ── the zone's figures ─────────────────────────────────────────────────
  kSelected: ['Cells inside', 'Celdas dentro', 'Células dentro', "Cellules à l'intérieur", 'Zellen innerhalb'],
  kMeasured: ['Measured', 'Medidas', 'Medidas', 'Mesurées', 'Gemessen'],
  kInterpolated: ['Interpolated', 'Interpoladas', 'Interpoladas', 'Interpolées', 'Interpoliert'],
  kMissing: ['No height', 'Sin altura', 'Sem altura', 'Sans altitude', 'Ohne Höhe'],
  kAllHeights: ['All heights', 'Todas las alturas', 'Todas as alturas', 'Toutes les altitudes', 'Alle Höhen'],
  kMeasuredHeights: ['Measured heights', 'Alturas medidas', 'Alturas medidas', 'Altitudes mesurées', 'Gemessene Höhen'],
  heights: ['{n} to {m} {u_unit}, mean {k} {u_unit}', '{n} a {m} {u_unit}, media {k} {u_unit}', '{n} a {m} {u_unit}, média {k} {u_unit}', '{n} à {m} {u_unit}, moyenne {k} {u_unit}', '{n} bis {m} {u_unit}, Mittel {k} {u_unit}'],
  noHeights: ['none', 'ninguna', 'nenhuma', 'aucune', 'keine'],
  zoneRule: ['Whole cells are counted when their centre is inside the outline or on it. Interpolated cells have no ground return of their own.', 'Se cuentan celdas enteras cuyo centro está dentro del contorno o sobre él. Las celdas interpoladas no tienen retorno de terreno propio.', 'São contadas células inteiras cujo centro está dentro do contorno ou sobre ele. As células interpoladas não têm retorno de terreno próprio.', "Les cellules entières sont comptées lorsque leur centre est à l'intérieur du contour ou dessus. Les cellules interpolées n'ont pas de retour au sol propre.", 'Ganze Zellen zählen, wenn ihr Mittelpunkt im Umriss oder darauf liegt. Interpolierte Zellen haben keinen eigenen Bodenpunkt.'],
  zonePast: ['The outline reaches past the scan. Cells there have no returns of their own.', 'El contorno rebasa el escaneo. Las celdas de esa parte no tienen retornos propios.', 'O contorno ultrapassa a varredura. As células dessa parte não têm retornos próprios.', "Le contour dépasse le scan. Les cellules de cette partie n'ont pas de retour propre.", 'Der Umriss reicht über den Scan hinaus. Zellen dort haben keine eigenen Punkte.'],
  zonePartial: ['Part of the zone could not be read. The figures describe only what was read.', 'Una parte de la zona no se pudo leer. Las cifras describen solo lo leído.', 'Parte da zona não pôde ser lida. Os valores descrevem apenas o que foi lido.', "Une partie de la zone n'a pas pu être lue. Les chiffres ne décrivent que ce qui a été lu.", 'Ein Teil der Zone konnte nicht gelesen werden. Die Werte beschreiben nur das Gelesene.'],

  // ── source, basis and warnings ─────────────────────────────────────────
  kScan: ['Scan', 'Escaneo', 'Varredura', 'Scan', 'Scan'],
  kUnits: ['Units', 'Unidades', 'Unidades', 'Unités', 'Einheiten'],
  units: ['{u_h} horizontal, {u_v} vertical', '{u_h} en horizontal, {u_v} en vertical', '{u_h} na horizontal, {u_v} na vertical', '{u_h} en horizontal, {u_v} en vertical', '{u_h} horizontal, {u_v} vertikal'],
  kMethod: ['Method', 'Método', 'Método', 'Méthode', 'Verfahren'],
  methodPlan: ['Ground grid with contours, {u_style}', 'Malla de terreno con curvas de nivel, {u_style}', 'Grade de terreno com curvas de nível, {u_style}', 'Grille de sol avec courbes de niveau, {u_style}', 'Bodenraster mit Höhenlinien, {u_style}'],
  methodView: ['Picture of the loaded points', 'Imagen de los puntos cargados', 'Imagem dos pontos carregados', 'Image des points chargés', 'Bild der geladenen Punkte'],
  kGridNone: ['none, points as loaded', 'ninguna, puntos tal como se cargaron', 'nenhuma, pontos como carregados', 'aucune, points tels que chargés', 'keines, Punkte wie geladen'],
  kPoints: ['Points', 'Puntos', 'Pontos', 'Points', 'Punkte'],
  pointsAll: ['{n}, every point the file holds', '{n}, todos los puntos del archivo', '{n}, todos os pontos do arquivo', '{n}, tous les points du fichier', '{n}, alle Punkte der Datei'],
  pointsPart: ['{n} loaded of {m} in the file', '{n} cargados de {m} en el archivo', '{n} carregados de {m} no arquivo', '{n} chargés sur {m} dans le fichier', '{n} geladen von {m} in der Datei'],
  pointsUnknown: ['{n} loaded; the file states no total', '{n} cargados; el archivo no indica un total', '{n} carregados; o arquivo não informa um total', "{n} chargés ; le fichier n'indique pas de total", '{n} geladen; die Datei nennt keine Gesamtzahl'],
  viewNotScaled: ['Not to scale. Do not measure distances on this page.', 'Sin escala. No mida distancias en esta página.', 'Sem escala. Não meça distâncias nesta página.', "Pas à l'échelle. Ne mesurez pas de distances sur cette page.", 'Nicht maßstäblich. Auf dieser Seite keine Entfernungen messen.'],
  viewEvidence: ['This page is a picture. No accuracy figure applies to it, nor to any contour lines or other layers seen in it.', 'Esta página es una imagen. No le corresponde ninguna cifra de exactitud, ni a las curvas de nivel u otras capas que se vean en ella.', 'Esta página é uma imagem. Nenhum valor de exatidão se aplica a ela, nem às curvas de nível ou outras camadas visíveis nela.', "Cette page est une image. Aucun chiffre d'exactitude ne s'y applique, ni aux courbes de niveau ou autres couches qu'on y voit.", 'Diese Seite ist ein Bild. Für sie gilt keine Genauigkeitsangabe, auch nicht für darin sichtbare Höhenlinien oder andere Ebenen.'],
  viewPart: ['Points that were not loaded are missing from the picture.', 'Los puntos no cargados faltan en la imagen.', 'Os pontos não carregados faltam na imagem.', "Les points non chargés manquent sur l'image.", 'Nicht geladene Punkte fehlen im Bild.'],
  viewHidden: ['A clip box or a point filter was on, so some loaded points are not shown.', 'Había una caja de recorte o un filtro de puntos activo, por lo que no se muestran algunos puntos cargados.', 'Havia uma caixa de recorte ou um filtro de pontos ativo, por isso alguns pontos carregados não aparecem.', 'Une boîte de découpe ou un filtre de points était actif : certains points chargés ne sont pas affichés.', 'Eine Schnittbox oder ein Punktfilter war aktiv, daher fehlen einige geladene Punkte.'],
  viewOthers: ['Other open scans were on screen, so the picture can also show their points.', 'Había otros escaneos abiertos en pantalla, por lo que la imagen también puede mostrar sus puntos.', 'Havia outras varreduras abertas na tela, portanto a imagem também pode mostrar os pontos delas.', "D'autres scans ouverts étaient à l'écran ; l'image peut donc aussi montrer leurs points.", 'Weitere geöffnete Scans waren sichtbar, daher kann das Bild auch deren Punkte zeigen.'],
  viewDisplay: ['Colours and point size are those on screen when the series was made, not those stored in the saved view "{u_name}".', 'Los colores y el tamaño de punto son los de la pantalla al crear la serie, no los guardados en la vista "{u_name}".', 'As cores e o tamanho dos pontos são os da tela ao criar a série, não os guardados na vista "{u_name}".', 'Les couleurs et la taille des points sont celles affichées lors de la création de la série, et non celles de la vue enregistrée "{u_name}".', 'Farben und Punktgröße entsprechen dem Bildschirm beim Erstellen der Reihe, nicht der gespeicherten Ansicht "{u_name}".'],
  markOutside: ['The position of the finding is outside this view.', 'La posición del hallazgo está fuera de esta vista.', 'A posição da constatação está fora desta vista.', 'La position du constat est en dehors de cette vue.', 'Die Lage des Befunds liegt außerhalb dieser Ansicht.'],
  markThrough: ['The mark shows the position even where other points stand in front of it.', 'La marca indica la posición aunque haya otros puntos delante.', 'A marca indica a posição mesmo com outros pontos à frente.', "La marque indique la position même si d'autres points se trouvent devant.", 'Die Marke zeigt die Lage auch dort, wo andere Punkte davor liegen.'],
  noGround: ['No ground was read at the position of the finding.', 'No se leyó terreno en la posición del hallazgo.', 'Nenhum terreno foi lido na posição da constatação.', "Aucun sol n'a été lu à la position du constat.", 'An der Lage des Befunds wurde kein Boden erfasst.'],
  sourceDiffers: ['Recorded on a file with different contents: {u_file}.', 'Registrado en un archivo con otro contenido: {u_file}.', 'Registrado em um arquivo com outro conteúdo: {u_file}.', 'Relevé sur un fichier au contenu différent : {u_file}.', 'Auf einer Datei mit anderem Inhalt erfasst: {u_file}.'],
  sourceUnconfirmed: ['Source file not confirmed. Recorded on {u_file}.', 'Archivo de origen no confirmado. Registrado en {u_file}.', 'Arquivo de origem não confirmado. Registrado em {u_file}.', 'Fichier source non confirmé. Relevé sur {u_file}.', 'Quelldatei nicht bestätigt. Erfasst auf {u_file}.'],
  sourceMeasured: ['Measurement: {u_text}', 'Medición: {u_text}', 'Medição: {u_text}', 'Mesure : {u_text}', 'Messung: {u_text}'],
  sourceSame: ['Measurement: made on the same file as the finding.', 'Medición: hecha en el mismo archivo que el hallazgo.', 'Medição: feita no mesmo arquivo que a constatação.', 'Mesure : faite sur le même fichier que le constat.', 'Messung: auf derselben Datei wie der Befund.'],
  sourceUnnamed: ['a file with no recorded name', 'un archivo sin nombre registrado', 'um arquivo sem nome registrado', 'un fichier sans nom enregistré', 'einer Datei ohne erfassten Namen'],
  sourceNoSha: ['no SHA-256 recorded', 'sin SHA-256 registrado', 'sem SHA-256 registrado', 'sans SHA-256 enregistré', 'ohne erfasstes SHA-256'],
  sourceHeight: ['elevation {n}', 'elevación {n}', 'elevação {n}', 'altitude {n}', 'Höhe {n}'],
  charactersLost: ['Some characters of this item are not in the font of this PDF. Each is printed as "?".', 'Algunos caracteres de este elemento no están en la fuente de este PDF. Cada uno se imprime como "?".', 'Alguns caracteres deste item não estão na fonte deste PDF. Cada um é impresso como "?".', "Certains caractères de cet élément ne sont pas dans la police de ce PDF. Chacun est imprimé « ? ».", 'Einige Zeichen dieses Elements fehlen in der Schrift dieser PDF. Jedes wird als "?" gedruckt.'],
  scaleException: ['Printed at {u_ratio}. The map does not fit on the page at the set scale of {u_set}.', 'Impreso a {u_ratio}. El mapa no cabe en la página a la escala fijada de {u_set}.', 'Impresso em {u_ratio}. O mapa não cabe na página na escala definida de {u_set}.', "Imprimé au {u_ratio}. La carte ne tient pas sur la page à l'échelle fixée de {u_set}.", 'Gedruckt in {u_ratio}. Die Karte passt im gewählten Maßstab {u_set} nicht auf die Seite.'],
  vUnverified: ['(unit unverified)', '(unidad no verificada)', '(unidade não verificada)', '(unité non vérifiée)', '(Einheit ungeprüft)'],
});

export type ReportSeriesKey = keyof typeof REPORT_SERIES_TEXT;
