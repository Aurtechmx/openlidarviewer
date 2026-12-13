/**
 * lasClassLookup.test.ts: the LAS Classification Lookup record (LASF_Spec
 * record 0) travels from the source to a LAS export.
 *
 * Two LAS 1.4 point format 6 surveys hold identical point records but give
 * classes 200 and 201 opposite meanings in their lookup. Each export must carry
 * its own mapping. The sources are built by hand and the exports are read with
 * the independent parser in tests/helpers/rawLas.ts.
 */

import { describe, it, expect } from 'vitest';
import { buildLas, readLas, type RawPoint } from './helpers/rawLas';
import { loadLas } from '../src/io/loadLas';
import { convertCloud } from '../src/convert/convertCloud';
import { planClassLookup } from '../src/convert/classLookupPlan';
import { encodeClassLookup, parseClassLookup, type ClassLookupEntry } from '../src/io/lasClassLookup';
import { clipCloud } from '../src/render/clip/clipCloud';
import { CopcSource } from '../src/io/copc/CopcSource';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { buildSyntheticCopc } from './fixtures/copc/synthCopc';
import type { PointCloud } from '../src/model/PointCloud';

/** A spec-shaped record 0 payload: 256 entries of class byte + 15-byte description. */
function lookupPayload(entries: ReadonlyArray<readonly [number, string]>): Uint8Array {
  const out = new Uint8Array(4096);
  entries.forEach(([code, text], i) => {
    out[i * 16] = code;
    out.set(new TextEncoder().encode(text), i * 16 + 1);
  });
  return out;
}

/** Independent read of a record 0 payload into code -> description. */
function readLookup(data: Uint8Array): Map<number, string> {
  const map = new Map<number, string>();
  for (let at = 0; at + 16 <= data.length; at += 16) {
    let end = at + 1;
    while (end < at + 16 && data[end] !== 0) end++;
    const text = new TextDecoder().decode(data.subarray(at + 1, end));
    if (text !== '') map.set(data[at], text);
  }
  return map;
}

const A: ReadonlyArray<readonly [number, string]> = [[200, 'Control prism'], [201, 'Paint target'], [202, 'Wall anchor']];
const B: ReadonlyArray<readonly [number, string]> = [[200, 'Paint target'], [201, 'Control prism'], [202, 'Wall anchor']];

/** 24 points: six each of Ground, 200, 201 and 202. */
const SURVEY: RawPoint[] = Array.from({ length: 24 }, (_, i) => ({ cls: [2, 200, 201, 202][i % 4] }));

async function load(points: RawPoint[], lookup: ReadonlyArray<readonly [number, string]> | null, version: '1.2' | '1.4' = '1.4'): Promise<PointCloud> {
  const bytes = buildLas({
    version, pdrf: version === '1.4' ? 6 : 0, points,
    vlrs: lookup ? [{ userId: 'LASF_Spec', recordId: 0, description: 'Classification', data: lookupPayload(lookup) }] : [],
  });
  return loadLas(bytes.buffer as ArrayBuffer, 'las', 'survey.las', 1, undefined, true);
}

const lookupVlr = (bytes: Uint8Array) => readLas(bytes).vlrs.find((v) => v.userId === 'LASF_Spec' && v.recordId === 0);
const provenanceText = (bytes: Uint8Array): string =>
  new TextDecoder().decode(readLas(bytes).vlrs.find((v) => v.userId === 'LASF_Spec' && v.recordId === 3)?.data ?? new Uint8Array());

describe('Classification Lookup round trip, LAS 1.4', () => {
  for (const [name, mapping] of [['A', A], ['B', B]] as const) {
    it(`survey ${name} keeps its own meanings for classes 200 to 202`, async () => {
      const cloud = await load(SURVEY, mapping);
      expect(cloud.metadata?.classLookup).toEqual(mapping.map(([code, description]) => ({ code, description })));
      const { file } = convertCloud(cloud, { format: 'las14', crsMode: 'keep' });
      expect(file).not.toBeNull();
      const raw = readLas(file!.bytes);
      expect(raw.cls).toEqual(SURVEY.map((p) => p.cls));
      const vlr = lookupVlr(file!.bytes);
      expect(vlr?.data.length).toBe(4096);
      expect(readLookup(vlr!.data)).toEqual(new Map(mapping));
      const again = await loadLas(file!.bytes.slice().buffer as ArrayBuffer, 'las', 'again.las');
      expect(again.metadata?.classLookup).toEqual(cloud.metadata?.classLookup);
    });
  }

  it('the two exports differ only in their lookup for 200 and 201', async () => {
    const [a, b] = await Promise.all([load(SURVEY, A), load(SURVEY, B)]);
    const la = readLookup(lookupVlr(convertCloud(a, { format: 'las14', crsMode: 'keep' }).file!.bytes)!.data);
    const lb = readLookup(lookupVlr(convertCloud(b, { format: 'las14', crsMode: 'keep' }).file!.bytes)!.data);
    expect([la.get(200), la.get(201)]).toEqual(['Control prism', 'Paint target']);
    expect([lb.get(200), lb.get(201)]).toEqual(['Paint target', 'Control prism']);
    expect(la.get(202)).toBe(lb.get(202));
  });

  it('standard-class control: no lookup in the source writes none', async () => {
    const points = Array.from({ length: 24 }, (_, i) => ({ cls: [2, 6, 9, 11][i % 4] }));
    const cloud = await load(points, null);
    expect(cloud.metadata?.classLookup).toBeUndefined();
    const { file } = convertCloud(cloud, { format: 'las14', crsMode: 'keep' });
    expect(readLas(file!.bytes).cls).toEqual(points.map((p) => p.cls));
    expect(lookupVlr(file!.bytes)).toBeUndefined();
  });

  it('a clip keeps the whole source lookup, including classes it left without points', async () => {
    // Ground and 200 first, then 201 and 202, so a box over the first half keeps only 2 and 200.
    const ordered: RawPoint[] = Array.from({ length: 24 }, (_, i) => ({ cls: i < 12 ? [2, 200][i % 2] : [201, 202][i % 2] }));
    const cloud = await load(ordered, A);
    const pos = cloud.positions;
    const clip = clipCloud(cloud, {
      box: { min: [pos[0] - 0.001, -1e9, -1e9], max: [pos[11 * 3] + 0.001, 1e9, 1e9] }, mode: 'keep-inside', enabled: true,
    });
    expect(clip.pointCount).toBe(12);
    const { file } = convertCloud(clip, { format: 'las14', crsMode: 'keep' });
    expect(new Set(readLas(file!.bytes).cls)).toEqual(new Set([2, 200]));
    expect(readLookup(lookupVlr(file!.bytes)!.data)).toEqual(new Map(A));
  });
});

describe('Classification Lookup on LAS 1.2', () => {
  it('a LAS 1.2 source keeps its lookup for classes up to 31', async () => {
    const mapping: Array<[number, string]> = [[20, 'Bridge deck'], [21, 'Façade']];
    const points = Array.from({ length: 6 }, (_, i) => ({ cls: [2, 20, 21][i % 3] }));
    const cloud = await load(points, mapping, '1.2');
    const { file } = convertCloud(cloud, { format: 'las', crsMode: 'keep', allowLegacyClassReinterpretation: true });
    expect(file).not.toBeNull();
    expect(readLookup(lookupVlr(file!.bytes)!.data)).toEqual(new Map(mapping));
  });

  it('LAS 1.2 export of classes above 31 refuses, and an allowed one drops their descriptions and says so', async () => {
    const cloud = await load(SURVEY, A);
    expect(convertCloud(cloud, { format: 'las', crsMode: 'keep' }).file).toBeNull();
    const { file, report } = convertCloud(cloud, {
      format: 'las', crsMode: 'keep', allowLegacyClassWrap: true, allowLegacyClassReinterpretation: true,
    });
    expect(file).not.toBeNull();
    expect(lookupVlr(file!.bytes)).toBeUndefined();
    const ids = report.events?.map((e) => e.id) ?? [];
    expect(ids).toEqual(expect.arrayContaining(['class-lookup-200-dropped', 'class-lookup-201-dropped', 'class-lookup-202-dropped']));
    expect(provenanceText(file!.bytes)).toContain('class-lookup-200-dropped');
    expect(provenanceText(file!.bytes)).toContain('Control prism');
  });
});

describe('planClassLookup', () => {
  const entries: ClassLookupEntry[] = A.map(([code, description]) => ({ code, description }));

  it('drops an entry whose number now also holds points the source did not give it', () => {
    const live = Uint8Array.of(200, 200, 201, 2);
    const producer = Uint8Array.of(200, 2, 201, 2);
    const plan = planClassLookup({ entries, provenance: 'derived', producer, live, written: live, count: 4, target: 'extended' });
    expect(plan.entries.map((e) => e.code)).toEqual([201]);
    expect(plan.events.map((e) => e.id)).toEqual(['class-lookup-200-dropped']);
  });

  it('after a whole-scan replace, keeps only the classes still present', () => {
    const live = Uint8Array.of(200, 1, 1);
    const producer = Uint8Array.of(200, 201, 202);
    const plan = planClassLookup({ entries, provenance: 'cleared', producer, live, written: live, count: 3, target: 'extended' });
    expect(plan.entries.map((e) => e.code)).toEqual([200]);
    expect(plan.events).toEqual([]);
  });

  it('drops a legacy code that the LAS 1.4 write translates to another number', () => {
    const live = Uint8Array.of(8, 2);
    const written = Uint8Array.of(1, 2);
    const plan = planClassLookup({
      entries: [{ code: 8, description: 'Mass point' }, { code: 2, description: 'Bare earth' }],
      provenance: 'source', producer: undefined, live, written, count: 2, target: 'extended',
    });
    expect(plan.entries.map((e) => e.code)).toEqual([2]);
    expect(plan.events.map((e) => e.id)).toEqual(['class-lookup-8-dropped']);
  });

  it('drops a LAS 1.2 entry that wrapped codes would land on', () => {
    const live = Uint8Array.of(200, 8);
    const plan = planClassLookup({
      entries: [{ code: 8, description: 'Mass point' }], provenance: 'source', producer: undefined, live, written: live, count: 2, target: 'legacy',
    });
    expect(plan.entries).toEqual([]);
  });

  it('encodes and parses UTF-8 descriptions, cut at a character boundary', () => {
    const back = parseClassLookup(encodeClassLookup([{ code: 64, description: 'Señal' }, { code: 65, description: '控制点' }]));
    expect(back).toEqual([{ code: 64, description: 'Señal' }, { code: 65, description: '控制点' }]);
    // 15 bytes hold five 3-byte characters, not five and a part.
    expect(parseClassLookup(encodeClassLookup([{ code: 66, description: '控制点控制点' }]))?.[0].description).toBe('控制点控制');
  });
});

describe('Classification Lookup on a COPC source', () => {
  it('reads the record from the COPC head', async () => {
    const { buffer } = buildSyntheticCopc({
      extraBytesVlr: lookupPayload(A), extraVlrRecordId: 0, extraVlrDescription: 'Classification',
    });
    const source = await CopcSource.open(new ArrayBufferRangeSource(buffer));
    expect(source.classLookup).toEqual(A.map(([code, description]) => ({ code, description })));
    expect(source.extraBytesRecord).toBeNull();
  });
});
