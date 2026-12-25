/**
 * landXmlFrame.ts: the frame of the survey points in a LandXML file against
 * the frame of the terrain, and the points as checkpoint rows in that frame.
 *
 * The file's declarations are compared first. Declarations that contradict each
 * other, a unit other than the metre, the international foot and the US survey
 * foot, or an EPSG code, a horizontal datum or a vertical reference shown to
 * differ from the scan's refuses the file, whatever is confirmed after. A name
 * proves a difference only when it holds a datum known here: any other name is
 * shown and the operator confirms. Then the operator confirms the horizontal
 * system, the vertical reference, the order of the values and both units, and a
 * confirmation that contradicts the file is refused.
 *
 * No datum is transformed. Coordinates change by unit factors only, and a
 * value already in the terrain's unit is passed on unchanged.
 *
 * Pure: no DOM.
 */
import { epsgCrsKind, epsgDatumFamily, parseEpsgField, type DatumFamily, type EpsgCrsKind, type EpsgCrsUnit } from '../convert/epsg';
import { compareVerticalReferences, describeVerticalReference, type VerticalDeclaration } from '../geo/frameCompatibility';
import { crsFromWkt, type CrsInfo } from '../io/crs';
import { UNIT_FACTORS } from '../units/units';
import type { CheckpointUsage, ReferenceUncertaintyMeaning } from './checkpointAccuracy';
import type { CheckpointRow } from './checkpointCsv';
import { strictDecimal, type LandXmlFacts, type LandXmlPoint, type LandXmlSurvey } from './landXmlCheckpoints';

export const SURVEY_UNITS = ['m', 'ft', 'US ft'] as const;
export type SurveyUnit = (typeof SURVEY_UNITS)[number];
export const SURVEY_UNIT_METRES: Readonly<Record<SurveyUnit, number>> = { m: 1, ft: UNIT_FACTORS.M_PER_FT, 'US ft': UNIT_FACTORS.M_PER_US_FT };
export const SURVEY_UNIT_LABEL: Readonly<Record<SurveyUnit, string>> = { m: 'Metres (m)', ft: 'International feet (ft)', 'US ft': 'US survey feet (US ft)' };

/** The frame of the terrain the points are compared with. */
export interface SurveyScanFrame {
  readonly crs: string;
  /** The scan names its coordinate system. */
  readonly crsNamed: boolean;
  readonly verticalReference: string | null;
  /** The unit of X, Y and heights. */
  readonly unit: SurveyUnit;
}

/** What the operator confirms about the file. Null until chosen. */
export interface SurveyConfirmation {
  readonly horizontal: 'scan' | 'other' | null;
  readonly vertical: 'scan' | 'other' | null;
  readonly axes: 'northing-first' | 'other' | null;
  readonly xyUnit: SurveyUnit | null;
  readonly zUnit: SurveyUnit | null;
}

export type FrameRefusalCode = 'frame.conflict' | 'frame.unsupported' | 'units.unknown' | 'vertical.conflict' | 'confirmation.missing';
export interface FrameRefusal {
  readonly code: FrameRefusalCode;
  readonly detail: string;
}

/** The units a word of the file can stand for. `feet`, an elevation unit, does not say which foot. */
const DECLARED_UNITS: Readonly<Record<string, readonly SurveyUnit[]>> = {
  meter: ['m'], metre: ['m'], foot: ['ft'], ussurveyfoot: ['US ft'], feet: ['ft', 'US ft'],
};

/** The units of each system of units in LandXML. */
const SYSTEM_UNITS: Readonly<Record<string, readonly SurveyUnit[]>> = { Metric: ['m'], Imperial: ['ft', 'US ft'] };

interface DeclaredUnit {
  /** As written, or null when the file names none. */
  readonly written: string | null;
  /** The units the declarations leave open, or null when they say nothing. */
  readonly units: readonly SurveyUnit[] | null;
  /** The declaration that settles it, as the object of "The file declares". */
  readonly said: string | null;
}

function declaredUnit(survey: LandXmlSurvey, key: 'linearUnit' | 'elevationUnit', what: string, system: string | undefined): DeclaredUnit | FrameRefusal {
  const all = [...new Set(survey.units.flatMap((u) => u[key] ?? []))];
  if (all.length > 1) return { code: 'frame.conflict', detail: `The file declares more than one unit for ${what}: ${all.slice(0, 4).join(', ')}.` };
  const written = all[0] ?? null;
  const ofSystem = system === undefined ? null : SYSTEM_UNITS[system]!;
  if (written === null) return { written, units: ofSystem, said: ofSystem && `${system} units` };
  const units = Object.hasOwn(DECLARED_UNITS, written.toLowerCase()) ? DECLARED_UNITS[written.toLowerCase()]! : null;
  if (!units) return { code: 'units.unknown', detail: `The file declares ${what} in "${written.slice(0, 40)}". Metres, international feet and US survey feet are read.` };
  if (ofSystem && !units.some((u) => ofSystem.includes(u))) return { code: 'frame.conflict', detail: `The file declares ${system} units and ${what} in "${written}".` };
  return { written, units, said: `${what} in "${written}"` };
}

const isRefusal = (v: object): v is FrameRefusal => 'code' in v;

/** The code in an `epsgCode`: digits, `EPSG:` and digits, a URN or a web address of the EPSG register. */
function codeIn(text: string): number | null {
  return parseEpsgField(text) ?? parseEpsgField(/\bepsg(?:[:/][\w.]*)?[:/ ]+(\d{1,9})$/i.exec(text.trim())?.[1] ?? '');
}

/** Names of horizontal datums, in lower case with single spaces for everything but letters and digits. */
const DATUM_NAMES: ReadonlyArray<readonly [DatumFamily, RegExp]> = [
  ['NAD27', /\bnad ?(?:19)?27\b|\bnorth american (?:datum )?(?:of )?1927\b/],
  ['NAD83', /\bnad ?(?:19)?83\b|\bnorth american (?:datum )?(?:of )?1983\b/],
  ['WGS84', /\bwgs ?(?:19)?84\b|\bworld geodetic system (?:of )?1984\b/],
  // RGF93 is a national realisation of ETRS89.
  ['ETRS89', /\betrs ?(?:19)?89\b|\brgf ?(?:19)?93\b|\beuropean terrestrial reference system (?:of )?1989\b/],
  ['GDA94', /\bgda ?(?:19)?94\b|\bgeocentric datum of australia 1994\b/],
  ['GDA2020', /\bgda ?2020\b|\bgeocentric datum of australia 2020\b/],
  ['NZGD2000', /\bnzgd ?2000\b/],
  ['CGCS2000', /\bcgcs ?2000\b/],
  ['OSGB36', /\bosgb ?(?:19)?36\b/],
];

/** The horizontal datum a name holds, or null when it holds none known here or more than one. */
function datumNamed(text: string): DatumFamily | null {
  const plain = text.toLowerCase().replace(/[^a-z0-9]+/g, ' ');
  const found = DATUM_NAMES.filter(([, name]) => name.test(plain));
  return found.length === 1 ? found[0]![0] : null;
}

function datumOfCode(epsg: number): DatumFamily | null {
  const family = epsgDatumFamily(epsg);
  return family === 'RGF93' ? 'ETRS89' : family;
}

/** The attributes of a `CoordinateSystem` whose text can name a horizontal datum. */
const DATUM_ATTRIBUTES = ['name', 'horizontalDatum', 'datum', 'horizontalCoordinateSystemName', 'projectedCoordinateSystemName', 'geographicCoordinateSystemName'] as const;

interface NamedDatum {
  readonly name: DatumFamily;
  /** The attribute or the code that says so. */
  readonly where: string;
}

/** What a file declares about its frame, or why its declarations cannot be used. */
export interface DeclaredFrame {
  readonly xy: DeclaredUnit;
  readonly z: DeclaredUnit;
  readonly epsg: number | null;
  /** The kind of the coordinate system, from its code or its definition. */
  readonly kind: EpsgCrsKind;
  readonly datum: NamedDatum | null;
  readonly verticalReferences: readonly VerticalDeclaration[];
  /** Every declared item, for the page and the record. */
  readonly facts: LandXmlFacts;
}

const CODE_UNITS: Readonly<Partial<Record<EpsgCrsUnit, SurveyUnit>>> = { metre: 'm', foot: 'ft', 'us-survey-foot': 'US ft' };

function definitionKind(wkt: CrsInfo): EpsgCrsKind {
  if (wkt.isGeographic) return 'geographic';
  return wkt.geocentric ? 'geocentric' : 'unknown';
}

/** The unit of a definition: one of the three, `other`, or null when it states none. */
function definitionUnit(wkt: CrsInfo): SurveyUnit | 'other' | null {
  if (wkt.linearUnitByFactor) return 'other';
  return wkt.isGeographic || wkt.linearUnit === 'unknown' ? null : CODE_UNITS[wkt.linearUnit] ?? null;
}

/** The unit of X and Y with that of the coordinate system beside it. */
function withSystemUnit(xy: DeclaredUnit, unit: SurveyUnit | 'other' | null, source: string): DeclaredUnit | FrameRefusal {
  if (unit === null || (xy.units !== null && (unit === 'other' || unit === 'm' || xy.units.includes('m')))) return xy;
  if (unit === 'other') return { code: 'units.unknown', detail: `The file declares ${source}, whose unit is not the metre, the international foot or the US survey foot.` };
  const said = `${source}, which is in ${SURVEY_UNIT_LABEL[unit]}`;
  // Feet of the two kinds differ by 2 parts in a million, which is metres at state plane coordinates.
  if (xy.units !== null && !xy.units.includes(unit)) return { code: 'frame.conflict', detail: `The file declares ${said}, and ${xy.said}.` };
  return { written: xy.written, units: [unit], said };
}

const verticalName = (v: VerticalDeclaration): string => describeVerticalReference(v).slice(0, 80);

export function declaredFrame(survey: LandXmlSurvey): DeclaredFrame | FrameRefusal {
  const conflict = (detail: string): FrameRefusal => ({ code: 'frame.conflict', detail });
  const systems = [...new Set(survey.units.map((u) => u.system))];
  if (systems.length > 1) return conflict(`The file declares both ${systems.slice(0, 4).join(' and ')} units.`);
  if (systems.length === 1 && !Object.hasOwn(SYSTEM_UNITS, systems[0]!)) return { code: 'units.unknown', detail: `The file declares "${systems[0]!.slice(0, 40)}" units. Metric and Imperial units are read.` };
  const linear = declaredUnit(survey, 'linearUnit', 'X and Y', systems[0]);
  if (isRefusal(linear)) return linear;
  const z = declaredUnit(survey, 'elevationUnit', 'heights', systems[0]);
  if (isRefusal(z)) return z;
  const stated = new Map<string, string>();
  for (const system of survey.coordinateSystems) {
    for (const [name, value] of system) {
      const before = stated.get(name);
      if (before !== undefined && before !== value) return conflict(`The file declares two values for ${name}: "${before.slice(0, 60)}" and "${value.slice(0, 60)}".`);
      stated.set(name, value);
    }
  }
  if (survey.zoneNumbers.length > 1) return conflict(`The point groups of the file are in more than one zone: ${survey.zoneNumbers.slice(0, 6).join(', ')}.`);
  if (survey.pointZones.length > 1) return conflict(`The points of the file are in more than one zone: ${survey.pointZones.slice(0, 6).map((z) => z.slice(0, 60)).join(', ')}.`);

  // The coordinate system, by its code and by its definition.
  const definition = stated.get('ogcWktCode') ?? '';
  const wkt = definition === '' ? null : crsFromWkt(definition);
  const own = codeIn(stated.get('epsgCode') ?? '');
  const defined = wkt?.epsg ?? codeIn(definition);
  // The horizontal part of a compound code is not known here, so it proves no difference.
  const compound = (code: number): boolean => epsgCrsKind(code).kind === 'compound';
  if (own !== null && defined !== null && own !== defined && !compound(own) && !compound(defined)) return conflict(`The file declares EPSG:${own} in epsgCode and EPSG:${defined} in ogcWktCode.`);
  const epsg = own !== null && defined !== null && compound(own) ? defined : own ?? defined;
  const code = epsgCrsKind(epsg);
  const kind = epsg === null && wkt && !wkt.horizontalUnresolved ? definitionKind(wkt) : code.kind;
  const codeUnit = code.unit === 'other' ? 'other' : code.unit && (CODE_UNITS[code.unit] ?? null);
  const wktUnit = wkt && definitionUnit(wkt);
  if (codeUnit && wktUnit && codeUnit !== wktUnit) return conflict(`The file declares EPSG:${epsg} and another unit in ogcWktCode than that of the code.`);
  const xy = withSystemUnit(linear, codeUnit ?? wktUnit, epsg === null ? 'a system in ogcWktCode' : `EPSG:${epsg}`);
  if (isRefusal(xy)) return xy;

  const datums: NamedDatum[] = [];
  const addDatum = (name: DatumFamily | null, where: string): void => { if (name) datums.push({ name, where }); };
  if (epsg !== null) addDatum(datumOfCode(epsg), `EPSG:${epsg}`);
  for (const key of DATUM_ATTRIBUTES) addDatum(datumNamed(stated.get(key) ?? ''), key);
  addDatum(datumNamed(wkt?.horizontalDatum ?? ''), 'ogcWktCode');
  const otherDatum = datums.find((d) => d.name !== datums[0]!.name);
  if (otherDatum) return conflict(`The file declares two horizontal datums: ${datums[0]!.name} in ${datums[0]!.where} and ${otherDatum.name} in ${otherDatum.where}.`);

  const verticalReferences: VerticalDeclaration[] = ['verticalDatum', 'verticalCoordinateSystemName'].flatMap((key) => (stated.has(key) ? [{ verticalDatum: stated.get(key)! }] : []));
  if (wkt && (wkt.verticalDatum !== undefined || wkt.verticalEpsg !== undefined)) verticalReferences.push(wkt);
  for (const [i, a] of verticalReferences.entries()) {
    const b = verticalReferences.slice(i + 1).find((v) => compareVerticalReferences(a, v) === 'different');
    if (b) return conflict(`The file declares two vertical references: "${verticalName(a)}" and "${verticalName(b)}".`);
  }
  return {
    xy,
    z,
    epsg,
    kind,
    datum: datums[0] ?? null,
    verticalReferences,
    facts: [
      ...systems.map((s) => ['Units', s] as const),
      ...(xy.written ? [['linearUnit', xy.written] as const] : []),
      ...(z.written ? [['elevationUnit', z.written] as const] : []),
      ...stated,
      ...survey.zoneNumbers.map((zone) => ['zoneNumber', zone] as const),
      ...survey.pointZones.map((zone) => ['zone of the points', zone] as const),
    ],
  };
}

/** The EPSG code in the label of the scan's coordinate system, or null. */
function epsgOfLabel(label: string): number | null {
  const m = /\bEPSG:(\d+)\b/i.exec(label);
  return m ? Number(m[1]) : null;
}

/** Why the file's declarations rule out a comparison with this scan, whatever is confirmed, or null. */
export function declaredFrameRefusal(d: DeclaredFrame, scan: SurveyScanFrame): FrameRefusal | null {
  if (d.kind === 'geographic' || d.kind === 'geocentric' || d.kind === 'vertical') {
    const what = d.epsg === null ? `a ${d.kind} coordinate system in ogcWktCode` : `EPSG:${d.epsg}, a ${d.kind} coordinate system`;
    return { code: 'frame.unsupported', detail: `The file declares ${what}. Points in a projected coordinate system are read.` };
  }
  const own = epsgOfLabel(scan.crs);
  if (d.epsg !== null && own !== null && own !== d.epsg && d.kind !== 'compound') {
    return { code: 'frame.conflict', detail: `The file declares EPSG:${d.epsg} and the scan is in ${scan.crs}. Coordinates are not transformed between them.` };
  }
  const datum = datumNamed(scan.crs) ?? (own === null ? null : datumOfCode(own));
  if (d.datum && datum && d.datum.name !== datum) {
    return { code: 'frame.conflict', detail: `The file declares the horizontal datum ${d.datum.name} in ${d.datum.where}, and the scan is in ${scan.crs}, on ${datum}. Coordinates are not transformed between them.` };
  }
  const heights = d.verticalReferences.find((v) => compareVerticalReferences(v, { verticalDatum: scan.verticalReference }) === 'different');
  if (heights) {
    return { code: 'vertical.conflict', detail: `The file declares heights in ${verticalName(heights)} and the scan's are in ${scan.verticalReference}. Heights are not transformed between them.` };
  }
  return null;
}

/** Why the points cannot be compared under this confirmation, or null when they can. */
export function confirmationRefusal(d: DeclaredFrame, scan: SurveyScanFrame, c: SurveyConfirmation): FrameRefusal | null {
  const declared = declaredFrameRefusal(d, scan);
  if (declared) return declared;
  if (c.horizontal === 'other') return { code: 'frame.unsupported', detail: `Points in another horizontal system than ${scan.crs} are not compared. Coordinates are not transformed.` };
  if (c.vertical === 'other') return { code: 'vertical.conflict', detail: 'Points with another vertical reference than the scan are not compared. Heights are not transformed.' };
  if (c.axes === 'other') return { code: 'frame.unsupported', detail: 'LandXML holds northing, easting and elevation, in that order. A file in another order is not read.' };
  for (const [chosen, said] of [[c.xyUnit, d.xy], [c.zUnit, d.z]] as const) {
    if (chosen !== null && said.units !== null && !said.units.includes(chosen)) {
      return { code: 'frame.conflict', detail: `The file declares ${said.said}, and ${SURVEY_UNIT_LABEL[chosen]} is chosen.` };
    }
  }
  const missing = [
    [c.horizontal, 'the horizontal system'], [c.vertical, 'the vertical reference'], [c.axes, 'the order of the values'], [c.xyUnit, 'the unit of X and Y'], [c.zUnit, 'the unit of heights'],
  ].flatMap(([value, what]) => (value === null ? [what!] : []));
  if (missing.length === 0) return null;
  const list = missing.length === 1 ? missing[0]! : `${missing.slice(0, -1).join(', ')} and ${missing.at(-1)!}`;
  return { code: 'confirmation.missing', detail: `Confirm ${list} of the file.` };
}

/** What stands in for the ID of a point with no name. */
export const unnamedLabel = (ordinal: number): string => `(no name, point ${ordinal})`;

/**
 * Whether a point can take a role. An independent checkpoint is one whose ID
 * is shown to be used once, which a point with no name cannot show.
 */
export const canHaveRole = (p: LandXmlPoint, role: CheckpointUsage | null): boolean => role !== 'independent' || p.name !== null;

export interface SurveyRowOptions {
  readonly xyUnit: SurveyUnit;
  readonly zUnit: SurveyUnit;
  /** The unit of the terrain, which the rows are given in. */
  readonly unit: SurveyUnit;
  /** The role of each point, in document order; null leaves it unknown. */
  readonly roles: ArrayLike<CheckpointUsage | null>;
  /** What the standard errors of the file state. `unknown` leaves them out. */
  readonly meaning: ReferenceUncertaintyMeaning;
}

/** `v` in another unit. A value in the same unit is not multiplied, so it keeps every bit. */
export function convertSurvey(v: number, from: SurveyUnit, to: SurveyUnit): number {
  return from === to ? v : (v * SURVEY_UNIT_METRES[from]) / SURVEY_UNIT_METRES[to];
}

/** The points as checkpoint rows: easting is X, northing is Y, and `line` is the place of the point in the file. */
export function surveyCheckpointRows(points: readonly LandXmlPoint[], o: SurveyRowOptions): CheckpointRow[] {
  return points.map((p, i) => {
    const role = o.roles[i] ?? null;
    const allowed = canHaveRole(p, role);
    const sigmaText = o.meaning === 'unknown' ? null : p.elevationStdError;
    const sigma = sigmaText === null ? null : convertSurvey(strictDecimal(sigmaText), o.zUnit, o.unit);
    const [x, y, z] = [convertSurvey(p.easting, o.xyUnit, o.unit), convertSurvey(p.northing, o.xyUnit, o.unit), convertSurvey(p.elevation, o.zUnit, o.unit)] as const;
    const problem = p.problem
      ?? ([x, y, z].every(Number.isFinite) ? null : 'Its coordinates are too large to convert.')
      ?? (sigma !== null && !(Number.isFinite(sigma) && sigma >= 0) ? 'The reference uncertainty is not a number of zero or more.' : null);
    return {
      line: p.ordinal,
      id: p.name ?? unnamedLabel(p.ordinal),
      x,
      y,
      z,
      usage: allowed ? role : null,
      usageText: allowed ? role ?? 'not stated' : 'independent, with no name',
      stratum: null,
      sigma,
      problem,
    };
  });
}
