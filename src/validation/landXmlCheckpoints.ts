/**
 * landXmlCheckpoints.ts: reading survey points from a LandXML 1.2 file.
 *
 * Only the point groups of the file itself are read: `CgPoints` under the
 * root, nested groups included, and the `CgPoint` records in them. A record
 * holds northing, easting and elevation, in that order. Points stay in
 * document order and a point that cannot be read is kept with its reason, so
 * every record of the file is accounted for. Every other section is counted
 * and not read. The units and the coordinate system the file declares are
 * returned as written; nothing is converted here.
 *
 * The file is read in stretches, with a stop between them when it is cancelled.
 * Nothing the file names is opened: `xsi:schemaLocation` is passed over, and
 * an element or attribute of a namespace other than LandXML 1.2 refuses it.
 *
 * Pure: no DOM.
 */
import { decodeXmlBytes, readXmlEvents, XML_NS, XML_STRETCH, XmlRefusal, type XmlAttribute, type XmlLimits, type XmlRefusalCode } from '../io/strictXml';
import { MAX_CHECKPOINT_ROWS } from './checkpointCsv';

export const LANDXML_NS = 'http://www.landxml.org/schema/LandXML-1.2'; // NOSONAR S5332: the name of a namespace, never opened
const XSI_NS = 'http://www.w3.org/2001/XMLSchema-instance';

/** Largest file read. */
export const MAX_LANDXML_BYTES = 16 * 1024 * 1024;
export const LANDXML_LIMITS: XmlLimits = { depth: 32, attributes: 64, attributeChars: 65_536 };

export interface LandXmlPoint {
  /** Place among the points of the file, from 1. */
  readonly ordinal: number;
  /** The name with no space around it, or null when the point has none. */
  readonly name: string | null;
  readonly description: string | null;
  /** The coordinates as written, with single spaces between them. Cut when the text is longer than a point can hold. */
  readonly written: string;
  /** NaN where the value cannot be read. */
  readonly northing: number;
  readonly easting: number;
  readonly elevation: number;
  /** `elevationStdError` as written, or null. */
  readonly elevationStdError: string | null;
  /** Why the point cannot be compared, or null. */
  readonly problem: string | null;
}

export interface LandXmlUnits {
  /** `Metric` or `Imperial`. */
  readonly system: string;
  readonly linearUnit: string | null;
  readonly elevationUnit: string | null;
}

/** Name and value pairs, in document order. */
export type LandXmlFacts = ReadonlyArray<readonly [name: string, value: string]>;

export interface LandXmlSurvey {
  readonly points: readonly LandXmlPoint[];
  readonly units: readonly LandXmlUnits[];
  /** The attributes of each `CoordinateSystem` that hold a value. */
  readonly coordinateSystems: readonly LandXmlFacts[];
  /** The different `zoneNumber` values of the point groups. */
  readonly zoneNumbers: readonly string[];
  /** Zones given on single points, each once. */
  readonly pointZones: readonly string[];
  /** Sections and elements that are not read, with their counts, in the order they first stand in the file. */
  readonly excluded: ReadonlyArray<readonly [name: string, count: number]>;
}

export type LandXmlRefusalCode = XmlRefusalCode | 'landxml.size' | 'landxml.namespace' | 'landxml.version' | 'landxml.rows' | 'landxml.empty';

export type LandXmlRead =
  | { readonly state: 'ready'; readonly survey: LandXmlSurvey }
  | { readonly state: 'refused'; readonly code: LandXmlRefusalCode; readonly detail: string }
  | { readonly state: 'cancelled' };

class LandXmlRefusal extends Error {
  readonly code: LandXmlRefusalCode;
  constructor(code: LandXmlRefusalCode, message: string) {
    super(message);
    this.code = code;
  }
}

/** Each digit has one place to go, so a long run that is no number is refused in linear time. */
const DECIMAL = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/;

/** A whole text that is one finite decimal number, with or without an exponent; NaN for anything else. */
export function strictDecimal(text: string): number {
  if (!DECIMAL.test(text)) return NaN;
  const v = Number(text);
  return Number.isFinite(v) ? v : NaN;
}

const short = (s: string): string => (s.length > 40 ? `${s.slice(0, 40)}…` : s);
const words = (text: string): string[] => text.split(/[ \t\r\n]+/).filter((w) => w !== '');

/** Parts of other sections counted on their own, since they hold ground data. */
const COUNTED_INSIDE: ReadonlySet<string> = new Set(['Surface', 'Breaklines', 'Contours', 'Alignment', 'CgPoint']);
/** Root children that describe the file. */
const HEADER: ReadonlySet<string> = new Set(['Project', 'Application']);

/** A point record while it is open. */
interface OpenPoint {
  readonly attributes: ReadonlyMap<string, string>;
  /** Text runs, a new one after a child element or a comment that follows text. */
  readonly runs: string[];
  /** Characters of text read, those past {@link MAX_POINT_CHARS} included. */
  chars: number;
}

/** Most text of one point that is kept. */
const MAX_POINT_CHARS = XML_STRETCH;

function pointOf(ordinal: number, p: OpenPoint): LandXmlPoint {
  const text = (key: string): string | null => p.attributes.get(key)?.trim() || null;
  const own = { ordinal, name: text('name'), description: text('desc'), elevationStdError: text('elevationStdError') };
  if (p.chars > MAX_POINT_CHARS) {
    const problem = `Its text is longer than ${MAX_POINT_CHARS.toLocaleString('en-US')} characters.`;
    return { ...own, written: `${words(p.runs.join(' ')).join(' ').slice(0, 80)}…`, northing: NaN, easting: NaN, elevation: NaN, problem };
  }
  const runs = p.runs.filter((r) => words(r).length > 0);
  const written = words(runs.join(' '));
  const reference = text('pntRef');
  const usable = reference === null && runs.length <= 1 && written.length <= 3;
  const [northing, easting, elevation] = [0, 1, 2].map((i) => (usable && written[i] !== undefined ? strictDecimal(written[i]) : NaN)) as [number, number, number];
  const unread = written.find((w) => Number.isNaN(strictDecimal(w)));
  let problem: string | null = null;
  if (reference !== null) problem = `It refers to the point "${short(reference)}". References are not resolved.`;
  else if (written.length === 0) problem = 'It has no coordinates.';
  else if (runs.length > 1) problem = 'A comment or another element stands between its coordinates.';
  else if (written.length < 3) problem = written.length === 2 ? 'It has no elevation.' : 'It has one value. A point has northing, easting and elevation.';
  else if (written.length > 3) problem = `It has ${written.length.toLocaleString('en-US')} values. A point has northing, easting and elevation.`;
  else if (unread !== undefined) problem = `"${short(unread)}" is not a finite decimal number.`;
  return { ...own, written: written.join(' '), northing, easting, elevation, problem };
}

/** Read the survey points of a LandXML text, yielding at each pause of the XML reader so the caller can stop. Throws what refuses the file. */
export function* scanLandXml(source: string): Generator<void, LandXmlSurvey, undefined> {
  const points: LandXmlPoint[] = [];
  const units: LandXmlUnits[] = [];
  const coordinateSystems: LandXmlFacts[] = [];
  const zoneNumbers = new Set<string>();
  const pointZones = new Set<string>();
  const excluded = new Map<string, number>();
  const exclude = (name: string): void => { excluded.set(name, (excluded.get(name) ?? 0) + 1); };

  /** What each open element is to the reader. */
  type Place = 'root' | 'points' | 'point' | 'units' | 'header' | 'excluded';
  const places: Place[] = [];
  let point: OpenPoint | null = null;
  /** Text after this stands apart from the text before it. */
  const divide = (p: OpenPoint): void => { if (p.runs.at(-1) !== '') p.runs.push(''); };

  const enter = (local: string, attributes: ReadonlyMap<string, string>): Place => {
    const inside = places.at(-1);
    switch (inside) {
      case undefined: {
        if (local !== 'LandXML') throw new LandXmlRefusal('landxml.namespace', `The file starts with "${short(local)}". A LandXML file starts with "LandXML".`);
        const version = attributes.get('version');
        if (version !== undefined && version.trim() !== '1.2') throw new LandXmlRefusal('landxml.version', `The file states LandXML version "${short(version)}" in the namespace of LandXML 1.2. LandXML 1.2 is read.`);
        return 'root';
      }
      case 'root':
        if (local === 'CgPoints') break;
        if (local === 'Units') return 'units';
        if (local === 'CoordinateSystem') {
          coordinateSystems.push([...attributes].filter(([, value]) => value.trim() !== '').map(([name, value]) => [name, value.trim()] as const));
          return 'header';
        }
        if (HEADER.has(local)) return 'header';
        exclude(local);
        return 'excluded';
      case 'points':
        if (local === 'CgPoints') break;
        if (local === 'CgPoint') {
          if (points.length >= MAX_CHECKPOINT_ROWS) throw new LandXmlRefusal('landxml.rows', `The file has more than ${MAX_CHECKPOINT_ROWS.toLocaleString('en-US')} survey points.`);
          const zone = (attributes.get('zone') ?? attributes.get('zoneNumber'))?.trim();
          if (zone) pointZones.add(zone);
          point = { attributes, runs: [''], chars: 0 };
          return 'point';
        }
        exclude(local);
        return 'excluded';
      case 'point':
        divide(point!);
        exclude(local);
        return 'excluded';
      case 'units':
        units.push({ system: local, linearUnit: attributes.get('linearUnit')?.trim() || null, elevationUnit: attributes.get('elevationUnit')?.trim() || null });
        return 'header';
      case 'header':
        return 'header';
      case 'excluded':
        if (COUNTED_INSIDE.has(local)) exclude(local);
        return 'excluded';
    }
    const zone = attributes.get('zoneNumber')?.trim();
    if (zone) zoneNumbers.add(zone);
    return 'points';
  };

  const plain = (element: string, list: readonly XmlAttribute[]): ReadonlyMap<string, string> => {
    const out = new Map<string, string>();
    for (const a of list) {
      if (a.ns === '') out.set(a.local, a.value);
      else if (a.ns !== XML_NS && a.ns !== XSI_NS) throw new LandXmlRefusal('landxml.namespace', `"${short(element)}" has an attribute of the namespace "${short(a.ns)}". Only LandXML 1.2 is read.`);
    }
    return out;
  };

  for (const e of readXmlEvents(source, LANDXML_LIMITS)) {
    if (e.type === 'pause') {
      yield;
    } else if (e.type === 'open') {
      if (e.ns !== LANDXML_NS) {
        if (e.ns === '') throw new LandXmlRefusal('landxml.namespace', `The element "${short(e.local)}" is in no namespace. LandXML 1.2 files name theirs.`);
        const namespace = e.ns.length > 120 ? `${e.ns.slice(0, 120)}…` : e.ns;
        throw new LandXmlRefusal('landxml.namespace', `The element "${short(e.local)}" is in the namespace "${namespace}". Only LandXML 1.2 is read.`);
      }
      places.push(enter(e.local, plain(e.local, e.attributes)));
    } else if (e.type === 'close') {
      if (places.pop() === 'point') {
        points.push(pointOf(points.length + 1, point!));
        point = null;
      }
    } else if (places.at(-1) === 'point') {
      const p = point!;
      if (e.type === 'comment') {
        divide(p);
      } else {
        p.chars += e.text.length;
        if (p.chars <= MAX_POINT_CHARS) p.runs[p.runs.length - 1] += e.text;
      }
    }
  }
  if (points.length === 0) {
    const others = [...excluded.keys()];
    const unread = others.length > 0 ? ` It has these sections, which are not read: ${others.slice(0, 8).map(short).join(', ')}.` : '';
    throw new LandXmlRefusal('landxml.empty', `The file has no survey points (CgPoint in CgPoints).${unread}`);
  }
  return { points, units, coordinateSystems, zoneNumbers: [...zoneNumbers], pointZones: [...pointZones], excluded: [...excluded] };
}

/** Why a file of `bytes` bytes is not read, or null. */
export function landXmlSizeRefusal(bytes: number): string | null {
  return bytes > MAX_LANDXML_BYTES ? `The file is ${(Math.ceil((bytes / 1024 / 1024) * 10) / 10).toFixed(1)} MiB. Files up to ${MAX_LANDXML_BYTES / 1024 / 1024} MiB are read.` : null;
}

/** Time spent reading before the page gets a turn, in milliseconds. */
const SLICE_MS = 20;

/** Read the survey points of a LandXML file, with pauses in which the page stays usable and `signal` can stop it. */
export async function readLandXml(bytes: Uint8Array, signal: AbortSignal): Promise<LandXmlRead> {
  const size = landXmlSizeRefusal(bytes.length);
  if (size) return { state: 'refused', code: 'landxml.size', detail: size };
  if (signal.aborted) return { state: 'cancelled' };
  try {
    const scan = scanLandXml(decodeXmlBytes(bytes));
    let until = Date.now() + SLICE_MS;
    for (;;) {
      const step = scan.next();
      if (step.done) return { state: 'ready', survey: step.value };
      if (Date.now() < until) continue;
      await new Promise((r) => { setTimeout(r, 0); });
      if (signal.aborted) return { state: 'cancelled' };
      until = Date.now() + SLICE_MS;
    }
  } catch (e) {
    if (e instanceof XmlRefusal || e instanceof LandXmlRefusal) return { state: 'refused', code: e.code, detail: e.message };
    throw e;
  }
}
