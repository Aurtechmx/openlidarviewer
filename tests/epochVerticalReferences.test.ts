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
import { VERTICAL_EPSG_RANGES } from '../src/convert/epsgCrsKindTable';
import { CrsService, datasetIdentity } from '../src/geo/CrsService';
import { compareSpatialFrames, compareVerticalReferences } from '../src/geo/frameCompatibility';
import { EPSG_VERTICAL_NAMES } from '../src/geo/epsgVerticalNameTable';
import { verticalCodeOfName, verticalDatumFamily } from '../src/geo/height';
import { DEPTH_AXIS_REFUSAL, spatialContextFrom, verticalMetresPerUnit } from '../src/geo/SpatialContext';
import { crsFromGeoTiff, crsFromProjectionRecords, crsFromWkt, type CrsInfo } from '../src/io/crs';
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

/** GeoKey records for UTM 14N with a vertical code and citation, either of them optional. */
function keyRecords(code: number | null, citation = '') {
  const entries = [[1024, 0, 1, 1], [3072, 0, 1, 32614], [3076, 0, 1, 9001]];
  if (code !== null) entries.push([4096, 0, 1, code]);
  if (citation) entries.push([4097, 34737, citation.length + 1, 0]);
  const u16 = new Uint16Array([1, 1, 0, entries.length, ...entries.flat()]);
  return { geokeys: new Uint8Array(u16.buffer), geoAscii: citation ? new TextEncoder().encode(`${citation}|`) : null };
}

/** UTM 14N from GeoKeys with a vertical code and an optional vertical citation. */
function keys(code: number | null, citation = ''): CrsInfo {
  const { geokeys, geoAscii } = keyRecords(code, citation);
  return crsFromGeoTiff(geokeys, geoAscii, null);
}

/** A LAS 1.4 file that holds a WKT record and GeoKeys: horizontal WKT, or one with this vertical name and code. */
function both(vertical: readonly [string, number | null] | null, code: number | null, citation = ''): CrsInfo {
  const horizontal = wktForEpsg(32614)!;
  const authority = vertical?.[1] == null ? '' : `,AUTHORITY["EPSG","${vertical[1]}"]`;
  const text = vertical ? `COMPD_CS["c",${horizontal},VERT_CS["${vertical[0]}",VERT_DATUM["d",2005],UNIT["metre",1],AXIS["Up",UP]${authority}]]` : horizontal;
  return crsFromProjectionRecords({ wkt: text, wktFromEvlr: false, geoDouble: null, geokeysFromEvlr: false, ...keyRecords(code, citation) })!;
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
    ['an Esri name', keys(5703), wkt('NAVD_1988', 5703)],
    ['the datum name spelled out', keys(5703), wkt('North American Vertical Datum of 1988', 5703)],
    ['a generic label', wkt('height', 5703), keys(5703)],
    ['the EGM96 datum code and its CRS', wkt('EGM96 geoid', 5171), wkt('EGM96 height', 5773)],
    ['EGM2008 named as a geoid and as a height', wkt('EGM2008 geoid', 3855), wkt('EGM2008 height', 3855)],
    ['EGM2008 named in full', wkt('Earth Gravitational Model 2008', 3855), keys(3855)],
    ['two spellings of the US survey foot', wkt('NAVD88 height (ftUS)', 6360, FT_US), wkt('NAVD88 height (US survey foot)', 6360, FT_US)],
    ['a geoid beside two spellings of the US survey foot', wkt('NAVD88 height - Geoid18 (ftUS)', 6360, FT_US), wkt('NAVD88 height - Geoid18 (US survey feet)', 6360, FT_US)],
    ['a CRS name and its datum name outside the short table', wkt('NAP height', 5709), wkt('Normaal Amsterdams Peil', 5709)],
    ['a year only the EPSG datum name has', wkt('Piraeus height', 5716), wkt('Piraeus Harbour 1986', 5716)],
    ['a name that states a year, and GeoKeys', keys(5613), wkt('RH2000 height', 5613)],
    ['the word derived in the EPSG datum name', wkt('COH88 2025 (NAVD88) height', 10918), wkt('Derived California Orthometric Heights of 1988 epoch 2025', 10918)],
    ['one AUSGeoid with a two and a four digit year', wkt('AHD height (AUSGeoid09)', 5711), wkt('AHD height - AUSGeoid2009', 5711)],
    ['the geoid model the CRS name itself has', keys(6647), wkt('CGVD2013 (CGG2013)', 6647)],
    ['a horizontal datum in the vertical label', keys(5703, 'NAVD88 height, NAD83(2011) UTM'), wkt('NAVD88 height', 5703)],
    ['a horizontal datum and epoch in the vertical label', keys(5703, 'NAVD88 height, NAD83(2011) epoch 2010.00'), wkt('NAVD88 height', 5703)],
    ['the geoid model of the code in an Esri name', keys(9245), wkt('CGVD2013_CGG2013a_height', 9245)],
    ['WGS 84 ellipsoidal height by its EPSG and GeoTIFF codes', wkt('height', 4979), wkt('WGS 84 ellipsoid', 5030)],
    ['the Yellow Sea 1956 datum code', wkt('Yellow Sea', 5104), keys(5736)],
    ['the Caspian datum code', keys(5106), wkt('Caspian height', 5611)],
    ['a later EPSG name of the code, and GeoKeys', keys(5941), wkt('NN2000:2018 height', 5941)],
    ['a later and an earlier EPSG name', wkt('NN2000 height', 5941), wkt('NN2000:2018 height', 5941)],
    ['a later EPSG name and an Esri name', wkt('NN2000_height', 5941), wkt('NN2000:2018 height', 5941)],
    ['a later EPSG name in a citation', keys(5941, 'NN2000 height'), keys(5941, 'NN2000:2018 height')],
    ['a year only the Esri name has', keys(5725), wkt('Fahud_Height_Datum_1993', 5725)],
    ['NAD 1983 in the vertical label', keys(5703, 'NAD_1983_2011_UTM_Zone_14N + NAVD88 height'), wkt('NAVD88 height', 5703)],
    ['an Esri name without a code', keys(5703), wkt('NAVD_1988', null)],
    ['EPSG names without a code: AHD', keys(5711), wkt('AHD height', null)],
    ['EPSG names without a code: NN2000', keys(5941), wkt('NN2000 height', null)],
    ['EPSG names without a code: RH2000', keys(5613), wkt('RH2000 height', null)],
    ['EPSG names without a code: DHHN2016', keys(7837), wkt('DHHN2016 height', null)],
    ['a citation without a code', keys(null, 'AHD height'), keys(5711)],
    ['a code newer than the EPSG table, in two spellings', wkt('JGD2024 (vertical) height', 11317), keys(11317)],
    ['a WKT name without a code beside GeoKeys with one', both(['Baltic 1957 height', null], 8357), keys(8357)],
    ['a WKT name known only in part beside GeoKeys with a code', both(['Baltic datum', null], 8357), keys(8357)],
    ['the first part of an EPSG name', wkt('Baltic', 8357), keys(8357)],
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

describe('codes that are not both vertical CRSs', () => {
  it.each([
    ['WGS 84 3D and NAVD88', 4979, 5703],
    ['the GeoTIFF WGS 84 ellipsoid and NAVD88', 5030, 5703],
    ['two GeoTIFF ellipsoids', 5019, 5030],
  ])('are refused under one label: %s', (_label, x, y) => {
    for (const [p, q] of [[x, y], [y, x]]) {
      const r = compare(wkt('height', p), wkt('height', q));
      expect(r.verdict).toBe('refused');
      expect(r.suggested).toBe(false);
      expect(r.text).toContain('the vertical references differ');
    }
  });

  it('are unconfirmed when one names no vertical reference, with the code in the reason', () => {
    for (const [p, q] of [[32614, 5703], [5703, 32614]]) {
      const r = compare(wkt('height', p), wkt('height', q));
      expect(r.verdict).toBe('unconfirmed');
      expect(r.suggested).toBe(false);
      expect(r.text).toContain('EPSG:32614 is not a vertical CRS code');
      expect(r.text).not.toMatch(FIGURES);
    }
  });

  it('a generic label beside no code is not matched to the same label beside one', () => {
    for (const [a, b] of [[wkt('height', null), wkt('height', 5703)], [wkt('height', 5703), wkt('height', null)]]) {
      const r = compare(a, b);
      expect(r.verdict).toBe('unconfirmed');
      expect(r.suggested).toBe(false);
      expect(r.text).toContain('"height" names no datum');
    }
  });
});

describe('geoid models on one datum', () => {
  it.each([
    ['AUSGeoid09 and AUSGeoid2020', 'AHD height (AUSGeoid09)', 'AHD height (AUSGeoid2020)', 5711],
    ['NZGeoid2009 and NZGeoid2016', 'NZVD2016 height (NZGeoid2009)', 'NZVD2016 height (NZGeoid2016)', 7839],
    ['AUSGeoid09 and Geoid09', 'AHD height (AUSGeoid09)', 'AHD height (Geoid09)', 5711],
    ['OSGM02 and OSGM15', 'ODN height (OSGM02)', 'ODN height (OSTN15_OSGM15)', 5701],
    ['RAF18 and RAF20', 'NGF-IGN69 height (RAF18)', 'NGF-IGN69 height (RAF20)', 5720],
    ['CGG2010 and the CGG2013 of the code', 'CGVD2013 (CGG2010) height', 'EPSG:6647', 6647],
    ['EGM96 and EGM2008 under mean sea level', 'MSL height (EGM96)', 'MSL height (EGM2008)', 5714],
  ])('two different models are refused: %s', (_label, x, y, code) => {
    for (const [p, q] of [[x, y], [y, x]]) {
      const r = compare(wkt(p, code), wkt(q, code));
      expect(r.verdict).toBe('refused');
      expect(r.suggested).toBe(false);
      expect(r.text).toContain('the vertical references differ');
    }
  });

  it.each([
    ['AHD height (AUSGeoid2020)', 5711, 'AUSGeoid2020'],
    ['NGF-IGN69 height (RAF20)', 5720, 'RAF20'],
    ['MSL height (EGM96)', 5714, 'EGM96'],
  ])('a model on one side only is unconfirmed, and the reason names it: "%s"', (name, code, model) => {
    for (const [a, b] of [[wkt(name, code), keys(code)], [keys(code), wkt(name, code)]]) {
      const r = compare(a, b);
      expect(r.verdict).toBe('unconfirmed');
      expect(r.suggested).toBe(false);
      expect(r.text).toContain(`only one of them names a geoid model (${model})`);
      expect(r.text).not.toMatch(FIGURES);
    }
  });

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

describe('a label that says more than its code', () => {
  it.each([
    ['NAP height', 'NAP height local adjustment', 5709, 'calls the reference local and adjusted, which EPSG:5709 does not'],
    ['NAVD88 height', 'NAVD88 local adjustment', 5703, 'calls the reference local and adjusted, which EPSG:5703 does not'],
    ['AHD height', 'AHD height, adjusted', 5711, 'calls the reference adjusted, which EPSG:5711 does not'],
    ['AHD height', 'AHD-derived height', 5711, 'calls the reference derived, which EPSG:5711 does not'],
    ['NAVD88 height', 'NAVD88 height adj.', 5703, 'calls the reference adjusted, which EPSG:5703 does not'],
    ['NAP height', 'NAP 2005 height', 5709, 'has a number that the EPSG name of EPSG:5709 does not'],
    ['NAVD88 height', 'NAVD88 height epoch 2022', 5703, 'has a number that the EPSG name of EPSG:5703 does not'],
    ['NAVD88 height', 'NAVD88 height (2004.65)', 5703, 'has a number that the EPSG name of EPSG:5703 does not'],
    ['NAVD88 height', 'NAVD88 (ftUS) zone 14', 5703, 'has a number that the EPSG name of EPSG:5703 does not'],
    ['NAVD88 height', 'NAVD88 height minus 10 m', 5703, 'has a number that the EPSG name of EPSG:5703 does not'],
    ['NAVD88 height', 'NAVD88 height minus 100 m', 5703, 'has a number that the EPSG name of EPSG:5703 does not'],
    ['NAVD88 height', 'NAVD88 height +1000m', 5703, 'has a number that the EPSG name of EPSG:5703 does not'],
    ['NAVD88 height', 'NAVD88 height +3 m', 5703, 'has a number that the EPSG name of EPSG:5703 does not'],
    ['NAVD88 height', 'NAVD88 height + 0.5', 5703, 'has a number that the EPSG name of EPSG:5703 does not'],
    ['MSL height', 'MSL height + 500 ft', 5714, 'has a number that the EPSG name of EPSG:5714 does not'],
    ['NN2000 height', 'NN2000:2025 height', 5941, 'has a number that the EPSG name of EPSG:5941 does not'],
  ])('"%s" and "%s" with one code are unconfirmed', (plain, more, code, cause) => {
    for (const other of [wkt(plain, code), keys(code)]) {
      for (const [a, b] of [[other, wkt(more, code)], [wkt(more, code), other]]) {
        const r = compare(a, b);
        expect(r.verdict).toBe('unconfirmed');
        expect(r.suggested).toBe(false);
        expect(r.text).toContain(`"${more}" ${cause}`);
        expect(r.text).not.toMatch(/geoid model/);
        expect(r.text).not.toMatch(FIGURES);
      }
    }
  });

  it('is not said of a code the EPSG table does not hold', () => {
    const r = compare(wkt('Harbour 2024 height', 11999), wkt('Harbour 2025 height', 11999));
    expect(r.verdict).toBe('unconfirmed');
    expect(r.text).toContain('"Harbour 2024 height" and "Harbour 2025 height" have different numbers');
  });

  it('is kept when the declared unit has its own code', () => {
    expect(compare(wkt('NAVD88 local adjustment', 5703, FT_US), wkt('NAVD88 height (ftUS)', 6360, FT_US)).verdict).toBe('unconfirmed');
  });

  it('is unconfirmed when both names have a number and the numbers differ', () => {
    const [a, b] = [wkt('NAVD88 height + 100 m', 5703), wkt('NAVD88 height + 200 m', 5703)];
    expect(compare(a, b).verdict).toBe('unconfirmed');
    expect(compare(b, a).verdict).toBe('unconfirmed');
  });

  it('is kept from a GeoTIFF citation', () => {
    expect(compare(keys(5703, 'NAVD88 local adjustment'), wkt('NAVD88 height', 5703)).verdict).toBe('unconfirmed');
  });
});

describe('an Esri vertical CRS, whose axis is a Direction parameter', () => {
  const esri = (name: string, direction: number): CrsInfo => crsFromWkt(
    `COMPD_CS["c",${wktForEpsg(32614)!},VERTCS["${name}",VDATUM["d"],PARAMETER["Vertical_Shift",0.0],PARAMETER["Direction",${direction.toFixed(1)}],UNIT["Meter",1.0]]]`);

  it.each([['Caspian', 'Caspian_height'], ['KOC_Well_Datum', 'KOC_WD_height']])('refuses the depths of %s, alone or beside %s', (down, up) => {
    const [depth, height] = [esri(down, -1), esri(up, 1)];
    for (const [a, b] of [[depth, height], [height, depth], [depth, depth]]) {
      const r = compare(a, b);
      expect(r.verdict).toBe('refused');
      expect(r.suggested).toBe(false);
      expect(r.text).toContain(DEPTH_AXIS_REFUSAL);
    }
    expect(compare(height, height).verdict).not.toBe('refused');
  });

  it('gives no height code to an axis that points down', () => {
    expect(esri('Caspian', 1).verticalEpsg).toBe(5611);
    expect(esri('Caspian', -1).verticalEpsg).toBeUndefined();
    expect(esri('NAVD_1988', 1).verticalEpsg).toBe(5703);
  });
});

describe('every vertical CRS code of the EPSG dataset', () => {
  const codes: number[] = [];
  for (let i = 0; i < VERTICAL_EPSG_RANGES.length; i += 2) {
    for (let c = VERTICAL_EPSG_RANGES[i]; c <= VERTICAL_EPSG_RANGES[i + 1]; c++) codes.push(c);
  }

  it('agrees with itself, and with another code only on one datum', () => {
    expect(codes).toHaveLength(299);
    for (const a of codes) {
      for (const b of codes) {
        const want = verticalDatumFamily(a) === verticalDatumFamily(b) ? 'same' : 'different';
        const got = compareVerticalReferences({ verticalEpsg: a, verticalDatum: 'height' }, { verticalEpsg: b, verticalDatum: 'height' });
        if (got !== want) expect(`${a} ${b} ${got}`).toBe(want);
      }
    }
  });
});

describe('a code read from the name alone', () => {
  it('does not stand for the datum when the name says more', () => {
    for (const [a, b] of [[wkt('NAVD88 surface model', null), keys(5703)], [keys(5703), wkt('NAVD88 surface model', null)]]) {
      const r = compare(a, b);
      expect(r.verdict).toBe('unconfirmed');
      expect(r.suggested).toBe(false);
      expect(r.text).toContain('EPSG:5703 was read from the name "NAVD88 surface model", which the file gives no code for');
      expect(r.text).not.toMatch(FIGURES);
    }
  });

  it('compares when the name is the datum', () => {
    expect(compare(wkt('NAVD88 height', null), keys(5703)).verdict).toBe('compared');
    expect(compare(wkt('NAVD88 height (US survey foot)', null, FT_US), wkt('NAVD88 height (ftUS)', 6360, FT_US)).verdict).toBe('compared');
  });

  it('is the code of the EPSG name', () => {
    expect(compare(wkt('Baltic 1957 height', null), wkt('Baltic 1957 height', 8357)).verdict).toBe('compared');
    expect(compare(wkt('Baltic 1957 height', null), wkt('Baltic 1977 height', 5705)).verdict).toBe('refused');
    expect(compare(wkt('NAP height', null), keys(5703)).verdict).toBe('refused');
  });

  it.each([
    ['Harbour datum', 5703, '"Harbour datum" has no EPSG code in the file, and the name does not identify one'],
    ['AHD height, Queensland grid', 5711, '"AHD height, Queensland grid" has no EPSG code in the file, and the name does not identify one'],
    ['Newlyn datum surface', 5711, 'EPSG:5701 was read from the name "Newlyn datum surface", which the file gives no code for'],
  ])('"%s" is not called different from %i', (name, code, cause) => {
    for (const [a, b] of [[wkt(name, null), keys(code)], [keys(code), wkt(name, null)]]) {
      const r = compare(a, b);
      expect(r.verdict).toBe('unconfirmed');
      expect(r.suggested).toBe(false);
      expect(r.text).toContain(cause);
      expect(r.text).not.toMatch(/references differ|datum differs/);
      expect(r.text).not.toMatch(FIGURES);
    }
  });

  it('leaves one name with a declared code of another datum unconfirmed', () => {
    const name = 'NAVD88 surface model';
    for (const [a, b] of [[wkt(name, null), wkt(name, 6647)], [wkt(name, 6647), wkt(name, null)]]) {
      const r = compare(a, b);
      expect(r.verdict).toBe('unconfirmed');
      expect(r.suggested).toBe(false);
      expect(r.text).not.toMatch(FIGURES);
    }
  });

  it('is checked through a horizontal override', () => {
    const svc = new CrsService(memoryPort());
    const loose = wkt('NAVD88 surface model', null);
    const e = epoch('a.las', loose, 0);
    svc.resolveForScan({ name: e.name, detected: loose, source: 'las-vlr', identity: datasetIdentity(e) });
    svc.setOverride({ override: { epsg: 32614, kind: 'projected' }, detected: loose, source: 'user-override' });
    expect(compare(loose, keys(5703), svc).verdict).toBe('unconfirmed');
  });
});

describe('a vertical CRS named as a depth', () => {
  it.each([['NAVD88 depth', 5703], ['NAVD88_depth', 5703], ['Caspian depth', 5706]])(
    '"%s" with %i and no axis is refused as positive down', (name, code) => {
      const crs = crsFromWkt(`COMPD_CS["c",${wktForEpsg(32614)!},VERT_CS["${name}",VERT_DATUM["d",2005],UNIT["metre",1],AUTHORITY["EPSG","${code}"]]]`);
      for (const [a, b] of [[crs, keys(5703)], [keys(5703), crs], [crs, crs]]) {
        const r = compare(a, b);
        expect(r.verdict).toBe('refused');
        expect(r.suggested).toBe(false);
        expect(r.text).toContain(DEPTH_AXIS_REFUSAL);
      }
    });
});

describe('a depth code in GeoKeys', () => {
  it.each([5706, 5866, 5861, 7976, 8378])('%i is refused as positive down', (code) => {
    for (const crs of [keys(code), both(null, code)]) {
      const r = compare(crs, crs);
      expect(r.verdict).toBe('refused');
      expect(r.suggested).toBe(false);
      expect(r.text).toContain(DEPTH_AXIS_REFUSAL);
    }
  });

  it('is refused by its citation when the keys give no code', () => {
    for (const crs of [keys(null, 'MLLW depth'), both(null, null, 'MLLW depth')]) {
      expect(compare(crs, crs).text).toContain(DEPTH_AXIS_REFUSAL);
    }
  });
});

describe('a WKT and GeoKeys in one file', () => {
  it('keep the geoid model of a citation without a vertical code', () => {
    const wktNavd: [string, number] = ['NAVD88 height', 5703];
    const r = compare(both(wktNavd, null, 'NAVD88 - Geoid12B'), both(wktNavd, null, 'NAVD88 - Geoid18'));
    expect(r.verdict).toBe('refused');
    expect(r.text).toMatch(/Geoid12B.* vs .*Geoid18/);
  });

  it('keep the qualifying word of the citation', () => {
    for (const code of [5703, null]) {
      const local = both(['NAVD88 height', 5703], code, 'NAVD88 local adjustment');
      for (const [a, b] of [[local, keys(5703)], [keys(5703), local]]) {
        const r = compare(a, b);
        expect(r.verdict).toBe('unconfirmed');
        expect(r.suggested).toBe(false);
        expect(r.text).toContain('calls the reference local and adjusted');
      }
    }
  });

  it('take the declared code before one read from the WKT name', () => {
    const crs = both(['Baltic datum', null], 8357);
    expect([crs.verticalEpsg, crs.verticalEpsgFromName, crs.verticalReferenceConflict]).toEqual([8357, undefined, undefined]);
    expect(both(['NAVD88 height', 5703], 3855).verticalEpsg).toBe(5703);
  });
});

describe('the frame verdict and the grid notes give one reason', () => {
  it.each([
    ['one geoid model', wkt('NAVD88 height - Geoid12B (m)', 5703), keys(5703)],
    ['a local label', wkt('NAP height local adjustment', 5709), wkt('NAP height', 5709)],
    ['a non-vertical code', wkt('height', 32614), wkt('height', 5703)],
  ])('%s', (_label, a, b) => {
    const note = compareSpatialFrames(spatialContextFrom(a), spatialContextFrom(b)).notes.find((n) => n.includes('not confirmed to be the same'))!;
    const cause = /\): (.*), so the elevation comparison is unverified\.$/.exec(note)![1];
    expect(compare(a, b).text).toContain(`${cause}.`);
  });
});

describe('a scan whose vertical name and code disagree', () => {
  it.each([
    ['EGM96 height', 5103], ['NAVD88 height', 5171], ['NAVD88 height', 5030], ['ODN height (OSGM15)', 5703],
  ])('is refused for "%s" with %i', (name, code) => {
    const bad = wkt(name, code);
    const fine = wkt(name, null);
    expect(compare(fine, bad).text).toContain(`in the After scan the vertical CRS is named "${name}" but its code is EPSG:${code}`);
    expect(compare(bad, fine).text).toContain(`in the Before scan the vertical CRS is named "${name}" but its code is EPSG:${code}`);
  });

  it('is never the same as a plain code, for any EPSG name of another datum', () => {
    for (const code of [5703, 5711, 5709, 5773, 3855]) {
      for (const entry of EPSG_VERTICAL_NAMES.split(/\s/)) {
        const [epsg, names] = entry.split(':');
        for (const name of names.split(',')) {
          if (verticalCodeOfName(name) === code || verticalDatumFamily(Number(epsg)) === code) continue;
          const [named, plain] = [{ verticalEpsg: code, verticalDatum: name }, { verticalEpsg: code }];
          expect(compareVerticalReferences(named, plain), `${name} ${code}`).not.toBe('same');
          expect(compareVerticalReferences(plain, named), `${name} ${code}`).not.toBe('same');
          expect(keys(code, name).verticalReferenceConflict, `${name} ${code}`).toBeDefined();
        }
      }
    }
  });

  it('is refused for a GeoTIFF citation and code', () => {
    const r = compare(keys(3855, 'EGM96 height'), keys(3855));
    expect(r.verdict).toBe('refused');
    expect(r.text).toContain('in the Before scan the vertical CRS is named "EGM96 height" but its code is EPSG:3855');
  });

  it.each([
    ['NAP height', 5703], ['AHD height', 5703], ['MLLW', 5703], ['Normaal Amsterdams Peil', 5703], ['NN2000:2018 height', 5703],
    ['NAVD_1988', 5711], ['Baltic 1957 height', 5705], ['EVRF2000 height', 5621], ['NAP height (m)', 5773], ['NAP height', 5103],
    ['ETRS89 / UTM zone 14N + NAP height', 5703], ['Baltic', 5703], ['INAGeoid2020 v2 height', 9471],
  ])('is refused for the EPSG name of another datum: "%s" with %i', (name, code) => {
    const plain = keys(code);
    for (const bad of [wkt(name, code), keys(code, name)]) {
      for (const [a, b, which] of [[plain, bad, 'After'], [bad, plain, 'Before']] as const) {
        const r = compare(a, b);
        expect(r.verdict).toBe('refused');
        expect(r.suggested).toBe(false);
        expect(r.text).toContain(`in the ${which} scan the vertical CRS is named "${name}" but its code is EPSG:${code}`);
      }
    }
    expect(compareVerticalReferences({ verticalEpsg: code, verticalDatum: name }, { verticalEpsg: code })).toBe('unconfirmed');
  });

  it.each([
    ['a horizontal WKT', null, 3855, 'EGM96 height'],
    ['a horizontal WKT and NAVD88 keys', null, 5703, 'EGM96 height'],
    ['a horizontal WKT and a depth name', null, 5703, 'NAVD88 depth'],
    ['a WKT with the same code', ['NAVD88 height', 5703], 5703, 'EGM96 height'],
  ] as const)('is refused for GeoKeys beside %s', (_label, vertical, code, citation) => {
    const bad = both(vertical, code, citation);
    for (const [a, b] of [[bad, keys(code)], [keys(code), bad]]) {
      const r = compare(a, b);
      expect(r.verdict).toBe('refused');
      expect(r.suggested).toBe(false);
      expect(r.text).not.toMatch(FIGURES);
    }
    expect(bad.verticalReferenceConflict).toContain(`"${citation}" but its code is EPSG:${code}`);
  });

  it('is refused for a WKT name without a code beside GeoKeys for another datum', () => {
    const r = compare(both(['NAP height', null], 5703), keys(5703));
    expect(r.verdict).toBe('refused');
    expect(r.text).toContain('is named "NAP height" but its code is EPSG:5703');
  });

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
