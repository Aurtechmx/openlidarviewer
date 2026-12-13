/**
 * conversionIntegrity.test.ts: conversion and scanner imports keep what the
 * source says. Horizontal Assign and Reproject keep the height scale (or refuse
 * heights with no established unit), a PTX registration that cannot place its
 * block refuses the load, a missing PTS or PTX intensity or colour channel is
 * marked unavailable rather than read as 0, and an OBJ keeps its vertex colour.
 */
import { expect, it } from 'vitest';
import { loadXyz } from '../src/io/loadXyz';
import { loadPts } from '../src/io/loadPts';
import { loadPtx } from '../src/io/loadPtx';
import { loadObj } from '../src/io/loadObj';
import { toObj } from '../src/io/exporters';
import { convertCloudForDownload } from '../src/convert/convertCloud';
import { spatialContextFrom, verticalMetresPerUnit } from '../src/geo/SpatialContext';
import { parseLasHeader } from '../src/io/lasHeader';
import { ATTR_COLOUR_INVALID, ATTR_INTENSITY_INVALID } from '../src/model/PointCloud';

const bytes = (text: string) => new TextEncoder().encode(text).buffer;
const unit = (cloud: Awaited<ReturnType<typeof loadXyz>>) =>
  verticalMetresPerUnit(spatialContextFrom(cloud.metadata?.crs), 'horizontal-when-known');
const header = ['3','1','0 0 0','1 0 0','0 1 0','0 0 1'];
const matrix = ['1 0 0 0','0 1 0 0','0 0 1 0','10 20 30 1'];
const records = ['1 2 3 0 255 0 0','2 2 3 10 0 255 0','3 2 3 5 0 0 255'];

it.each(['xyz','asc'] as const)('preserves the source height scale across horizontal Assign in %s', async format => {
  const source = await loadXyz(bytes('# OpenLiDARViewer XYZ export\n# crs: EPSG:2227\n6200000 2000000 100\n'));
  const { file } = convertCloudForDownload(source, {format, crsMode:'assign', targetEpsg:26910});
  expect(file).toBeTruthy();
  expect(unit(await loadXyz(file!.bytes.slice().buffer))).toBe(unit(source));
});

it.each(['las','las14','xyz','asc'] as const)('keeps an unresolved height scale unresolved on Reproject to %s, or refuses', async format => {
  const source = await loadXyz(bytes('# OpenLiDARViewer XYZ export\n# crs: EPSG:4326\n-111 40 100\n'));
  expect(unit(source)).toBeUndefined();
  const { file } = convertCloudForDownload(source, {format, crsMode:'reproject', targetEpsg:32612});
  if (!file) return;
  const buffer = file.bytes.slice().buffer;
  const scale = format === 'las' || format === 'las14'
    ? verticalMetresPerUnit(spatialContextFrom(parseLasHeader(buffer).crs), 'horizontal-when-known')
    : unit(await loadXyz(buffer));
  expect(scale).toBeUndefined();
});

it('refuses a singular PTX registration or warns about it', async () => {
  const broken = ['0 0 0 0','0 0 0 0','0 0 0 0',matrix[3]];
  const source = await loadPtx(bytes([...header,...broken,...records].join('\n'))).catch(() => null);
  if (source) expect(source.metadata?.loadWarnings?.join(' ') ?? '').toMatch(/registration|transform|singular/i);
});

it.each(['pts','ptx'])('distinguishes missing intensity from measured zero in %s', async format => {
  const rows = [records[0],'2 2 3 nan nan 20 30',records[2]];
  const source = format === 'pts' ? await loadPts(bytes(['3',...rows].join('\n')))
    : await loadPtx(bytes([...header,...matrix,...rows].join('\n')));
  const { file } = convertCloudForDownload(source, {format:'asc',allowSpectralLoss:true});
  const values = new TextDecoder().decode(file!.bytes).split('\n').filter(row=>/^\d/.test(row)).map(row=>row.trim().split(/\s+/).at(-1));
  expect(values).toEqual(['0','nan','5']);
});

it('restores the vertex colours OLV writes in its own OBJ', async () => {
  const source = await loadPts(bytes(['3',...records].join('\n')));
  const reopened = await loadObj(bytes(toObj(source)));
  expect(reopened.colors).toEqual(source.colors);
});

// --- Height unit: every direction, unit state and format -------------------

const scaleOf = (crs: Parameters<typeof spatialContextFrom>[0]) => {
  const v = verticalMetresPerUnit(spatialContextFrom(crs), 'horizontal-when-known');
  return v !== undefined && Number.isFinite(v) && v > 0 ? v : undefined;
};
const unitLines = {
  inferred: '',
  explicit: '# vertical-unit: EPSG:9002 foot (0.3048 m)\n',
  unknown: '# vertical-unit: declared, not readable\n',
} as const;
const directions = [
  { name: 'Assign EPSG:2227 to 26910', from: 2227, xy: '6200000 2000000', crsMode: 'assign', to: 26910 },
  { name: 'Reproject EPSG:32612 to 4326', from: 32612, xy: '400000 4400000', crsMode: 'reproject', to: 4326 },
  { name: 'Reproject EPSG:4326 to 32612', from: 4326, xy: '-111 40', crsMode: 'reproject', to: 32612 },
] as const;
const formats = ['xyz', 'asc', 'las', 'las14'] as const;
const cases = directions.flatMap((d) => (Object.keys(unitLines) as (keyof typeof unitLines)[]).flatMap((u) => formats.map((f) => [d.name, u, f, d] as const)));

it.each(cases)('%s with a %s height unit to %s keeps the height scale or refuses', async (_n, u, format, d) => {
  const source = await loadXyz(bytes(`# OpenLiDARViewer XYZ export\n# crs: EPSG:${d.from}\n${unitLines[u]}${d.xy} 100\n`));
  const before = scaleOf(source.metadata?.crs);
  const { file, report } = convertCloudForDownload(source, { format, crsMode: d.crsMode, targetEpsg: d.to });
  if (!file) {
    // Refused: heights with no established unit, or a LAS 1.4 WKT that cannot
    // state a non-metre unit without a vertical datum (an existing refusal).
    const why = report.log.map((l) => l.message).join(' ');
    if (before !== undefined) expect(format === 'las14' && /LAS 1\.4 was not written/.test(why)).toBe(true);
    else expect(why).toMatch(/[Vv]ertical unit|[Hh]eight unit/);
    return;
  }
  const buffer = file.bytes.slice().buffer;
  const after = format === 'las' || format === 'las14' ? scaleOf(parseLasHeader(buffer).crs) : scaleOf((await loadXyz(buffer)).metadata?.crs);
  expect(after).toBe(before);
});

it('marks a height unit assumed from the source horizontal unit as assumed in the text output', async () => {
  const source = await loadXyz(bytes('# OpenLiDARViewer XYZ export\n# crs: EPSG:2227\n6200000 2000000 100\n'));
  const { file } = convertCloudForDownload(source, { format: 'xyz', crsMode: 'assign', targetEpsg: 26910 });
  const text = new TextDecoder().decode(file!.bytes);
  expect(text).toContain('# vertical-unit: EPSG:9003 US survey foot (1200/3937 m), assumed from the source horizontal unit');
  expect((await loadXyz(file!.bytes.slice().buffer)).metadata?.crs?.verticalUnitNote).toMatch(/assumed/);
});

it('Keep mode writes no height unit the source did not declare', async () => {
  const source = await loadXyz(bytes('# OpenLiDARViewer XYZ export\n# crs: EPSG:2227\n6200000 2000000 100\n'));
  const { file } = convertCloudForDownload(source, { format: 'xyz', crsMode: 'keep' });
  expect(new TextDecoder().decode(file!.bytes)).not.toContain('# vertical-unit:');
});

// --- PTX registration --------------------------------------------------------

it('refuses a singular PTX registration with a message that names it', async () => {
  const broken = ['0 0 0 0', '0 0 0 0', '0 0 0 0', matrix[3]];
  await expect(loadPtx(bytes([...header, ...broken, ...records].join('\n')))).rejects.toThrow(/registration transform.*singular/);
  const flat = ['1 0 0 0', '0 1 0 0', '0 0 0 0', matrix[3]];
  await expect(loadPtx(bytes([...header, ...flat, ...records].join('\n')))).rejects.toThrow(/singular/);
});

it('refuses a PTX registration that is not affine', async () => {
  const projective = ['1 0 0 0.5', '0 1 0 0', '0 0 1 0', matrix[3]];
  await expect(loadPtx(bytes([...header, ...projective, ...records].join('\n')))).rejects.toThrow(/not an affine/);
});

it('places a PTX block with a valid rotated and translated registration', async () => {
  // 90 degrees about Z (row vectors: x' = -y, y' = x), then (10, 20, 30).
  const rotated = ['0 1 0 0', '-1 0 0 0', '0 0 1 0', '10 20 30 1'];
  const cloud = await loadPtx(bytes([...header, ...rotated, ...records].join('\n')));
  const w: [number, number, number] = [0, 0, 0];
  const got = Array.from({ length: cloud.pointCount }, (_, i) => { cloud.worldXYZ(i, w); return w.map((v) => Math.round(v * 1e6) / 1e6); });
  expect(got).toEqual([[8, 21, 33], [8, 22, 33], [8, 23, 33]]);
  expect(cloud.metadata?.loadWarnings ?? []).toEqual([]);
});

// --- Missing scanner attributes ---------------------------------------------

it.each(['pts', 'ptx'])('marks a missing %s intensity unavailable and keeps a measured zero', async (format) => {
  const rows = [records[0], '2 2 3 nan 0 255 0', records[2]];
  const cloud = format === 'pts' ? await loadPts(bytes(['3', ...rows].join('\n'))) : await loadPtx(bytes([...header, ...matrix, ...rows].join('\n')));
  const mask = cloud.attributeInvalid!;
  expect([0, 1, 2].map((i) => (mask[i] & ATTR_INTENSITY_INVALID) !== 0)).toEqual([false, true, false]);
  const { file } = convertCloudForDownload(cloud, { format: 'asc', allowSpectralLoss: true });
  const reopened = await loadXyz(file!.bytes.slice().buffer);
  expect([0, 1, 2].map((i) => ((reopened.attributeInvalid?.[i] ?? 0) & ATTR_INTENSITY_INVALID) !== 0)).toEqual([false, true, false]);
  expect(reopened.intensity?.[0]).toBe(0);
});

it('marks a PTS colour with a missing channel unavailable and keeps the other colours', async () => {
  const cloud = await loadPts(bytes(['3', records[0], '2 2 3 10 nan 20 30', records[2]].join('\n')));
  const mask = cloud.attributeInvalid!;
  expect([0, 1, 2].map((i) => (mask[i] & ATTR_COLOUR_INVALID) !== 0)).toEqual([false, true, false]);
  expect(Array.from(cloud.colors!.subarray(0, 3))).toEqual([255, 0, 0]);
  const { file } = convertCloudForDownload(cloud, { format: 'xyz', allowSpectralLoss: true });
  const reopened = await loadXyz(file!.bytes.slice().buffer);
  expect(((reopened.attributeInvalid?.[1] ?? 0) & ATTR_COLOUR_INVALID) !== 0).toBe(true);
});

// --- OBJ vertex colour -------------------------------------------------------

it('reads vertex colour from a vertex-only OBJ', async () => {
  const cloud = await loadObj(bytes('v 0 0 0 1 0 0\nv 1 0 0 0 1 0\nv 2 0 0 0 0 1\n'));
  expect(Array.from(cloud.colors!)).toEqual([255, 0, 0, 0, 255, 0, 0, 0, 255]);
});

it('keeps each vertex colour on the face corners that reference it', async () => {
  const cloud = await loadObj(bytes('v 0 0 0 1 0 0\nv 1 0 0 0 1 0\nv 0 1 0 0 0 1\nf 3 1 2\n'));
  expect(Array.from(cloud.colors!)).toEqual([0, 0, 255, 255, 0, 0, 0, 255, 0]);
});

it('marks an OBJ vertex without colour unavailable in a coloured file', async () => {
  const cloud = await loadObj(bytes('v 0 0 0 1 0 0\nv 1 0 0\nv 2 0 0 0 0 1\n'));
  expect(((cloud.attributeInvalid?.[1] ?? 0) & ATTR_COLOUR_INVALID) !== 0).toBe(true);
  expect(Array.from(cloud.colors!.subarray(6, 9))).toEqual([0, 0, 255]);
});

it('reads OBJ vertex colour as 0 to 1 fractions and as 0 to 255 integers', async () => {
  const fractions = await loadObj(bytes('v 0 0 0 1 0.5 0\nv 1 0 0 0 0 0.2\n'));
  expect(Array.from(fractions.colors!)).toEqual([255, 128, 0, 0, 0, 51]);
  const ints = await loadObj(bytes('v 0 0 0 255 128 0\nv 1 0 0 0 0 51\n'));
  expect(Array.from(ints.colors!)).toEqual([255, 128, 0, 0, 0, 51]);
  // A fractional vertex in a file whose other vertices are 0 to 255 stays a fraction.
  const mixed = await loadObj(bytes('v 0 0 0 255 0 0\nv 1 0 0 0.5 0.5 0.5\n'));
  expect(Array.from(mixed.colors!.subarray(3, 6))).toEqual([128, 128, 128]);
});

it('refuses a near-singular PTX registration', async () => {
  const tiny = ['1 0 0 0', '0 1 0 0', '0 0 1e-12 0', matrix[3]];
  await expect(loadPtx(bytes([...header, ...tiny, ...records].join('\n')))).rejects.toThrow(/singular/);
  // A uniform small scale is not singular: the check is relative to the scale.
  const small = ['1e-3 0 0 0', '0 1e-3 0 0', '0 0 1e-3 0', matrix[3]];
  await expect(loadPtx(bytes([...header, ...small, ...records].join('\n')))).resolves.toBeTruthy();
});

it('refuses a PTX registration whose homogeneous entry is not 1', async () => {
  const scaled = ['1 0 0 0', '0 1 0 0', '0 0 1 0', '10 20 30 2'];
  await expect(loadPtx(bytes([...header, ...scaled, ...records].join('\n')))).rejects.toThrow(/not an affine/);
});
