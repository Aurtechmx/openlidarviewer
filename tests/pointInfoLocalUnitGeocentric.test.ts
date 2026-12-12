/**
 * Axis labels for a declared local unit and for geocentric frames.
 *
 * A local frame whose unit the user declared (Override > Local (metres) or
 * US survey feet) must show that unit on the axes and the camera distance.
 * A local frame with no known unit still shows none. A geocentric (ECEF)
 * frame has X / Y / Z axes, not Easting / Northing / height.
 */

import { describe, it, expect } from 'vitest';
import { cameraDistanceText, heightRowLabel, worldCoordLabels } from '../src/render/pointInfo';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';

function local(unit: ResolvedCrs['linearUnit'], toMetres: number): ResolvedCrs {
  return {
    kind: 'local', name: 'Local', linearUnit: unit, linearUnitToMetres: toMetres,
    source: 'user-override', confidence: 'high', userConfirmed: true,
  };
}

const ecef: ResolvedCrs = {
  kind: 'geocentric', name: 'WGS 84 (geocentric)', epsg: 4978, linearUnit: 'metre',
  linearUnitToMetres: 1, source: 'las-vlr', confidence: 'high', userConfirmed: false,
};

describe('worldCoordLabels for declared local units', () => {
  it('shows metres on a local frame declared in metres', () => {
    const l = worldCoordLabels(local('metre', 1));
    expect([l.x, l.y, l.z]).toEqual(['X', 'Y', 'Z']);
    expect([l.xUnit, l.yUnit, l.zUnit]).toEqual([' m', ' m', ' m']);
    expect(cameraDistanceText(8.21, local('metre', 1))).toBe('8.21 m');
  });

  it('shows feet on a local frame declared in US survey feet', () => {
    const crs = local('us-survey-foot', 1200 / 3937);
    expect(worldCoordLabels(crs).xUnit).toBe(' ft');
    expect(cameraDistanceText(8.21, crs)).toBe('8.21 ft');
  });

  it('shows no unit on a local frame with no declared unit', () => {
    const crs = local('unknown', 1);
    expect(worldCoordLabels(crs).xUnit).toBe('');
    expect(cameraDistanceText(8.21, crs)).toBe('8.21 render units');
  });
});

describe('worldCoordLabels for geocentric frames', () => {
  it('uses X / Y / Z, not grid or height labels', () => {
    const l = worldCoordLabels(ecef);
    expect(l.heading).toBe('World (geocentric)');
    expect([l.x, l.y, l.z]).toEqual(['X', 'Y', 'Z']);
    expect([l.xUnit, l.yUnit, l.zUnit]).toEqual([' m', ' m', ' m']);
    expect(heightRowLabel(ecef)).toBe('Z');
  });
});
