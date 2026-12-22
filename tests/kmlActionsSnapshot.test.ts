/**
 * kmlActionsSnapshot.test.ts
 *
 * The site KML mixed two moments: the origin and CRS were read before the
 * serialiser import, everything the file actually contains — annotations,
 * measurements, saved views, the up vector and the unit scale — was read after
 * it. A dynamic import is usually warm, but "usually warm" is not a guarantee,
 * and the export has no reason to straddle it at all.
 *
 * This pins the ordering by resolving the import slowly and mutating the session
 * while it resolves: the written file must hold what the session held when the
 * export was requested, not a blend of both.
 */

import { resolveExportDigests } from '../src/export/exportDigests';
import { describe, it, expect } from 'vitest';
import { exportSiteKml, type KmlActionDeps } from '../src/app/kmlActions';
import type { KmlExportInput } from '../src/export/kmlExport';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';
import type { Measurement } from '../src/render/measure/types';

/** A geographic frame, so the lon/lat mapper is a plain origin shift. */
const GEOGRAPHIC: ResolvedCrs = {
  kind: 'geographic',
  name: 'WGS 84',
  epsg: 4326,
  linearUnit: 'degree',
  linearUnitToMetres: 1,
  source: 'wkt',
  confidence: 'high',
  userConfirmed: true,
} as unknown as ResolvedCrs;

function measurement(id: string): Measurement {
  return { id, kind: 'distance', points: [[0, 0, 0], [1, 1, 1]] } as unknown as Measurement;
}

describe('exportSiteKml — one reading of the session, then the write', () => {
  it('writes the measurements the session held when the export was requested', async () => {
    // The session as it stands when the user presses Export.
    let measurements: Measurement[] = [measurement('m1')];
    let unitToMetres = 1;
    let built: KmlExportInput | null = null;
    const written: string[] = [];

    const deps = {
      hasViewer: () => true,
      geo: () => ({ origin: [0, 0, 0] as [number, number, number], crsName: 'WGS 84', name: 'site.las' }),
      crsCurrent: () => GEOGRAPHIC,
      upAxis: () => 'z',
      annotations: () => [],
      measurements: () => measurements,
      viewpoints: () => [],
      worldUp: () => [0, 0, 1] as [number, number, number],
      unitToMetres: () => unitToMetres,
      scanExtent: () => null,
      scanHullPositions: () => null,
      baseName: (n: string) => n.replace(/\.[^.]+$/, ''),
      downloadText: (filename: string) => { written.push(filename); },
      setError: () => { /* not expected here */ },
      // The serialiser import, resolving a turn later — and the user keeps
      // working while it does: a second measurement lands and the unit scale
      // changes. Neither belongs in the file that was already requested.
      loadKmlExport: async () => {
        await new Promise((r) => setTimeout(r, 0));
        measurements = [measurement('m1'), measurement('m2')];
        unitToMetres = 1000;
        return {
          buildKml: (input: KmlExportInput) => { built = input; return '<kml/>'; },
          KmlCoordinateError: class extends Error {},
          resolveExportDigests,
        };
      },
    } as unknown as KmlActionDeps;

    await exportSiteKml(deps);

    expect(written).toEqual(['site.kml']);
    expect(built).not.toBeNull();
    const input = built as unknown as KmlExportInput;
    expect(input.measurements.map((m) => m.id)).toEqual(['m1']);
    expect(input.unitToMetres).toBe(1);
    // Degrees have no metre scale, so the figures are written under source-unit names.
    expect(input.unitsVerified).toBe(false);
  });

  it('copies the annotations and measurements, so an in-place edit during the import stays out', async () => {
    // The live controllers hand out their own arrays and objects: a new note is
    // pushed onto the same array, and a dragged vertex edits the same point.
    const annotations: Array<{ id: string; title: string }> = [{ id: 'a1', title: 'NOTE-A' }];
    const m1 = measurement('m1');
    let built: KmlExportInput | null = null;
    const deps = {
      hasViewer: () => true,
      geo: () => ({ origin: [0, 0, 0] as [number, number, number], crsName: 'WGS 84', name: 'site.las' }),
      crsCurrent: () => GEOGRAPHIC,
      upAxis: () => 'z',
      annotations: () => annotations,
      measurements: () => [m1],
      viewpoints: () => [],
      worldUp: () => [0, 0, 1] as [number, number, number],
      unitToMetres: () => 1,
      scanExtent: () => null,
      scanHullPositions: () => null,
      baseName: (n: string) => n.replace(/\.[^.]+$/, ''),
      downloadText: () => {},
      setError: () => {},
      loadKmlExport: async () => {
        await new Promise((r) => setTimeout(r, 0));
        annotations.push({ id: 'a2', title: 'NOTE-LATER' });
        (m1.points[1] as number[])[0] = 99;
        return {
          buildKml: (input: KmlExportInput) => { built = input; return '<kml/>'; },
          KmlCoordinateError: class extends Error {},
          resolveExportDigests,
        };
      },
    } as unknown as KmlActionDeps;

    await exportSiteKml(deps);

    const input = built as unknown as KmlExportInput;
    expect(input.annotations.map((a) => a.id)).toEqual(['a1']);
    expect(input.measurements[0]!.points[1]).toEqual([1, 1, 1]);
  });
});
