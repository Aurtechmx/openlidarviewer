/**
 * groundPointsWiring.test.ts: the ground points export for the active scan.
 *
 * Real LAS files are written and read; the dialog and the download are
 * replaced with recorders. The tests check which scans are refused and why,
 * what the dialog offers, and the ZIP that Save downloads.
 */
import { createHash } from 'node:crypto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { GroundPointsDialogInput } from '../src/ui/groundPointsDialog';

const dialogs = vi.hoisted(() => [] as unknown[]);
vi.mock('../src/ui/groundPointsDialog', () => ({ openGroundPointsDialog: (d: unknown) => { dialogs.push(d); } }));
const downloads = vi.hoisted(() => [] as Array<{ blob: Blob; name: string }>);
/** Set to stand in for the file hash. */
const hashing = vi.hoisted(() => ({ instead: null as null | typeof import('../src/export/exportDigests').sourceDigestOf }));
vi.mock('../src/export/exportDigests', async (original) => {
  const real = await original<typeof import('../src/export/exportDigests')>();
  return { ...real, sourceDigestOf: (...a: Parameters<typeof real.sourceDigestOf>) => (hashing.instead ?? real.sourceDigestOf)(...a) };
});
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
import { decodeFull } from '../src/convert/decodeFull';
import { CrsService, datasetIdentity } from '../src/geo/CrsService';
import { memoryPort } from './helpers/crsTestKit';

beforeEach(() => {
  dialogs.length = 0;
  downloads.length = 0;
  hashing.instead = null;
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

const sha256Of = async (file: File): Promise<string> => createHash('sha256').update(new Uint8Array(await file.arrayBuffer())).digest('hex');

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
  const shell: GroundPointsShell = { activeCloud: () => cloud, crsService: new CrsService(memoryPort()), toast: (m) => toasts.push(m), ...over };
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
    const file = lasFile('quarry.las', METRIC);
    const { shell } = shellFor(cloudWith(file));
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
    expect(text).toContain(await sha256Of(file));
    expect(text).toContain('quarry.las');
    expect(text).toContain('Test survey');
    expect(text).toContain('4100020');
  });

  it('records why the source SHA-256 is missing when the digest is unavailable', async () => {
    hashing.instead = async () => { throw new Error('hash worker gone'); };
    const { shell } = shellFor(cloudWith(lasFile('quarry.las', METRIC)));
    await exportGroundPoints(shell);
    const sel = await lastDialog().preview({ spacing: 10 }, new AbortController().signal, () => {});
    await lastDialog().save(sel, { frame: 'survey' });
    const blob = downloads[0]!.blob;
    const dir = await readZipDirectory(blob);
    const meta = new TextDecoder().decode(await readZipEntry(blob, dir.find((e) => e.name.endsWith('metadata.json'))!));
    expect(meta).toContain('not computed');
  });
});

describe('ground points export: a system set in the Inspector for the scan', () => {
  type Choice = Parameters<CrsService['setOverride']>[0]['override'];
  const UTM: Choice = { epsg: 32612, kind: 'projected' };
  const UTAH: WriteLasOptions = { ...METRIC, epsg: 3566, linearUnitCode: 9003 };
  const NO_SYSTEM = 'The file names no coordinate reference system, so a grid spacing has no known unit.';
  const noteOf = (own: string, set: string): string => `This export uses the system of the file, ${own}, not ${set}, which is set for the scan in the Inspector.`;

  /** The file opened as a scan, with `choice` made in the Inspector. */
  async function scanWith(file: File, choice?: Choice) {
    const cloud = await decodeFull(await file.arrayBuffer(), file.name);
    rememberCloudFile(cloud, file);
    const crsService = new CrsService(memoryPort());
    const detected = cloud.metadata?.crs ?? undefined;
    crsService.resolveForScan({ name: cloud.name, detected, source: 'las-vlr', identity: datasetIdentity(cloud) });
    if (choice) crsService.setOverride({ override: choice, detected, source: 'las-vlr' });
    return shellFor(cloud, { crsService });
  }

  /** What the dialog says of the system, and the files that Save writes at 5 units. */
  async function packageOf(file: File, choice?: Choice) {
    const { shell, toasts } = await scanWith(file, choice);
    await exportGroundPoints(shell);
    expect(toasts).toEqual([]);
    const d = lastDialog();
    await d.save(await d.preview({ spacing: 5 }, new AbortController().signal, () => {}), { frame: 'survey' });
    const blob = downloads.at(-1)!.blob;
    const dir = await readZipDirectory(blob);
    const read = async (name: string) => new TextDecoder().decode(await readZipEntry(blob, dir.find((e) => e.name === name)!));
    const { createdAt: _at, ...metadata } = JSON.parse(await read('metadata.json')) as Record<string, unknown> & { limitations: string[] };
    return { note: d.crsNote ?? null, csv: await read('ground-points.csv'), readme: await read('README.md'), metadata };
  }

  it('names both systems in the dialog, README.md and metadata.json, and writes the rows and the system of the file', async () => {
    const plain = await packageOf(lasFile('utah.las', UTAH));
    const set = await packageOf(lasFile('utah.las', UTAH), UTM);
    const note = noteOf('EPSG:3566', 'EPSG:32612');
    expect(set.note).toBe(`${note} To use another projected system, export the scan as LAS in that system and open the result.`);
    expect(set.metadata.limitations).toContain(note);
    expect(set.readme.split('\n')).toContain(`- ${note}`);
    // The note is the only difference to the export with nothing set.
    expect(set.csv).toBe(plain.csv);
    expect(set.readme.replace(`- ${note}\n`, '')).toBe(plain.readme);
    expect({ ...set.metadata, limitations: set.metadata.limitations.filter((l) => l !== note) }).toEqual(plain.metadata);
    expect(plain.metadata.coordinateReference).toMatchObject({ horizontal: 'EPSG:3566', horizontalUnit: 'US survey foot' });
  });

  it('says nothing when nothing is set, when the code of the file is confirmed, and after Use detected', async () => {
    const plain = await packageOf(lasFile('utah.las', UTAH));
    expect(plain.note).toBeNull();
    expect(JSON.stringify(plain)).not.toContain('Inspector');
    for (const choice of [{ epsg: 3566, kind: 'projected' }, { epsg: null, kind: 'detected' }] as const) {
      expect(await packageOf(lasFile('utah.las', UTAH), choice), choice.kind).toEqual(plain);
    }
  });

  it('names a system without a code, and local coordinates, by name', async () => {
    const wkt = wktForEpsg(26912)!.replace(/PROJCS\["[^"]*"/, 'PROJCS["Site grid 7"').replace(/,AUTHORITY\["EPSG","\d+"\]\]$/, ']');
    const own = new File([writeLas14(points(), { ...METRIC, epsg: null, wkt }) as Uint8Array<ArrayBuffer>], 'site.las');
    expect((await packageOf(own, UTM)).metadata.limitations).toContain(noteOf('Site grid 7', 'EPSG:32612'));
    expect((await packageOf(lasFile('utah.las', UTAH), { epsg: null, kind: 'local' })).metadata.limitations).toContain(noteOf('EPSG:3566', 'Local coordinates (no CRS)'));
  });

  // A file written in degrees is refused as well, so the advice asks for a projected system.
  it.each([UTM, { epsg: 4326, kind: 'geographic' }] as const)('says that the system set in the Inspector is not used when the file names none: %o', async (choice) => {
    const { shell, toasts } = await scanWith(lasFile('nocrs.las', { ...METRIC, epsg: null, linearUnitCode: null }), choice);
    await exportGroundPoints(shell);
    expect(toasts).toEqual([`The file names no coordinate reference system, so a grid spacing has no known unit. This export does not use EPSG:${choice.epsg}, which is set in the Inspector. To give the file a system, export the scan as LAS in a projected system and open the result.`]);
    expect(dialogs).toHaveLength(0);
  });

  it.each([undefined, { epsg: null, kind: 'local' }, { epsg: null, kind: 'detected' }] as const)('keeps the plain refusal when no system is set: %o', async (choice) => {
    const { shell, toasts } = await scanWith(lasFile('nocrs.las', { ...METRIC, epsg: null, linearUnitCode: null }), choice);
    await exportGroundPoints(shell);
    expect(toasts).toEqual([NO_SYSTEM]);
  });
});

describe('ground points export: the scan changes or the dialog closes while it is saved', () => {
  const preview = () => lastDialog().preview({ spacing: 5 }, new AbortController().signal, () => {});

  it('stops the hash and downloads nothing when it is cancelled', async () => {
    let told: AbortSignal | undefined;
    hashing.instead = (_ref, _digest, signal) => new Promise((done) => {
      told = signal;
      signal!.addEventListener('abort', () => done({ sha256: null, note: 'cancelled' }));
    });
    const { shell } = shellFor(cloudWith(lasFile('quarry.las', METRIC)));
    await exportGroundPoints(shell);
    const selection = await preview();
    const ctl = new AbortController();
    const writing = lastDialog().save(selection, { frame: 'survey', signal: ctl.signal });
    expect(told?.aborted).toBe(false);
    ctl.abort();
    await writing;
    expect(downloads).toHaveLength(0);
  });

  it('says that the ground points were not saved when the dialog closes first', async () => {
    const { shell, toasts } = shellFor(cloudWith(lasFile('quarry.las', METRIC)));
    await exportGroundPoints(shell);
    expect(toasts).toEqual([]);
    lastDialog().notSaved();
    expect(toasts).toEqual(['The ground points of quarry.las were not saved: the dialog was closed while the ZIP was being made.']);
  });

  it('states the hash of the file it read after another scan became active', async () => {
    const [read, other] = [lasFile('quarry.las', METRIC), lasFile('other.las', { ...METRIC, epsg: 32613 })];
    expect(await sha256Of(read)).not.toBe(await sha256Of(other));
    let active = cloudWith(read);
    const { shell } = shellFor(active, { activeCloud: () => active });
    await exportGroundPoints(shell);
    const selection = await preview();
    active = cloudWith(other);
    await lastDialog().save(selection, { frame: 'survey' });
    const { blob, name } = downloads.at(-1)!;
    expect(name).toBe('quarry-ground-points.zip');
    const entry = (await readZipDirectory(blob)).find((e) => e.name === 'metadata.json')!;
    const meta = JSON.parse(new TextDecoder().decode(await readZipEntry(blob, entry))) as { source: { sha256: string } };
    expect(meta.source.sha256).toBe(await sha256Of(read));
  });
});
