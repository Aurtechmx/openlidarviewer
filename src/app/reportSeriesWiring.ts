/**
 * reportSeriesWiring.ts: "Report series", from the findings on the active scan
 * and the held zone summary to one PDF with a page for each.
 *
 * What can be chosen is copied when the dialog opens. Pages are made from that
 * copy, from the terrain on the Analyse panel and from pictures drawn with a
 * camera of their own, so nothing in the scene is changed. A page is made only
 * while the scan, its coordinate system and the terrain are the ones the
 * dialog opened on.
 */
import type { Viewer } from '../render/Viewer';
import type { AnalysePanel } from '../ui/AnalysePanel';
import type { StoredView } from './appContext';
import type { ViewStateBundle } from '../io/viewState';
import type { ResolvedCrs } from '../geo/CoordinateTypes';
import { mercatorGridOfContext, type SpatialContext } from '../geo/SpatialContext';
import type { Annotation, SavedCameraState } from '../render/annotate/types';
import type { ContourExportPermit } from '../export/contourExportPermit';
import type { MapSheetInput, MapSheetPurpose } from '../render/measure/mapSheetPdf';
import type { ReportSeriesInput, ReportSeriesMade, SeriesEntry, SeriesFinding, SeriesPicture, SeriesScan, SeriesView } from '../render/measure/mapSheetSeriesPdf';
import type { InspectionSession } from '../io/session';
import type { Box } from '../terrain/contour/mapSheetLayout';
import { recordBase } from '../io/sessionFrame';
import { triggerDownload } from '../io/download';
import { permitContextFor, resolveContourExportPermit } from '../export/contourExportPermit';
import { exportLocale } from '../i18n/exportLocale';
import { loadContourStudioMount, loadMapSheetBuild, loadReportSeriesPdf } from '../lazyChunks';
import { imageThumbnail } from '../model/annotationAttachments';
import { annotationToMapXY } from '../render/measure/annotationMapProjection';
import { ensurePdfExtension, sanitizeMapFilename } from '../render/measure/mapSheetExportOptions';
import { isParallel } from '../render/camera/orthoProjection';
import { planPackageViews, savedViewLabels, savedViewPlaces, type PackageFindingInput } from '../review/packageViews';
import { gridIdentitySteps, placedGrid } from '../terrain/ground/gridIdentity';
import type { TerrainFindingPayload } from '../terrain/inspection/findingRecord';
import { padExtent, SERIES_DEFAULT_BUDGET } from '../terrain/contour/mapSheetSeriesPlan';
import { horizontalUnitLabel } from '../units/units';
import { openReportSeriesDialog, type SeriesBuildHooks, type SeriesChoices, type SeriesDialogItem } from '../ui/reportSeriesDialog';
import { heightUnit } from './heightUnit';
import { heldZoneSummary, type HeldZoneSummary } from './heldZoneSummary';
import { annotationsOwnedByActive, ownershipViewOf } from './measurementOwnership';
import { effectiveCrsName } from './reportExport';
import { runPaced } from './pagePause';
import { openLayerRecord, openStreamScan, sameSource } from './sessionViewFrame';
import { sheetAnnotations, sheetMeasurements } from './sheetMeasurements';

export interface ReportSeriesShell {
  readonly getViewer: () => Viewer;
  readonly crsService: { context(): SpatialContext; current(): ResolvedCrs | null; crsRevision(): number };
  /** The viewer's ID of the active scan. */
  readonly activeId: () => string | null;
  readonly identity: Parameters<typeof openLayerRecord>[1] & { stableIdFor(viewerId: string): string | null };
  readonly savedViews: () => readonly StoredView[];
  /** What is on screen: its filters and clip box. */
  readonly displayState: () => ViewStateBundle;
  /** The Analyse panel, or null while it has not been opened. */
  readonly panel: () => Pick<AnalysePanel, 'resultRef' | 'mapSheetSource' | 'flowPulseInput' | 'currentResultForProvenance'> | null;
  readonly toast: (message: string) => void;
}

/** Fewest terrain cells a map shows across, so a single point is seen in its surroundings. */
const MIN_CELLS = 40;
/** Times the pages are made again when more points of a streamed scan arrive meanwhile. */
const POINT_RETRIES = 3;
const POINT_PAUSE_MS = 700;
const CHANGED = 'The scan, its coordinate system or its terrain changed since this dialog was opened. Close it and open it again.';
const STILL_LOADING = 'The scan is still loading points, so the pages would not agree on how many they show. Wait until loading settles, then make the pages again.';

/** Memory a series may take here: an eighth of the device's stated memory, up to the usual limit. */
export function seriesBudget(deviceMemoryGiB: number | undefined): number {
  return deviceMemoryGiB && deviceMemoryGiB > 0 ? Math.min(SERIES_DEFAULT_BUDGET, deviceMemoryGiB * 128 * 1024 * 1024) : SERIES_DEFAULT_BUDGET;
}

/** Points drawn from the active scan, and how many its file holds. */
function pointsOf(viewer: Viewer, id: string): SeriesScan['points'] {
  const cloud = viewer.getCloud(id);
  if (cloud) return { loaded: cloud.pointCount, declared: cloud.declaredPointCount ?? null };
  const s = viewer.streamingCloud;
  return { loaded: s?.residentPointCount ?? 0, declared: s?.sourcePointCount ?? null };
}

/** A saved view's camera on the scan as it is placed, or null when its scan is not open. */
export function viewCamera(view: Pick<StoredView, 'pose' | 'scan'>, viewer: Viewer, identity: ReportSeriesShell['identity']): SavedCameraState | null {
  const r = view.scan;
  if (!r) return view.pose;
  const open = [...viewer.clouds().map((id) => openLayerRecord(viewer, identity, id)), openStreamScan(viewer.streamingCloud)].filter((x) => x !== null);
  const found = open.find((x) => x.layerId === r.layerId) ?? open.find((x) => sameSource(x, r));
  if (!found) return null;
  const was = recordBase(r), is = recordBase(found);
  const at = (p: readonly number[]): [number, number, number] => [p[0]! + was[0] - is[0], p[1]! + was[1] - is[1], p[2]! + was[2] - is[2]];
  return { ...view.pose, position: at(view.pose.position), target: at(view.pose.target) };
}

/** The terrain maps in plan can be drawn from, or why there is none. */
interface Ground {
  readonly source: NonNullable<ReturnType<AnalysePanel['mapSheetSource']>>;
  readonly permit: ContourExportPermit;
  readonly purpose: MapSheetPurpose | null;
  readonly upAxis: 'y' | 'z';
  readonly worldOrigin: { readonly x: number; readonly y: number; readonly z?: number } | null;
  readonly unitToMetres: number;
  readonly cell: number;
  /** The ID of the terrain grid, or null when no note holds a group of its cells. */
  readonly gridId: string | null;
}

async function groundOf(shell: ReportSeriesShell, scanId: string): Promise<Ground | { readonly refusal: string }> {
  const panel = shell.panel();
  const source = panel?.mapSheetSource() ?? null;
  const facts = panel?.flowPulseInput() ?? null;
  if (!source || !facts) return { refusal: 'Maps in plan need a current terrain result. Run Analyse on this scan first.' };
  if (facts.layerId !== scanId) return { refusal: `Maps in plan need the terrain of the active scan. The terrain on the Analyse panel is of ${facts.filename ?? 'another scan'}.` };
  if (mercatorGridOfContext(shell.crsService.context())) return { refusal: 'Maps in plan need a coordinate system whose units are ground distances. Web Mercator units are not. Reproject the scan, for example to UTM.' };
  if (facts.isGeographic || facts.resolvedUnitToMetres === null) return { refusal: 'Maps in plan need known ground units. The scan\'s coordinate system does not give them.' };
  if (!source.frame) return { refusal: 'Maps in plan need the contour settings on the Analyse panel, which are not ready yet.' };
  const { defaultContourExport } = await loadContourStudioMount();
  const { intent, frame } = defaultContourExport(source.result, source.frame);
  const permit = resolveContourExportPermit('pdf', permitContextFor('pdf', frame, intent.methodId === 'olv.contour.analytical'));
  if (!permit.ok) return { refusal: `Maps in plan are withheld. ${permit.reasons.join(' ')}` };
  const { worldOriginX: x, worldOriginY: y, worldOriginZ: z } = facts;
  const { dtm } = source.result;
  const placed = placedGrid(dtm, facts);
  const grouped = shell.getViewer().annotate.getAnnotations().some((a) => a.terrainFinding);
  return {
    source, permit, purpose: intent.deliverable, upAxis: facts.sceneUpAxis ?? 'z', unitToMetres: facts.resolvedUnitToMetres,
    worldOrigin: x === null || y === null ? null : { x, y, ...(z === null ? {} : { z }) }, cell: dtm.cellSizeM,
    gridId: grouped ? await runPaced(gridIdentitySteps(dtm, placed.worldOrigin, placed.frame), () => true) : null,
  };
}

const boxOf = (points: ReadonlyArray<readonly [number, number]>): Box => points.reduce<Box>(
  (b, [x, y]) => ({ minX: Math.min(b.minX, x), minY: Math.min(b.minY, y), maxX: Math.max(b.maxX, x), maxY: Math.max(b.maxY, y) }),
  { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity },
);
const day = (ms: number): string => `${new Date(ms).toISOString().slice(0, 10)} UTC`;
/** The day of an observation, kept as local midnight, as the note's Observed field shows it. Null when a session holds no valid date. */
function typedDay(ms: number): string | null {
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? null : [String(d.getFullYear()).padStart(4, '0'), ...[d.getMonth() + 1, d.getDate()].map((v) => String(v).padStart(2, '0'))].join('-');
}

/** The ground a saved group of cells takes, in the terrain grid's frame, or null when it was saved on another grid. */
function groupBox(p: TerrainFindingPayload, ground: Ground | null): Box | null {
  if (!ground || p.gridId !== ground.gridId) return null;
  const { originH1, originH2, cellSizeM, cols, rows } = ground.source.result.dtm;
  const [c0, r0, c1, r1] = p.bounds;
  if (c1 >= cols || r1 >= rows) return null;
  return { minX: originH1 + c0 * cellSizeM, minY: originH2 + r0 * cellSizeM, maxX: originH1 + (c1 + 1) * cellSizeM, maxY: originH2 + (r1 + 1) * cellSizeM };
}

/** One finding as it stood when the dialog opened. */
interface HeldFinding {
  readonly note: Annotation;
  /** The mark in the scene, for pictures. */
  readonly mark: readonly [number, number, number];
  readonly at: readonly [number, number];
  readonly measurement: SeriesFinding['measurement'];
  /** The file the measurement was made on, when it is not confirmed to be the open scan's. */
  readonly measuredOn: SeriesFinding['measuredOn'];
  /** The group of terrain cells it was saved from. */
  readonly group: SeriesFinding['group'];
  readonly window: Box | null;
}

/** A saved view as it stood when the dialog opened. */
interface HeldView {
  readonly name: string;
  /** Null when its scan is not open, so it cannot be chosen. */
  readonly camera: SavedCameraState | null;
  readonly ownDisplay: boolean;
}

/** Everything that can be chosen, copied once. */
interface Held {
  readonly findings: ReadonlyMap<string, HeldFinding>;
  readonly zone: { readonly id: string; readonly held: HeldZoneSummary; readonly window: Box | null } | null;
  /** The saved views in list order. Two can have one name. */
  readonly views: readonly HeldView[];
}

export const ZONE_ITEM_ID = 'zone-summary';
/** A display that is the saved view at this place in the list. */
const VIEW_AT = 'view-at:';
/** A display that names a saved view: the last one of that name. */
const VIEW = 'view:';

/** The saved view a display is, or null when it is none. The view is undefined when it is not there or its scan is not open. */
function savedViewOf(views: readonly HeldView[], display: string): { readonly name: string; readonly view: HeldView | undefined } | null {
  const at = display.startsWith(VIEW_AT) ? views[Number(display.slice(VIEW_AT.length))] : undefined;
  if (!at && !display.startsWith(VIEW)) return null;
  const name = at?.name ?? display.slice(VIEW.length);
  const view = at ?? views.findLast((v) => v.name === name);
  return { name, view: view?.camera ? view : undefined };
}

function holdItems(shell: ReportSeriesShell, viewer: Viewer, scanId: string, ground: Ground | null): Held & { readonly withheld: string | null } {
  const owners = ownershipViewOf(viewer, (id) => shell.identity.stableIdFor(id), scanId);
  const findings = new Map<string, HeldFinding>();
  const minSide = ground ? MIN_CELLS * ground.cell : 0;
  for (const a of sheetAnnotations(viewer, owners)) {
    const note = structuredClone(a);
    const p = note.localPosition;
    const at = annotationToMapXY(p, ground?.upAxis ?? 'z');
    const measurement = note.linkedMeasurementId ? structuredClone(sheetMeasurements(viewer, owners, note.linkedMeasurementId)[0] ?? null) : null;
    const around: Array<readonly [number, number]> = [[at.x, at.y], ...(measurement?.points ?? []).map(([x, y, z]) => {
      const m = annotationToMapXY({ x, y, z }, ground?.upAxis ?? 'z');
      return [m.x, m.y] as const;
    })];
    const cells = note.terrainFinding?.payload;
    const group = cells ? { ...cells, box: groupBox(cells, ground) } : null;
    if (group?.box) around.push([group.box.minX, group.box.minY], [group.box.maxX, group.box.maxY]);
    const measuredOn = measurement ? structuredClone(viewer.measure.getMeasurements().find((m) => m.id === note.linkedMeasurementId)?.sourceRecord ?? null) : null;
    findings.set(note.id, { note, mark: [p.x, p.y, p.z], at: [at.x, at.y], measurement, measuredOn, group, window: ground ? padExtent(boxOf(around), minSide) : null });
  }
  const zone = heldZoneSummary();
  const views = shell.savedViews().map((v): HeldView => ({ name: v.name, camera: structuredClone(viewCamera(v, viewer, shell.identity)), ownDisplay: v.state !== undefined }));
  return {
    findings, views,
    zone: zone && zone.layerId === scanId && zone.result === (ground?.source.result ?? shell.panel()?.currentResultForProvenance())
      ? { id: ZONE_ITEM_ID, held: zone, window: ground ? padExtent(boxOf(zone.ring), minSide) : null } : null,
    withheld: annotationsOwnedByActive(viewer.annotate.getAnnotations(), owners).withheld,
  };
}

/** The list the dialog shows: each item, the pages it can have, and why it has none. */
export function dialogItems(held: Held, planRefusal: string | null): SeriesDialogItem[] {
  const labels = savedViewLabels(held.views.map((v) => v.name));
  const views = held.views.flatMap((v, i) => (v.camera ? [{ value: `${VIEW_AT}${i}`, label: labels[i]! }] : []));
  const items = [...held.findings.values()].map(({ note }): SeriesDialogItem => {
    const displays = [
      ...(planRefusal === null ? [{ value: 'plan', label: 'Map in plan, to scale' }] : []),
      ...(note.cameraState ? [{ value: 'camera', label: 'View when it was placed' }] : []),
      ...views,
    ];
    return {
      id: note.id, title: note.title, kind: 'finding', displays,
      unavailable: displays.length > 0 ? null : `It has no recorded view, and there is no saved view. ${planRefusal}`,
      note: !!note.note?.trim(), position: !!note.worldPosition, attachments: note.attachments?.length ?? 0,
    };
  });
  const zone = held.zone;
  return zone ? [...items, {
    id: zone.id, title: `Zone: ${zone.held.name}`, kind: 'zone', displays: planRefusal === null ? [{ value: 'plan', label: 'Map in plan, to scale' }] : [], unavailable: planRefusal, note: false, position: false, attachments: 0,
  }] : items;
}

/** The camera of each chosen picture, by finding, planned as a review package plans its views. */
export function plannedCameras(held: Pick<Held, 'findings' | 'views'>, chosen: SeriesChoices['items'], upAxis: 'y' | 'z'): Map<string, SavedCameraState> | { readonly problem: string } {
  const pictures = chosen.filter((c) => c.display !== 'plan' && held.findings.has(c.id));
  const open = held.views.flatMap((v) => (v.camera ? [{ view: v, saved: { name: v.name, camera: v.camera } }] : []));
  const session: InspectionSession = {
    app: 'OpenLiDARViewer', kind: 'measurement-session', version: 1, upAxis, origin: [0, 0, 0], unitSystem: 'metric', measurements: [],
    views: open.map((o) => o.saved),
    annotations: pictures.map((c) => held.findings.get(c.id)!.note),
  };
  const inputs = pictures.map((c): PackageFindingInput => {
    const v = savedViewOf(held.views, c.display);
    return { id: c.id, choice: v ? { kind: 'existing', viewName: v.name, viewIndex: open.findIndex((o) => o.view === v.view) } : { kind: 'snapshot' } };
  });
  let planned: ReturnType<typeof planPackageViews>;
  try {
    planned = planPackageViews(session, inputs, []);
  } catch (e) {
    return { problem: e instanceof Error ? e.message : String(e) };
  }
  const missing = planned.withoutView[0];
  if (missing) return { problem: `"${held.findings.get(missing.id)!.note.title}": ${missing.reason}` };
  const byId = new Map(planned.views.map((v) => [v.id, v.sessionView]));
  return new Map(planned.findings.map((f) => [f.id, planned.session.views[byId.get(f.viewId!)!]!.camera]));
}

/** Open the dialog, or say why there is nothing to choose from. */
export async function openReportSeries(shell: ReportSeriesShell): Promise<void> {
  const viewer = shell.getViewer();
  const scanId = shell.activeId();
  if (!scanId) { shell.toast('Open a scan first. A report series describes the open scan.'); return; }
  const stream = viewer.streamingCloud;
  const cloud = viewer.getCloud(scanId);
  const revision = shell.crsService.crsRevision();
  const scanChanged = (): boolean => shell.activeId() !== scanId || viewer.streamingCloud !== stream || viewer.getCloud(scanId) !== cloud || shell.crsService.crsRevision() !== revision;

  const found = await groundOf(shell, scanId);
  if (scanChanged()) return;
  const ground = 'refusal' in found ? null : found;
  const planRefusal = 'refusal' in found ? found.refusal : null;
  const held = holdItems(shell, viewer, scanId, ground);
  const items = dialogItems(held, planRefusal);
  if (items.length === 0) {
    shell.toast(held.withheld ?? 'There is nothing to report yet. Add a finding with Annotate, or analyse a boundary for a zone summary.');
    return;
  }

  const ctx = shell.crsService.context();
  const resolved = shell.crsService.current();
  const state = shell.displayState();
  const generatedAt = new Date();
  const stale = (): string | null => (scanChanged() || (ground !== null && shell.panel()?.currentResultForProvenance() !== ground.source.result) ? CHANGED : null);
  const flat = horizontalUnitLabel({ isGeographic: ctx.isGeographic, linearUnit: ctx.linearUnitKnown ? ctx.linearUnit : null });
  const scan = (): SeriesScan => ({
    name: cloud?.name ?? stream?.name ?? '',
    crs: effectiveCrsName(resolved) ?? null,
    verticalDatum: ctx.verticalDatum ?? null,
    // A file can state degrees while its coordinate system is not known.
    geographic: ctx.isGeographic || cloud?.metadata?.horizontalUnit?.unit === 'degree',
    // The US survey foot has the label it has for heights.
    unit: flat === 'ft' && ctx.linearUnit === 'us-survey-foot' ? 'US ft' : flat,
    verticalUnit: heightUnit(ctx),
    verticalUnitAssumed: ctx.verticalUnitToMetres === undefined && heightUnit(ctx) !== 'units',
    points: pointsOf(viewer, scanId),
    pointsHidden: (state.classFilter?.length ?? 0) > 0 || state.pointFilters !== undefined || state.clip?.enabled === true,
    otherScans: viewer.clouds().filter((id) => viewer.isCloudVisible(id)).length + (stream ? 1 : 0) > 1,
  });

  /** Pictures already taken, so a change of title does not draw the scene again. */
  const pictures = new Map<string, SeriesPicture>();
  /** Set when a picture shows more or fewer points than its page states. */
  let moved = false;
  const viewOf = (id: string, display: string, camera: SavedCameraState, stated: number): SeriesView => ({
    projection: isParallel(camera) ? 'parallel' : 'perspective',
    otherDisplay: ((v) => (v?.ownDisplay ? { name: v.name, place: savedViewPlaces(held.views.map((x) => x.name))[held.views.indexOf(v)] ?? null } : null))(savedViewOf(held.views, display)?.view),
    picture: async (widthPx, heightPx, signal) => {
      const key = JSON.stringify([id, display, widthPx, heightPx, stated]);
      const taken = pictures.get(key);
      if (taken) return taken;
      if (cloud && !viewer.isCloudVisible(scanId)) throw new Error('The scan is hidden. Show its layer, then make the pages again.');
      const shot = await viewer.renderFigure({ widthPx, heightPx, pose: camera, mark: held.findings.get(id)!.mark });
      if (signal?.aborted) throw new Error('Cancelled.');
      if (!shot) throw new Error('The view could not be drawn at this size.');
      if (pointsOf(viewer, scanId).loaded !== stated) { moved = true; throw new Error(STILL_LOADING); }
      const jpeg = await imageThumbnail(shot.blob, Math.max(widthPx, heightPx));
      const made: SeriesPicture = { bytes: new Uint8Array(await (jpeg ?? shot.blob).arrayBuffer()), type: jpeg ? 'jpeg' : 'png', mark: shot.mark ?? null };
      pictures.set(key, made);
      return made;
    },
  });

  const entryOf = (c: SeriesChoices['items'][number], o: SeriesChoices, cameras: ReadonlyMap<string, SavedCameraState>, stated: number): SeriesEntry | null => {
    if (held.zone?.id === c.id) {
      return { id: c.id, title: `Zone: ${held.zone.held.name}`, finding: null, zone: { name: held.zone.held.name, payload: held.zone.held.payload, ring: held.zone.held.ring }, view: null, window: held.zone.window };
    }
    const f = held.findings.get(c.id);
    if (!f) return null;
    const { note } = f;
    const w = note.worldPosition;
    const camera = cameras.get(c.id);
    return {
      id: c.id, title: note.title, zone: null, window: f.window, view: camera ? viewOf(c.id, c.display, camera, stated) : null,
      finding: {
        type: note.type,
        issue: note.issue ? { severity: note.issue.severity, status: note.issue.status } : null,
        note: o.notes ? note.note ?? null : null,
        position: o.coordinates && w ? [w.x, w.y, w.z] : null,
        dates: o.dates ? { created: day(note.createdAt), updated: day(note.updatedAt), observed: note.issue?.observedAt === undefined ? null : typedDay(note.issue.observedAt) } : null,
        measurement: f.measurement,
        recordedOn: note.sourceRecord ?? null,
        measuredOn: f.measuredOn,
        group: f.group,
        at: f.at,
      },
    };
  };

  async function build(o: SeriesChoices, hooks: SeriesBuildHooks): Promise<ReportSeriesMade> {
    const upAxis = ground?.upAxis ?? 'z';
    const cameras = plannedCameras(held, o.items, upAxis);
    if (!(cameras instanceof Map)) return { state: 'refused', code: 'view.missing', detail: cameras.problem };
    let terrain: MapSheetInput | null = null;
    if (ground && (o.methodPage || o.items.some((c) => c.display === 'plan'))) {
      const { mapSheetInput } = await loadMapSheetBuild();
      const made = await mapSheetInput(ground.source.env, ground.source.result, {
        title: '', preparedBy: '', notes: '', filename: '', sheet: o.sheet, orientation: o.orientation, style: o.style, background: o.background,
        worldOrigin: ground.worldOrigin, generatedAt, annotations: null, measurements: null, permit: ground.permit, purpose: ground.purpose,
      });
      if (!made.ok) return { state: 'refused', code: 'terrain.withheld', detail: made.reason };
      terrain = made.input;
    }
    const { buildReportSeriesPdf } = await loadReportSeriesPdf();
    for (let attempt = 1; ; attempt++) {
      const facts = scan();
      moved = false;
      for (const [key] of pictures) if ((JSON.parse(key) as unknown[])[4] !== facts.points.loaded) pictures.delete(key);
      const input: ReportSeriesInput = {
        title: o.title, preparedBy: o.preparedBy, generatedAt, sheet: o.sheet, orientation: o.orientation, style: o.style, background: o.style === 'light' ? o.background : undefined,
        locale: exportLocale(), build: `v${__APP_VERSION__}`, policy: o.policy, gridLabels: o.coordinates, methodPage: o.methodPage, scan: facts, terrain,
        unitToMetres: ground?.unitToMetres ?? null,
        entries: o.items.flatMap((c) => entryOf(c, o, cameras, facts.points.loaded) ?? []),
        selected: o.items.map((c) => c.id),
      };
      const made = await buildReportSeriesPdf(input, {
        signal: hooks.signal, stale, onPlan: hooks.onPlan, onPage: hooks.onPage,
        budgetBytes: seriesBudget((navigator as Navigator & { deviceMemory?: number }).deviceMemory),
      });
      if (made.state === 'failed' && moved && attempt < POINT_RETRIES) {
        await new Promise((r) => { setTimeout(r, POINT_PAUSE_MS); });
        continue;
      }
      return moved && made.state === 'failed' ? { ...made, code: 'points.loading', detail: STILL_LOADING } : made;
    }
  }

  openReportSeriesDialog({
    scanLabel: cloud?.name ?? stream?.name ?? 'the open scan',
    items,
    notes: [...(planRefusal ? [planRefusal] : []), ...(held.withheld ? [held.withheld] : [])],
    methodPage: planRefusal,
    build,
    save: (bytes, title) => {
      const why = stale();
      if (why) return { refused: why };
      const name = ensurePdfExtension(sanitizeMapFilename(title, 'report-series'));
      triggerDownload(new Blob([bytes as BlobPart], { type: 'application/pdf' }), name);
      return { name };
    },
    onScanChange: (changed) => viewer.onDrawnFrame(() => { const why = stale(); if (why) changed(why); }),
  });
}
