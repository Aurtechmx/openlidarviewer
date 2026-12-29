/**
 * drawnSearchAreas.ts: the closed area measurements of the active scan as
 * outlines in WGS 84 longitude and latitude, for the survey search.
 *
 * Each vertex goes through the conversion the KML export uses, so the same
 * coordinate systems are read and the same ones refused, and its note on datum
 * and accuracy travels with the area. A straight edge on the scan's grid bends
 * in longitude and latitude, so an edge is halved until each piece is at most
 * {@link MAX_PIECE_M} long and its middle is within {@link MAX_DEVIATION_M} of the
 * straight line between its ends.
 *
 * An outline is a copy. {@link DrawnAreas.current} says whether it still fits the
 * drawing it was made from, and {@link DrawnAreas.watch} when to ask.
 *
 * Pure of the DOM. Nothing is sent anywhere.
 */
import { extentOf, LonLatConversionError, movedExtent, resolveLocalToLonLat, type LocalToLonLatSourceZ } from '../export/lonLatMapper';
import { surveyArea, type AreaRefusal, type SurveyArea } from '../io/catalog/surveyAreaSearch';
import { measurementInSceneFrame, type KmlActionDeps } from './kmlActions';
import { measurementsOwnedByActive } from './measurementOwnership';
import type { Measurement } from '../render/measure/types';

type Vertex = readonly [number, number, number];

/** Metres the middle of a piece may lie from its straight line. */
export const MAX_DEVIATION_M = 0.01;
export const MAX_PIECE_M = 1000;
const MAX_HALVINGS = 16;
/** Vertices an outline may have after its edges are split. */
export const MAX_OUTLINE_VERTICES = 4096;
/** Metres in a degree of latitude, enough to size a deviation. */
const M_PER_DEG = 111_320;

const DRAW_FIRST = 'Draw an area with Measure on the open scan and close it, then choose it here.';

export type DrawnAreaDeps = Pick<KmlActionDeps, 'hasViewer' | 'geo' | 'crsCurrent' | 'measurements' | 'layerCount' | 'sceneOffset' | 'measurementOwnership' | 'upAxis'> & {
  /** Call `look` after every drawn frame. Every change to what is open, or to a drawing, draws one. */
  readonly onDrawnFrame: (look: () => void) => () => void;
};

/** An outline that cannot be made from a drawing the conversion can place. */
class OutlineError extends LonLatConversionError {
  readonly code: AreaRefusal['code'];
  constructor(code: AreaRefusal['code'], message: string) {
    super(message);
    this.code = code;
  }
}

/** A difference of longitudes, the short way across 180 degrees. */
const turn = (d: number): number => (((d % 360) + 540) % 360) - 180;

/** The outline through `map`, with vertices added where a straight edge bends. */
export function convertOutline(points: readonly Vertex[], map: (p: Vertex) => readonly number[]): Array<readonly [number, number]> {
  const out: Array<readonly [number, number]> = [];
  const place = (p: Vertex): readonly [number, number] => { const [lon, lat] = map(p); return [lon!, lat!]; };
  const add = (p: readonly [number, number]): void => {
    if (out.length >= MAX_OUTLINE_VERTICES) throw new OutlineError('budget.exceeded', `Its outline needs more than ${MAX_OUTLINE_VERTICES.toLocaleString('en-US')} vertices in longitude and latitude. Draw a smaller area.`);
    out.push(p);
  };
  const between = (a: Vertex, b: Vertex, pa: readonly [number, number], pb: readonly [number, number], depth: number): void => {
    const m: Vertex = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
    const pm = place(m);
    const kx = M_PER_DEG * Math.cos((pm[1] * Math.PI) / 180);
    const metres = (dLon: number, dLat: number): number => Math.hypot(dLon * kx, dLat * M_PER_DEG);
    const across = turn(pb[0] - pa[0]);
    if (metres(across, pb[1] - pa[1]) <= MAX_PIECE_M && metres(turn(pm[0] - pa[0]) - across / 2, pm[1] - (pa[1] + pb[1]) / 2) <= MAX_DEVIATION_M) return;
    if (depth >= MAX_HALVINGS) throw new OutlineError('geometry.invalid', 'One of its edges bends too far in longitude and latitude. Draw a smaller area.');
    between(a, m, pa, pm, depth + 1);
    add(pm);
    between(m, b, pm, pb, depth + 1);
  };
  points.forEach((a, i) => {
    const b = points[(i + 1) % points.length]!;
    const pa = place(a);
    add(pa);
    between(a, b, pa, place(b), 0);
  });
  return out;
}

/** The areas that can be searched for, and why the others or all of them cannot. */
export interface DrawnAreas {
  readonly areas: readonly SurveyArea[];
  readonly refusals: readonly AreaRefusal[];
  /** Whether an area of this answer still fits its drawing: the same corners, on the same scan, placed the same way. */
  readonly current: (area: SurveyArea) => boolean;
  /** Call `look` whenever that may have changed. Returns the end of it. */
  readonly watch: (look: () => void) => () => void;
}

/** What the place of every drawn area rests on, as text to compare. */
function placement(d: DrawnAreaDeps): string {
  const geo = d.hasViewer() ? d.geo() : null;
  if (!geo || geo.name === null) return '';
  return JSON.stringify([geo.name, geo.origin, d.crsCurrent(), d.sceneOffset?.() ?? null, d.upAxis(), d.layerCount?.() ?? 1, d.measurementOwnership?.() ?? null]);
}

/** The corners of a closed area and the scan it is on, as text to compare. A name is not part of it. */
const drawing = (m: Measurement): string => JSON.stringify([m.kind === 'area' && m.closed === true, m.points, m.owner, m.pickLayers]);

export function drawnSearchAreas(d: DrawnAreaDeps): DrawnAreas {
  const none = (code: AreaRefusal['code'], refusal: string): DrawnAreas => ({ areas: [], refusals: [{ code, refusal }], current: () => false, watch: () => () => {} });
  const geo = d.hasViewer() ? d.geo() : null;
  if (!geo || geo.name === null) return none('source.missing', 'No scan is open. Open one, draw an area on it with Measure and close it, then choose it here.');
  const areas = d.measurements().filter((m) => m.kind === 'area' && m.closed === true);
  if (areas.length === 0) return none('area.missing', `This scan has no closed area. ${DRAW_FIRST}`);
  if ((d.layerCount?.() ?? 1) > 1) return none('source.ambiguous', 'Several scans are open, so an area\'s place on the map is not known for certain. Close the others first.');
  if (d.upAxis() !== 'z') return none('frame.unsupported', 'This scan is not known to be stored with height as its third axis, so its areas have no known place on the map.');
  const offset = d.sceneOffset?.() ?? null;
  const [ox, oy, oz] = offset ?? [0, 0, 0];
  const extent = movedExtent(extentOf(areas.map((m) => measurementInSceneFrame(m, offset))), [-ox, -oy]);
  const mapper = resolveLocalToLonLat(d.crsCurrent(), geo.origin, extent);
  if (!mapper.ok) return none('frame.unsupported', mapper.reason);
  const { own, withheld } = measurementsOwnedByActive(areas, d.measurementOwnership?.() ?? { layers: [], activeViewerId: null });
  const toLonLat: (p: Vertex) => ReturnType<LocalToLonLatSourceZ> = (p) => mapper.map([p[0] - ox, p[1] - oy, p[2] - oz]);
  const placed = placement(d);
  const made = new Map<SurveyArea, { readonly id: string; readonly drawing: string }>();
  const refusals: AreaRefusal[] = withheld ? [{ code: 'source.mismatch', refusal: withheld }] : [];
  for (const m of own) {
    try {
      const area = surveyArea(m.name, convertOutline(measurementInSceneFrame(m, offset).points, toLonLat), mapper.datumCaveat);
      if ('refusal' in area) refusals.push(area); else made.set(area, { id: m.id, drawing: drawing(m) });
    } catch (err) {
      if (!(err instanceof LonLatConversionError)) throw err;
      refusals.push({ code: err instanceof OutlineError ? err.code : 'frame.unsupported', refusal: `${m.name} cannot be searched for. ${err.message}` });
    }
  }
  return {
    areas: [...made.keys()], refusals, watch: d.onDrawnFrame,
    current: (area) => {
      const from = made.get(area);
      if (!from || placement(d) !== placed) return false;
      const m = d.measurements().find((x) => x.id === from.id);
      return m !== undefined && drawing(m) === from.drawing;
    },
  };
}
