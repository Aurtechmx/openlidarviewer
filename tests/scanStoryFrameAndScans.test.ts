/**
 * The Dataset Story names what it describes. With two scans analysed
 * together, the terrain data area covers both while the bounding box and
 * point count are the active scan's, so the headline keeps the two apart. A
 * declared local frame (a WKT LOCAL_CS or ENGCRS name) is named as a local
 * frame, not called an unknown coordinate system.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildScanStory, buildExportHealth } from '../src/intelligence/scanStory';
import { declaredLocalFrameName } from '../src/export/lonLatMapper';

describe('Dataset Story with two scans analysed together', () => {
  // SL east active: 1,031,451 points, 13.26 ha box; both scans' grid covers 12.25 ha.
  const east = { pointCount: 1_031_451, areaM2: 132_600, dataAreaM2: 122_500 };

  it('keeps the active scan figures apart from the two-scan data area', () => {
    const s = buildScanStory({ ...east, dataAreaScanCount: 2 });
    expect(s.headline).toBe('Point cloud (active scan): 13.26 ha bounding box, 1.0M points; 12.25 ha data area across the 2 scans analysed together');
    expect(s.headline).not.toContain('data area (');
  });

  it('labels a capture type the same way', () => {
    expect(buildScanStory({ ...east, dataAreaScanCount: 2, captureLabel: 'Aerial survey' }).headline).toMatch(/^Aerial survey \(active scan\): 13\.26 ha bounding box/);
  });

  it('a one-scan run keeps the data area beside its own box', () => {
    expect(buildScanStory({ ...east, dataAreaScanCount: 1 }).headline).toBe('Point cloud: 12.25 ha data area (13.26 ha bounding box), 1.0M points');
    expect(buildScanStory(east).headline).toBe('Point cloud: 12.25 ha data area (13.26 ha bounding box), 1.0M points');
  });

  it('the app passes the scan count that comes with the data area (also for a stale run)', () => {
    expect(readFileSync('src/app/scanSummaryFacts.ts', 'utf8')).toContain('dataAreaScanCount: facts?.dataAreaScanCount');
  });
});

describe('Dataset Story on a declared local frame', () => {
  const local = { crsKnown: false, datumKnown: false, localFrameName: 'Site grid 7', surfaceTier: 'Good' as const };

  it('names the local frame instead of an unknown coordinate system', () => {
    const s = buildScanStory(local);
    expect(s.notEstablished).toContain('Georeferencing (local frame Site grid 7)');
    expect(s.notEstablished).not.toContain('Coordinate system (CRS)');
    expect(s.primaryLimiter).toBe('Local frame Site grid 7: exports cannot be georeferenced');
    expect(s.nextStep).toBe('Assign a coordinate system tied to the Earth to enable georeferenced export.');
  });

  it('the export review names the local frame', () => {
    const h = buildExportHealth(local);
    expect(h.rows.find((r) => r.label === 'Coordinate system')?.value).toBe('Local frame (Site grid 7)');
    expect(h.blockers).toContain('Local frame Site grid 7: the file keeps its coordinates but cannot be georeferenced.');
    expect(h.blockers.join(' ')).not.toMatch(/No coordinate system/);
  });

  it('a scan with no CRS record keeps the no-coordinate-system wording', () => {
    const s = buildScanStory({ crsKnown: false });
    expect(s.notEstablished).toContain('Coordinate system (CRS)');
    expect(s.nextStep).toBe('Set the coordinate system to enable georeferenced export.');
  });

  it('reads the frame name from a declared local CRS only', () => {
    const base = { linearUnit: 'metre', linearUnitToMetres: 1, confidence: 'high', userConfirmed: false } as const;
    expect(declaredLocalFrameName({ ...base, kind: 'local', name: 'Site grid 7', localFrameName: 'Site grid 7', source: 'las-vlr' } as never)).toBe('Site grid 7');
    expect(declaredLocalFrameName({ ...base, kind: 'local', name: 'Local coordinates', source: 'user-override' } as never)).toBeNull();
    expect(declaredLocalFrameName({ ...base, kind: 'unknown', name: 'CRS unknown', source: 'default-assumption' } as never)).toBeNull();
    expect(declaredLocalFrameName(null)).toBeNull();
  });

  it('the app passes the declared local frame to the Story', () => {
    expect(readFileSync('src/app/scanSummaryFacts.ts', 'utf8')).toContain('localFrameName: declaredLocalFrameName(areaCrs)');
  });
});
