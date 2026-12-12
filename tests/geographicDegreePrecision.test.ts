/**
 * Degree coordinates keep seven decimals.
 *
 * Three decimals is a millimetre in metres but about 111 m in degrees. The
 * profile point detail and the Inspect card's Local group printed lon/lat with
 * three, while the rest of the app keeps seven for degrees.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import * as THREE from 'three/webgpu';
import { buildProfilePointDetail, profileDetailRow } from '../src/render/measure/profilePointDetail';
import { ProfileSectionBuilder } from '../src/render/measure/profileSectionBuilder';
import { InspectTool } from '../src/render/InspectTool';
import { makePointInfo } from '../src/render/pointInfo';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';

import { FakeEl, installFakeDom } from './support/measurePanelDom';

const wgs84: ResolvedCrs = {
  kind: 'geographic', name: 'WGS 84', epsg: 4326, linearUnit: 'metre', linearUnitToMetres: 1,
  source: 'las-vlr', confidence: 'high', userConfirmed: false,
};

beforeAll(() => {
  installFakeDom({ ns: true });
});

describe('profile point detail on a geographic scan', () => {
  it('prints longitude and latitude with seven decimals and height with three', () => {
    const b = new ProfileSectionBuilder();
    b.beginSource(0, null, 1);
    b.push(0, 1, 2, 0);
    const detail = buildProfilePointDetail(b.finish(), 0, {
      crs: wgs84,
      sources: [{
        slot: 0, layerId: 'a', layerName: 'a',
        readXYZ: (_i, out) => { out[0] = -105.1234567; out[1] = 40.7654321; out[2] = 1601.25; return true; },
      }],
    })!;
    expect(profileDetailRow(detail, 'coordX')!.value).toBe('-105.1234567°');
    expect(profileDetailRow(detail, 'coordY')!.value).toBe('40.7654321°');
    expect(profileDetailRow(detail, 'coordZ')!.value).toBe('1601.250 m');
  });
});

describe('Inspect Local group on a geographic scan', () => {
  it('prints local longitude and latitude with seven decimals', () => {
    const tool = new InspectTool({} as unknown as THREE.Camera, new FakeEl('canvas') as unknown as HTMLCanvasElement, { onExit: vi.fn() });
    tool.setCoordinateContext({ origin: [-106, 40, 0], crs: wgs84 });
    const info = makePointInfo({
      layer: 'a', index: 0, local: [0.1234567, 0.7654321, 1601.25], origin: [-106, 40, 0],
      distance: 1, intensity: null, classification: null, rgb: null, geographicHorizontal: true,
    });
    (tool as unknown as { _fillCard(i: unknown): void })._fillCard(info);
    const rows = (tool.card as unknown as FakeEl).querySelectorAll('.olv-inspect-row').map((r) => r.textContent);
    expect(rows).toContain('X 0.1234567°');
    expect(rows).toContain('Y 0.7654321°');
    expect(rows).toContain('Z 1601.250 m');
  });
});
