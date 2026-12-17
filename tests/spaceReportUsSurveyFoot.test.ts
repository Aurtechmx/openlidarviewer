/**
 * spaceReportUsSurveyFoot.test.ts: on a scan in US survey feet, the object
 * panel and the space report print metres with US survey feet beside them, and
 * the report's units line names the US survey foot. A scan in international
 * feet or metres keeps the international foot.
 */
import { beforeAll, describe, expect, it } from 'vitest';

import { FakeEl } from './support/objectPanelDom';
import { buildSpaceReportContent } from '../src/terrain/space/spaceReportLayout';
import { footForScale, spaceMetrics, INTERNATIONAL_FOOT, US_SURVEY_FOOT } from '../src/terrain/spaceMetrics';
import { objectMetrics } from '../src/terrain/objectMetrics';
import { classifyScanShape } from '../src/terrain/scanShape';
import { knownUnit, unknownUnit } from '../src/units/units';

beforeAll(() => {
  (globalThis as unknown as { document: unknown }).document = {
    createElement: (tag: string) => new FakeEl(tag),
  };
});

const US = 1200 / 3937;

/** A box room W x D x H in source units, sampled on its six faces. */
function room(W = 40, D = 90, H = 10, step = 1): Float32Array {
  const t: number[] = [];
  for (let x = 0; x <= W; x += step) for (let y = 0; y <= D; y += step) t.push(x, y, 0, x, y, H);
  for (let z = 0; z <= H; z += step) for (let x = 0; x <= W; x += step) t.push(x, 0, z, x, D, z);
  for (let z = 0; z <= H; z += step) for (let y = 0; y <= D; y += step) t.push(0, y, z, W, y, z);
  return Float32Array.from(t);
}

/** A 4 x 4 x 4 cube shell in source units. */
function cubeShell(): Float32Array {
  const c: number[] = [];
  for (let u = 0; u <= 4; u += 0.5)
    for (let w = 0; w <= 4; w += 0.5) c.push(u, w, 0, u, w, 4, u, 0, w, u, 4, w, 0, u, w, 4, u, w);
  return Float32Array.from(c);
}

const values = (c: ReturnType<typeof buildSpaceReportContent>): string =>
  c.sections.flatMap((s) => s.rows.map((r) => r.value)).join(' | ');

/** Every foot symbol in `text` is the US survey foot. */
const onlyUsFeet = (text: string): boolean => !/(?<!US) ft(?![a-z])/.test(text);

describe('footForScale', () => {
  it('picks the US survey foot only for the US survey foot factor', () => {
    expect(footForScale(knownUnit(US))).toBe(US_SURVEY_FOOT);
    expect(footForScale(knownUnit(0.3048))).toBe(INTERNATIONAL_FOOT);
    expect(footForScale(knownUnit(1))).toBe(INTERNATIONAL_FOOT);
    expect(footForScale(unknownUnit())).toBe(INTERNATIONAL_FOOT);
    expect(footForScale(undefined)).toBe(INTERNATIONAL_FOOT);
    expect(US_SURVEY_FOOT.perMetre).toBeCloseTo(3937 / 1200, 12);
  });
});

describe('space report on a scan in US survey feet', () => {
  const pos = room();
  const shape = classifyScanShape(pos);
  const usSpace = spaceMetrics(pos, { upAxis: shape.up, spaceKind: 'interior', hasRgb: true, unitToMetres: US, unitKnown: true });
  const ftSpace = spaceMetrics(pos, { upAxis: shape.up, spaceKind: 'interior', hasRgb: true, unitToMetres: 0.3048, unitKnown: true });

  it('prints US survey feet beside metres and names them in the units line', () => {
    const c = buildSpaceReportContent({ space: usSpace, name: 'US ft room' });
    const v = values(c);
    expect(v).toContain('US ft)');
    expect(v).toContain('US ft²)');
    expect(onlyUsFeet(v)).toBe(true);
    expect(c.provenance.units).toBe('US survey feet (source) → metres');
  });

  it('reads the source dimension back in US survey feet', () => {
    const c = buildSpaceReportContent({ space: usSpace, name: 'US ft room' });
    // The room is 40 x 90 x 10 US ft; its dimension row gives those figures.
    expect(values(c)).toMatch(/\(90\.0 x 40\.0 x 10\.0 US ft\)|\(40\.0 x 90\.0 x 10\.0 US ft\)/);
  });

  it('an international-foot scan keeps the international foot', () => {
    const c = buildSpaceReportContent({ space: ftSpace, name: 'ft room' });
    expect(values(c)).not.toContain('US ft');
    expect(values(c)).toContain(' ft)');
    expect(c.provenance.units).toBe('feet (source) → metres');
  });

  it('an object report in US survey feet uses US survey feet throughout', () => {
    const obj = cubeShell();
    const c = buildSpaceReportContent({
      space: spaceMetrics(obj, { upAxis: 'z', spaceKind: 'object', hasRgb: true, unitToMetres: US, unitKnown: true }),
      object: objectMetrics(obj),
      name: 'US ft object',
    });
    const v = values(c);
    expect(v).toContain('US ft³)');
    expect(onlyUsFeet(v)).toBe(true);
  });
});

describe('object panel on a scan in US survey feet', () => {
  it('the space view prints US survey feet', async () => {
    const { ObjectPanel } = await import('../src/ui/ObjectPanel');
    const pos = room();
    const shape = classifyScanShape(pos);
    const space = spaceMetrics(pos, { upAxis: shape.up, spaceKind: 'interior', unitToMetres: US, unitKnown: true });
    const panel = new ObjectPanel();
    panel.showSpace(space, shape);
    const text = (panel.element as unknown as FakeEl).textContent;
    expect(text).toContain('US ft');
    expect(text).toContain('US ft²');
    expect(onlyUsFeet(text)).toBe(true);
  });

  it('the object view prints US survey feet', async () => {
    const { ObjectPanel } = await import('../src/ui/ObjectPanel');
    const obj = cubeShell();
    const space = spaceMetrics(obj, { upAxis: 'z', spaceKind: 'object', unitToMetres: US, unitKnown: true });
    const panel = new ObjectPanel();
    panel.showObject(objectMetrics(obj), space, classifyScanShape(obj));
    const text = (panel.element as unknown as FakeEl).textContent;
    expect(text).toContain('US ft³');
    expect(onlyUsFeet(text)).toBe(true);
  });

  it('an international-foot scan keeps the international foot', async () => {
    const { ObjectPanel } = await import('../src/ui/ObjectPanel');
    const pos = room();
    const shape = classifyScanShape(pos);
    const space = spaceMetrics(pos, { upAxis: shape.up, spaceKind: 'interior', unitToMetres: 0.3048, unitKnown: true });
    const panel = new ObjectPanel();
    panel.showSpace(space, shape);
    const text = (panel.element as unknown as FakeEl).textContent;
    expect(text).not.toContain('US ft');
    expect(text).toContain(' ft)');
  });
});
