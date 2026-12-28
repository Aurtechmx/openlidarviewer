/**
 * Inspector elevation-row unit honesty.
 *
 * The Geographic and UTM groups printed their Elevation value with a hardcoded
 * " m" suffix, while the value itself is the source Z carried through
 * unconverted — so a scan whose vertical unit is feet (metre horizontal, foot
 * height) showed the World Z row in feet and these Elevation rows in metres on
 * the same card. The suffix must be the CRS-aware `worldCoordLabels(crs).zUnit`,
 * the same one the World / Local Z rows already use.
 *
 * A recording DOM stub rather than jsdom (which this repo does not install),
 * matching the panel suites — what matters is the string the row renders.
 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import * as THREE from 'three/webgpu';
import { InspectTool } from '../src/render/InspectTool';
import { heightRowLabel, makePointInfo, worldCoordLabels } from '../src/render/pointInfo';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';

import { FakeEl, installFakeDom } from './support/measurePanelDom';

beforeAll(() => {
  installFakeDom({ ns: true });
});

/** Geographic horizontal frame with a DECLARED foot height. */
const geoFootHeight: ResolvedCrs = {
  kind: 'geographic',
  name: 'WGS 84 + foot height',
  epsg: 4326,
  linearUnit: 'metre',
  linearUnitToMetres: 1,
  verticalUnitToMetres: 0.3048, // international foot
  source: 'las-vlr',
  confidence: 'high',
  userConfirmed: false,
};

function elevationRowValues(card: FakeEl): string[] {
  const out: string[] = [];
  for (const row of card.querySelectorAll('.olv-inspect-row')) {
    const label = row.querySelector('.olv-inspect-row-label')?.textContent ?? '';
    const value = row.querySelector('.olv-inspect-row-value')?.textContent ?? '';
    if (label === heightRowLabel(geoFootHeight)) out.push(value);
  }
  return out;
}

describe('InspectTool elevation-row unit', () => {
  it('renders the Elevation suffix from worldLabels.zUnit, never a hardcoded metre', () => {
    const camera = {} as unknown as THREE.PerspectiveCamera;
    const canvas = new FakeEl('canvas') as unknown as HTMLCanvasElement;
    const tool = new InspectTool(camera, canvas, { onExit: vi.fn() });

    // A geographic pick: world X = lon, Y = lat (inside the UTM latitude band),
    // Z = a foot height. No origin shift, so world == the local values.
    const info = makePointInfo({
      layer: 'survey.laz',
      index: 3,
      local: [-100, 40, 123.456],
      origin: [0, 0, 0],
      distance: 0,
      geographicHorizontal: true,
      intensity: null,
      classification: null,
      rgb: null,
    });
    tool.setCoordinateContext({ crs: geoFootHeight });
    (tool as unknown as { _selected: unknown })._selected = {
      info,
      world: new THREE.Vector3(-100, 40, 123.456),
    };

    // Paints the card under that context.
    (tool as unknown as { _fillCard(i: unknown): void })._fillCard(info);

    const zUnit = worldCoordLabels(geoFootHeight).zUnit;
    expect(zUnit).toBe(' ft');

    const elevValues = elevationRowValues(tool.card as unknown as FakeEl);
    // The height row (shown once, in the World group) carries the CRS-aware unit.
    expect(elevValues.length).toBeGreaterThan(0);
    for (const v of elevValues) {
      expect(v.endsWith(zUnit)).toBe(true);
      expect(v.endsWith(' m')).toBe(false);
    }
  });
});

describe('InspectTool latitude and longitude of a projected scan', () => {
  /** The rows of the card for a return at 448407.216, 2438445.787 in EPSG:26904, 159.5 W 22.05 N. */
  const rowsFor = (crs: ResolvedCrs): Record<string, string> => {
    const tool = new InspectTool({} as unknown as THREE.PerspectiveCamera, new FakeEl('canvas') as unknown as HTMLCanvasElement, { onExit: vi.fn() });
    const info = makePointInfo({ layer: 'coast.las', index: 0, local: [448_407.216, 2_438_445.787, 12], origin: [0, 0, 0], distance: 0, intensity: null, classification: null, rgb: null });
    tool.setCoordinateContext({ crs });
    (tool as unknown as { _fillCard(i: unknown): void })._fillCard(info);
    return Object.fromEntries((tool.card as unknown as FakeEl).querySelectorAll('.olv-inspect-row').map((row: FakeEl) =>
      [row.querySelector('.olv-inspect-row-label')?.textContent ?? '', row.querySelector('.olv-inspect-row-value')?.textContent ?? '']));
  };
  const nad83: ResolvedCrs = { kind: 'projected', name: 'NAD83 / UTM zone 4N', epsg: 26904, linearUnit: 'metre', linearUnitToMetres: 1, source: 'las-vlr', confidence: 'high', userConfirmed: false };

  it('gives them for a scan in the unit of its code', () => {
    const rows = rowsFor(nad83);
    expect(Number.parseFloat(rows.Latitude!)).toBeCloseTo(22.05, 6);
    expect(Number.parseFloat(rows.Longitude!)).toBeCloseTo(-159.5, 6);
  });

  it('gives none for a scan whose stated unit is not that of its code', () => {
    for (const crs of [{ ...nad83, linearUnit: 'us-survey-foot', linearUnitToMetres: 1200 / 3937 }, { ...nad83, linearUnit: 'unknown', projLinearUnitsKey: 'us-survey-foot' }] as ResolvedCrs[]) {
      expect(Object.keys(rowsFor(crs))).not.toContain('Latitude');
    }
  });
});
