/**
 * landXmlCheckpoints.test.ts: the survey points read from a LandXML 1.2 file,
 * the points kept with a reason, and the files refused as a whole.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { LANDXML_LIMITS, landXmlSizeRefusal, MAX_LANDXML_BYTES, readLandXml, scanLandXml, strictDecimal, type LandXmlRead, type LandXmlSurvey } from '../src/validation/landXmlCheckpoints';
import { MAX_CHECKPOINT_ROWS } from '../src/validation/checkpointCsv';
import { landXml, LANDXML_12, METRE_UNITS, TWO_POINTS, xmlBytes } from './helpers/landXml';

const never = new AbortController().signal;
const attributes = (count: number, value: string): string => Array.from({ length: count }, (_, i) => `a${i}="${value}"`).join(' ');
const read = (xml: string): Promise<LandXmlRead> => readLandXml(xmlBytes(xml), never);
async function survey(xml: string): Promise<LandXmlSurvey> {
  const r = await read(xml);
  if (r.state !== 'ready') throw new Error(JSON.stringify(r));
  return r.survey;
}
const refused = async (xml: string): Promise<string> => {
  const r = await read(xml);
  return r.state === 'refused' ? `${r.code} ${r.detail}` : r.state;
};

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('LandXML survey points: what is read', () => {
  it('reads northing, easting and elevation, in that order', async () => {
    const s = await survey(landXml(TWO_POINTS));
    expect(s.points.map((p) => [p.ordinal, p.name, p.northing, p.easting, p.elevation, p.problem])).toEqual([
      [1, 'P17', 3210000.25, 512345.75, 82.125, null],
      [2, 'CTRL1', 3210001.5, 512350, 82.5, null],
    ]);
    expect(s.points[0]).toMatchObject({ written: '3210000.25 512345.75 82.125', description: null, elevationStdError: null });
  });

  it('keeps document order across nested groups, with names and descriptions', async () => {
    const s = await survey(landXml('<CgPoint name="B" desc="iron pin &amp; cap">1 2 3</CgPoint><CgPoints name="inner"><CgPoint name="A">4 5 6</CgPoint></CgPoints><CgPoint desc="  ">7 8 9</CgPoint><CgPoint name=" ">1 1 1</CgPoint>'));
    expect(s.points.map((p) => [p.ordinal, p.name, p.description])).toEqual([[1, 'B', 'iron pin & cap'], [2, 'A', null], [3, null, null], [4, null, null]]);
  });

  it('reads decimal and scientific notation, line breaks and CDATA', async () => {
    const s = await survey(landXml('<CgPoint name="a">3.21000025E6\r\n\t+5.1234575e+05  -.5</CgPoint><CgPoint name="b"><![CDATA[1. 2]]> 3</CgPoint>'));
    expect(s.points.map((p) => [p.northing, p.easting, p.elevation, p.problem])).toEqual([[3210000.25, 512345.75, -0.5, null], [1, 2, 3, null]]);
  });

  it('gives the declared units, coordinate system, zone and standard errors as written', async () => {
    const s = await survey(landXml('<CgPoint name="a" elevationStdError="0.015">1 2 3</CgPoint>',
      '<Units><Imperial linearUnit="USSurveyFoot" elevationUnit="feet"/></Units><CoordinateSystem name="Site" desc="" epsgCode="2263" verticalDatum="NAVD88"><Start>0 0</Start></CoordinateSystem><Project name="Quarry"/><Application name="x"><Author company="y"/></Application>',
    ).replace('<CgPoints>', '<CgPoints zoneNumber="18">'));
    expect(s.units).toEqual([{ system: 'Imperial', linearUnit: 'USSurveyFoot', elevationUnit: 'feet' }]);
    expect(s.coordinateSystems).toEqual([[['name', 'Site'], ['epsgCode', '2263'], ['verticalDatum', 'NAVD88']]]);
    expect(s.zoneNumbers).toEqual(['18']);
    expect(s.points[0]!.elevationStdError).toBe('0.015');
    expect(s.excluded).toEqual([]);
  });

  it('reads a file with no units and no coordinate system', async () => {
    expect(await survey(landXml(TWO_POINTS, ''))).toMatchObject({ units: [], coordinateSystems: [], zoneNumbers: [] });
  });

  it('lists the sections it does not read, with what they hold', async () => {
    const s = await survey(landXml(`${TWO_POINTS}<Feature code="x"/>`, METRE_UNITS,
      '<Surfaces><Surface name="EG"><SourceData><Breaklines><Breakline><PntList3D>1 2 3 4 5 6</PntList3D></Breakline></Breaklines></SourceData></Surface></Surfaces><Alignments><Alignment name="CL"/><Alignment name="CL2"/></Alignments><Survey><CgPoints><CgPoint name="raw">9 9 9</CgPoint></CgPoints></Survey><Survey/>'));
    expect(s.points.map((p) => p.name)).toEqual(['P17', 'CTRL1']);
    expect(s.excluded).toEqual([['Feature', 1], ['Surfaces', 1], ['Surface', 1], ['Breaklines', 1], ['Alignments', 1], ['Alignment', 2], ['Survey', 2], ['CgPoint', 1]]);
  });
});

describe('LandXML survey points: points kept with a reason', () => {
  it.each([
    ['', 'It has no coordinates.'],
    ['5', 'It has one value. A point has northing, easting and elevation.'],
    ['1 2', 'It has no elevation.'],
    ['1 2 3 4', 'It has 4 values. A point has northing, easting and elevation.'],
    ['1,5 2 3', '"1,5" is not a finite decimal number.'],
    ['1 2 3m', '"3m" is not a finite decimal number.'],
    ['0x10 2 3', '"0x10" is not a finite decimal number.'],
    ['1 NaN 3', '"NaN" is not a finite decimal number.'],
    ['1 2 Infinity', '"Infinity" is not a finite decimal number.'],
    ['1 2 1e999', '"1e999" is not a finite decimal number.'],
    ['1 2 1e', '"1e" is not a finite decimal number.'],
    ['1 2 --3', '"--3" is not a finite decimal number.'],
    ['1\u00A02 3', 'It has no elevation.'],
    ['1 2<!-- x --> 3', 'A comment or another element stands between its coordinates.'],
    ['1 2 3<Feature/>4', 'A comment or another element stands between its coordinates.'],
  ])('keeps "%s"', async (text, problem) => {
    const s = await survey(landXml(`<CgPoint name="bad">${text}</CgPoint>${TWO_POINTS}`));
    expect(s.points.map((p) => [p.ordinal, p.name, p.problem])).toEqual([[1, 'bad', problem], [2, 'P17', null], [3, 'CTRL1', null]]);
  });

  it('keeps a point with more text than a point can hold', async () => {
    const digits = (k: number): string => `1.${'0'.repeat(k - 6)} 2 3`;
    const s = await survey(landXml(`<CgPoint name="long">${digits(65_536)}</CgPoint><CgPoint name="over">${digits(65_537)}</CgPoint><CgPoint name="cut">${'1<!---->'.repeat(70_000)}</CgPoint>${TWO_POINTS}`));
    expect(s.points.map((p) => [p.name, p.problem])).toEqual([
      ['long', null], ['over', 'Its text is longer than 65,536 characters.'], ['cut', 'Its text is longer than 65,536 characters.'], ['P17', null], ['CTRL1', null],
    ]);
    expect([s.points[0]!.northing, s.points[1]!.northing, s.points[1]!.written.length]).toEqual([1, NaN, 81]);
  });

  it('keeps the values it could read of a point with no elevation', async () => {
    const [p] = (await survey(landXml('<CgPoint name="flat">10 20</CgPoint>'))).points;
    expect([p!.northing, p!.easting, p!.elevation]).toEqual([10, 20, NaN]);
  });

  it('does not resolve a reference to another point', async () => {
    const s = await survey(landXml(`${TWO_POINTS}<CgPoint name="copy" pntRef="P17"/><CgPoint pntRef="gone">1 2 3</CgPoint>`));
    expect(s.points.slice(2).map((p) => [p.name, p.northing, p.problem])).toEqual([
      ['copy', NaN, 'It refers to the point "P17". References are not resolved.'],
      [null, NaN, 'It refers to the point "gone". References are not resolved.'],
    ]);
  });

  it('keeps both points of one name', async () => {
    const s = await survey(landXml('<CgPoint name="P">1 2 3</CgPoint><CgPoint name="P">1 2</CgPoint>'));
    expect(s.points.map((p) => [p.name, p.problem === null])).toEqual([['P', true], ['P', false]]);
  });

  it('reads numbers whole or not at all', () => {
    for (const [t, v] of [['12.50', 12.5], ['-0', -0], ['1E3', 1000], ['.5', 0.5], ['5.', 5]] as const) expect(strictDecimal(t)).toBe(v);
    for (const t of ['', ' 1', '1 ', '1_0', '1e1.5', '.', '+', '1.2.3', '\u0661', '1f']) expect(strictDecimal(t)).toBeNaN();
  });
});

describe('LandXML survey points: files refused as a whole', () => {
  it.each([
    ['LandXML 1.0', landXml(TWO_POINTS).replaceAll('LandXML-1.2', 'LandXML-1.0'), /^landxml\.namespace The element "LandXML" is in the namespace "http:\/\/www\.landxml\.org\/schema\/LandXML-1\.0"\. Only LandXML 1\.2 is read\.$/],
    ['no namespace', '<LandXML version="1.2"><CgPoints><CgPoint>1 2 3</CgPoint></CgPoints></LandXML>', /^landxml\.namespace The element "LandXML" is in no namespace/],
    ['another version', landXml(TWO_POINTS).replace('version="1.2"', 'version="2.0"'), /^landxml\.version .*"2\.0"/],
    ['another root', `<Points xmlns="${LANDXML_12}"/>`, /^landxml\.namespace The file starts with "Points"/],
    ['an element of another namespace', landXml(`${TWO_POINTS}<v:Extra xmlns:v="urn:vendor"/>`), /^landxml\.namespace The element "Extra" is in the namespace "urn:vendor"/],
    ['an inclusion', landXml(TWO_POINTS, '<xi:include xmlns:xi="http://www.w3.org/2001/XInclude" href="http://127.0.0.1/more.xml"/>'), /^landxml\.namespace The element "include"/],
    ['an external link', landXml(`<CgPoint name="a" xmlns:l="http://www.w3.org/1999/xlink" l:href="http://127.0.0.1/">1 2 3</CgPoint>`), /^landxml\.namespace "CgPoint" has an attribute of the namespace/],
    ['no points', landXml('', METRE_UNITS, '<Surfaces/><Alignments/>'), /^landxml\.empty The file has no survey points \(CgPoint in CgPoints\)\. It has these sections, which are not read: Surfaces, Alignments\.$/],
    ['a file that is no XML', 'id,x,y,z\nP17,1,2,3\n', /^xml\.malformed/],
    ['a cut file', landXml(TWO_POINTS).slice(0, -20), /^xml\.malformed Line \d+/],
    ['an entity expansion', landXml('<CgPoint name="a">&e;</CgPoint>').replace('<LandXML', '<!DOCTYPE LandXML [<!ENTITY d "1 "><!ENTITY e "&d;&d;&d;">]><LandXML'), /^xml\.dtd/],
    ['an external DTD', landXml(TWO_POINTS).replace('<LandXML', '<!DOCTYPE LandXML SYSTEM "http://127.0.0.1/LandXML.dtd"><LandXML'), /^xml\.dtd/],
    ['deep nesting', landXml(TWO_POINTS, `<Survey>${'<a>'.repeat(40)}${'</a>'.repeat(40)}</Survey>`), /^xml\.limit .*deeper than 32 levels/],
    ['a huge attribute', landXml(`<CgPoint name="${'n'.repeat(LANDXML_LIMITS.attributeChars + 1)}">1 2 3</CgPoint>`), /^xml\.limit .*longer than 65,536 characters/],
    ['many attributes', landXml(`<CgPoint ${attributes(65, '')}>1 2 3</CgPoint>`), /^xml\.limit .*more than 64 attributes/],
    ['another encoding', landXml(TWO_POINTS).replace('UTF-8', 'windows-1252'), /^xml\.encoding/],
  ])('refuses %s', async (_what, xml, why) => {
    expect(await refused(xml)).toMatch(why);
  });

  it('reads nesting of 32 levels', async () => {
    const at = (k: number): string => landXml(TWO_POINTS, `<Survey>${'<a>'.repeat(k)}${'</a>'.repeat(k)}</Survey>`);
    expect(await refused(at(30))).toBe('ready');
    expect(await refused(at(31))).toMatch(/^xml\.limit/);
  });

  it('refuses Latin-1 bytes in a file that states UTF-8', async () => {
    const [a, b] = landXml('<CgPoint name="@">1 2 3</CgPoint>').split('@');
    expect(await readLandXml(Uint8Array.from([...xmlBytes(a!), 0xe9, ...xmlBytes(b!)]), never)).toMatchObject({ state: 'refused', code: 'xml.encoding' });
  });

  it('reads the row limit and refuses one row over it', async () => {
    expect(MAX_CHECKPOINT_ROWS).toBe(100_000);
    const rows = (k: number): string => landXml('<CgPoint name="p">1 2 3</CgPoint>\n'.repeat(k));
    expect((await survey(rows(100_000))).points).toHaveLength(100_000);
    expect(await refused(rows(100_001))).toBe('landxml.rows The file has more than 100,000 survey points.');
    // A point that cannot be read counts toward the limit.
    expect(await refused(landXml('<CgPoint name="p">1 2</CgPoint>\n'.repeat(100_001)))).toMatch(/^landxml\.rows/);
  });

  it('reads 16 MiB and refuses one byte more before it is decoded', async () => {
    expect(MAX_LANDXML_BYTES).toBe(16_777_216);
    expect(landXmlSizeRefusal(MAX_LANDXML_BYTES)).toBeNull();
    const full = new Uint8Array(MAX_LANDXML_BYTES + 1).fill(0x20);
    full.set(xmlBytes(landXml(TWO_POINTS)));
    expect((await readLandXml(full.subarray(0, MAX_LANDXML_BYTES), never)).state).toBe('ready');
    const decode = vi.spyOn(TextDecoder.prototype, 'decode');
    expect(await readLandXml(full, never)).toEqual({ state: 'refused', code: 'landxml.size', detail: 'The file is 16.1 MiB. Files up to 16 MiB are read.' });
    expect(decode).not.toHaveBeenCalled();
    decode.mockRestore();
  });
});

describe('LandXML survey points: cancelling and the network', () => {
  const large = landXml('<CgPoint name="p">3210000.25 512345.75 82.125</CgPoint>\n'.repeat(60_000));

  it('stops before it starts when already cancelled', async () => {
    const stop = new AbortController();
    stop.abort();
    expect(await readLandXml(xmlBytes(landXml(TWO_POINTS)), stop.signal)).toEqual({ state: 'cancelled' });
  });

  it('gives the page time while it reads, and stops at the next pause', async () => {
    // Every look at the clock is 100 ms on, so each piece of the file is followed by a pause.
    let now = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => (now += 100));
    const pauses = vi.spyOn(globalThis, 'setTimeout');
    const stop = new AbortController();
    const reading = readLandXml(xmlBytes(large), stop.signal);
    expect(pauses).toHaveBeenCalledTimes(1);
    stop.abort();
    expect(await reading).toEqual({ state: 'cancelled' });
    expect(pauses).toHaveBeenCalledTimes(1);
    pauses.mockRestore();
    clock.mockRestore();
  });

  it('pauses before twice 65,536 characters are read, in any kind of content', () => {
    const pausesOf = (xml: string): number => {
      const scan = scanLandXml(xml);
      let steps = 0;
      while (!scan.next().done) steps++;
      return steps;
    };
    const least = (xml: string): number => Math.floor(xml.length / 131_072);
    const one = 1024 * 1024;
    const p = '<CgPoint name="a">1 2 3</CgPoint>';
    for (const xml of [
      large,
      landXml(p, '', `<Surfaces>${'&amp;'.repeat(one / 5)}</Surfaces>`),
      landXml(p, '', `<Surfaces><![CDATA[${'x'.repeat(one)}]]></Surfaces>`),
      landXml(p, '', `<Surfaces>${'\r'.repeat(one)}</Surfaces>`),
      landXml(`<CgPoint name="a">${'1 '.repeat(one / 2)}</CgPoint>`),
      landXml(`<CgPoint name="a" ${attributes(60, '&lt;'.repeat(16_000))}>1 2 3</CgPoint>`),
    ]) expect(pausesOf(xml)).toBeGreaterThanOrEqual(least(xml));
  });

  it('stops inside one long run of text', async () => {
    let now = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => (now += 100));
    const stop = new AbortController();
    const reading = readLandXml(xmlBytes(landXml(TWO_POINTS, '', `<Surfaces>${'&amp;'.repeat(400_000)}</Surfaces>`)), stop.signal);
    setTimeout(() => { stop.abort(); }, 0);
    expect(await reading).toEqual({ state: 'cancelled' });
    // The two million characters are 30 stretches; it stopped at one of the first.
    expect(now).toBeLessThan(1000);
    clock.mockRestore();
  });

  it('makes no request, for the addresses a file names included', async () => {
    const calls: string[] = [];
    const trap = (name: string) => class { constructor(url: unknown) { calls.push(`${name} ${String(url)}`); } };
    vi.stubGlobal('fetch', (u: unknown) => { calls.push(String(u)); return Promise.reject(new Error('no network')); });
    for (const k of ['XMLHttpRequest', 'WebSocket', 'EventSource', 'Worker', 'Image']) vi.stubGlobal(k, trap(k));
    await survey(landXml(TWO_POINTS));
    await refused(landXml(TWO_POINTS).replace('<LandXML', '<!DOCTYPE LandXML SYSTEM "http://127.0.0.1/LandXML.dtd"><LandXML'));
    expect(calls).toEqual([]);
  });
});
