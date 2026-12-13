/**
 * A class code is named exactly wherever the source declares its point data
 * record format, and with both readings only where it does not. Codes 8 and
 * 10 to 22 read differently under formats 0 to 5 and 6 to 10: 12 is Overlap
 * Points in the first and reserved in the second, 19 is Overhead Structure in
 * the second and reserved in the first.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { ClassLegendPanel } from '../src/ui/ClassLegendPanel';
import { seedClassLegend } from '../src/app/classLegendRefresh';
import { ProfileSectionBuilder, type ProfileSectionPoints } from '../src/render/measure/profileSectionBuilder';
import { profileDetailSources, profileHoverReadout } from '../src/render/measure/profilePointLink';
import { buildProfilePointDetail } from '../src/render/measure/profilePointDetail';
import { colourProfileSection, profileClassFormats, sharedClassFormat } from '../src/render/measure/profileColour';
import { buildProfileReturnsCsv, type ProfileReturnsCsvOptions, type ProfileReturnsSource } from '../src/render/measure/profileReturnsCsv';
import { createProfileSectionSeam, type ProfileSeamLayer, type ProfileSectionSeamDeps } from '../src/render/measure/profileSectionSeam';
import { scopeStamp } from '../src/render/class/classScope';
import { installFakeDom } from './support/measurePanelDom';

beforeAll(() => {
  installFakeDom({ fragment: true });
});

const BOTH_12 = 'Overlap Points or reserved (12)';
const BOTH_19 = 'Overhead Structure or reserved (19)';

describe('the Classes legend', () => {
  const counts = new Map([[2, 10], [12, 5], [19, 3]]);
  const nameOf = (panel: ClassLegendPanel, code: number): string => panel.classSummary().find((c) => c.code === code)!.name;

  it('is seeded with the format the scan declares, carried with its sample facts', () => {
    const panel = new ClassLegendPanel();
    seedClassLegend(panel, Uint8Array.from([2, 12, 19]), { loaded: 3, declared: 3, pointFormat: 6 }, 'source');
    expect(nameOf(panel, 19)).toBe('Overhead Structure');
    seedClassLegend(panel, Uint8Array.from([2, 12, 19]), { loaded: 3, declared: 3, pointFormat: 1 }, 'derived');
    expect(nameOf(panel, 12)).toBe('Overlap Points');
    seedClassLegend(panel, Uint8Array.from([2, 12, 19]), { loaded: 3, declared: 3 }, 'source');
    expect(nameOf(panel, 12)).toBe(BOTH_12);
  });

  it('reads the format of a stream, and none from a source that declares none', () => {
    const panel = new ClassLegendPanel();
    panel.setClasses(counts, undefined, 7);
    panel.setStreamingMode(true);
    expect(nameOf(panel, 19)).toBe('Overhead Structure');
    // EPT passes no format; its -1 marker must not read as one either.
    panel.setClasses(counts, undefined, -1);
    expect(nameOf(panel, 19)).toBe(BOTH_19);
  });

  it('names an ambiguous code exactly under formats 0 to 5', () => {
    const panel = new ClassLegendPanel();
    panel.setClasses(counts, undefined, 1);
    expect(nameOf(panel, 12)).toBe('Overlap Points');
    expect(nameOf(panel, 19)).toBe('Reserved (19)');
    expect(panel.nameOf(12)).toBe('Overlap Points');
  });

  it('names it exactly under formats 6 to 10', () => {
    const panel = new ClassLegendPanel();
    panel.setClasses(counts, undefined, 6);
    expect(nameOf(panel, 19)).toBe('Overhead Structure');
    expect(nameOf(panel, 12)).toBe('Reserved');
    expect(panel.nameOf(19)).toBe('Overhead Structure');
  });

  it('gives both readings only when the source declares no format', () => {
    const panel = new ClassLegendPanel();
    panel.setClasses(counts);
    expect(nameOf(panel, 12)).toBe(BOTH_12);
    expect(nameOf(panel, 19)).toBe(BOTH_19);
    expect(nameOf(panel, 2)).toBe('Ground');
  });

  it('forgets the format when the next scan declares none', () => {
    const panel = new ClassLegendPanel();
    panel.setClasses(counts, undefined, 6);
    panel.setClasses(counts);
    expect(panel.nameOf(19)).toBe(BOTH_19);
  });

  it('names the classes of a class filter stamp by the legend\'s format', () => {
    const panel = new ClassLegendPanel();
    panel.setClasses(counts, undefined, 6);
    expect(scopeStamp({ kind: 'subset', codes: [2, 19], totalPresent: 3 }, panel.nameOf)).toBe('Ground + Overhead Structure · 2 of 3 classes');
  });
});

/** Two sources, one return each, of classes 12 and 19. */
function twoSources(): ProfileSectionPoints {
  const b = new ProfileSectionBuilder();
  b.beginSource(0, { classification: new Uint8Array([12]) }, 1);
  b.push(0, 1, 100, 0);
  b.beginSource(1, { classification: new Uint8Array([19]) }, 1);
  b.push(0, 2, 101, 0);
  return b.finish();
}

const refs = (a?: number, b?: number) => [
  { slot: 0, kind: 'static' as const, id: 'L0', pointCount: 1, ...(a !== undefined ? { pointFormat: a } : {}) },
  { slot: 1, kind: 'static' as const, id: 'L1', pointCount: 1, ...(b !== undefined ? { pointFormat: b } : {}) },
];

describe('profile class names', () => {
  it('reads each source\'s format by its slot', () => {
    const formats = profileClassFormats(refs(1, 6));
    expect([...formats]).toEqual([[0, 1], [1, 6]]);
    expect([...profileClassFormats(refs(undefined, 6))]).toEqual([[1, 6]]);
  });

  it('shares a format only when every source in use declares one of the same family', () => {
    expect(sharedClassFormat(profileClassFormats(refs(6, 7)), [0, 1])).toBe(6);
    expect(sharedClassFormat(profileClassFormats(refs(1, 3)), [0, 1])).toBe(1);
    expect(sharedClassFormat(profileClassFormats(refs(1, 6)), [0, 1])).toBeUndefined();
    expect(sharedClassFormat(profileClassFormats(refs(undefined, 6)), [0, 1])).toBeUndefined();
    expect(sharedClassFormat(profileClassFormats(refs(undefined, 6)), [1])).toBe(6);
    expect(sharedClassFormat(profileClassFormats(refs(1, 6)), [])).toBeUndefined();
  });

  it('names the return under the pointer by its own source\'s format', () => {
    const points = twoSources();
    const formats = profileClassFormats(refs(1, 6));
    expect(profileHoverReadout(points, 0, { classFormats: formats })).toContain('12 (Overlap Points)');
    expect(profileHoverReadout(points, 1, { classFormats: formats })).toContain('19 (Overhead Structure)');
    expect(profileHoverReadout(points, 0, {})).toContain(`12 (${BOTH_12})`);
    expect(profileHoverReadout(points, 1, { classFormats: profileClassFormats(refs(1)) })).toContain(`19 (${BOTH_19})`);
  });

  it('names the class on the return card by its own source\'s format', () => {
    const points = twoSources();
    const sources = profileDetailSources(refs(1, 6));
    expect(sources.map((s) => s.pointFormat)).toEqual([1, 6]);
    const row = (i: number, s: readonly ProfileReturnsSource[]): string | null =>
      buildProfilePointDetail(points, i, { sources: s })!.rows.find((r) => r.id === 'classification')!.value;
    expect(row(0, sources)).toBe('12 (Overlap Points)');
    expect(row(1, sources)).toBe('19 (Overhead Structure)');
    expect(row(1, profileDetailSources(refs()))).toBe(`19 (${BOTH_19})`);
  });

  it('labels the class colour legend exactly when the sources agree, and with both readings when they do not', () => {
    // Enough returns in each source for the class colouring to be offered.
    const N = 200;
    const b = new ProfileSectionBuilder();
    b.beginSource(0, { classification: new Uint8Array(N).fill(12) }, N);
    for (let i = 0; i < N; i++) b.push(i, i, 100, 0);
    b.beginSource(1, { classification: new Uint8Array(N).fill(19) }, N);
    for (let i = 0; i < N; i++) b.push(i, N + i, 101, 0);
    const points = b.finish();
    const indices = Array.from({ length: 2 * N }, (_, i) => i);
    const labels = (formats?: ReadonlyMap<number, number>): string[] =>
      colourProfileSection({ points, mode: 'classification', indices, ...(formats ? { classFormats: formats } : {}) }, new Uint8Array(indices.length * 3))
        .legend.categories!.map((c) => c.label);
    expect(labels(profileClassFormats(refs(6, 6)))).toEqual(['Reserved', 'Overhead Structure']);
    expect(labels(profileClassFormats(refs(1, 1)))).toEqual(['Overlap Points', 'Reserved (19)']);
    expect(labels(profileClassFormats(refs(1, 6)))).toEqual([BOTH_12, BOTH_19]);
    expect(labels(profileClassFormats(refs(undefined, 6)))).toEqual([BOTH_12, BOTH_19]);
    expect(labels()).toEqual([BOTH_12, BOTH_19]);
    // Only the sources that drew a classified point decide: slot 0 alone, of a declared format.
    const first = colourProfileSection({ points, mode: 'classification', indices: indices.slice(0, N).concat([N]), classFormats: profileClassFormats(refs(1)) }, new Uint8Array((N + 1) * 3));
    expect(first.legend.categories!.map((c) => c.label)).toEqual([BOTH_12, BOTH_19]);
  });

  it('writes the class name of each row of the returns CSV by its own source\'s format', () => {
    const points = twoSources();
    const opts = (a?: number, b?: number): ProfileReturnsCsvOptions => ({
      measurementId: 'm1', measurementName: 'S', a: [0, 0, 0], b: [10, 0, 0], up: [0, 0, 1], corridorHalfWidth: 1,
      verticalReference: 'unknown', generatedAt: '2026-01-01T00:00:00.000Z',
      sources: [
        { slot: 0, layerId: 'L0', layerName: 'a.las', classificationSource: 'source', ...(a !== undefined ? { pointFormat: a } : {}) },
        { slot: 1, layerId: 'L1', layerName: 'b.las', classificationSource: 'source', ...(b !== undefined ? { pointFormat: b } : {}) },
      ],
    });
    const rows = (o: ProfileReturnsCsvOptions): string[] => buildProfileReturnsCsv(points, o).csv.trim().split('\n').slice(1);
    const exact = rows(opts(1, 6));
    expect(exact[0]).toContain(',12,Overlap Points');
    expect(exact[1]).toContain(',19,Overhead Structure');
    const unknown = rows(opts());
    expect(unknown[0]).toContain(`,12,${BOTH_12}`);
    expect(unknown[1]).toContain(`,19,${BOTH_19}`);
    // The same code under two formats in one file is named per row.
    const b = new ProfileSectionBuilder();
    b.beginSource(0, { classification: new Uint8Array([12]) }, 1);
    b.push(0, 1, 100, 0);
    b.beginSource(1, { classification: new Uint8Array([12]) }, 1);
    b.push(0, 2, 101, 0);
    const mixed = buildProfileReturnsCsv(b.finish(), opts(1, 6)).csv.trim().split('\n').slice(1);
    expect(mixed[0]).toContain(',12,Overlap Points');
    expect(mixed[1]).toContain(',12,Reserved');
    expect(mixed[1]).not.toContain('Overlap');
  });
});

describe('the profile section seam', () => {
  const UP: [number, number, number] = [0, 0, 1];
  const layer = (id: string, pointFormat?: number): ProfileSeamLayer => ({
    id, mesh: { visible: true }, positions: new Float32Array([2, 0, 5]), channels: { classification: new Uint8Array([12]) }, bounds: null, placement: null,
    ...(pointFormat !== undefined ? { pointFormat } : {}),
  } as unknown as ProfileSeamLayer);
  const deps = (over: Partial<ProfileSectionSeamDeps>): ProfileSectionSeamDeps => ({
    layers: () => [], residentNodes: () => [], streamingMayCombine: () => false, worldUp: () => UP, streamingCoverage: () => null, ...over,
  });

  it('records the declared format of each static source', () => {
    const seam = createProfileSectionSeam(deps({ layers: () => [layer('a', 1), layer('b')] }));
    const section = seam.section({ a: [0, 0, 0], b: [10, 0, 0], corridorWidth: 2 })!;
    expect(section.sources.map((s) => s.pointFormat)).toEqual([1, undefined]);
  });

  it('records the format a streamed COPC declares on its resident nodes, and none for a source without one', () => {
    const node = { key: '0-0-0-0', positions: new Float32Array([2, 0, 5]), channels: { classification: new Uint8Array([19]) } };
    const copc = createProfileSectionSeam(deps({ residentNodes: () => [node], streamingMayCombine: () => true, streamingPointFormat: () => 7 }));
    expect(copc.section({ a: [0, 0, 0], b: [10, 0, 0], corridorWidth: 2 })!.sources.map((s) => s.pointFormat)).toEqual([7]);
    const ept = createProfileSectionSeam(deps({ residentNodes: () => [node], streamingMayCombine: () => true, streamingPointFormat: () => undefined }));
    expect(ept.section({ a: [0, 0, 0], b: [10, 0, 0], corridorWidth: 2 })!.sources.map((s) => s.pointFormat)).toEqual([undefined]);
  });
});
