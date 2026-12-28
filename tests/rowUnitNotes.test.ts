/**
 * The unit notes under a row of the Measurements panel, and in the text its
 * Copy writes: whether the figure is in metres, whether its heights are read in
 * the horizontal unit, and whether the surface they are measured from is known.
 *
 * They are facts of the scan the row was measured on. With several scans open
 * they do not depend on which one is active, and with one scan open they are
 * the ones the scene states.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
vi.mock('../src/ui/ResultFocus', () => ({ openResultFocus: () => {} }));
import type { CrsInfo } from '../src/io/crs';
import { sceneFactsFor, VERTICAL_UNIT_BORROWED_NOTE } from '../src/render/measure/measureConfidence';
import type { MeasurementKind } from '../src/render/measure/types';
import { at, COLORADO_FEET, gridTile, installPage, openMixedScene, UTM33, UTM33_FLAT, UTM33_NO_DATUM, type MixedScene } from './support/mixedScene';

const METRES: CrsInfo = { ...UTM33, verticalDatum: 'EGM2008 height' };
const DEGREES: CrsInfo = { source: 'wkt', epsg: 4326, name: 'WGS 84', linearUnit: 'unknown', linearUnitToMetres: 1, isGeographic: true };
/** The scans that differ in what a note states. */
const SCANS: readonly (readonly [string, CrsInfo | undefined])[] = [
  ['metres with a known height reference', METRES],
  ['metres with no height reference', UTM33_NO_DATUM],
  ['no vertical unit', UTM33_FLAT],
  ['US survey feet', COLORADO_FEET],
  ['no coordinate system', undefined],
  ['degrees', DEGREES],
  ['degrees with heights in metres', { ...DEGREES, verticalUnitToMetres: 1, verticalDatum: 'EGM2008 height' }],
  ['a Web Mercator grid', { ...UTM33_FLAT, epsg: 3857, name: 'WGS 84 / Pseudo-Mercator' }],
  ['a vertical unit that cannot be read', { ...UTM33, verticalUnitToMetres: Number.NaN }],
];
const UNIT = 'unit unverified (source units, not metres)', REFERENCE = 'vertical reference unknown';

beforeAll(installPage);

const tile = (name: string, crs: CrsInfo | undefined, east = 0, up = 100) =>
  gridTile(name, crs?.isGeographic ? [10 + east / 1e5, 50, up] : [500_000 + east, 4_500_000, up], crs, crs?.isGeographic ? { step: 1e-5 } : {});
const KINDS: readonly (readonly [MeasurementKind, readonly number[]])[] = [
  ['distance', [at(0, 0), at(20, 0)]], ['height', [at(0, 0), at(20, 0)]], ['slope', [at(0, 0), at(20, 0)]], ['area', [at(0, 0), at(20, 0), at(20, 20), at(0, 20)]],
];
const drawAll = (s: MixedScene, id: string): void => { for (const [kind, picks] of KINDS) s.draw(kind, picks.map((i) => [id, i] as const)); };
/** What a reader is told beside each figure: in the panel, and in the text Copy writes. */
const told = (s: MixedScene) => ({ notes: s.notes(), copied: s.measure.getSummaries().map((m) => s.card(m.id).copyText) });

describe('the unit notes of a row are those of the scan it was measured on', () => {
  it.each(SCANS)('whichever scan is active: %s', (_, crs) => {
    for (const [other, crsOther] of SCANS) {
      if (crsOther === crs) continue;
      const s = openMixedScene();
      const a = s.open(tile('a.las', crs));
      drawAll(s, a);
      const b = s.open(tile('b.las', crsOther, 100));
      s.activate(a);
      const own = told(s);
      s.activate(b);
      expect(told(s), `${other} active`).toEqual(own);
    }
  });

  it.each(SCANS)('with one scan open they are the facts of the scene: %s', (_, crs) => {
    const s = openMixedScene();
    const a = s.open(tile('a.las', crs));
    drawAll(s, a);
    const alone = told(s);
    // The work names its scan once a second one has been open.
    s.remove(s.open(tile('b.las', UTM33, 100)));
    expect(s.measure.getMeasurements().every((m) => m.owner?.layerId === 'layer-a.las')).toBe(true);
    expect(told(s)).toEqual(alone);
    for (const m of s.measure.getSummaries()) expect(sceneFactsFor(m, s.facts())).toEqual(s.facts());
  });

  /** A height on a.las while b.las is the active scan. */
  const heightBeside = (crs: CrsInfo | undefined, active: CrsInfo | undefined): { context: string; heightUnit: string | null; copied: string } => {
    const s = openMixedScene();
    const a = s.open(tile('a.las', crs));
    const h = s.draw('height', [[a, at(0, 0)], [a, at(20, 0)]])!;
    s.open(tile('b.las', active, 100));
    return { ...s.notes()[0]!, copied: s.card(h.id).copyText! };
  };

  it('a height in metres is not called unverified while a scan with no system is active', () => {
    const h = heightBeside(METRES, undefined);
    expect(h.copied).toMatch(/^Height 1: 2\.0000 m \(/);
    for (const text of [h.context, h.copied]) {
      expect(text).not.toContain(UNIT);
      expect(text).not.toContain(REFERENCE);
    }
  });

  it('a height with no unit is called unverified while a scan in metres is active', () => {
    const h = heightBeside(undefined, METRES);
    expect(h.context).toContain(UNIT);
    expect(h.context).toContain(REFERENCE);
  });

  it('heights are said to be read in the horizontal unit on the scan that declares no vertical one, and on no other', () => {
    expect(heightBeside(METRES, UTM33_FLAT).heightUnit).toBeNull();
    expect(heightBeside(METRES, UTM33_FLAT).copied).not.toContain(VERTICAL_UNIT_BORROWED_NOTE);
    expect(heightBeside(UTM33_FLAT, METRES).heightUnit).toBe(VERTICAL_UNIT_BORROWED_NOTE);
    expect(heightBeside(UTM33_FLAT, METRES).copied).toContain(VERTICAL_UNIT_BORROWED_NOTE);
  });

  it('a height reference is called unknown on the scan that names none, and on no other', () => {
    expect(heightBeside(COLORADO_FEET, UTM33_NO_DATUM).context).not.toContain(REFERENCE);
    expect(heightBeside(UTM33_NO_DATUM, COLORADO_FEET).context).toContain(REFERENCE);
  });
});

describe('work picked across two scans', () => {
  /** A distance and a height from a.las to b.las, 150 m above it, and what is told of them with none.las, a.las and b.las active. */
  const across = (crsA: CrsInfo, crsB: CrsInfo): { value: string; told: ReturnType<typeof told>[] } => {
    const s = openMixedScene();
    const a = s.open(tile('a.las', crsA)), b = s.open(tile('b.las', crsB, 100, 250));
    const picks = [[a, at(0, 0)], [b, at(20, 0)]] as const;
    const d = s.draw('distance', picks)!;
    s.draw('height', picks);
    const none = s.open(tile('none.las', undefined, 200));
    return { value: s.value(d.id), told: [none, a, b].map((id) => { s.activate(id); return told(s); }) };
  };

  it('two systems: the notes are of the two scans, whichever scan is active', () => {
    const { value, told: seen } = across(METRES, COLORADO_FEET);
    expect(value).toContain('no verified common horizontal coordinate system');
    expect(seen[1]).toEqual(seen[0]);
    expect(seen[2]).toEqual(seen[0]);
    expect(JSON.stringify(seen[0])).not.toContain(UNIT);
    expect(JSON.stringify(seen[0])).not.toContain(REFERENCE);
  });

  it('a note holds when it holds for one of the two scans', () => {
    const { told: [seen] } = across(COLORADO_FEET, UTM33_NO_DATUM);
    expect(seen!.notes.map((n) => n.context.includes(REFERENCE))).toEqual([false, true]);
  });

  it('heights in no common frame are read in no unit', () => {
    const { value, told: seen } = across(METRES, UTM33_FLAT);
    expect(value).toContain(' horizontal');
    expect(seen[1]).toEqual(seen[0]);
    expect(seen[2]).toEqual(seen[0]);
    expect(seen[0]!.notes.map((n) => n.heightUnit)).toEqual([null, null]);
    expect(seen[0]!.notes[1]!.context).toContain(REFERENCE);
  });
});
