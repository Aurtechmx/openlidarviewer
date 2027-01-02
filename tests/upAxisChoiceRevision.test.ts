/**
 * upAxisChoiceRevision.test.ts
 *
 * A choice of up axis puts results out of date only when the axis of an open
 * scan moves. A choice of the axis the points already show, a choice a session
 * holds for a file that is not open, and a checksum that settles after the
 * choice was taken leave the frame revision, and with it the terrain result,
 * the grade and the derived classes, as they are. The Coordinate system section
 * is drawn again either way.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { createCrsCoordinator } from '../src/app/crsCoordinator';
import { CrsService } from '../src/geo/CrsService';
import { markSourceDigestSettled, rememberCloudFile } from '../src/io/sourceFiles';
import { PointCloud } from '../src/model/PointCloud';
import { chosenMeshUp } from '../src/model/meshUp';
import { memoryPort } from './helpers/crsTestKit';

let n = 0;

/** A PLY with no coordinate system, and what its points show. */
function mesh(upReading?: 'y' | 'z' | 'unclear'): PointCloud {
  const cloud = new PointCloud({
    positions: new Float32Array(9), origin: [0, 0, 0], sourceFormat: 'ply', name: `mesh-${++n}.ply`,
    ...(upReading ? { metadata: { upReading } as unknown as PointCloud['metadata'] } : {}),
  });
  cloud.sourceDigest = `fast:up-axis-${n}`;
  return cloud;
}

function app(open: readonly PointCloud[]) {
  const scans = new Map(open.map((cloud, i) => [`c${i}`, cloud]));
  // An empty store that says so, so no scan waits for a stored correction.
  const crs = new CrsService({ ...memoryPort(), keys: () => [] });
  const shown: Array<string | null | undefined> = [];
  let refreshed = 0;
  const coordinator = createCrsCoordinator({
    crsService: crs,
    getViewer: () => ({ clouds: () => [...scans.keys()], getCloud: (id: string) => scans.get(id), setInspectCoordinateContext: () => {} }) as never,
    isViewerReady: () => true, getActiveId: () => 'c0', debug: true, onOverrideApplied: () => { refreshed++; },
  });
  coordinator.refreshCrsForStaticCloud(open[0] as never);
  crs.subscribe(() => shown.push(coordinator.upAxisSection()?.chosen));
  shown.length = 0; // a new listener is told at once
  const start = crs.crsRevision();
  return {
    coordinator, shown,
    pick: (axis: 'y' | 'z' | null) => coordinator.upAxisSection()!.choose(axis),
    /** How often the frame revision moved since the scan opened. */
    moved: () => crs.crsRevision() - start,
    refreshed: () => refreshed,
  };
}

describe('the choice of an up axis', () => {
  let a: ReturnType<typeof app>;
  let scan: PointCloud;
  beforeEach(() => { scan = mesh('z'); a = app([scan]); });

  it('keeps every result when it confirms the axis the points show, and draws the section again', () => {
    a.pick('z');
    expect(a.moved()).toBe(0);
    expect(a.shown).toEqual(['z']);
    expect(a.refreshed()).toBe(1);
    a.pick(null);
    expect(a.moved()).toBe(0);
    expect(a.shown).toEqual(['z', null]);
  });

  it('puts results out of date once when the axis moves', () => {
    a.pick('y');
    expect(a.moved()).toBe(1);
    a.pick('y');
    expect(a.moved()).toBe(1);
    a.pick(null);
    expect(a.moved()).toBe(2);
    expect(a.shown).toEqual(['y', 'y', null]);
  });

  it('keeps every result when a file read as Y without a clear reading is set to Y', () => {
    for (const reading of ['unclear', undefined] as const) {
      const b = app([mesh(reading)]);
      b.pick('y');
      expect(b.moved()).toBe(0);
    }
  });
});

describe('the choices a session brings', () => {
  it('put nothing out of date for a file that is not open, or for the axis a scan already has', () => {
    const scan = mesh('z');
    const a = app([scan]);
    a.coordinator.restoreUpChoices([{ content: `fast:closed-${n}`, axis: 'z' }, { content: scan.sourceDigest!, axis: 'z' }]);
    expect(a.moved()).toBe(0);
    expect(a.shown).toEqual(['z']);
  });

  it('put results out of date when they move the axis of an open scan, active or not', () => {
    const other = mesh('z');
    const a = app([mesh('z'), other]);
    a.coordinator.restoreUpChoices([{ content: other.sourceDigest!, axis: 'y' }]);
    expect(chosenMeshUp(other)).toBe('y');
    expect(a.moved()).toBe(1);
  });

  it('put results out of date once, and not again when a checksum settles', () => {
    const scan = mesh('z');
    const file = new File([new Uint8Array(4)], scan.name);
    rememberCloudFile(scan, file, scan.positions);
    const a = app([scan]);
    a.coordinator.restoreUpChoices([{ content: scan.sourceDigest!, axis: 'y' }]);
    expect(a.moved()).toBe(1);
    markSourceDigestSettled(file, 'a'.repeat(64));
    expect(a.moved()).toBe(1);
  });
});
