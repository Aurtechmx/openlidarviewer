/**
 * helpCatalog.ts
 *
 * What Help explains, as pure data: the curated topics (getting started,
 * navigation, tools, analysis, export with trust, the scientific states) and,
 * for each, the registry actions it references by id. A title, a hint or a key
 * is never written here; they come from the action descriptors and the key
 * binding table at render time, so Help cannot drift from the palette and
 * the sheet. Search ranks topics and actions by the same plain rule.
 * No DOM and no callbacks live here.
 */
import type { ActionDescriptor } from '../ui/actionRegistry';
import type { ShortcutDescriptor } from '../ui/keyBindings';

export interface HelpTopic {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  /** Authored prose, one paragraph per entry. */
  readonly paragraphs: readonly string[];
  /** Term and meaning pairs rendered as rows; the scientific states use these. */
  readonly terms?: readonly (readonly [string, string])[];
  /** Registry actions the topic lists, rendered from their own descriptor. */
  readonly actionIds?: readonly string[];
  readonly keywords?: readonly string[];
}

export const HELP_TOPICS: readonly HelpTopic[] = [
  {
    id: 'getting-started',
    title: 'Getting started',
    summary: 'Open a scan, look around, and find the tools.',
    paragraphs: [
      'Drop a point-cloud file (LAS, LAZ, E57, PLY and more) on the page, or use Open scan. The start page lists every format. Public LiDAR can be opened from its list there, or searched by place, or by area and date. Files you open stay on your device: nothing is uploaded. Remote datasets are downloaded from their hosts.',
      'The tool dock along the bottom holds the tools. The left tabs (Data, Tools, Analyse, Export) switch the panel column. The command palette lists every action by name.',
    ],
    actionIds: ['camera.frame-all', 'catalog.searchBoundary', 'tour.replay', 'help.shortcuts', 'help.copy-diagnostics', 'help.offline-save', 'help.offline-remove'],
    keywords: ['open', 'drop', 'file', 'start', 'begin', 'privacy', 'local', 'offline'],
  },
  {
    id: 'navigation',
    title: 'Navigation',
    summary: 'Orbit, walk, fly or pan; frame and focus.',
    paragraphs: [
      'Drag to orbit and scroll to zoom. Keys 1 to 4 pick the mode: orbit, walk, fly, pan. WASD and the arrows move in walk and fly. Space and C raise and lower; Shift sprints.',
      'R frames the whole scan and F focuses its centre; a double-click focuses a point. Hold Space while a tool is active to orbit or pan, then release to resume. Right-click opens a quick menu to focus, frame or snap to a view.',
      'The Navigation panel holds the camera presets, the six views, Ortho and Plan. It starts closed. Press H or the Navigation button beside the mode triangle to show or hide it.',
      'B shows a reference plane, a grid at an elevation you set in the View panel. It is a visual reference, not measured terrain, and nothing measures or snaps to it.',
    ],
    actionIds: ['camera.navigation-panel', 'camera.top', 'camera.oblique', 'camera.planar', 'camera.plan-view', 'camera.orthographic', 'view.save-state', 'view.restore-state', 'view.compass', 'view.reference-plane'],
    keywords: ['orbit', 'walk', 'fly', 'pan', 'camera', 'frame', 'focus', 'zoom', 'view', 'compass', 'keyboard', 'grid', 'reference plane'],
  },
  {
    id: 'tools',
    title: 'Tools',
    summary: 'Measure, inspect, annotate, or lasso a volume.',
    paragraphs: [
      'The Tools tab lists these tools with their keys, and says how many measurements and annotations the session holds.',
      'Probe reads the point under the cursor as you hover; a click pins it in Inspect. With Annotate on, click a point, fill the card and Save; the Annotations panel jumps to, edits or deletes any finding.',
    ],
    actionIds: ['tool.measure', 'tool.inspect', 'tool.annotate', 'tool.clip', 'tool.lasso-volume', 'tool.lasso-volume-save', 'tool.lasso-selection-basis'],
    keywords: ['measure', 'distance', 'area', 'volume', 'inspect', 'probe', 'annotate', 'note', 'lasso'],
  },
  {
    id: 'analyse',
    title: 'Analyse',
    summary: 'Terrain analysis, contours, classification, the Dataset Story.',
    paragraphs: [
      'Terrain analysis classifies ground and builds the digital terrain model (DTM). It checks the surface against held-out returns (an internal check, not checkpoint accuracy) and states what the result can support. Contour Studio runs on that core. Inspect terrain, under the result, groups the cells that need a check and gives the reason for each group. The Field Simulation Labs, Flow Pulse and Terrain Access, run a model over the same surface; their results are model output, not observations. A derived classification is a heuristic the app computed, never a producer classification.',
      'Compare with checkpoints reads surveyed checkpoints from a CSV file, or survey points from a LandXML file whose units and coordinate system you confirm. It gives the difference between the terrain and each one. Review on scan then lists them beside the scan, with a marker at each.',
      'Analyse by boundary takes a polygon from a GeoJSON file, shows where it falls on an open COPC scan and what a run would read, then summarises the terrain cells whose centre is inside it.',
      'Repeat analysis, in the Process Studio, takes a recipe file and an area receipt. It builds the terrain of the receipt again on the same COPC file, compares it with the receipt, and can compare that terrain with a checkpoint file in CSV. A match shows the result repeats, not that it is accurate.',
      'Open reference terrain reads a GeoTIFF or Esri ASCII elevation raster and subtracts it from the terrain on screen, where the two have the same cells, coordinate system and height reference.',
    ],
    actionIds: ['analyse.run', 'analyse.contours', 'analyse.flowPulse', 'analyse.observatory', 'analyse.checkpoints', 'analyse.boundary', 'open.referenceTerrain', 'process.repeatArea', 'analyse.inspectTerrain', 'tool.classify', 'tool.fillUnclassified', 'story.dataset'],
    keywords: ['terrain', 'dtm', 'contour', 'ground', 'classification', 'derived', 'analysis', 'story', 'boundary', 'geojson', 'repeat', 'recipe', 'receipt', 'reference', 'difference', 'asc', 'checkpoint', 'survey points', 'landxml', 'csv', 'review on scan'],
  },
  {
    id: 'terrain-access',
    title: 'Terrain Access',
    summary: 'Screen a route over the ground for a vehicle or walker you describe.',
    paragraphs: [
      'Open Terrain Access from its row on the Analyse home, or from the command palette. With no terrain run yet, Run Terrain Access runs terrain first, then opens the lab. Enter the limits for the vehicle or walker, or start from the Walker, ATV or 4x4 vehicle example and check each value. An example is not a rating or a safety limit.',
      'The map colours each cell by the cost of its cheapest move. Set a start; the next click sets the goal. Find route then shows the lowest-cost route. When no route is found, move the start or goal, or Inspect a cell to see why it is blocked. The result is a geometric screening, never a safety or passability guarantee.',
      'Once a route is found, Export package (ZIP) saves the route, the traversability map, a diagnostics CSV, the run record, a reproducible config and a README. It is a screening record, not a safety or passability rating.',
    ],
    actionIds: ['analyse.terrainAccess'],
    keywords: ['terrain access', 'route', 'mobility', 'traversability', 'vehicle', 'walker', 'slope', 'path', 'package', 'zip'],
  },
  {
    id: 'flow-pulse',
    title: 'Flow Pulse',
    summary: 'Which way water would run over the ground surface, and what drains to a point.',
    paragraphs: [
      'Flow Pulse reads the ground surface from the latest terrain run. Each cell drains to the neighbour with the steepest drop (D8). Upstream counts are numbers of cells, not rainfall or volumes of water.',
      'Raw terrain shows where water pools in hollows. Priority-Flood conditioned fills closed hollows first, so most flow reaches an outlet; flats may remain. Switching re-runs the model and clears a traced path or catchment.',
      'When the terrain verdict is Blocked or Preview, the status line above the map reads Illustration only with its cause: that only part of the scan was analysed, or the share of the surface that is interpolated. Open it for the full verdict and checklist; the method and limitations are under Details.',
      'Export package (ZIP) writes the accumulation and direction rasters, the depression table with each depression\'s storage to spill, the run record, a reproducible config and a README, plus the traced path, the catchment and its main channel station by station when you drew them. A .prj file is included when the coordinate system resolves and its unit agrees with the scan.',
      'Drainage sheet (PDF) builds a printable sheet. Every section that can be drawn is ticked: Drainage map, Hydrology summary, Catchment study, Traced path and catchment, and Depression table. Untick the ones you do not need. A greyed-out section says why, for example that a path or catchment outlet must be traced first.',
    ],
    actionIds: ['analyse.flowPulse', 'analyse.run'],
    keywords: ['flow', 'pulse', 'drainage', 'catchment', 'sink', 'depression', 'd8', 'priority-flood', 'water', 'drainage sheet', 'package', 'zip'],
  },
  {
    id: 'export-trust',
    title: 'Export and scientific trust',
    summary: 'The files the app writes, and what each one may claim.',
    paragraphs: [
      'Snapshot saves the view as a PNG with placed measurements and annotations burned in. A session file holds the measurements, annotations, saved views, camera and render settings, but no points. It also stores the class changes of a loaded scan when they fit in the file, and they come back when the same file is opened the same way. Every export carries its provenance. Before anything leaves, the export health check shows its scope, classification, coordinate system (CRS and datum), density and readiness.',
      'Some measurements and exports stay unavailable until the coordinate system and its units are known. A figure in an unknown unit is never labelled metres.',
    ],
    actionIds: ['tool.snapshot', 'tool.share', 'export.health', 'report.verify'],
    keywords: ['export', 'snapshot', 'session', 'provenance', 'crs', 'units', 'datum', 'report', 'verify', 'share'],
  },
  {
    id: 'deliverables',
    title: 'Sheets and reports',
    summary: 'Which files the app makes, and where each one is made.',
    paragraphs: [
      'On the Export tab, the PDF report section makes the Scan report (PDF). Once a terrain run exists, its Products list also offers DEM package (ZIP), Contour map sheet (PDF) and Contour map (PNG).',
      'Contour Studio, after a terrain run, makes the Contour map sheet (PDF), the contour vectors (GeoJSON, DXF, SVG), the PNG image, DEM (ZIP), Complete (ZIP) and the Terrain report (PDF).',
      'A profile sheet comes from Export PDF on a profile in Measure or in the Profile Workbench. Export returns in the Profile Workbench saves the returns of a section as a CSV with a receipt, in one ZIP.',
      'Flow Pulse makes the Drainage sheet (PDF) and a package with Export package (ZIP). Terrain Access makes its route package with Export package (ZIP). Objects & Space makes the Space report (PDF) or Object report (PDF), and for an interior scan the Floor plan preview, an approximate wall-trace sketch, not a measured floor plan.',
      'Each file states its own limits. None of them is a survey-grade product.',
    ],
    actionIds: ['report.pdf', 'analyse.contours', 'analyse.flowPulse', 'analyse.terrainAccess'],
    keywords: ['sheet', 'map sheet', 'profile sheet', 'contour', 'dem', 'report', 'scan report', 'floor plan', 'pdf', 'deliverable', 'package'],
  },
  {
    id: 'scientific-states',
    title: 'Scientific states',
    summary: 'The words the app uses for how far a result can be trusted.',
    paragraphs: [
      'When the app cannot support a figure, it shows one of these states instead of a plain number. These states keep the same meaning on every panel, export and report. Some panels add their own labels: Illustration only, Provisional and Areas withheld.',
    ],
    terms: [
      ['Preview', 'Incomplete evidence, such as a streaming source that is not fully resident, a display sample of the points, or gaps in the footprint. The figure is shown with its reason and is not a measurement.'],
      ['Measured', 'The computation had enough permitted evidence for its declared scope.'],
      ['Review', 'A result exists, but one or more conditions ask for attention before it is relied on.'],
      ['Blocked', 'The requested scientific claim is withheld; the reason names what is missing.'],
      ['Derived classification', 'Computed by the app with a heuristic, not supplied by the producer of the file. Validate before relying on it.'],
      ['Full source vs resident subset', 'The points visible or resident now may be only part of the dataset. A resident-only analysis reads whatever is resident when it runs.'],
      ['CRS and units', 'Some measurements and exports stay unavailable until the coordinate system and its units are established; a figure is never labelled with a unit the file did not declare.'],
    ],
    keywords: ['preview', 'measured', 'review', 'blocked', 'derived', 'resident', 'full source', 'crs', 'units', 'trust', 'evidence', 'fail closed'],
  },
  {
    id: 'keyboard',
    title: 'Keyboard',
    summary: 'Every key the app answers to.',
    paragraphs: [
      'Shortcuts are suppressed while you type in a field. The shortcut sheet lists every action and its key.',
    ],
    keywords: ['keyboard', 'shortcut', 'keys', 'hotkey', 'binding'],
  },
];

/** One action as Help lists it, from its own descriptor. */
export interface HelpActionRow {
  readonly id: string;
  readonly title: string;
  readonly hint: string;
  readonly keys: string | undefined;
  readonly help: ActionDescriptor['help'];
}

/** The rows for a topic's actions, in the topic's order; unknown ids are skipped. */
export function helpActionRows(topic: HelpTopic, actions: readonly ActionDescriptor[]): HelpActionRow[] {
  const byId = new Map(actions.map((a) => [a.id, a]));
  const rows: HelpActionRow[] = [];
  for (const id of topic.actionIds ?? []) {
    const a = byId.get(id);
    if (a) rows.push({ id: a.id, title: a.title, hint: a.hint ?? '', keys: a.keys, help: a.help });
  }
  return rows;
}

/** One keyboard row: the key and what it does, from the action or the binding's own line. */
export interface HelpKeyRow {
  readonly keys: string;
  readonly text: string;
}

/**
 * The keyboard rows: each dispatched or reserved binding once, described by
 * the action it fires when it fires one, else by its own help line.
 */
export function helpKeyRows(shortcuts: readonly ShortcutDescriptor[], actions: readonly ActionDescriptor[]): HelpKeyRow[] {
  const byId = new Map(actions.map((a) => [a.id, a]));
  const rows: HelpKeyRow[] = [];
  for (const s of shortcuts) {
    if (!s.displayKeys) continue;
    const titles = s.actionIds.map((id) => byId.get(id)?.title).filter((t): t is string => !!t);
    const text = titles.length > 0 ? titles.join(' / ') : s.help;
    if (!text) continue;
    rows.push({ keys: s.displayKeys, text });
  }
  return rows;
}

/** The topics whose ids are referenced nowhere in the registry: the consistency test's subject. */
export function orphanActionReferences(actions: readonly ActionDescriptor[]): string[] {
  const ids = new Set(actions.map((a) => a.id));
  const orphans: string[] = [];
  for (const t of HELP_TOPICS) for (const id of t.actionIds ?? []) if (!ids.has(id)) orphans.push(`${t.id}: ${id}`);
  return orphans;
}

export interface HelpHit {
  readonly topic: HelpTopic;
  readonly score: number;
}

/**
 * Rank topics for a query: a title or keyword hit outranks a summary hit,
 * which outranks a hit in the prose, in a term or in a referenced action. Empty query: all
 * topics in catalogue order.
 */
export function searchHelp(query: string, actions: readonly ActionDescriptor[], topics: readonly HelpTopic[] = HELP_TOPICS): HelpHit[] {
  const q = query.trim().toLowerCase();
  if (!q) return topics.map((topic) => ({ topic, score: 0 }));
  const byId = new Map(actions.map((a) => [a.id, a]));
  const has = (text: string | undefined): boolean => !!text && text.toLowerCase().includes(q);
  const hits: HelpHit[] = [];
  for (const topic of topics) {
    let score = 0;
    if (has(topic.title)) score += 8;
    if ((topic.keywords ?? []).some((k) => k.toLowerCase().includes(q))) score += 6;
    if (has(topic.summary)) score += 4;
    if (topic.paragraphs.some(has)) score += 2;
    if ((topic.terms ?? []).some(([term, text]) => has(term) || has(text))) score += 2;
    for (const id of topic.actionIds ?? []) {
      const a = byId.get(id);
      if (a && (has(a.title) || has(a.hint) || (a.keywords ?? []).some((k) => k.toLowerCase().includes(q)) || has(a.keys))) { score += 3; break; }
    }
    if (score > 0) hits.push({ topic, score });
  }
  return hits.sort((x, y) => y.score - x.score);
}
