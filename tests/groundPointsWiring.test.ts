/**
 * groundPointsWiring.test.ts: the ground points export for the active scan.
 *
 * Real LAS files are written and read; the dialog and the download are
 * replaced with recorders. The tests check which scans are refused and why,
 * what the dialog offers, and the ZIP that Save downloads.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { GroundPointsDialogInput } from '../src/ui/groundPointsDialog';

const dialogs = vi.hoisted(() => [] as unknown[]);
vi.mock('../src/ui/groundPointsDialog', () => ({ openGroundPointsDialog: (d: unknown) => { dialogs.push(d); } }));
const downloads = vi.hoisted(() => [] as Array<{ blob: Blob; name: string }>);
vi.mock('../src/io/download', () => ({ triggerDownload: (blob: Blob, name: string) => downloads.push({ blob, name }) }));

import { exportGroundPoints, type GroundPointsShell } from '../src/app/groundPointsWiring';
import { writeLas, writeLas14, type WriteLasOptions } from '../src/convert/writeLas';
import { lasToLaz } from '../src/convert/lazWrite';
import { wktForEpsg } from '../src/io/epsgWkt';
import { GEOCENTRIC_REASON } from '../src/geo/CrsValidation';
import type { GlobalPoints } from '../src/convert/globalPoints';
import { rememberCloudFile } from '../src/io/sourceFiles';
import { readZipDirectory, readZipEntry } from '../src/io/zipRead';
import type { PointCloud } from '../src/model/PointCloud';

beforeEach(() => {
  dialogs.length = 0;
  downloads.length = 0;
});

/** A 20 m square: ground on a 1 m lattice, with a few vegetation returns. */
function points(): GlobalPoints {
  const xs: number[] = [], ys: number[] = [], zs: number[] = [], cs: number[] = [];
  for (let i = 0; i < 20; i++) for (let j = 0; j < 20; j++) {
    xs.push(500000 + i + 0.5); ys.push(4100000 + j + 0.5); zs.push(100 + i * 0.1); cs.push(2);
    if ((i + j) % 7 === 0) { xs.push(500000 + i + 0.4); ys.push(4100000 + j + 0.4); zs.push(108); cs.push(5); }
  }
  return { count: xs.length, x: Float64Array.from(xs), y: Float64Array.from(ys), z: Float64Array.from(zs), classification: Uint8Array.from(cs), classificationFlags: new Uint8Array(xs.length) };
}

const METRIC: WriteLasOptions = { epsg: 32612, linearUnitCode: 9001, quantisation: { scale: [0.01, 0.01, 0.01], offset: [500000, 4100000, 0] } };

function lasFile(name: string, opts: WriteLasOptions): File {
  return new File([writeLas(points(), opts) as Uint8Array<ArrayBuffer>], name);
}

function cloudWith(file: File | null): PointCloud {
  const cloud = { name: file?.name ?? 'stream' } as unknown as PointCloud;
  if (file) rememberCloudFile(cloud, file);
  return cloud;
}

function shellFor(cloud: PointCloud | null, over: Partial<GroundPointsShell> = {}) {
  const toasts: string[] = [];
  const shell: GroundPointsShell = { activeCloud: () => cloud, stableIdFor: () => 'L1', toast: (m) => toasts.push(m), ...over };
  return { shell, toasts };
}

const lastDialog = () => dialogs.at(-1) as GroundPointsDialogInput;

describe('ground points export: which scans are refused', () => {
  it('refuses when no scan is open, or the scan has no local LAS or LAZ file', async () => {
    const want = 'Ground points are read from a local LAS or LAZ scan. A streamed scan is not supported.';
    for (const cloud of [null, cloudWith(null), cloudWith(new File([new Uint8Array(8)], 'scan.e57'))]) {
      const { shell, toasts } = shellFor(cloud);
      await exportGroundPoints(shell);
      expect(toasts).toEqual([want]);
    }
    expect(dialogs).toHaveLength(0);
  });

  it('names the file when its header cannot be read', async () => {
    const { shell, toasts } = shellFor(cloudWith(new File([new Uint8Array([1, 2, 3])], 'damaged.las')));
    await exportGroundPoints(shell);
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toMatch(/^damaged\.las cannot be read record by record: /);
    expect(dialogs).toHaveLength(0);
  });

  it('refuses a file with no coordinate reference system', async () => {
    const { shell, toasts } = shellFor(cloudWith(lasFile('nocrs.las', { epsg: null })));
    await exportGroundPoints(shell);
    expect(toasts).toEqual(['The file names no coordinate reference system, so a grid spacing has no known unit.']);
  });

  it('refuses a file in geographic coordinates', async () => {
    const { shell, toasts } = shellFor(cloudWith(lasFile('lonlat.las', { epsg: 4326, isGeographic: true })));
    await exportGroundPoints(shell);
    expect(toasts).toEqual(['The file is in geographic coordinates (degrees); a metric grid needs a projected coordinate system.']);
  });

  it.each(['ecef.las', 'ecef.laz'])('refuses a file in geocentric coordinates before the dialog opens: %s', async (name) => {
    const las = writeLas14(points(), { epsg: 4978, wkt: wktForEpsg(4978), linearUnitCode: 9001, quantisation: { scale: [0.01, 0.01, 0.01], offset: [500000, 4100000, 0] } });
    const bytes = name.endsWith('.laz') ? lasToLaz(las) : las;
    const { shell, toasts } = shellFor(cloudWith(new File([bytes as Uint8Array<ArrayBuffer>], name)));
    await exportGroundPoints(shell);
    expect(toasts).toEqual([`${GEOCENTRIC_REASON} Reproject with PROJ, GDAL or PDAL to a projected CRS with a vertical datum, then open the result.`]);
    expect(dialogs).toHaveLength(0);
  });

  it('refuses a file whose horizontal unit is not known', async () => {
    const { shell, toasts } = shellFor(cloudWith(lasFile('km.las', { epsg: 32612, linearUnitCode: 9036 })));
    await exportGroundPoints(shell);
    expect(toasts).toEqual(['The horizontal unit of the file\'s coordinate system is not known, so a grid spacing cannot be given in it.']);
  });

  it('refuses when no offered spacing is a whole number of coordinate steps', async () => {
    const { shell, toasts } = shellFor(cloudWith(lasFile('coarse.las', { epsg: 32612, linearUnitCode: 9001, quantisation: { scale: [0.3, 0.3, 0.01], offset: [500000, 4100000, 0] } })));
    await exportGroundPoints(shell);
    expect(toasts).toEqual(['None of the offered spacings is a whole number of the file\'s coordinate steps.']);
    expect(dialogs).toHaveLength(0);
  });
});

describe('ground points export: dialog and download', () => {
  it('offers the spacings the file can hold, in the file\'s unit', async () => {
    const { shell, toasts } = shellFor(cloudWith(lasFile('quarry.las', METRIC)));
    await exportGroundPoints(shell);
    expect(toasts).toEqual([]);
    const d = lastDialog();
    expect(d.sourceName).toBe('quarry.las');
    expect(d.unitLabel).toBe('m');
    expect(d.ladder).toEqual([0.25, 0.5, 1, 2, 5, 10, 20, 50, 100]);
  });

  it('labels a US survey foot file US ft', async () => {
    const { shell } = shellFor(cloudWith(lasFile('ca.laz', { epsg: 2227, linearUnitCode: 9003 })));
    await exportGroundPoints(shell);
    expect(lastDialog().unitLabel).toBe('US ft');
  });

  it.each([[3395, 'World Mercator'], [3857, 'Web Mercator']])('EPSG:%i: the spacing is in source units and the README says why', async (epsg, grid) => {
    const { shell } = shellFor(cloudWith(lasFile('world.las', { ...METRIC, epsg })));
    await exportGroundPoints(shell);
    expect(lastDialog().unitLabel).toBe('source units');
    const sel = await lastDialog().preview({ spacing: 10 }, new AbortController().signal, () => {});
    await lastDialog().save(sel, { frame: 'survey' });
    const blob = downloads[0]!.blob;
    const dir = await readZipDirectory(blob);
    const read = async (end: string) => new TextDecoder().decode(await readZipEntry(blob, dir.find((e) => e.name.endsWith(end))!));
    const meta = JSON.parse(await read('metadata.json'));
    expect(meta.selection.spacing.unit).toBe('source unit');
    expect(meta.coordinateReference.horizontalUnit).toBe('metre');
    const why = `${grid} grid units are not ground metres, so the cell size is in source units and is not a ground distance.`;
    expect(meta.limitations).toContain(why);
    const readme = await read('README.md');
    expect(readme).toContain('one per grid cell of 10 source units:');
    expect(readme).toContain(why);
  });

  it('previews ground returns from the file with progress, then downloads the ZIP with the source SHA-256', async () => {
    const sha = 'ab'.repeat(32);
    const { shell } = shellFor(cloudWith(lasFile('quarry.las', METRIC)), {
      sourceIdentity: { digest: async () => ({ sha256: `sha256:${sha}` }) } as unknown as GroundPointsShell['sourceIdentity'],
    });
    await exportGroundPoints(shell);
    const fractions: number[] = [];
    const sel = await lastDialog().preview({ spacing: 5 }, new AbortController().signal, (_pass, f) => fractions.push(f));
    expect(sel.counts.ground).toBe(400);
    expect(sel.rows).toHaveLength(16);
    expect(fractions.length).toBeGreaterThan(0);
    expect(fractions.every((f) => f >= 0 && f <= 1)).toBe(true);

    await lastDialog().save(sel, { frame: 'survey', attribution: 'Test survey', license: 'CC-BY-4.0', footprint: { minX: 500000, minY: 4100000, maxX: 500020, maxY: 4100020 } });
    expect(downloads).toHaveLength(1);
    expect(downloads[0]!.name).toBe('quarry-ground-points.zip');
    const blob = downloads[0]!.blob;
    const dir = await readZipDirectory(blob);
    const meta = JSON.parse(new TextDecoder().decode(await readZipEntry(blob, dir.find((e) => e.name.endsWith('metadata.json'))!)));
    const text = JSON.stringify(meta);
    expect(text).toContain(sha);
    expect(text).toContain('quarry.las');
    expect(text).toContain('Test survey');
    expect(text).toContain('4100020');
  });

  it('records why the source SHA-256 is missing when the digest is unavailable', async () => {
    const { shell } = shellFor(cloudWith(lasFile('quarry.las', METRIC)), {
      sourceIdentity: { digest: async () => { throw new Error('hash worker gone'); } } as unknown as GroundPointsShell['sourceIdentity'],
    });
    await exportGroundPoints(shell);
    const sel = await lastDialog().preview({ spacing: 10 }, new AbortController().signal, () => {});
    await lastDialog().save(sel, { frame: 'survey' });
    const blob = downloads[0]!.blob;
    const dir = await readZipDirectory(blob);
    const meta = new TextDecoder().decode(await readZipEntry(blob, dir.find((e) => e.name.endsWith('metadata.json'))!));
    expect(meta).toContain('not computed');
  });
});
