/**
 * A profile record's vertical reference follows the datum in force. A CRS
 * change after the profile was cut (datum cleared, then set to an ellipsoidal
 * height) restamps the record, so the card heading, the sheet's height column
 * and the CSV column names, which all read the record first, follow it. A
 * session reopened without a CRS change keeps the reference it recorded.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import type { Measurement, Vec3 } from '../src/render/measure/types';
import { bindMeasureUnitFrames } from '../src/app/measureLayerUnits';
import { CrsService } from '../src/geo/CrsService';
import type { CrsInfo } from '../src/io/crs';
import type { PointCloud } from '../src/model/PointCloud';
import { resolveProfileVerticalReference } from '../src/render/measure/profileVerticalReference';
import { heightLabel } from '../src/geo/height';
import { installFakeDom } from './support/measurePanelDom';

beforeAll(() => installFakeDom({ ns: true }));

const NAVD88_UTM: CrsInfo = {
  source: 'wkt', name: 'NAD83(2011) / UTM zone 17N', epsg: 6346, verticalEpsg: 5703,
  linearUnit: 'metre', linearUnitToMetres: 1, verticalUnitToMetres: 1, isGeographic: false,
};
const NO_VERTICAL: CrsInfo = { ...NAVD88_UTM, verticalEpsg: undefined };
const ELLIPSOIDAL: CrsInfo = { ...NAVD88_UTM, verticalEpsg: 4979 };

async function setup(onLayer: boolean) {
  const { MeasureController } = await import('../src/render/measure/MeasureController');
  const measure = new MeasureController({
    onExit: () => {}, getPickRay: () => null, getPointAt: () => null,
  } as unknown as ConstructorParameters<typeof MeasureController>[0]);
  measure.setContext({ worldUp: [0, 0, 1], origin: null });
  const crsOf: Record<string, CrsInfo> = { a: NAVD88_UTM, b: NAVD88_UTM };
  const clouds = new Map(['a', 'b'].map((id) => [id, {
    name: `${id}.las`, sourceFormat: 'las', sourceOrigin: [500000, 4000000, 0], pointCount: 10,
    bounds: () => ({ min: [0, 0, 0], max: [10, 10, 10] }), metadata: { crs: crsOf[id] },
  } as unknown as PointCloud]));
  const svc = new CrsService({ get: () => undefined, set: () => {}, clear: () => {} });
  svc.resolveForScan({ name: 'a.las', detected: NAVD88_UTM, source: 'las-vlr' });
  const units = bindMeasureUnitFrames(measure, {
    activeId: () => 'a', clouds: () => ['a', 'b'], cloud: (id) => clouds.get(id),
    stableIdFor: (id) => `layer-${id}`, crs: svc,
  });
  units.onCrsChange();
  measure.setProfileSampler(() => ({
    samples: [{ distance: 0, height: 0 }, { distance: 10, height: 1 }],
    residentOnly: false, corridorWidth: 1, groundPercentile: 25,
    withheld: { read: 2, withheld: 0, percentile: 2 },
    method: 'corridor-percentile',
    provenanceInput: {
      up: [0, 0, 1],
      sources: [{ slot: 0, layerId: 'layer-a', displayName: 'a.las', classification: 'absent', streaming: false }],
      accepted: { count: 2, sourceSlot: [0, 0] },
      excludedClasses: [],
      units: { linearUnit: 'unknown', verticalReference: 'unknown', verticalMetresPerUnit: null },
    },
  }) as never);
  const m = {
    id: 'p', kind: 'profile', name: '', points: [[0, 0, 0], [10, 0, 1]] as Vec3[], profileChart: [],
    ...(onLayer ? { pickLayers: ['layer-b'] } : {}),
  } as unknown as Measurement;
  measure.loadMeasurements([m]);
  expect(measure.resampleProfile('p', {})).toBe(true);
  const changeCrs = (crs: CrsInfo): void => {
    crsOf.a = crs;
    crsOf.b = crs;
    (clouds.get('a')!.metadata as { crs: CrsInfo }).crs = crs;
    (clouds.get('b')!.metadata as { crs: CrsInfo }).crs = crs;
    svc.resolveForScan({ name: 'a.las', detected: crs, source: 'las-vlr' });
    units.onCrsChange();
  };
  // What the card, the sheet and the CSV print: each reads the summary's
  // record first, then the datum now in force.
  const heading = (datum: string | null): string => {
    const s = measure.getMeasurements().find((x) => x.id === 'p')!;
    return heightLabel(resolveProfileVerticalReference({
      datumKnown: true, provenance: s.profileProvenance, verticalDatum: datum,
    }));
  };
  return { measure, changeCrs, heading };
}

describe('profile headings follow the datum in force after a CRS change', () => {
  for (const onLayer of [false, true]) {
    const where = onLayer ? 'on another open layer' : 'on the active scan';
    it(`${where}: cleared datum reads as datum unknown, then ellipsoidal`, async () => {
      const { changeCrs, heading } = await setup(onLayer);
      expect(heading('EPSG:5703')).toBe('Elevation');
      changeCrs(NO_VERTICAL);
      expect(heading(null)).toBe('Height (datum unknown)');
      changeCrs(ELLIPSOIDAL);
      expect(heading('EPSG:4979')).toBe('Ellipsoidal height');
    });
  }

  it('a reopened session with no CRS change keeps its recorded reference', async () => {
    const { measure, heading } = await setup(false);
    const saved = measure.getMeasurements().map((s) => s.id);
    expect(saved).toEqual(['p']);
    const records = (measure as unknown as { _measurements: Measurement[] })._measurements.map((m) => ({
      ...m,
      profileProvenance: { ...m.profileProvenance!, units: { ...m.profileProvenance!.units, verticalReference: 'ellipsoidal' as const } },
    }));
    measure.loadMeasurements(records);
    expect(heading('EPSG:5703')).toBe('Ellipsoidal height');
  });
});
