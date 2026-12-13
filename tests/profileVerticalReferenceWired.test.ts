/**
 * The saved profile record carries the vertical reference the scan's CRS
 * resolves, through the app's own wiring: the unit frame built from a spatial
 * context and the CRS-change feed. A NAVD88 height (EPSG:5703) is orthometric,
 * so a profile cut on an EPSG:6346 + 5703 scan records 'orthometric', on the
 * active scan and on a layer resolved from its own CRS alike.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import type { Measurement, Vec3 } from '../src/render/measure/types';
import { bindMeasureUnitFrames } from '../src/app/measureLayerUnits';
import { measureUnitFrameOf } from '../src/app/measurementExportFrame';
import { spatialContextFrom } from '../src/geo/SpatialContext';
import { CrsService } from '../src/geo/CrsService';
import type { CrsInfo } from '../src/io/crs';
import type { PointCloud } from '../src/model/PointCloud';
import { installFakeDom } from './support/measurePanelDom';

beforeAll(() => installFakeDom({ ns: true }));

const NAVD88_UTM: CrsInfo = {
  source: 'wkt', name: 'NAD83(2011) / UTM zone 13N', epsg: 6342, verticalEpsg: 5703,
  linearUnit: 'metre', linearUnitToMetres: 1, verticalUnitToMetres: 1, isGeographic: false,
};
const NO_VERTICAL: CrsInfo = { ...NAVD88_UTM, verticalEpsg: undefined };

describe('the unit frame carries the vertical reference', () => {
  it('a NAVD88 height resolves to orthometric', () => {
    expect(measureUnitFrameOf(spatialContextFrom(NAVD88_UTM)).verticalReference).toBe('orthometric');
  });

  it('no vertical datum leaves it unstated', () => {
    expect(measureUnitFrameOf(spatialContextFrom(NO_VERTICAL)).verticalReference).toBeUndefined();
  });
});

async function savedProfileReference(onLayer: boolean): Promise<string> {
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
  const saved = (measure as unknown as { _measurements: Measurement[] })._measurements[0]!;
  return saved.profileProvenance!.units.verticalReference;
}

describe('the saved profile records the scan vertical reference', () => {
  it('on the active NAVD88 scan', async () => {
    expect(await savedProfileReference(false)).toBe('orthometric');
  });

  it('on another open NAVD88 layer, resolved from its own CRS', async () => {
    expect(await savedProfileReference(true)).toBe('orthometric');
  });
});
