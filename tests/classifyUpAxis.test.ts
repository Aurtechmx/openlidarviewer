/**
 * Auto-classify and Fill unclassified read height along the axis the scan is
 * drawn and measured along. The classifier takes the third coordinate as
 * height unless it is told otherwise, so a Y-up scan run without its axis has
 * its ground in a vertical slab.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PointCloud } from '../src/model/PointCloud';
import { chooseMeshUp } from '../src/model/meshUp';
import { spatialContextFrom } from '../src/geo/SpatialContext';
import type { SourceFormat } from '../src/io/sniffFormat';
import type { ClassifyActionsDeps } from '../src/app/classifyActions';

const derive = vi.hoisted(() => vi.fn());
vi.mock('../src/render/class/deriveClassificationAsync', async (importOriginal) => ({ ...(await importOriginal<object>()), deriveClassificationAsync: derive }));

const scan = (sourceFormat: SourceFormat, classification?: Uint8Array): PointCloud =>
  new PointCloud({ positions: new Float32Array(18).map((_, i) => i), origin: [0, 0, 0], sourceFormat, name: 'a', ...(classification ? { classification } : {}) });

function deps(cloud: PointCloud, crs: Parameters<typeof spatialContextFrom>[0] = null): ClassifyActionsDeps {
  return {
    viewer: { getCloud: () => cloud, classificationEpoch: () => 0, applyDerivedClassification: () => true, applyClassVisibility: () => {}, hasStreamingCloud: false },
    activeId: () => 'a',
    crsService: { crsRevision: () => 1, context: () => spatialContextFrom(crs) },
    toast: () => {},
    legend: { setUnavailableNotice: () => {}, show: () => {}, setClasses: () => {}, getVisibility: () => ({}), setDerivedProvenance: () => {} },
    afterDerive: () => {},
  } as unknown as ClassifyActionsDeps;
}

const UTM = { epsg: 32633, name: 'WGS 84 / UTM zone 33N', isGeographic: false, linearUnit: 'metre', linearUnitToMetres: 1, kind: 'projected' } as unknown as Parameters<typeof spatialContextFrom>[0];

describe('the up axis the class runs use', () => {
  beforeEach(() => {
    derive.mockReset();
    derive.mockResolvedValue({ codes: new Uint8Array(6).fill(2), counts: { 2: 6 }, confidence: 0.4, warnings: [], classifier: { method: 'm' }, gridWidth: 4 });
  });
  const usedBy = async (cloud: PointCloud, crs?: Parameters<typeof spatialContextFrom>[0]): Promise<unknown> => {
    const { runDeriveClassification } = await import('../src/app/classifyActions');
    await runDeriveClassification(deps(cloud, crs));
    return derive.mock.calls.at(-1)![2].upAxis;
  };

  it('is Z for a survey file and Y for a glTF or a PLY drawn Y up', async () => {
    expect(await usedBy(scan('las'))).toBe('z');
    expect(await usedBy(scan('glb'))).toBe('y');
    expect(await usedBy(scan('ply'))).toBe('y');
  });

  it('is the chosen axis, and Z once a coordinate system is in force', async () => {
    const chosen = scan('ply');
    chooseMeshUp(chosen, 'z');
    expect(await usedBy(chosen)).toBe('z');
    expect(await usedBy(scan('ply'), UTM)).toBe('z');
  });

  it('is the same for Fill unclassified', async () => {
    const { runFillUnclassified } = await import('../src/app/classifyActions');
    await runFillUnclassified(deps(scan('ply', Uint8Array.from([2, 2, 6, 1, 1, 0]))));
    expect(derive.mock.calls.at(-1)![2].upAxis).toBe('y');
  });
});
