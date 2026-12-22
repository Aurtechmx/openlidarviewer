/**
 * Which pairs of vertical references the two-scan elevation comparison accepts,
 * run through the calls the app makes: the suggestion, the frame preparation,
 * the alignment, the shared surfaces and the difference summary.
 *
 * Two EPSG codes for two references give no figures whatever the labels say.
 * One reference spelled two ways, or in two units of one datum, compares.
 */
import { describe, expect, it } from 'vitest';
import { compareSuggestionAllowed, epochUnitMismatchLines, prepareEpochFrames } from '../src/app/epochFramePrep';
import { CrsService, datasetIdentity } from '../src/geo/CrsService';
import { compareVerticalReferences } from '../src/geo/frameCompatibility';
import { verticalMetresPerUnit } from '../src/geo/SpatialContext';
import { crsFromGeoTiff, crsFromWkt, type CrsInfo } from '../src/io/crs';
import { wktForEpsg } from '../src/io/epsgWkt';
import { compareDtms, summarizeChange } from '../src/terrain/change/compareDtms';
import { runEpochComparison } from '../src/terrain/change/epochComparison';
import type { DtmGrid } from '../src/terrain/ground/cellConfidence';
import { memoryPort } from './helpers/crsTestKit';

const FT_US = 0.304800609601219;

function wkt(name: string, code: number | null, toMetres = 1): CrsInfo {
  const unit = toMetres === 1 ? 'metre' : 'US survey foot';
  const authority = code === null ? '' : `,AUTHORITY["EPSG","${code}"]`;
  return crsFromWkt(`COMPD_CS["c",${wktForEpsg(32614)!},VERT_CS["${name}",VERT_DATUM["d",2005],UNIT["${unit}",${toMetres}],AXIS["Up",UP]${authority}]]`);
}

/** UTM 14N from GeoKeys with a vertical code and an optional vertical citation. */
function keys(code: number, citation = ''): CrsInfo {
  const entries = [[1024, 0, 1, 1], [3072, 0, 1, 32614], [3076, 0, 1, 9001], [4096, 0, 1, code]];
  if (citation) entries.push([4097, 34737, citation.length + 1, 0]);
  const u16 = new Uint16Array([1, 1, 0, entries.length, ...entries.flat()]);
  return crsFromGeoTiff(new Uint8Array(u16.buffer), citation ? new TextEncoder().encode(`${citation}|`) : null, null);
}

/** The same declaration with its vertical label replaced or removed. */
const labelled = (crs: CrsInfo, verticalDatum: string | undefined): CrsInfo => ({ ...crs, verticalDatum });

function epoch(name: string, crs: CrsInfo, dz: number) {
  const p: number[] = [];
  for (let y = 0; y <= 20; y++) for (let x = 0; x <= 20; x++) p.push(x, y, 0.02 * x + 0.01 * y + dz);
  return { name, sourceFormat: 'las' as const, sourceDeclaredPointCount: 441, pointCount: 441, bounds: () => ({ min: [0, 0, dz], max: [20, 20, 0.6 + dz] }), positions: new Float32Array(p), sourceOrigin: [350000, 2840000, 500] as [number, number, number], metadata: { crs } };
}

/** What the app shows for a pair: the suggestion, the verdict and the printed lines. */
function compare(before: CrsInfo, after: CrsInfo, service = new CrsService(memoryPort())) {
  const a = epoch('a.las', before, 0);
  const b = epoch('b.las', after, 0.38);
  const suggested = compareSuggestionAllowed(service, [a, b]);
  const p = prepareEpochFrames(service, a, b);
  if (!p.comparable) {
    const text = epochUnitMismatchLines('h', p.reason!, p.frameRefusal ?? undefined).join('\n');
    return { suggested, verdict: 'refused' as const, reason: p.reason, text };
  }
  const run = runEpochComparison({
    beforeCloud: p.beforeCloud, afterCloud: p.afterCloud, span: 20, frames: p.frames,
    verticalUnitToMetres: p.ctxA.verticalUnitToMetres,
    verticalUnitKnown: verticalMetresPerUnit(p.ctxA, 'horizontal-when-known') !== undefined,
  });
  if (!run.ok) throw new Error('no ground');
  const text = summarizeChange(run.cmp, { horizontalUnitToMetres: 1 }).join('\n');
  const verdict = run.cmp.coregistered ? 'compared' as const : run.cmp.frameIncompatible ? 'different' as const : 'unconfirmed' as const;
  return { suggested, verdict, reason: null, text };
}

const FIGURES = /m³\.|Largest gain/;

describe('two codes for two references', () => {
  it.each([
    ['equal generic labels', wkt('height', 3855), wkt('height', 5773)],
    ['no labels', labelled(wkt('EGM2008 height', 3855), undefined), labelled(wkt('EGM96 height', 5773), undefined)],
    ['their own labels', wkt('EGM2008 height', 3855), wkt('EGM96 height', 5773)],
    ['GeoKeys only', keys(3855), keys(5773)],
    ['a derived datum beside NAVD88', wkt('NAVD88 height (ftUS)', 6360, FT_US), wkt('COH88 2025 (NAVD88) height (ftUS)', 10919, FT_US)],
    ['two Baltic realisations', wkt('Baltic 1957 height', 8357), wkt('Baltic 1977 height', 5705)],
  ])('are refused before the ground filters run, with %s', (_label, a, b) => {
    const r = compare(a, b);
    expect(r.suggested).toBe(false);
    expect(r.verdict).toBe('refused');
    expect(r.reason).toBe('frame');
    expect(r.text).toContain('the vertical references differ');
    expect(r.text).toContain(`EPSG:${a.verticalEpsg}`);
    expect(r.text).toContain(`EPSG:${b.verticalEpsg}`);
    expect(r.text).not.toMatch(FIGURES);
  });

  it('names the labels with the codes', () => {
    expect(compare(wkt('EGM2008 height', 3855), wkt('EGM96 height', 5773)).text)
      .toContain('EGM2008 height (EPSG:3855) vs EGM96 height (EPSG:5773)');
  });
});

describe('one reference declared two ways', () => {
  it.each([
    ['NAVD88 from GeoKeys and WKT', keys(5703), wkt('NAVD88 height', 5703)],
    ['ODN from GeoKeys and WKT', keys(5701), wkt('ODN height', 5701)],
    ['Baltic 1977 from GeoKeys and WKT', keys(5705), wkt('Baltic 1977 height', 5705)],
    ['CGVD2013 from GeoKeys and WKT', keys(6647), wkt('CGVD2013(CGG2013) height', 6647)],
    ['a code with no short label', keys(9245), wkt('CGVD2013a(2010) height', 9245)],
    ['the NAVD88 datum code from an older file', keys(5103), wkt('NAVD88 height', 5703)],
    ['5703 declared in US survey feet and 6360', wkt('NAVD88 height', 5703, FT_US), wkt('NAVD88 height (ftUS)', 6360, FT_US)],
    ['one code with no labels', labelled(keys(5773), undefined), labelled(keys(5773), undefined)],
    ['the same geoid in two spellings', keys(5703, 'NAVD88 - Geoid12B (Meters)'), wkt('NAVD88 (GEOID 2012B)', 5703)],
  ])('is suggested and compared: %s', (_label, a, b) => {
    for (const [x, y] of [[a, b], [b, a]]) {
      const r = compare(x, y);
      expect(r.verdict).toBe('compared');
      expect(r.suggested).toBe(true);
      expect(r.text).toMatch(FIGURES);
    }
  });

  it.each([
    ['ODN Orkney height', 5740], ['ODN (Offshore) height', 7707], ['Baltic 1982 height', 5786],
    ['Baltic 1957 height', 8357], ['Baltic 1986 height', 9650], ['CGVD2013a(2010) height', 9245],
    ['CGVD2013a(2002) height', 20034], ['CGVD2013a(1997) height', 20035], ['COH88 2025 (NAVD88) height', 10918],
    ['NAVD88 via Geoid09', 5103], ['EGM96 geoid', 5171], ['Unlisted local datum', 5103], ['Unlisted local datum', null],
  ] as const)('a scan compares with one that declares the same: "%s" %s', (name, code) => {
    const r = compare(wkt(name, code), wkt(name, code));
    expect(r.verdict).toBe('compared');
    expect(r.suggested).toBe(true);
  });
});

describe('geoid models on one datum', () => {
  it.each([
    ['WKT names', wkt('NAVD88 height - Geoid12B (m)', 5703), wkt('NAVD88 height - Geoid18 (m)', 5703)],
    ['GeoTIFF citations', keys(5703, 'NAVD88 - Geoid09 (Meters)'), keys(5703, 'NAVD88 - Geoid18 (Meters)')],
    ['foot heights', wkt('NAVD88 height - Geoid12B (ftUS)', 5703, FT_US), wkt('NAVD88 height - Geoid18 (ftUS)', 5703, FT_US)],
  ])('two different models are refused, from %s', (_label, a, b) => {
    const r = compare(a, b);
    expect(r.verdict).toBe('refused');
    expect(r.suggested).toBe(false);
    expect(r.text).toMatch(/Geoid(12B|09).* vs .*Geoid18/);
  });

  it.each([
    ['a WKT name', keys(5703), wkt('NAVD88 height - Geoid12B (m)', 5703)],
    ['a GeoTIFF citation', keys(5703, 'NAVD88 - Geoid09 (Meters)'), wkt('NAVD88 height', 5703)],
  ])('a model named on one side only is unconfirmed, not different: %s', (_label, a, b) => {
    const r = compare(a, b);
    expect(r.verdict).toBe('unconfirmed');
    expect(r.suggested).toBe(false);
    expect(r.text).toContain('Vertical datum is not confirmed to be the same');
    expect(r.text).not.toMatch(/provably different/);
    expect(r.text).not.toMatch(FIGURES);
  });

  it('a local adjustment of a datum is not read as the datum', () => {
    expect(compareVerticalReferences(
      { verticalEpsg: 5703, verticalDatum: 'NAVD88 local adjustment' },
      { verticalEpsg: 5703, verticalDatum: 'NAVD88' },
    )).toBe('unconfirmed');
  });
});

describe('a scan whose vertical name and code disagree', () => {
  const good = wkt('EGM96 height', 5773);
  const mixed = wkt('EGM96 height', 3855);

  it.each([['After', good, mixed], ['Before', mixed, good], ['Before', mixed, mixed]] as const)(
    'is refused, naming the %s scan', (which, a, b) => {
      const r = compare(a, b);
      expect(r.verdict).toBe('refused');
      expect(r.suggested).toBe(false);
      expect(r.text).toContain(`in the ${which} scan the vertical CRS is named "EGM96 height" but its code is EPSG:3855`);
    });

  it.each([32614, 32613])('is refused after a horizontal override to EPSG:%i', (epsg) => {
    const svc = new CrsService(memoryPort());
    const [a, b] = [epoch('a.las', good, 0), epoch('b.las', mixed, 0.38)];
    for (const e of [a, b]) {
      const detected = e.metadata.crs;
      svc.resolveForScan({ name: e.name, detected, source: 'las-vlr', identity: datasetIdentity(e) });
      svc.setOverride({ override: { epsg, kind: 'projected' }, detected, source: 'user-override' });
    }
    // Both overrides are in force, so the refusal is not a horizontal one.
    const p = prepareEpochFrames(svc, a, b);
    expect([p.ctxA.epsg, p.ctxB.epsg]).toEqual([epsg, epsg]);
    const r = compare(good, mixed, svc);
    expect(r.verdict).toBe('refused');
    expect(r.text).toContain('its code is EPSG:3855');
  });
});

describe('the summary of a pair with no confirmed frame', () => {
  const grid = (over: Partial<DtmGrid>): DtmGrid => ({
    z: Float32Array.of(1, 1, 1, 1), coverage: Uint8Array.of(2, 2, 2, 2),
    cols: 2, rows: 2, cellSizeM: 1, originH1: 0, originH2: 0, crs: null, verticalDatum: null, ...over,
  } as DtmGrid);

  it('says no difference raster is given and what both scans must state', () => {
    const [head] = summarizeChange(compareDtms(grid({}), grid({})));
    expect(head).toContain('cannot be confirmed to share a frame');
    expect(head).toContain('no cut/fill volume, elevation difference or difference raster is given');
    expect(head).toContain('the same CRS and the same vertical datum');
    expect(head).not.toMatch(/still available/);
  });

  it('reads the vertical code of a grid before its label', () => {
    const a = { crs: 'EPSG:32614', verticalDatum: 'NAVD88', verticalEpsg: 5703 };
    expect(compareDtms(grid(a), grid({ ...a, verticalDatum: 'NAVD88 height' })).coregistered).toBe(true);
    expect(compareDtms(grid({ ...a, verticalDatum: 'height' }), grid({ ...a, verticalDatum: 'height', verticalEpsg: 3855 })).frameIncompatible).toBe(true);
  });
});
