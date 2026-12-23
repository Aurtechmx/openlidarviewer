/**
 * PROTO-MEAS-PICKS-PROJ-OGR-OCTAVE: distance, height, angle and box figures
 * against PROJ, SpatiaLite, OGR and Octave.
 *
 * Each frame of the fixture is loaded through the loader the app uses (an ASCII
 * PLY for the drawn points, the committed LAS for the survey points), so the
 * vertices are the 32-bit positions a pick returns. Units and up axis come from
 * the CRS through `spatialContextFrom`, `measureUnitFrameOf` and
 * `resolveLayerUpFrame`. The figures are then read from the three places a user
 * meets them: the report's `measurementMetrics` at six decimals, the CSV
 * export, and the Measure panel's row text.
 *
 * The tolerance and the decision rule are read from the protocol. The
 * comparison is skipped while the reference file is absent; the checks of the
 * fixture and of the planted faults run either way and use no reference value.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { frameScalars, measureUnitFrameOf } from '../src/app/measurementExportFrame';
import { measureUpFieldsOf } from '../src/app/layerUpFrames';
import { measurementMetrics, measurementsToCsv, type MeasurementExportContext } from '../src/export/measurementExport';
import { localCrs, type ResolvedCrs } from '../src/geo/CoordinateTypes';
import { spatialContextFrom } from '../src/geo/SpatialContext';
import { resolveLayerUpFrame } from '../src/geo/frame/layerUpFrame';
import { crsFromWkt, metresPerLinearUnit, type CrsInfo } from '../src/io/crs';
import { loadLas } from '../src/io/loadLas';
import { loadPly } from '../src/io/loadPly';
import type { PointCloud } from '../src/model/PointCloud';
import { positionSteps, type AxisSteps } from '../src/render/measure/geometry';
import type { Measurement, MeasurementKind, MeasureUnitFrame, Vec3 } from '../src/render/measure/types';
import { installFakeDom } from './support/measurePanelDom';

const ID = 'PROTO-MEAS-PICKS-PROJ-OGR-OCTAVE';
const ROOT = new URL('../', import.meta.url);
const file = (path: string): string => fileURLToPath(new URL(path, ROOT));
const DIR = 'validation/cross-implementation/meas-picks';
const REFERENCE = file(`${DIR}/${ID}.reference.csv`);
const text = (path: string): string => readFileSync(file(path), 'utf8');

interface FrameSpec {
  readonly id: string;
  readonly horizontalUnit: 'metre' | 'foot' | 'us-survey-foot';
  readonly verticalUnit: 'metre' | 'foot' | 'us-survey-foot';
  readonly up: 'y' | 'z';
  readonly wkt: string | null;
  readonly sourceFile?: string;
}
type Kind = Extract<MeasurementKind, 'distance' | 'height' | 'angle' | 'box'>;
interface Case { readonly caseId: string; readonly kind: Kind; readonly frame: string; readonly records: number[]; readonly source: string[][] }
interface Loaded { readonly cloud: PointCloud; readonly unit: MeasureUnitFrame; readonly unitsVerified: boolean; readonly points: Map<string, Vec3[]> }

const CLAIM: Record<Kind, string> = { distance: 'MEAS-DISTANCE', height: 'MEAS-HEIGHT', angle: 'MEAS-ANGLE', box: 'MEAS-BOX' };
const FIGURES: Record<Kind, readonly string[]> = {
  distance: ['length_m'], height: ['vertical_m'], angle: ['angle_deg'], box: ['width_m', 'depth_m', 'height_m', 'volume_m3'],
};

const protocol = JSON.parse(text(`validation/protocols/${ID}.protocol.json`)) as {
  claims: { claimId: string; metrics: { toleranceAbs: number; minimumComparableCells: number } }[];
};
const metricsOf = (kind: Kind): { toleranceAbs: number; minimumComparableCells: number } =>
  protocol.claims.find((c) => c.claimId === CLAIM[kind])!.metrics;

const frames = (JSON.parse(text(`${DIR}/${ID}.frames.json`)) as { frames: FrameSpec[] }).frames;
const cases: Case[] = text(`${DIR}/${ID}.cases.csv`).trim().split('\n').slice(1).map((line) => {
  const c = line.split(',');
  const source = [c.slice(6, 9), c.slice(9, 12), c.slice(12, 15)].filter((p) => p[0] !== '');
  return { caseId: c[0]!, kind: c[1] as Kind, frame: c[2]!, records: c.slice(3, 6).filter((r) => r !== '').map(Number), source };
});

const pointAt = (c: PointCloud, i: number): Vec3 => [c.positions[i * 3]!, c.positions[i * 3 + 1]!, c.positions[i * 3 + 2]!];

function crsOf(spec: FrameSpec, cloud: PointCloud): CrsInfo | ResolvedCrs | null {
  if (spec.wkt) return crsFromWkt(spec.wkt);
  if (spec.sourceFile) return cloud.metadata?.crs ?? null;
  // A mesh with no CRS, given units here; the record says this frame may not be reachable in the app.
  return {
    ...localCrs(), linearUnit: spec.horizontalUnit, linearUnitToMetres: metresPerLinearUnit(spec.horizontalUnit),
    verticalLinearUnit: spec.verticalUnit, verticalUnitToMetres: metresPerLinearUnit(spec.verticalUnit), userConfirmed: true,
  };
}

async function load(spec: FrameSpec): Promise<Loaded> {
  const mine = cases.filter((c) => c.frame === spec.id);
  const points = new Map<string, Vec3[]>();
  let cloud: PointCloud;
  if (spec.sourceFile) {
    const b = readFileSync(file(spec.sourceFile));
    cloud = await loadLas(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer, 'las', 'survey.las');
    for (const c of mine) points.set(c.caseId, c.records.map((i) => pointAt(cloud, i)));
  } else {
    const rows = mine.flatMap((c) => c.source.map((p) => p.join(' ')));
    const ply = `ply\nformat ascii 1.0\nelement vertex ${rows.length}\nproperty double x\nproperty double y\nproperty double z\nend_header\n${rows.join('\n')}\n`;
    cloud = await loadPly(new TextEncoder().encode(ply).buffer as ArrayBuffer, 'picks.ply');
    let i = 0;
    for (const c of mine) points.set(c.caseId, c.source.map(() => pointAt(cloud, i++)));
  }
  const crs = crsOf(spec, cloud);
  const context = spatialContextFrom(crs);
  const unit = { ...measureUnitFrameOf(context, crs?.wkt), ...measureUpFieldsOf(resolveLayerUpFrame({ format: cloud.sourceFormat, crs })) };
  return { cloud, unit, unitsVerified: frameScalars(context).unitsVerified, points };
}

const loaded = new Map<string, Loaded>();
const recordOf = (c: Case, points = loaded.get(c.frame)!.points.get(c.caseId)!): Measurement =>
  ({ id: c.caseId, kind: c.kind, name: c.caseId, points, owner: { layerId: c.frame, frame: 'source-local' } }) as Measurement;
const stepsOf = (c: Case): AxisSteps | null => positionSteps(loaded.get(c.frame)!.points.get(c.caseId)!, null);

/** The report's figures, as `ReportMeasurementSection` asks for them. */
function report(c: Case, change: Partial<{ up: Vec3; h: number; v: number; points: Vec3[] }> = {}): Record<string, number> {
  const { unit } = loaded.get(c.frame)!;
  const h = change.h ?? unit.unitToMetres;
  const v = change.v ?? unit.verticalUnitToMetres ?? unit.unitToMetres;
  return measurementMetrics(recordOf(c, change.points), change.up ?? unit.up!, h, v, 6, stepsOf(c));
}

/** The CSV export's cells for one case, by column. */
function csv(c: Case): Record<string, string> {
  const { cloud, unit, unitsVerified } = loaded.get(c.frame)!;
  const o = cloud.origin;
  const context: MeasurementExportContext = {
    toOutput: (p) => [p[0] + o[0], p[1] + o[1], p[2] + o[2]],
    up: unit.up!, unitToMetres: unit.unitToMetres, verticalUnitToMetres: unit.verticalUnitToMetres ?? undefined,
    geographic: unit.geographic, verticalRefused: unit.verticalRefused, verticalScaleInvalid: unit.verticalUnitInvalid,
    unitsVerified, positionSteps: () => stepsOf(c),
  };
  const [header, row] = measurementsToCsv([recordOf(c)], context).trim().split(/\r?\n/).map((l) => l.split(','));
  return Object.fromEntries(header!.map((name, i) => [name, row![i] ?? '']));
}

/** The Measure panel's row text for one case. */
async function panel(c: Case, units: 'metric' | 'imperial' = 'metric'): Promise<string> {
  const { MeasureController } = await import('../src/render/measure/MeasureController');
  const measure = new MeasureController({ onExit: () => {}, getPickRay: () => null, getPointAt: () => null } as unknown as ConstructorParameters<typeof MeasureController>[0]);
  measure.setUnitResolver((id) => loaded.get(id)?.unit ?? null);
  measure.setPositionStepResolver(() => stepsOf(c));
  measure.setUnitSystem(units);
  measure.loadMeasurements([structuredClone(recordOf(c))]);
  return measure.getSummaries()[0]!.value;
}

const PER_METRE: Record<string, number> = { cm: 100, m: 1, km: 0.001, 'US ft': 3937 / 1200 };
/**
 * Each number of a readout in metres (or cubic metres, or degrees), with half
 * the unit it is rounded to: its last printed digit, and for a volume its fifth
 * significant figure when that is coarser.
 */
function readings(shown: string): { value: number; half: number }[] {
  return [...shown.matchAll(/(-?[\d,]+(?:\.(\d+))?)(?: (US ft|cm|km|m)(³?)|(°))/g)].map((r) => {
    const scale = r[5] ? 1 : PER_METRE[r[3]!]! ** (r[4] ? 3 : 1);
    const number = Number(r[1]!.replaceAll(',', ''));
    const printed = 10 ** -(r[2]?.length ?? 0), fifth = r[4] ? 10 ** (Math.floor(Math.log10(number)) - 4) : 0;
    return { value: number / scale, half: (0.5 * Math.max(printed, fifth)) / scale };
  });
}

beforeAll(async () => {
  installFakeDom({ ns: true });
  for (const f of frames) loaded.set(f.id, await load(f));
});

describe('the fixture reaches the production path as the protocol states', () => {
  it('every frame resolves the units and the up axis it names', () => {
    for (const f of frames) {
      const { unit, unitsVerified } = loaded.get(f.id)!;
      expect(unitsVerified, f.id).toBe(true);
      expect(unit.unitToMetres, f.id).toBeCloseTo(metresPerLinearUnit(f.horizontalUnit), 12);
      expect(unit.verticalUnitToMetres, f.id).toBeCloseTo(metresPerLinearUnit(f.verticalUnit), 12);
      expect(unit.up, f.id).toEqual(f.up === 'y' ? [0, 1, 0] : [0, 0, 1]);
    }
  });

  it('every held vertex is within half a 32-bit step at 256 units of its source coordinate', () => {
    for (const c of cases) {
      const { cloud, points } = loaded.get(c.frame)!;
      points.get(c.caseId)!.forEach((p, i) => p.forEach((v, k) => {
        expect(Math.abs(v + cloud.origin[k]! - Number(c.source[i]![k])), `${c.caseId} vertex ${i}`).toBeLessThanOrEqual(2 ** -17 + 1e-9);
      }));
    }
  });

  it('supplies the number of figures each claim requires', () => {
    for (const kind of Object.keys(CLAIM) as Kind[]) {
      const defined = cases.filter((c) => c.kind === kind && !coincident(c)).length * FIGURES[kind].length;
      expect(defined, kind).toBe(metricsOf(kind).minimumComparableCells);
    }
  });
});

/** An angle case with an arm of zero length: the figure is undefined, not zero. */
function coincident(c: Case): boolean {
  return c.kind === 'angle' && [0, 2].some((i) => c.source[i]!.join() === c.source[1]!.join());
}

describe('planted faults move a figure past the gate', () => {
  const plan = (c: Case): Vec3[] => { const [a, b] = loaded.get(c.frame)!.points.get(c.caseId)!; return [a!, [b![0], b![1], a![2]]]; };
  const early = (c: Case): Vec3[] => c.source.map((p) => p.map((v) => Math.fround(Number(v))) as unknown as Vec3);
  const horizontal = (c: Case): number => loaded.get(c.frame)!.unit.unitToMetres;
  const FAULTS: readonly [string, Kind, string, (c: Case) => Record<string, number>][] = [
    ['the international foot read as the US survey foot', 'distance', 'SPCS-USFT', (c) => report(c, { h: 0.3048, v: 0.3048 })],
    ['the international foot read as the US survey foot', 'height', 'SPCS-USFT', (c) => report(c, { h: 0.3048, v: 0.3048 })],
    ['the horizontal factor applied to heights', 'distance', 'UTM-M-USFT', (c) => report(c, { v: horizontal(c) })],
    ['the horizontal factor applied to heights', 'height', 'UTM-M-USFT', (c) => report(c, { v: horizontal(c) })],
    ['the horizontal factor applied to heights', 'angle', 'UTM-M-USFT', (c) => report(c, { v: horizontal(c) })],
    ['the horizontal factor applied to heights', 'box', 'UTM-M-USFT', (c) => report(c, { v: horizontal(c) })],
    ['Z read as up on a Y-up layer', 'height', 'MESH-YUP-FT-M', (c) => report(c, { up: [0, 0, 1] })],
    ['Z read as up on a Y-up layer', 'box', 'MESH-YUP-FT-M', (c) => report(c, { up: [0, 0, 1] })],
    ['the plan distance reported as the straight-line distance', 'distance', 'UTM-M', (c) => report(c, { points: plan(c) })],
    ['source coordinates narrowed to 32 bits before the origin is subtracted', 'distance', 'LA03-M', (c) => report(c, { points: early(c) })],
    ['the acute angle reported for arms that point apart', 'angle', 'UTM-M', (c) => { const a = report(c).angle_deg!; return { angle_deg: Math.min(a, 180 - a) }; }],
  ];
  for (const [name, kind, frame, faulty] of FAULTS) {
    it(`${CLAIM[kind]}: ${name}`, () => {
      const moved = cases.filter((c) => c.kind === kind && c.frame === frame && !coincident(c)).map((c) => {
        const good = report(c), bad = faulty(c), key = FIGURES[kind][FIGURES[kind].length === 4 ? 2 : 0]!;
        return Math.abs(good[key]! - bad[key]!);
      });
      expect(Math.max(...moved)).toBeGreaterThan(2 * metricsOf(kind).toleranceAbs);
    });
  }
});

const present = existsSync(REFERENCE);
const reference = new Map<string, Map<string, string>>();
if (present) {
  for (const line of readFileSync(REFERENCE, 'utf8').trim().split('\n').slice(1)) {
    const [id, figure, value] = line.split(',') as [string, string, string];
    if (!reference.has(id)) reference.set(id, new Map());
    reference.get(id)!.set(figure, value);
  }
}
/** The allowance on a figure: the claim's tolerance, times half the box surface for a volume. */
function allowance(c: Case, figure: string): number {
  const tol = metricsOf(c.kind).toleranceAbs;
  if (figure !== 'volume_m3') return tol;
  const [w, d, h] = ['width_m', 'depth_m', 'height_m'].map((k) => Number(reference.get(c.caseId)!.get(k)));
  return tol * (w! * d! + d! * h! + w! * h!);
}

describe.skipIf(!present)(`agreement with the reference tools${present ? '' : ` (skipped: ${ID}.reference.csv has not been produced)`}`, () => {
  it('the reference was computed from the committed inputs, by the committed script', () => {
    const run = JSON.parse(text(`${DIR}/${ID}.environment.json`)) as { frozenCommit: string | null; inputs: Record<string, string> };
    expect(run.frozenCommit).toMatch(/^[0-9a-f]{40}$/);
    const names = ['cases.csv', 'frames.json', 'reference.py'].map((x) => `${ID}.${x}`);
    expect(run.inputs).toEqual(Object.fromEntries(names.map((name) =>
      [name, createHash('sha256').update(readFileSync(file(`${DIR}/${name}`))).digest('hex')])));
  });

  for (const kind of Object.keys(CLAIM) as Kind[]) {
    it(`${CLAIM[kind]}: every figure is within the preregistered tolerance`, async () => {
      let compared = 0;
      const worst = { residual: 0, sum: 0, at: '' };
      for (const c of cases.filter((x) => x.kind === kind)) {
        const got = report(c), cells = csv(c), shown = await panel(c), ref = reference.get(c.caseId)!;
        if (coincident(c)) {
          expect(ref.get('angle_deg'), c.caseId).toBe('undefined');
          expect(got.angle_deg, c.caseId).toBeUndefined();
          expect(cells.angle_deg, c.caseId).toBe('');
          expect(shown, c.caseId).toBe('undefined (zero-length arm)');
          continue;
        }
        const read = readings(shown);
        FIGURES[kind].forEach((figure, i) => {
          const want = Number(ref.get(figure)), allow = allowance(c, figure), name = `${c.caseId} ${figure}`;
          const residual = (got[figure]! - want) * (metricsOf(kind).toleranceAbs / allow);
          expect(Math.abs(got[figure]! - want), `${name} report`).toBeLessThanOrEqual(allow);
          expect(cells[figure], `${name} csv`).not.toBe('');
          expect(Math.abs(Number(cells[figure]) - want), `${name} csv`).toBeLessThanOrEqual(5e-4 + allow);
          const onPanel = kind === 'height' ? Math.abs(want) : want;
          expect(Math.abs(read[i]!.value - onPanel), `${name} panel "${shown}"`).toBeLessThanOrEqual(read[i]!.half + allow);
          compared++;
          worst.sum += residual;
          if (Math.abs(residual) > worst.residual) Object.assign(worst, { residual: Math.abs(residual), at: name });
        });
        if (c.frame === 'SPCS-USFT' && (kind === 'distance' || kind === 'height')) {
          const imperial = await panel(c, 'imperial');
          const [ft] = readings(imperial);
          expect(imperial, c.caseId).toContain('US ft');
          expect(Math.abs(ft!.value - Math.abs(Number(ref.get(FIGURES[kind][0]!)))), `${c.caseId} panel "${imperial}"`).toBeLessThanOrEqual(ft!.half + metricsOf(kind).toleranceAbs);
        }
      }
      console.info(`${CLAIM[kind]}: ${compared} compared, max ${worst.residual} at ${worst.at}, mean ${worst.sum / compared}`);
      expect(compared).toBeGreaterThanOrEqual(metricsOf(kind).minimumComparableCells);
    });
  }
});
