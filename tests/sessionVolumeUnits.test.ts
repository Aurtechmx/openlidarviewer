/**
 * A saved Volume records the horizontal and vertical unit-to-metres factors of
 * the layer it was saved on. Reopened on a layer whose factors differ, its cut,
 * fill and net are withheld with the reason. A record saved under the same
 * units is restored as saved, and a record with no stored units keeps the
 * figures it carries.
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { parseSession, serializeSession } from '../src/io/session';
import * as sessionIo from '../src/io/session';
import { serializeActiveSession, type SessionSnapshotDeps } from '../src/app/sessionSnapshot';
import type { MeasureController as MC } from '../src/render/measure/MeasureController';
import type { Measurement, MeasureUnitFrame, Vec3 } from '../src/render/measure/types';
import { installFakeDom } from './support/measurePanelDom';

beforeAll(() => installFakeDom({ ns: true }));

const US_SURVEY_FOOT = 1200 / 3937;
const SQUARE: Vec3[] = [[0, 0, 0], [6, 0, 3.5], [6, 6, 1], [0, 6, 4.5]];
const RECORD = {
  fill: 40, cut: 10, net: 30, referenceZ: 0, footprintArea: 36, pointsInPolygon: 500, densityNative: 14,
  confidence: 'medium', method: 'olv.volume.stockpile@5',
};

function volume(extra: Record<string, unknown> = {}): Measurement {
  return { id: 'v', kind: 'volume', name: 'Volume 1', closed: true, points: SQUARE, derivedUpAxis: 'z', volume: { ...RECORD, ...extra } as never };
}

const frame = (unitToMetres: number, verticalUnitToMetres: number | null = null): MeasureUnitFrame => ({
  unitToMetres, verticalUnitToMetres, verticalUnitKnown: true, verticalUnitInvalid: false,
  crsKnown: true, geographic: false, verticalRefused: false, projected: true,
});

/** Save `ms` through the session writer, with the given unit frame for every measurement. */
function saveUnder(ms: Measurement[], f: MeasureUnitFrame): string {
  const deps = {
    getViewer: () => ({
      clouds: () => [],
      streamingCloud: null,
      measure: { unitSystem: 'metric', getMeasurements: () => ms, unitFrameOf: () => f },
      annotate: { getAnnotations: () => [] },
    }) as never,
    activeCloud: () => null, analysedResult: () => null, verticalUnitToMetres: () => null, captureViewState: () => ({}) as never,
    savedViews: () => [], origin: () => [0, 0, 0], crs: () => null, layerGroups: () => [], appVersion: 'test',
  } as unknown as SessionSnapshotDeps;
  return serializeActiveSession(sessionIo, deps);
}

async function controller(unitToMetres: number, verticalUnitToMetres?: number): Promise<MC> {
  const { MeasureController } = await import('../src/render/measure/MeasureController');
  const measure = new MeasureController({ onExit: () => {} } as unknown as ConstructorParameters<typeof MeasureController>[0]);
  measure.setContext({ worldUp: [0, 0, 1], origin: null });
  measure.setUnitToMetres(unitToMetres);
  if (verticalUnitToMetres !== undefined) measure.setVerticalUnitToMetres(verticalUnitToMetres);
  measure.setCrsKnown(true);
  return measure;
}

async function reopen(json: string, unitToMetres: number, verticalUnitToMetres?: number): Promise<Measurement> {
  const file = parseSession(json);
  const measure = await controller(unitToMetres, verticalUnitToMetres);
  measure.loadMeasurements(file.measurements);
  measure.recutDerived();
  return measure.getMeasurements()[0]!;
}

describe('volume unit factors in a session', () => {
  it('are written with the layer factors when the session is saved, and read back', () => {
    const file = parseSession(saveUnder([volume()], frame(1)));
    expect(file.measurements[0]!.volume!.horizontalUnitToMetres).toBe(1);
    expect(file.measurements[0]!.volume!.verticalUnitToMetres).toBe(1);
    const split = parseSession(saveUnder([volume()], frame(0.3048, 1)));
    expect(split.measurements[0]!.volume!.horizontalUnitToMetres).toBe(0.3048);
    expect(split.measurements[0]!.volume!.verticalUnitToMetres).toBe(1);
  });

  it('ignores a stored factor that is not a positive number', () => {
    const raw = serializeSession({ upAxis: 'z', origin: [0, 0, 0], unitSystem: 'metric', views: [], annotations: [], measurements: [volume({ horizontalUnitToMetres: -1, verticalUnitToMetres: 'm' })] });
    const v = parseSession(raw).measurements[0]!.volume!;
    expect(v.horizontalUnitToMetres).toBeUndefined();
    expect(v.verticalUnitToMetres).toBeUndefined();
    expect(v.fill).toBe(40);
  });

  it('a volume saved under metres and reopened under US survey feet is withheld with the reason', async () => {
    const m = await reopen(saveUnder([volume()], frame(1)), US_SURVEY_FOOT);
    expect(m.volume!.gridAuthority).toBe('withheld');
    expect(m.volume!.fill).toBeUndefined();
    expect(m.volume!.cut).toBeUndefined();
    expect(m.volume!.net).toBeUndefined();
    expect(m.volume!.gridAuthorityReason).toBe(
      "saved horizontal and vertical units (1 m and 1 m per unit) do not match this layer's (0.3048006 m and 0.3048006 m per unit), so the volume needs recomputing",
    );
    expect(m.volume!.withheldFigures).toMatchObject({ fill: 40, cut: 10, net: 30 });
  });

  it('names only the vertical unit when only that factor differs', async () => {
    const m = await reopen(saveUnder([volume()], frame(1)), 1, 0.3048);
    expect(m.volume!.gridAuthorityReason).toBe(
      "saved vertical unit (1 m per unit) does not match this layer's (0.3048 m per unit), so the volume needs recomputing",
    );
  });

  it('a volume reopened under the units it was saved with keeps its figures', async () => {
    const m = await reopen(saveUnder([volume()], frame(US_SURVEY_FOOT)), US_SURVEY_FOOT);
    expect(m.volume!.gridAuthority).not.toBe('withheld');
    expect(m.volume!).toMatchObject({ fill: 40, cut: 10, net: 30 });
  });

  it('a record with no stored units keeps its figures under any unit', async () => {
    const old = serializeSession({ upAxis: 'z', origin: [0, 0, 0], unitSystem: 'metric', views: [], annotations: [], measurements: [volume()] });
    expect(parseSession(old).measurements[0]!.volume!.horizontalUnitToMetres).toBeUndefined();
    const m = await reopen(old, US_SURVEY_FOOT);
    expect(m.volume!.gridAuthority).not.toBe('withheld');
    expect(m.volume!).toMatchObject({ fill: 40, cut: 10, net: 30 });
  });

  it('a volume saved with an unknown unit carries no factors and keeps its figures under a later CRS', async () => {
    const json = saveUnder([volume()], { ...frame(1), crsKnown: false });
    expect(parseSession(json).measurements[0]!.volume!.horizontalUnitToMetres).toBeUndefined();
    expect((await reopen(json, US_SURVEY_FOOT)).volume!).toMatchObject({ fill: 40, cut: 10, net: 30 });
  });

  it('a volume restored onto a layer of unknown unit is compared once, when the unit is known', async () => {
    const file = parseSession(saveUnder([volume()], frame(US_SURVEY_FOOT)));
    for (const [chosen, reason] of [
      [US_SURVEY_FOOT, undefined],
      [1, "saved horizontal and vertical units (0.3048006 m and 0.3048006 m per unit) do not match this layer's (1 m and 1 m per unit), so the volume needs recomputing"],
    ] as const) {
      const measure = await controller(1);
      measure.setCrsKnown(false);
      measure.loadMeasurements(structuredClone(file.measurements));
      measure.recutDerived();
      const record = () => measure.getMeasurements()[0]!.volume!;
      expect(record()).toMatchObject({ fill: 40, cut: 10, net: 30 });
      // Saved again before a CRS is chosen, it still says which units its figures were made in.
      expect(record().horizontalUnitToMetres).toBe(US_SURVEY_FOOT);
      measure.setUnitToMetres(chosen);
      measure.setCrsKnown(true);
      measure.refreshUnitFrames();
      expect(record().gridAuthorityReason).toBe(reason);
      // A CRS replaced after that converts the figures on screen, as for a volume drawn here.
      const settled = structuredClone(record());
      measure.setUnitToMetres(0.3048);
      measure.refreshUnitFrames();
      expect(record()).toEqual(settled);
    }
  });
});
