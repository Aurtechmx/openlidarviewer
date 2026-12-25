/**
 * The .prj beside an Esri ASCII Grid: a projected system with a vertical one
 * after it, and the same system stated as an EPSG code on the other side.
 */
import { describe, expect, it } from 'vitest';
import { compareProjectedDefinitions, crsFromPrj } from '../src/io/esriPrj';
import { compoundWkt, wktForEpsg } from '../src/io/epsgWkt';
import { CALIFORNIA_3, NAVD88, UTM_13N, vertical } from './helpers/esriWkt';

const read = (text: string) => {
  const r = crsFromPrj(text);
  if ('refusal' in r) throw new Error(r.refusal);
  return r;
};

describe('a .prj with a vertical system after the projected one', () => {
  it('states the height reference and its unit', () => {
    expect(read(`${UTM_13N},${NAVD88}`)).toMatchObject({ name: 'WGS_1984_UTM_Zone_13N', linearUnit: 'metre', verticalEpsg: 5703, verticalUnitToMetres: 1 });
    expect(read(`${UTM_13N} ,\r\n ${vertical('NAVD88_height_(ftUS)', { unit: '"US survey foot",0.304800609601219' })}\r\n`)).toMatchObject({ verticalEpsg: 5703, verticalLinearUnit: 'us-survey-foot' });
    expect(read(`${UTM_13N},${vertical('NAVD_1988', { direction: -1 })}`).verticalAxisDown).toBe(true);
  });
  it('reads a vertical system and two metadata nodes', () => {
    expect(read(`${UTM_13N},METADATA["a",1],${NAVD88},METADATA["b",2]`)).toMatchObject({ verticalEpsg: 5703 });
  });
  it('states none when there is none, and passes any other WKT on', () => {
    expect(read(UTM_13N).verticalDatum).toBeUndefined();
    expect(read(`${UTM_13N},METADATA["Colorado",-109.0,36.0,-102.0,42.0,0.0,0.0174532925199433,0.0,1262]`).verticalDatum).toBeUndefined();
    expect(read(compoundWkt(wktForEpsg(32613)!, 5703)!)).toMatchObject({ epsg: 32613, verticalEpsg: 5703 });
    expect(read('nothing').horizontalUnresolved).toBe(true);
  });
  it.each([
    ['a height shift', `${UTM_13N},${vertical('NAVD_1988', { shift: 1.5 })}`, /shifts its heights by 1.5/],
    ['two vertical systems', `${UTM_13N},${NAVD88},${NAVD88}`, /two vertical/],
    ['a vertical system after a compound one', `${compoundWkt(wktForEpsg(32613)!, 5703)!},${NAVD88}`, /two vertical/],
    ['more definitions after the system than a file has', `${UTM_13N}${',METADATA[]'.repeat(9)}`, /cannot be read/],
    ['other text after the system', `${UTM_13N},${UTM_13N}`, /cannot be read/],
    ['a vertical system cut short', `${UTM_13N},${NAVD88.slice(0, -4)}`, /cannot be read/],
  ])('is refused with %s', (_what, text, message) => {
    expect(crsFromPrj(text)).toMatchObject({ refusal: expect.stringMatching(message) });
  });
});

describe('two spellings of one projected system', () => {
  const utm = wktForEpsg(32613)!;
  it('are the same when every value of the definition is', () => {
    expect(compareProjectedDefinitions(utm, UTM_13N)).toBe('same');
    expect(compareProjectedDefinitions(UTM_13N, utm)).toBe('same');
    expect(compareProjectedDefinitions(wktForEpsg(2227)!, CALIFORNIA_3)).toBe('same');
    expect(compareProjectedDefinitions(compoundWkt(utm, 5703)!, UTM_13N)).toBe('same');
  });
  it('differ by a false easting that is more than rounded', () => {
    const moved = (e: string) => compareProjectedDefinitions(wktForEpsg(2227)!, CALIFORNIA_3.replace('6561666.666666666', e));
    expect([moved('6561666.6675'), moved('6561666.668')]).toEqual(['same', 'different']);
  });
  it('differ in the zone, the ellipsoid or a datum known by both names', () => {
    expect(compareProjectedDefinitions(wktForEpsg(32614)!, UTM_13N)).toBe('different');
    expect(compareProjectedDefinitions(wktForEpsg(26913)!, UTM_13N)).toBe('different');
    // NAD83(2011) and NAD83 share every other value.
    expect(compareProjectedDefinitions(wktForEpsg(6420)!, CALIFORNIA_3)).toBe('different');
  });
  it('are not proven either way by a datum, a method or a layout that is not known', () => {
    expect(compareProjectedDefinitions(utm, UTM_13N.replace('D_WGS_1984', 'D_Local_1984'))).toBe('unproven');
    expect(compareProjectedDefinitions(utm, UTM_13N.replace('Transverse_Mercator', 'Cassini'))).toBe('unproven');
    expect(compareProjectedDefinitions(utm, UTM_13N.replace('PARAMETER["Scale_Factor",0.9996],', ''))).toBe('unproven');
    expect(compareProjectedDefinitions(utm, UTM_13N.replace('"Greenwich",0.0', '"Paris",2.33722917'))).toBe('unproven');
    expect(compareProjectedDefinitions(utm, '')).toBe('unproven');
  });
});
