/**
 * Site KML: an area or volume polygon carries its altitudeMode on the
 * <Polygon> element itself, where KML 2.2 and GDAL LIBKML read it. Before, the
 * mode sat only inside <LinearRing>, so readers saw none and clamped the
 * polygon to the ground. The document is parsed into elements and the
 * Polygon's own child is read, not matched as text.
 */
import { describe, expect, it } from 'vitest';
import { buildKml, type KmlExportInput } from '../src/export/kmlExport';
import { resolveLocalToLonLat } from '../src/export/lonLatMapper';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';
import type { Measurement, Vec3 } from '../src/render/measure/types';

interface El { name: string; children: El[]; text: string }

/** A minimal XML element tree: enough for the KML this module writes. */
function parseXml(xml: string): El {
  const root: El = { name: '#root', children: [], text: '' };
  const stack = [root];
  const re = /<(\/?)([A-Za-z_][\w:.-]*)([^>]*?)(\/?)>|([^<]+)/g;
  for (const m of xml.matchAll(re)) {
    if (m[5] !== undefined) { stack[stack.length - 1].text += m[5]; continue; }
    if (m[2].startsWith('?') || m[0].startsWith('<?') || m[0].startsWith('<!')) continue;
    if (m[1] === '/') { stack.pop(); continue; }
    const el: El = { name: m[2], children: [], text: '' };
    stack[stack.length - 1].children.push(el);
    if (m[4] !== '/') stack.push(el);
  }
  return root;
}
function all(el: El, name: string): El[] {
  return el.children.flatMap((c) => (c.name === name ? [c] : []).concat(all(c, name)));
}
const child = (el: El, name: string): El | undefined => el.children.find((c) => c.name === name);

const UTM12: ResolvedCrs = {
  kind: 'projected', name: 'WGS 84 / UTM zone 12N', epsg: 32612, linearUnit: 'metre', linearUnitToMetres: 1,
  source: 'las-vlr', confidence: 'high', userConfirmed: false,
};

function input(ms: Measurement[], verticalDatum: string | null): KmlExportInput {
  const r = resolveLocalToLonLat(UTM12, [400_000, 3_800_000, 100] as Vec3);
  if (!r.ok) throw new Error(r.reason);
  return {
    annotations: [], measurements: ms, viewpoints: [], crsName: UTM12.name, unitLabel: 'm', up: [0, 0, 1],
    unitToMetres: 1, verticalUnitToMetres: 1, verticalDatum, toLonLat: r.map, notSurveyGradeNote: 'Estimates only.',
  };
}

const ring: Vec3[] = [[0, 0, 1], [20, 0, 2], [20, 10, 3], [0, 10, 4]];
const area: Measurement = { id: 'a', kind: 'area', name: 'parcel', closed: true, points: ring };

describe('site KML polygon altitude mode', () => {
  for (const [label, datum] of [['known vertical datum', 'EPSG:5773'], ['unknown vertical datum', null]] as const) {
    it(`${label}: the Polygon element carries the mode before outerBoundaryIs`, () => {
      const doc = parseXml(buildKml(input([area], datum)));
      const polygons = all(doc, 'Polygon').filter((p) => child(p, 'outerBoundaryIs'));
      expect(polygons.length).toBeGreaterThan(0);
      for (const p of polygons) {
        const mode = child(p, 'altitudeMode');
        expect(mode, 'altitudeMode on Polygon').toBeDefined();
        const names = p.children.map((c) => c.name);
        expect(names.indexOf('altitudeMode')).toBeLessThan(names.indexOf('outerBoundaryIs'));
        const ringMode = child(child(child(p, 'outerBoundaryIs')!, 'LinearRing')!, 'altitudeMode');
        if (ringMode) expect(ringMode.text.trim()).toBe(mode!.text.trim());
      }
    });
  }
  it('a polygon with a known datum is absolute, not clamped', () => {
    const doc = parseXml(buildKml(input([area], 'EPSG:5773')));
    const p = all(doc, 'Placemark').find((pm) => child(pm, 'name')?.text === 'parcel')!;
    expect(child(child(p, 'Polygon')!, 'altitudeMode')!.text.trim()).toBe('absolute');
  });
});
