/**
 * Auto-classify and Fill unclassified state their thresholds in metres. A scan
 * in degrees has no such restatement, so both refuse it and say why. A scan
 * whose linear unit is unknown still runs, and the run says the unit was
 * assumed, rather than treating the placeholder factor of 1 as a known metre.
 */

import { describe, it, expect, vi } from 'vitest';
import { classifierOptions, classifierHorizontalRefusal } from '../src/render/class/classifierCues';
import { deriveClassification } from '../src/render/class/deriveClassification';
import { runDeriveClassification, runFillUnclassified, type ClassifyActionsDeps } from '../src/app/classifyActions';
import { spatialContextFrom } from '../src/geo/SpatialContext';
import { PointCloud } from '../src/model/PointCloud';
import type { CrsInfo } from '../src/io/crs';

const UTM = spatialContextFrom({ source: 'wkt', name: 'UTM 13N', epsg: 32613, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false } as CrsInfo);
const WGS84 = spatialContextFrom({ source: 'wkt', name: 'WGS 84', epsg: 4326, linearUnit: 'unknown', linearUnitToMetres: 1, isGeographic: true } as CrsInfo);
const NO_CRS = spatialContextFrom(null);

describe('classifier frame', () => {
  it('refuses a geographic frame and names reprojection', () => {
    expect(classifierHorizontalRefusal(WGS84)).toMatch(/degrees.*Reproject/);
    expect(classifierHorizontalRefusal(UTM)).toBeNull();
    expect(classifierHorizontalRefusal(NO_CRS)).toBeNull();
  });

  it('marks the unit as assumed when the frame does not know it', () => {
    const cloud = { };
    expect(NO_CRS.linearUnitKnown).toBe(false);
    expect(classifierOptions(cloud, NO_CRS).linearUnitAssumed).toBe(true);
    expect(classifierOptions(cloud, UTM).linearUnitAssumed).toBe(false);
  });

  it('puts the assumed-unit warning first, so the one-line summary shows it', () => {
    const pts: number[] = [];
    // A low pit forces a despike warning as well.
    for (let x = 0; x <= 30; x += 0.5) for (let y = 0; y <= 30; y += 0.5) pts.push(x, y, x === 15 && y === 15 ? -20 : 0);
    const r = deriveClassification(new Float32Array(pts), pts.length / 3, { linearUnitAssumed: true });
    expect(r.warnings[0]).toMatch(/^Linear unit unconfirmed/);
    expect(r.warnings[0]).not.toMatch(/—/);
  });
});

describe('Auto-classify and Fill unclassified in a geographic frame', () => {
  function deps(ctx = WGS84, classification?: Uint8Array) {
    const toasts: string[] = [];
    const cloud = new PointCloud({
      positions: Float32Array.from([0, 0, 0, 1, 1, 1, 2, 2, 2]), origin: [0, 0, 0], sourceFormat: 'las', name: 'a.las',
      ...(classification ? { classification } : {}),
    });
    const d = {
      viewer: { getCloud: () => cloud, applyDerivedClassification: vi.fn(), classificationEpoch: () => 0 },
      activeId: () => 'a',
      crsService: { crsRevision: () => 0, context: () => ctx },
      toast: (m: string) => toasts.push(m),
      legend: {},
      afterDerive: vi.fn(),
    } as unknown as ClassifyActionsDeps;
    return { d, toasts };
  }

  it('Auto-classify does not run and returns the reason for the note beside the button', async () => {
    const { d, toasts } = deps();
    const note = await runDeriveClassification(d);
    expect(toasts.at(-1)).toMatch(/^Auto-classify · not run: this scan.s coordinates are in degrees/);
    expect(note).toBe(toasts.at(-1));
    expect(d.viewer.applyDerivedClassification).not.toHaveBeenCalled();
  });

  it('Fill unclassified does not run either', async () => {
    const { d, toasts } = deps(WGS84, Uint8Array.from([2, 1, 1]));
    await runFillUnclassified(d);
    expect(toasts.at(-1)).toMatch(/^Fill unclassified · not run: this scan.s coordinates are in degrees/);
    expect(d.viewer.applyDerivedClassification).not.toHaveBeenCalled();
  });
});
