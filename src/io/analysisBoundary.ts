/**
 * analysisBoundary.ts: read one boundary polygon from a GeoJSON file.
 *
 * Accepts one Polygon, a Feature holding it, or a FeatureCollection of that one
 * Feature, as UTF-8 text with longitude and latitude in WGS 84 (RFC 7946). The
 * polygon has one outline and no holes. Any other shape is refused with the
 * feature and vertex named, and so is a coordinate system stated in any member
 * of the file. A bounding box and attributes other than the name are not used.
 *
 * Whether the outline crosses itself is checked where it is projected, in
 * `src/app/importedBoundary.ts`.
 *
 * Pure: no DOM, no rendering.
 */
import { canonicalJson } from '../canonicalHash';
import { sha256Hex } from '../terrain/export/sha256';

export const BOUNDARY_MAX_BYTES = 2 * 1024 * 1024;
/** Objects and lists open at once. */
export const BOUNDARY_MAX_DEPTH = 32;
/** Vertices of the outline, before and after it is projected. */
export const BOUNDARY_MAX_VERTICES = 1024;
/** The label of a boundary whose file gives none. */
export const FALLBACK_LABEL = 'Imported boundary';
const MAX_LABEL_CHARACTERS = 80;

export type LonLat = readonly [lon: number, lat: number];

export interface AnalysisBoundary {
  /** Plain text for the screen and the reports. */
  readonly label: string;
  /** The outline without its closing position, as doubles from the file. */
  readonly ring: readonly LonLat[];
  /** SHA-256 of the polygon as the file writes it, closing position included, as JSON with sorted keys. */
  readonly geometrySha256: string;
  /** How messages name the polygon: "Feature 1: the polygon", or "The polygon" for a bare one. */
  readonly subject: string;
}

export interface BoundaryRefusal {
  readonly code: 'schema.unsupported' | 'geometry.invalid' | 'frame.unsupported' | 'budget.exceeded';
  readonly refusal: string;
}

type Json = Readonly<Record<string, unknown>>;
class Refused extends Error {
  readonly code: BoundaryRefusal['code'];
  constructor(code: BoundaryRefusal['code'], message: string) {
    super(message);
    this.code = code;
  }
}
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const n = (v: number): string => v.toLocaleString('en-US');

/** Names of the coordinate system GeoJSON uses: WGS 84, longitude first. */
const CRS84 = /^(urn:ogc:def:crs:OGC:(1\.3)?:CRS84|OGC:CRS84)$/i;
const NO_CRS = 'GeoJSON is longitude and latitude in WGS 84. Export the boundary that way, without a coordinate system entry.';

/**
 * Depth and repeated keys, read from the text itself: a parsed value has already
 * dropped the first of two equal keys, and parsing is what the depth limit guards.
 */
function checkText(text: string): void {
  const open: Array<Set<string> | null> = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '{' || c === '[') {
      open.push(c === '{' ? new Set() : null);
      if (open.length > BOUNDARY_MAX_DEPTH) throw new Refused('budget.exceeded', `The file nests lists and objects more than ${BOUNDARY_MAX_DEPTH} levels deep, so it was not read.`);
    } else if (c === '}' || c === ']') open.pop();
    else if (c === '"') {
      const start = i++;
      while (i < text.length && text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
      const keys = open.at(-1);
      let next = i + 1;
      while (text[next] === ' ' || text[next] === '\n' || text[next] === '\r' || text[next] === '\t') next++;
      if (!keys || text[next] !== ':') continue;
      const raw = text.slice(start + 1, i);
      const key = raw.includes('\\') ? String(parseJson(text.slice(start, i + 1))) : raw;
      if (keys.has(key)) throw new Refused('schema.unsupported', `The file gives "${key.slice(0, 40)}" twice in one object, so which one is meant cannot be told.`);
      keys.add(key);
    }
  }
}

function parseJson(text: string): unknown {
  try { return JSON.parse(text); } catch { throw new Refused('schema.unsupported', 'This file is not JSON, so no boundary was read.'); }
}

/** Member names that state a coordinate system whatever their value, compared as lower-case letters and digits. */
const SYSTEM_KEYS = [
  /^(crs|srs|srid|epsg|wkid)(name|code|id)?$/,
  /^proj(ection)?(epsg|code|wkt2?|projjson|4|4text)$/,
  /^(coord(inate)?s?|spatial)ref(erence)?(sys(tem)?)?(name|code|id|identifier|wkt)?$/,
  /^(coord(inate)?s?|spatial)sys(tem)?(name|code|id|identifier|wkt)?$/,
];
/** Member names that also have everyday meanings, and values that name a system or datum. */
const SYSTEM_HINT_KEYS = [/^(horizontal|geodetic)?datum(name)?$/, /^proj(ection|ected)?(name|system)?$/, /^(wkt2?|prj)$/];
const SYSTEM_VALUES = [
  /\b(EPSG|ESRI|OGC|CRS|UTM|WGS|ETRS|ITRF|NAD|GDA|OSGB|SIRGAS|JGD|CGCS|Mercator|Lambert|Gauss|State ?Plane)/i,
  /\+proj\b|\b(PROJ|GEOG|GEOD)(CS|CRS)\b/i,
];
const matchesAny = (patterns: readonly RegExp[], text: string): boolean => patterns.some((p) => p.test(text));
const WGS84_NAME = /^(WGS[ _]?(19)?84|World Geodetic System 1984)$/i;

/** The system a `crs` member names, or null when it names none that can be read. */
const crsName = (crs: unknown): unknown => (isObject(crs) && crs.type === 'name' && isObject(crs.properties) ? crs.properties.name : null);

/** The first member at or below `o` that states a system other than WGS 84 longitude and latitude. `skip` names members checked elsewhere. */
function statedSystem(o: unknown, skip: readonly string[] = []): readonly [key: string, value: unknown] | null {
  if (typeof o !== 'object' || o === null) return null;
  for (const [key, value] of Object.entries(o)) {
    if (skip.includes(key) || value === null || value === '') continue;
    const name = key.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!Array.isArray(o) && (matchesAny(SYSTEM_KEYS, name) || (matchesAny(SYSTEM_HINT_KEYS, name) && matchesAny(SYSTEM_VALUES, JSON.stringify(value))))) {
      const says = crsName(value) ?? value;
      if (typeof says === 'string' && (CRS84.test(says.trim()) || WGS84_NAME.test(says.trim()))) continue;
      return [key, value];
    }
    const below = statedSystem(value);
    if (below) return below;
  }
  return null;
}

/** Members that belong to another GeoJSON type, which RFC 7946 section 7.1 rules out. */
const FOREIGN: Readonly<Record<string, readonly string[]>> = {
  FeatureCollection: ['geometry', 'properties', 'coordinates', 'geometries'],
  Feature: ['features', 'coordinates', 'geometries'],
  Polygon: ['features', 'geometry', 'properties', 'geometries'],
};

function checkObject(o: Json, type: string, subject: string): void {
  const extra = FOREIGN[type]!.find((k) => k in o);
  if (extra) throw new Refused('schema.unsupported', `${subject} also holds "${extra}", which belongs to another GeoJSON type.`);
  const stated = statedSystem(o, ['crs', 'features', 'geometry', 'coordinates']);
  if (stated) {
    const [key, value] = stated;
    const text = plainText(typeof value === 'object' ? JSON.stringify(value) : value);
    throw new Refused('frame.unsupported', `${subject} states a coordinate system under "${plainText(key)}" (${text}). ${NO_CRS}`);
  }
  if (!('crs' in o)) return;
  const name = crsName(o.crs);
  if (typeof name === 'string' && CRS84.test(name)) return;
  const named = typeof name === 'string' ? ` (${name.slice(0, 80)})` : ' that cannot be read';
  throw new Refused('frame.unsupported', `${subject} declares a coordinate system${named}. ${NO_CRS}`);
}

/** Text without control, format or unpaired characters, on one line. */
function plainText(v: unknown): string {
  if (typeof v !== 'string' && typeof v !== 'number') return '';
  const text = String(v).replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ').replace(/[\p{Cf}\p{Cs}\p{Co}\p{Cn}]/gu, '').replace(/\s+/g, ' ').trim();
  return [...text].slice(0, MAX_LABEL_CHARACTERS).join('').trim();
}

function labelOf(feature: Json | null): string {
  if (!feature) return FALLBACK_LABEL;
  const p = isObject(feature.properties) ? feature.properties : {};
  const text = [p.name, p.title].filter((v) => typeof v === 'string');
  return [...text, feature.id].map(plainText).find((t) => t !== '') ?? FALLBACK_LABEL;
}

/** The one feature and its polygon. */
function findPolygon(root: Json): { readonly polygon: Json; readonly feature: Json | null; readonly subject: string } {
  let feature: Json | null = null;
  let geometry: unknown = root;
  if (root.type === 'FeatureCollection') {
    checkObject(root, 'FeatureCollection', 'The file');
    const list = root.features;
    if (!Array.isArray(list)) throw new Refused('schema.unsupported', 'The file is a FeatureCollection with no list of features.');
    if (list.length === 0) throw new Refused('schema.unsupported', 'The file holds no features.');
    if (list.length > 1) throw new Refused('schema.unsupported', `The file holds ${n(list.length)} features and one boundary is read at a time. Save the one to use in a file of its own.`);
    if (!isObject(list[0]) || list[0].type !== 'Feature') throw new Refused('schema.unsupported', 'Feature 1: it is not a Feature.');
    feature = list[0];
  } else if (root.type === 'Feature') feature = root;
  if (feature) {
    checkObject(feature, 'Feature', 'Feature 1');
    geometry = feature.geometry;
    if (!isObject(geometry)) throw new Refused('schema.unsupported', 'Feature 1: it has no geometry.');
  }
  const g = geometry as Json;
  const lead = feature ? 'Feature 1: the' : 'The';
  if (typeof g.type !== 'string') throw new Refused('schema.unsupported', `${lead} ${feature ? 'geometry' : 'file'} states no type.`);
  if (g.type !== 'Polygon') {
    throw new Refused('schema.unsupported', `${lead} ${feature ? 'geometry' : 'file'} has type "${g.type.slice(0, 40)}". One Polygon is read, alone or in one Feature.`);
  }
  const subject = `${lead} polygon`;
  checkObject(g, 'Polygon', subject);
  return { polygon: g, feature, subject };
}

function position(p: unknown, vertex: string): LonLat {
  if (!Array.isArray(p)) throw new Refused('schema.unsupported', `${vertex} is not a position.`);
  if (p.length !== 2) throw new Refused('schema.unsupported', `${vertex} has ${p.length} number${p.length === 1 ? '' : 's'}; a longitude and a latitude are read, without a height.`);
  const [lon, lat] = p as unknown[];
  if (typeof lon !== 'number' || typeof lat !== 'number' || !Number.isFinite(lon) || !Number.isFinite(lat)) {
    throw new Refused('schema.unsupported', `${vertex} holds a value that is not a finite number.`);
  }
  if (Math.abs(lat) > 90) throw new Refused('geometry.invalid', `${vertex} has latitude ${lat}, outside -90 to 90. A position is longitude, then latitude.`);
  if (Math.abs(lon) > 180) throw new Refused('geometry.invalid', `${vertex} has longitude ${lon}, outside -180 to 180.`);
  return [lon, lat];
}

/** The outline without its closing position. */
function openRing(polygon: Json, subject: string): LonLat[] {
  const rings = polygon.coordinates;
  if (!Array.isArray(rings) || rings.length === 0 || !Array.isArray(rings[0])) throw new Refused('schema.unsupported', `${subject} has no outline.`);
  if (rings.length > 1) throw new Refused('schema.unsupported', `${subject} has ${n(rings.length - 1)} hole${rings.length === 2 ? '' : 's'}. A boundary without holes is read.`);
  const outline = rings[0] as unknown[];
  const invalid = (what: string): Refused => new Refused('geometry.invalid', `${subject}'s ${what}`);
  if (outline.length < 4) throw invalid(`outline needs at least 4 positions, the last equal to the first; it has ${outline.length}.`);
  if (outline.length - 1 > BOUNDARY_MAX_VERTICES) {
    throw new Refused('budget.exceeded', `${subject} has ${n(outline.length - 1)} vertices, above the limit of ${n(BOUNDARY_MAX_VERTICES)}. Simplify the boundary.`);
  }
  const ring = outline.map((p, i) => position(p, `${subject}'s vertex ${i + 1}`));
  const same = (a: LonLat, b: LonLat): boolean => a[0] === b[0] && a[1] === b[1];
  const last = ring.pop()!;
  if (!same(last, ring[0]!)) throw invalid(`outline is not closed: vertex ${ring.length + 1} differs from vertex 1.`);
  const distinct = new Set(ring.map(([lon, lat]) => `${lon + 0} ${lat + 0}`)).size;
  ring.forEach((p, i) => {
    const j = (i + 1) % ring.length;
    const q = ring[j]!;
    if (same(p, q)) throw invalid(j === 0 ? `vertex ${i + 1} repeats vertex 1.` : `vertex ${j + 1} repeats vertex ${i + 1}.`);
    if (Math.abs(p[0] - q[0]) >= 180) {
      throw invalid(`edge from vertex ${i + 1} to vertex ${j + 1} spans 180 degrees of longitude or more, so it crosses the antimeridian or its way round cannot be told.`);
    }
  });
  if (distinct < 3) throw invalid(`outline has ${distinct} distinct vertices; at least 3 are needed.`);
  return ring;
}

/** The boundary in these bytes, or why there is none. */
export function parseAnalysisBoundary(bytes: Uint8Array): AnalysisBoundary | BoundaryRefusal {
  try {
    if (bytes.byteLength > BOUNDARY_MAX_BYTES) throw tooBig(bytes.byteLength);
    let text: string;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw new Refused('schema.unsupported', 'This file is not UTF-8 text, so no boundary was read.'); }
    checkText(text);
    const root = parseJson(text);
    if (!isObject(root)) throw new Refused('schema.unsupported', 'This file is not a GeoJSON object.');
    const { polygon, feature, subject } = findPolygon(root);
    const ring = openRing(polygon, subject);
    const geometry = canonicalJson({ type: 'Polygon', coordinates: polygon.coordinates });
    return { label: labelOf(feature), ring, geometrySha256: sha256Hex(new TextEncoder().encode(geometry)), subject };
  } catch (err) {
    if (err instanceof Refused) return { code: err.code, refusal: err.message };
    throw err;
  }
}

const tooBig = (size: number): Refused =>
  new Refused('budget.exceeded', `This file is ${(size / 1024 ** 2).toFixed(1)} MiB, above the limit of ${BOUNDARY_MAX_BYTES / 1024 ** 2} MiB for a boundary.`);

/** Read a chosen file. Its size is checked before any byte is read. */
export async function readBoundaryFile(file: Pick<File, 'size' | 'arrayBuffer'>): Promise<AnalysisBoundary | BoundaryRefusal> {
  if (file.size > BOUNDARY_MAX_BYTES) return { code: 'budget.exceeded', refusal: tooBig(file.size).message };
  let bytes: ArrayBuffer;
  try { bytes = await file.arrayBuffer(); } catch (err) {
    return { code: 'schema.unsupported', refusal: `This file could not be read: ${err instanceof Error ? err.message : String(err)}` };
  }
  return parseAnalysisBoundary(new Uint8Array(bytes));
}
