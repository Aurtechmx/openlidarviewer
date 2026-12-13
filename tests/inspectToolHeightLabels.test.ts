/**
 * Inspect card height labels and the NAD83 geographic heading.
 *
 * The World Z row reads "Height (datum unknown)" when the file declares no
 * vertical datum, never "Elevation", which states a datum the file never
 * declared. The height is shown once, in the World group; the Geographic and
 * UTM groups do not repeat it. A NAD83 UTM source is converted as if it were WGS 84,
 * so its geographic group must say so rather than claim WGS 84 outright.
 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import * as THREE from 'three/webgpu';
import { InspectTool } from '../src/render/InspectTool';
import { heightRowLabel, makePointInfo } from '../src/render/pointInfo';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';

import { FakeEl, installFakeDom } from './support/measurePanelDom';

beforeAll(() => {
  installFakeDom({ ns: true });
});

function utm(epsg: number, name: string): ResolvedCrs {
  return {
    kind: 'projected',
    name,
    epsg,
    linearUnit: 'metre',
    linearUnitToMetres: 1,
    source: 'las-vlr',
    confidence: 'high',
    userConfirmed: false,
  };
}

function paint(crs: ResolvedCrs): FakeEl {
  const tool = new InspectTool({} as unknown as THREE.Camera, new FakeEl('canvas') as unknown as HTMLCanvasElement, { onExit: vi.fn() });
  const info = makePointInfo({
    layer: 'survey.laz', index: 1, local: [500000, 4400000, 1601.2], origin: [0, 0, 0],
    distance: 0, intensity: null, classification: null, rgb: null,
  });
  tool.setCoordinateContext({ crs });
  (tool as unknown as { _fillCard(i: unknown): void })._fillCard(info);
  return tool.card as unknown as FakeEl;
}

function labels(card: FakeEl): string[] {
  return card.querySelectorAll('.olv-inspect-row').map((r) => r.querySelector('.olv-inspect-row-label')?.textContent ?? '');
}

function headings(card: FakeEl): string[] {
  return card.querySelectorAll('.olv-inspect-group').map((g) => g.textContent);
}

describe('InspectTool height labels', () => {
  it('sets the world coordinates apart in a well, with the attributes left as a plain list', () => {
    const crs = utm(32613, 'WGS 84 / UTM zone 13N');
    const card = paint(crs);
    const wells = card.querySelectorAll('.olv-inspect-coords');
    expect(wells).toHaveLength(1);
    const well = wells[0]!;
    expect(well.classList.contains('olv-lt-well')).toBe(true);
    const inWell = well.querySelectorAll('.olv-inspect-row').map((r) => r.querySelector('.olv-inspect-row-label')?.textContent ?? '');
    expect(inWell).toHaveLength(3);
    expect(inWell[2]).toBe(heightRowLabel(crs));
    expect(well.querySelectorAll('.olv-inspect-group')).toHaveLength(1);
    expect(inWell).not.toContain('Intensity');
    expect(labels(card)).toContain('Intensity');
  });

  it('labels every height row like the World row when no vertical datum is declared', () => {
    const crs = utm(32613, 'WGS 84 / UTM zone 13N');
    const card = paint(crs);
    const expected = heightRowLabel(crs);
    expect(expected).not.toBe('Elevation');
    const l = labels(card);
    expect(l).not.toContain('Elevation');
    // The World group carries the one height row.
    expect(l.filter((x) => x === expected).length).toBe(1);
  });

  it('heads a NAD83 source geographic group without claiming WGS 84', () => {
    const h = headings(paint(utm(26913, 'NAD83 / UTM zone 13N')));
    expect(h).not.toContain('Geographic (WGS 84)');
    expect(h).toContain('Geographic (NAD83, treated as WGS 84)');
  });

  it('keeps the WGS 84 heading for a WGS 84 source', () => {
    expect(headings(paint(utm(32613, 'WGS 84 / UTM zone 13N')))).toContain('Geographic (WGS 84)');
  });
});
