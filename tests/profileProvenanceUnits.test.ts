/**
 * A profile's saved provenance records the scan's units, not the sampler's
 * `unknown` placeholder: metre on a metre CRS, US survey foot on a US foot
 * CRS, with the vertical factor when the file declares a vertical unit.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import type { Measurement, MeasureUnitFrame, Vec3 } from '../src/render/measure/types';
import { UNRESOLVED_UNIT_FRAME, pickedUnitFrame } from '../src/render/measure/types';
import { installFakeDom } from './support/measurePanelDom';

beforeAll(() => installFakeDom({ ns: true }));

const US_FT = 1200 / 3937;

async function profileUnits(f: {
  crsKnown: boolean; unit: number; verticalKnown: boolean;
  reference?: 'orthometric' | 'ellipsoidal'; layerFrame?: Partial<MeasureUnitFrame>;
}) {
  const { MeasureController } = await import('../src/render/measure/MeasureController');
  const c = new MeasureController({
    onExit: () => {}, getPickRay: () => null, getPointAt: () => null,
  } as unknown as ConstructorParameters<typeof MeasureController>[0]);
  c.setContext({ worldUp: [0, 0, 1], origin: null });
  c.setCrsKnown(f.crsKnown);
  c.setUnitToMetres(f.unit);
  c.setVerticalUnitToMetres(f.unit);
  c.setVerticalUnitKnown(f.verticalKnown);
  if (f.reference) c.setVerticalReference(f.reference);
  if (f.layerFrame) {
    const frame = { ...UNRESOLVED_UNIT_FRAME, upRefusal: undefined, up: [0, 0, 1], ...f.layerFrame } as MeasureUnitFrame;
    c.setUnitResolver((id) => (id === 'l2' ? frame : null));
  }
  c.setProfileSampler(() => ({
    samples: [{ distance: 0, height: 0 }, { distance: 10, height: 1 }],
    residentOnly: false, corridorWidth: 1, groundPercentile: 25,
    withheld: { read: 2, withheld: 0, percentile: 2 },
    method: 'corridor-percentile',
    provenanceInput: {
      up: [0, 0, 1],
      sources: [{ slot: 0, layerId: 'l1', displayName: 'a.las', classification: 'absent', streaming: false }],
      accepted: { count: 2, sourceSlot: [0, 0] },
      excludedClasses: [],
      units: { linearUnit: 'unknown', verticalReference: 'unknown', verticalMetresPerUnit: null },
    },
  }) as never);
  const m = {
    id: 'p', kind: 'profile', name: '', points: [[0, 0, 0], [10, 0, 1]] as Vec3[], profileChart: [],
    ...(f.layerFrame ? { pickLayers: ['l2'] } : {}),
  } as unknown as Measurement;
  c.loadMeasurements([m]);
  expect(c.resampleProfile('p', {})).toBe(true);
  const saved = (c as unknown as { _measurements: Measurement[] })._measurements[0];
  return saved.profileProvenance!.units;
}

describe('profile provenance units', () => {
  it('records metre and the vertical factor on a metre CRS', async () => {
    expect(await profileUnits({ crsKnown: true, unit: 1, verticalKnown: true }))
      .toEqual({ linearUnit: 'metre', verticalReference: 'unknown', verticalMetresPerUnit: 1 });
  });

  it('records the US survey foot on a US foot CRS', async () => {
    const u = await profileUnits({ crsKnown: true, unit: US_FT, verticalKnown: true });
    expect(u.linearUnit).toBe('us-survey-foot');
    expect(u.verticalMetresPerUnit).toBeCloseTo(0.3048006096, 10);
  });

  it('stays unknown without a known CRS or a declared vertical unit', async () => {
    expect(await profileUnits({ crsKnown: false, unit: 1, verticalKnown: false }))
      .toEqual({ linearUnit: 'unknown', verticalReference: 'unknown', verticalMetresPerUnit: null });
  });

  it('records the vertical reference the scan resolves from its datum', async () => {
    // EPSG:6346 + EPSG:5703 (NAVD88 height): orthometric.
    expect(await profileUnits({ crsKnown: true, unit: 1, verticalKnown: true, reference: 'orthometric' }))
      .toEqual({ linearUnit: 'metre', verticalReference: 'orthometric', verticalMetresPerUnit: 1 });
  });

  it('records the reference of the layer the profile was cut on', async () => {
    const own = { crsKnown: true, unitToMetres: 1, verticalUnitToMetres: 1, verticalUnitKnown: true };
    expect((await profileUnits({
      crsKnown: true, unit: 1, verticalKnown: true, reference: 'orthometric',
      layerFrame: { ...own, verticalReference: 'ellipsoidal' },
    })).verticalReference).toBe('ellipsoidal');
    // A layer frame that carries no reference is not given the active scan's.
    expect((await profileUnits({
      crsKnown: true, unit: 1, verticalKnown: true, reference: 'orthometric', layerFrame: own,
    })).verticalReference).toBe('unknown');
  });

  it('keeps a reference across picks only when every layer agrees', () => {
    const base = { ...UNRESOLVED_UNIT_FRAME, upRefusal: undefined, crsKnown: true, up: [0, 0, 1] as Vec3 };
    const a = { ...base, verticalReference: 'orthometric' as const };
    expect(pickedUnitFrame([a, a], true, [0, 0, 1]).verticalReference).toBe('orthometric');
    expect(pickedUnitFrame([a, { ...base, verticalReference: 'ellipsoidal' }], true, [0, 0, 1]).verticalReference).toBeUndefined();
  });
});
