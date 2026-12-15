/**
 * loadXyzAppendedDeclarations.test.ts
 *
 * A point list made of appended parts (`cat a.xyz b.xyz`) is read with one
 * coordinate system and one height reference. A later part that declares a
 * different one is refused, naming the line. A later part that repeats the
 * declarations, or declares none, loads as before.
 */
import { describe, expect, it } from 'vitest';
import { loadXyz } from '../src/io/loadXyz';

function buf(text: string): ArrayBuffer {
  const u = new TextEncoder().encode(text);
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;
}

const open = (text: string, name = 'parts.xyz') => loadXyz(buf(text), name);

function points(cloud: Awaited<ReturnType<typeof loadXyz>>): number[][] {
  return Array.from({ length: cloud.pointCount }, (_, i) => [0, 1, 2].map((a) => cloud.origin[a]! + cloud.positions[i * 3 + a]!));
}

const part = (crs: string, extra: string[], row: string): string =>
  ['# OpenLiDARViewer XYZ export', `# crs: ${crs}`, ...extra, '# columns: x y z', row].join('\n') + '\n';

describe('appended XYZ parts that declare different coordinate systems', () => {
  it('refuses a later part with another horizontal CRS, naming its line', async () => {
    const text = part('EPSG:32613', [], '500000 4100000 102') + part('EPSG:32614', [], '500002 4100001 103');
    await expect(open(text)).rejects.toThrow(/Line 6 .*EPSG:32614.*EPSG:32613.*different coordinate systems.*[Ss]plit the file/);
  });

  it('refuses a later part with another vertical CRS', async () => {
    const text = part('EPSG:32613', ['# vertical-crs: EPSG:5703'], '500000 4100000 102')
      + part('EPSG:32613', ['# vertical-crs: EPSG:5773'], '500002 4100001 103');
    await expect(open(text)).rejects.toThrow(/Line 8 .*EPSG:5773.*EPSG:5703.*different height references.*[Ss]plit the file/);
  });

  it('refuses a later part with another vertical unit', async () => {
    const text = part('EPSG:32613', ['# vertical-unit: EPSG:9001 metre'], '500000 4100000 102')
      + part('EPSG:32613', ['# vertical-unit: EPSG:9002 foot (0.3048 m)'], '500002 4100001 103');
    await expect(open(text)).rejects.toThrow(/Line 8 .*different height references.*[Ss]plit the file/);
  });

  it('refuses a later part whose vertical unit is assumed where the first is declared', async () => {
    const text = part('EPSG:32613', ['# vertical-unit: EPSG:9001 metre'], '500000 4100000 102')
      + part('EPSG:32613', ['# vertical-unit: EPSG:9001 metre, assumed from the source horizontal unit'], '500002 4100001 103');
    await expect(open(text)).rejects.toThrow(/Line 8 .*different height references/);
  });

  it('loads a later part that repeats every declaration, as one cloud under that CRS', async () => {
    const extra = ['# vertical-crs: EPSG:5703', '# vertical-unit: EPSG:9001 metre'];
    const text = part('EPSG:32613', extra, '500000 4100000 102') + part('EPSG:32613', extra, '500002 4100001 103');
    const cloud = await open(text);
    expect(cloud.pointCount).toBe(2);
    expect(points(cloud)).toEqual([[500000, 4100000, 102], [500002, 4100001, 103]]);
    expect(cloud.metadata?.crs?.epsg).toBe(32613);
    expect((cloud.metadata?.loadWarnings ?? []).join(' ')).not.toMatch(/skipped/);
  });

  it('loads a later part that declares nothing', async () => {
    const text = part('EPSG:32613', ['# vertical-crs: EPSG:5703'], '500000 4100000 102') + '500002 4100001 103\n';
    const cloud = await open(text);
    expect(cloud.pointCount).toBe(2);
  });

  it('loads a later OLV part with only a product line and no CRS line', async () => {
    const text = part('EPSG:32613', [], '500000 4100000 102') + '# OpenLiDARViewer XYZ export\n500002 4100001 103\n';
    const cloud = await open(text);
    expect(cloud.pointCount).toBe(2);
  });
});
