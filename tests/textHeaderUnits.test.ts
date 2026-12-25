/**
 * textHeaderUnits.test.ts: the units a point list header states.
 *
 * Column names, the horizontal and vertical codes and the unit lines are
 * checked against each other, and two units for one value refuse the load. The
 * unit of local coordinates survives an XYZ or ASC export as a
 * `# horizontal-unit:` line, which is a unit only and no georeference.
 */
import { describe, expect, it } from 'vitest';
import { loadXyz } from '../src/io/loadXyz';
import { convertCloud } from '../src/convert/convertCloud';
import { xyzCrsHeaderLines, xyzCrsOf } from '../src/convert/writeAscii';
import { horizontalUnitComment, readHorizontalUnitComment } from '../src/io/textVerticalUnit';
import { formatSpecificationCrs, resolvedFromCrsInfo } from '../src/geo/CoordinateTypes';
import { LOCAL_UNIT_NAMES, type LocalLinearUnit } from '../src/geo/CrsOverrideStore';
import { hasHorizontalCrs } from '../src/geo/frame/layerUpFrame';
import { hasEstablishedCrs } from '../src/convert/axisHandling';
import { declaredCrsOrigin, isCrsSourceKind } from '../src/science/crsOrigin';
import { parseResolvedCrs } from '../src/io/sessionCrs';
import { crsFromWkt, metresPerLinearUnit, type CrsInfo } from '../src/io/crs';
import { PointCloud } from '../src/model/PointCloud';

const load = (text: string | Uint8Array, name = 'points.xyz'): Promise<PointCloud> =>
  loadXyz((typeof text === 'string' ? new TextEncoder().encode(text) : Uint8Array.from(text)).buffer as ArrayBuffer, name);
const refusal = async (text: string): Promise<string> =>
  load(text).then((c) => { throw new Error(`loaded ${c.pointCount} points`); }, (e: Error) => e.message);
const OLV = '# OpenLiDARViewer XYZ export\n';
const ROWS = '500000 4000000 100\n500010 4000010 110\n500002 4000002 120\n';
const file = (...lines: string[]): string => `${OLV}${lines.map((l) => `# ${l}\n`).join('')}${ROWS}`;
const FEET = 'vertical-unit: EPSG:9003 US survey foot (1200/3937 m)';

describe('column units beside a vertical code', () => {
  it('refuses metres under a code in US survey feet', async () => {
    expect(await refusal(file('crs: EPSG:32613', 'vertical-crs: EPSG:6360', 'columns: x_m y_m z_m'))).toBe(
      'The column names x_m, y_m and z_m give metres, but the vertical-crs line declares EPSG:6360 in US survey feet. Correct the column names or the vertical-crs line.',
    );
  });

  it('refuses US survey feet over a code in metres, with or without a horizontal code', async () => {
    const want = 'The column names x_usft, y_usft and z_usft give US survey feet, but the vertical-crs line declares EPSG:5703 in metres. Correct the column names or the vertical-crs line.';
    expect(await refusal(file('crs: EPSG:2263', 'vertical-crs: EPSG:5703', 'columns: x_usft y_usft z_usft'))).toBe(want);
    expect(await refusal(file('crs: none recorded', 'vertical-crs: EPSG:5703', 'columns: x_usft y_usft z_usft'))).toBe(want);
  });

  it('opens when the units agree', async () => {
    const m = (await load(file('crs: EPSG:32613', 'vertical-crs: EPSG:5703', 'columns: x_m y_m z_m'))).metadata?.crs;
    expect(m).toMatchObject({ epsg: 32613, verticalEpsg: 5703, verticalLinearUnit: 'metre' });
    const ft = (await load(file('crs: EPSG:2263', 'vertical-crs: EPSG:6360', 'columns: x_usft y_usft z_usft'))).metadata?.crs;
    expect(ft).toMatchObject({ epsg: 2263, verticalEpsg: 6360, verticalLinearUnit: 'us-survey-foot' });
  });
});

describe('a vertical-crs line and a vertical-unit line in different units', () => {
  it('reads the heights in the stated unit and says so in a load warning', async () => {
    const c = await load(file('crs: EPSG:32613', 'vertical-crs: EPSG:5703', FEET));
    expect(c.metadata?.crs?.verticalLinearUnit).toBe('us-survey-foot');
    expect(c.metadata?.loadWarnings).toEqual([
      'The vertical-crs line declares EPSG:5703 in metres, but the vertical-unit line declares US survey feet. The heights are read in US survey feet.',
    ]);
    expect((await load(file('crs: EPSG:32613', 'vertical-crs: EPSG:6360', FEET))).metadata?.loadWarnings ?? []).toEqual([]);
  });
});

describe('the unit of local coordinates in a text export', () => {
  const units: ReadonlyArray<readonly [LocalLinearUnit, string]> = [
    ['metre', 'EPSG:9001 metre'], ['foot', 'EPSG:9002 foot (0.3048 m)'], ['us-survey-foot', 'EPSG:9003 US survey foot (1200/3937 m)'],
  ];
  const strict = (cloud: PointCloud, format: 'xyz' | 'asc') => convertCloud(cloud, { format, lossPolicy: { strict: true } });

  for (const [unit, words] of units) {
    for (const format of ['xyz', 'asc'] as const) {
      it(`${unit} survives two strict ${format} conversions, horizontal and vertical`, async () => {
        let cloud = await load(`${OLV}# horizontal-unit: ${words}\n# vertical-unit: ${words}\n${ROWS}`);
        for (let pass = 1; pass <= 2; pass++) {
          const { file: out, report } = strict(cloud, format);
          expect(report.ok, JSON.stringify(report.withheld)).toBe(true);
          const text = new TextDecoder().decode(out!.bytes);
          expect(text.split('\n').slice(1, 4)).toEqual([`# crs: ${LOCAL_UNIT_NAMES[unit]}`, `# horizontal-unit: ${words}`, `# vertical-unit: ${words}`]);
          cloud = await load(out!.bytes, `pass-${pass}.${format}`);
          expect(cloud.metadata?.crs).toMatchObject({
            linearUnit: unit, linearUnitToMetres: metresPerLinearUnit(unit), verticalLinearUnit: unit, verticalUnitToMetres: metresPerLinearUnit(unit),
          });
        }
      });
    }
  }

  it('starts from column names too', async () => {
    const cloud = await load('x_usft,y_usft,z_usft\n1,2,3\n4,5,6\n');
    const back = await load(strict(cloud, 'xyz').file!.bytes);
    expect(back.metadata?.crs).toMatchObject({ linearUnit: 'us-survey-foot', verticalLinearUnit: 'us-survey-foot' });
  });

  it('is read back from a crs line that is exactly the name, and from nothing near it', async () => {
    for (const [unit] of units) {
      expect((await load(file(`crs: ${LOCAL_UNIT_NAMES[unit]}`))).metadata?.crs?.linearUnit).toBe(unit);
    }
    for (const line of ['crs: Local coordinates in feet (no CRS)', 'crs: local coordinates in metres', 'crs: Site grid in metres', 'crs: none recorded']) {
      expect((await load(file(line))).metadata?.crs, line).toBeUndefined();
    }
    // Only under the product line.
    expect((await load(`# crs: ${LOCAL_UNIT_NAMES.metre}\n# horizontal-unit: EPSG:9001 metre\n${ROWS}`)).metadata?.crs).toBeUndefined();
  });

  it('is a unit and no georeference', async () => {
    const crs = (await load(file('crs: none recorded', 'horizontal-unit: EPSG:9002 foot (0.3048 m)'))).metadata!.crs!;
    expect(crs.epsg).toBeUndefined();
    expect(crs.wkt).toBeUndefined();
    expect(crs.verticalUnitToMetres).toBeUndefined();
    expect(hasHorizontalCrs(crs)).toBe(false);
    expect(hasEstablishedCrs(crs)).toBe(false);
    const resolved = resolvedFromCrsInfo(crs, 'las-vlr')!;
    expect(resolved).toMatchObject({ kind: 'local', source: 'text-header', confidence: 'medium' });
    expect(resolved.localFrameName).toBeUndefined();
    expect(parseResolvedCrs(JSON.parse(JSON.stringify(resolved)))).toMatchObject({ kind: 'local', source: 'text-header', linearUnit: 'foot' });
    const origin = declaredCrsOrigin(crs)!;
    expect(origin.source).toBe('text-header');
    expect(isCrsSourceKind(origin.source)).toBe(true);
  });

  it('is stated by the quick XYZ header, which records no CRS', async () => {
    const local = (await load('x_usft,y_usft,z_usft\n1,2,3\n4,5,6\n')).metadata!.crs!;
    expect(xyzCrsHeaderLines(xyzCrsOf(resolvedFromCrsInfo(local, 'las-vlr')))).toEqual([
      '# OpenLiDARViewer XYZ export', '# crs: none recorded', '# horizontal-unit: EPSG:9003 US survey foot (1200/3937 m)', `# ${FEET}`,
    ]);
    expect(xyzCrsHeaderLines(xyzCrsOf(resolvedFromCrsInfo(formatSpecificationCrs('E57'), 'las-vlr')))).toContain('# horizontal-unit: EPSG:9001 metre');
    // A code states the unit itself.
    expect(xyzCrsHeaderLines({ epsg: 2263, localUnit: 'foot' }).join('\n')).not.toContain('horizontal-unit');
  });

  it('refuses two units for x and y', async () => {
    const line = 'horizontal-unit: EPSG:9001 metre';
    expect(await refusal(file('crs: EPSG:2263', line))).toBe(
      'The crs line declares EPSG:2263 in US survey feet, but the horizontal-unit line declares metres. Correct one of the two lines.',
    );
    expect(await refusal(file('crs: EPSG:4326', line))).toContain('EPSG:4326 in degrees');
    expect(await refusal(file(`crs: ${LOCAL_UNIT_NAMES.foot}`, line))).toContain('local coordinates in international feet');
    expect(await refusal(file('crs: none recorded', line, 'columns: x_usft y_usft z_usft'))).toBe(
      'The column names x_usft, y_usft and z_usft give US survey feet, but the horizontal-unit line declares metres. Correct the column names or the horizontal-unit line.',
    );
    expect((await load(file('crs: EPSG:32613', line))).metadata?.crs?.epsg).toBe(32613);
    expect((await load(file('crs: none recorded', line, 'columns: x_m y_m z_m'))).metadata?.crs?.verticalLinearUnit).toBe('metre');
  });

  it('refuses appended parts in different units', async () => {
    const part = (unit: LocalLinearUnit): string => file(`crs: ${LOCAL_UNIT_NAMES[unit]}`);
    expect(await refusal(part('foot') + part('metre'))).toContain('The parts declare different horizontal units.');
    expect((await load(part('foot') + part('foot'))).pointCount).toBe(6);
  });

  it('reads a value it does not know as no unit, with a load warning', async () => {
    const c = await load(file('crs: none recorded', 'horizontal-unit: chain'));
    expect(c.metadata?.crs).toBeUndefined();
    expect(c.metadata?.loadWarnings).toEqual(['The horizontal-unit line was not read: it does not name metres, international feet or US survey feet.']);
    expect(readHorizontalUnitComment('# horizontal-unit: chain')).toBeNaN();
    expect(readHorizontalUnitComment('# vertical-unit: EPSG:9001 metre')).toBeUndefined();
    expect(horizontalUnitComment(0.01)).toBeNull();
  });

  it('is listed as a loss when it is not one of the three units', async () => {
    // With no WKT there is no .prj beside the file to hold the unit.
    const { wkt: _wkt, ...cm }: CrsInfo = crsFromWkt('LOCAL_CS["Site grid",UNIT["centimetre",0.01]]');
    expect(cm).toMatchObject({ localFrame: true, linearUnitByFactor: true });
    const cloud = new PointCloud({ positions: Float32Array.of(0, 0, 0, 1, 1, 1), origin: [500000, 4000000, 100], sourceFormat: 'xyz', name: 'site.xyz', metadata: { crs: cm } });
    const { file: out, report } = strict(cloud, 'xyz');
    expect(out).toBeNull();
    expect(report.withheld?.map((w) => w.fieldCode)).toContain('crs.unit.omitted');
  });
});
