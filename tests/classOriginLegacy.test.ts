/**
 * OpenLiDARViewer LAS files written before the v1 declaration line state
 * derived classes only in their provenance prose. Reopening one keeps the
 * derived origin, the method and the gap-fill fact, read from that exact
 * wording in an OLV-authored, OLV-labelled record only. Wording that says the
 * classes were changed in the viewer but not how gives an unknown origin,
 * never `source` and never hand edits, in every later export too. Another writer's file with the same text stays source.
 */
import { describe, it, expect } from 'vitest';
import { loadLas } from '../src/io/loadLas';
import { PointCloud } from '../src/model/PointCloud';
import { convertCloud } from '../src/convert/convertCloud';
import { classificationOriginValue, exportCloudBytes, toXyzBytes } from '../src/io/exporters';
import { CLASS_ORIGIN_UNKNOWN_NOTE } from '../src/export/clearedClassNote';
import { loadXyz } from '../src/io/loadXyz';
import { OLV_DECLARATION_PREFIX, legacyClassOrigin, parseOlvDeclaration } from '../src/io/olvDeclaration';
import { classifyOfferFor, producerClassesLive } from '../src/render/class/classifyOffer';
import { clipCloud } from '../src/render/clip/clipCloud';

const METHOD = 'olv.class.derived-heuristic@3';
const N = 360;

const buf = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const latin1 = (b: Uint8Array): string => new TextDecoder('latin1').decode(b);

function scan(codes?: Uint8Array): PointCloud {
  const positions = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) positions.set([(i % 20) * 0.5, Math.floor(i / 20) * 0.5, 100 + (i % 7) * 0.1], i * 3);
  return new PointCloud({ positions, ...(codes ? { classification: codes } : {}), origin: [500000, 4000000, 0], sourceFormat: 'las', name: 'scan.las' });
}
/** A clip that keeps the points with x up to 4.5 (half of each row). */
const HALF = { box: { min: [-1, -1, -1000] as [number, number, number], max: [4.6, 100, 1000] as [number, number, number] }, mode: 'keep-inside' as const, enabled: true };
const derivedCodes = (): Uint8Array => Uint8Array.from({ length: N }, (_, i) => (i % 3 === 0 ? 3 : 2));
const producerCodes = (): Uint8Array => Uint8Array.from({ length: N }, (_, i) => (i % 3 === 0 ? 1 : i % 3 === 1 ? 6 : 2));

/** A file as the earlier build wrote it: the current file with its v1 line blanked. */
function legacy(bytes: Uint8Array): Uint8Array {
  const out = bytes.slice();
  const at = latin1(out).indexOf(OLV_DECLARATION_PREFIX);
  expect(at).toBeGreaterThan(0);
  for (let i = at; out[i] !== 0x0a && out[i] !== 0; i++) out[i] = 0x20;
  expect(latin1(out)).not.toContain(OLV_DECLARATION_PREFIX);
  return out;
}

/** Replace a fixed-width ASCII field. */
function patch(bytes: Uint8Array, from: string, to: string): Uint8Array {
  const out = bytes.slice();
  const at = latin1(out).indexOf(from);
  expect(at).toBeGreaterThanOrEqual(0);
  for (let k = 0; k < from.length; k++) out[at + k] = k < to.length ? to.charCodeAt(k) : 0;
  return out;
}

function derivedLas(): Uint8Array {
  const pc = scan();
  pc.attachDerivedClassification(derivedCodes(), METHOD);
  return convertCloud(pc, { format: 'las' }).file!.bytes;
}

describe('class origin of OLV LAS files from earlier builds', () => {
  it('reads the exact derived wording: origin, method, codes and warning survive re-export', async () => {
    const old = legacy(derivedLas());
    expect(latin1(old)).toContain(`Classes: derived by the viewer (heuristic, ${METHOD}), not survey-grade. Validate before use.`);
    const reopened = await loadLas(buf(old), 'las', 'old.las');
    expect(reopened.classificationProvenance).toBe('derived');
    expect(reopened.derivedMethod).toBe(METHOD);
    expect(classificationOriginValue(reopened)).toBe(`derived:${METHOD}`);
    expect(Array.from(reopened.classification!)).toEqual(Array.from(derivedCodes()));
    const again = convertCloud(reopened, { format: 'las' }).file!.bytes;
    const text = latin1(again);
    expect(text).toContain(`${OLV_DECLARATION_PREFIX} class-origin=derived; class-method=${METHOD}`);
    expect(text).toContain('not survey-grade');
    const third = await loadLas(buf(again), 'las', 'again.las');
    expect(third.derivedMethod).toBe(METHOD);
    expect(Array.from(third.classification!)).toEqual(Array.from(derivedCodes()));
  });

  it('reads the gap-fill wording as derived with the producer classes kept', async () => {
    const pc = scan(producerCodes());
    const filled = producerCodes().map((c) => (c === 1 ? 2 : c));
    pc.attachDerivedClassification(filled, METHOD, { filled: true });
    const old = legacy(convertCloud(pc, { format: 'las' }).file!.bytes);
    expect(latin1(old)).toContain('Classes: producer classes kept; unclassified points derived by the viewer');
    const reopened = await loadLas(buf(old), 'las', 'old.las');
    expect(reopened.classMark).toMatchObject({ state: 'derived', method: METHOD, filled: true });
    expect(latin1(convertCloud(reopened, { format: 'las' }).file!.bytes)).toContain('class-filled=yes');
  });

  it('another writer with the same text, or another record label, stays source', async () => {
    const old = legacy(derivedLas());
    const foreign = patch(old, 'OpenLiDARViewer\0', 'OtherWriter\0');
    const a = await loadLas(buf(foreign), 'las', 'foreign.las');
    expect(a.classificationProvenance).toBe('source');
    expect(a.derivedMethod).toBeUndefined();
    const relabelled = patch(old, 'OpenLiDARViewer provenance', 'Other provenance');
    const b = await loadLas(buf(relabelled), 'las', 'relabelled.las');
    expect(b.classificationProvenance).toBe('source');
    expect(b.classMark.edited).toBeUndefined();
  });

  it('classes changed in the viewer with no derived wording have an unknown origin, not source', async () => {
    const pc = scan(producerCodes());
    const before = pc.classification!.slice();
    pc.classification!.fill(1);
    pc.setClassificationState('cleared', undefined, before);
    const old = legacy(convertCloud(pc, { format: 'las' }).file!.bytes);
    expect(latin1(old)).toContain('Classes edited in app: yes');
    const reopened = await loadLas(buf(old), 'las', 'old.las');
    expect(reopened.classMark).toMatchObject({ state: 'source', originUnknown: true });
    expect(reopened.classMark.edited).toBeUndefined();
    expect(classificationOriginValue(reopened)).toBe('unknown');
    expect((reopened.metadata?.loadWarnings ?? []).join(' ')).toContain('origin is unknown');
  });

  it('only the precise wording names a method', () => {
    expect(legacyClassOrigin(`Classes: derived by the viewer (heuristic, ${METHOD}), not survey-grade. Validate before use.`)?.classOrigin).toEqual({ state: 'derived', method: METHOD });
    const loose = legacyClassOrigin(`Classes: derived by the viewer (heuristic ${METHOD}) maybe`);
    expect(loose?.classOrigin).toEqual({ state: 'source', originUnknown: true });
    expect(loose?.classOriginNote).toBeTruthy();
    expect(legacyClassOrigin('Classes edited in app: no')).toBeNull();
  });

  it('a current file with source codes and no declaration stays source', async () => {
    const reopened = await loadLas(buf(convertCloud(scan(producerCodes()), { format: 'las' }).file!.bytes), 'las', 'src.las');
    expect(classificationOriginValue(reopened)).toBe('source');
    expect(reopened.metadata?.loadWarnings ?? []).not.toContainEqual(expect.stringContaining('origin is unknown'));
  });

  it('only the derived line is blanked: an auto-derived file reads as unknown origin', async () => {
    const plain = legacy(derivedLas());
    const at = latin1(plain).indexOf('Classes: derived by the viewer');
    expect(at).toBeGreaterThan(0);
    const old = plain.slice();
    for (let i = at; old[i] !== 0x0a && old[i] !== 0; i++) old[i] = 0x20;
    expect(latin1(old)).toContain('Classes edited in app: yes');
    const reopened = await loadLas(buf(old), 'las', 'old.las');
    expect(reopened.classMark).toMatchObject({ state: 'source', originUnknown: true });
    expect(reopened.classMark.edited).toBeUndefined();
  });
});

describe('codes of unknown origin keep that origin in every export', () => {
  /** A v0.7.1-style LAS: classes cleared in the viewer, only "Classes edited in app: yes" written. */
  async function unknownOrigin(): Promise<PointCloud> {
    const pc = scan(producerCodes());
    const before = pc.classification!.slice();
    pc.classification!.fill(1);
    pc.setClassificationState('cleared', undefined, before);
    return loadLas(buf(legacy(convertCloud(pc, { format: 'las' }).file!.bytes)), 'las', 'old.las');
  }

  it('LAS: written as class-origin=unknown, never source or hand edited, and read back with the note', async () => {
    const r1 = await unknownOrigin();
    const bytes = convertCloud(r1, { format: 'las' }).file!.bytes;
    const text = latin1(bytes);
    expect(text).toContain(`${OLV_DECLARATION_PREFIX} class-origin=unknown`);
    expect(text).not.toContain('class-origin=source');
    expect(text).not.toContain('class-edited=yes');
    expect(text).toContain("Classes: origin unknown (changed in an earlier OpenLiDARViewer build, or the file's record of it could not be read; not known to be the producer's classes)");
    // The class-edit line says the origin is unknown, not "no".
    expect(text).toContain("Classes edited in app: origin unknown (changed in an earlier OpenLiDARViewer build, or the file's record of it could not be read; not known to be the producer's classes)");
    expect(text).not.toContain('Classes edited in app: no');
    const r2 = await loadLas(buf(bytes), 'las', 'again.las');
    expect(r2.classMark).toMatchObject({ state: 'source', originUnknown: true });
    expect(r2.classMark.edited).toBeUndefined();
    expect((r2.metadata?.loadWarnings ?? []).join(' ')).toContain('unknown origin');
    // A third round trip still says so.
    expect(latin1(convertCloud(r2, { format: 'las' }).file!.bytes)).toContain('class-origin=unknown');
  });

  it('XYZ: the ORIGIN UNKNOWN note, no EDITED note, read back as unknown', async () => {
    const r1 = await unknownOrigin();
    const xyz = new TextDecoder().decode(exportCloudBytes(r1, 'xyz', false));
    expect(xyz).toContain("# classification: ORIGIN UNKNOWN (changed in an earlier OpenLiDARViewer build, or the file's record of it could not be read; not known to be the producer's classes)");
    expect(xyz).not.toContain('EDITED');
    const back = await loadXyz(new TextEncoder().encode(xyz).buffer as ArrayBuffer, 'again.xyz');
    expect(back.classMark).toMatchObject({ state: 'source', originUnknown: true });
    expect(back.classMark.edited).toBeUndefined();
    expect((back.metadata?.loadWarnings ?? []).join(' ')).toContain('unknown origin');
  });

  it('CSV: classification_origin unknown, and unknown+edited after a hand edit; both read back', async () => {
    const r1 = await unknownOrigin();
    const csv = new TextDecoder().decode(exportCloudBytes(r1, 'csv', false));
    expect(csv.split('\n')[1]!.split(',').pop()).toBe('unknown');
    const back = await loadXyz(new TextEncoder().encode(csv).buffer as ArrayBuffer, 'again.csv');
    expect(back.classMark).toMatchObject({ state: 'source', originUnknown: true });
    expect(back.classMark.edited).toBeUndefined();
    const edited = new TextDecoder().decode(exportCloudBytes(r1, 'csv', false, undefined, undefined, undefined, undefined, true));
    expect(edited.split('\n')[1]!.split(',').pop()).toBe('unknown+edited');
    const back2 = await loadXyz(new TextEncoder().encode(edited).buffer as ArrayBuffer, 'edited.csv');
    expect(back2.classMark).toMatchObject({ state: 'source', originUnknown: true, edited: true });
    expect(classificationOriginValue(back2)).toBe('unknown+edited');
  });

  it('the v1 key parses as unknown origin, with class-edited kept', () => {
    expect(parseOlvDeclaration(`${OLV_DECLARATION_PREFIX} class-origin=unknown; class-edited=yes`)?.classOrigin).toEqual({ state: 'source', originUnknown: true, edited: true });
    expect(parseOlvDeclaration(`${OLV_DECLARATION_PREFIX} class-origin=unknown`)?.classOriginNote).toContain('unknown origin');
  });

  it('Fill unclassified is not offered: the codes are not counted as producer classes', async () => {
    const r1 = await unknownOrigin();
    expect(producerClassesLive(r1)).toBe(0);
    expect(classifyOfferFor(r1).kind).toBe('auto');
  });

  it('a whole-scan derive and its restore bring the unknown origin back, and a clip keeps it', async () => {
    const r1 = await unknownOrigin();
    const before = r1.classification!.slice();
    r1.classification!.set(derivedCodes());
    r1.setClassificationState('derived', METHOD, before);
    expect(r1.classMark.originUnknown).toBeUndefined();
    expect(classificationOriginValue(r1)).toBe(`derived:${METHOD}`);
    const clipped = clipCloud(r1, HALF);
    r1.classification!.set(r1.originalClassification!);
    r1.setClassificationState('source');
    expect(r1.classMark).toMatchObject({ state: 'source', originUnknown: true });
    expect(clipped.sourceClassOriginUnknown).toBe(true);
    const subset = clipCloud(r1, HALF);
    expect(classificationOriginValue(subset)).toBe('unknown');
  });
});


describe('an XYZ made of appended parts states the origin of every part', () => {
  const N = 6;
  function part(codes?: number[]): PointCloud {
    const positions = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) positions.set([i * 1.5, i * 0.25, 10 + i * 0.5], i * 3);
    return new PointCloud({ positions, intensity: new Uint16Array(N).fill(100), ...(codes ? { classification: new Uint8Array(codes) } : {}), origin: [500000, 4000000, 100], sourceFormat: 'pcd', name: 'scan' });
  }
  const xyz = (c: PointCloud): string => new TextDecoder().decode(toXyzBytes(c));
  const open = (text: string) => loadXyz(new TextEncoder().encode(text).buffer as ArrayBuffer, 'both.xyz');
  const producer = () => part([2, 2, 3, 5, 6, 9]);
  const derived = () => { const c = part(); c.attachDerivedClassification(new Uint8Array([2, 2, 3, 3, 2, 3]), 'olv.class.derived-heuristic@3'); return c; };
  const unknown = () => { const c = producer(); c.markClassOriginUnknown(); return c; };
  const warnings = (c: PointCloud): string => (c.metadata?.loadWarnings ?? []).join(' ');

  it('reads a derived part after a producer part as derived, with a warning', async () => {
    const pc = await open(xyz(producer()) + xyz(derived()));
    expect(pc.classMark).toMatchObject({ state: 'derived', method: 'olv.class.derived-heuristic@3' });
    expect(pc.classMark.filled).toBeUndefined();
    expect(warnings(pc)).toMatch(/appended parts of this file state different class origins \(source, derived\)/);
  });

  it('reads any part of unknown origin as unknown for the whole file', async () => {
    const pc = await open(xyz(derived()) + xyz(unknown()));
    expect(pc.classMark).toMatchObject({ state: 'source', originUnknown: true });
    expect(warnings(pc)).toMatch(/different class origins \(derived, unknown\)/);
    expect(warnings(pc)).toContain(CLASS_ORIGIN_UNKNOWN_NOTE);
  });

  it('never marks mixed parts filled, and keeps a single origin without a warning', async () => {
    const filled = () => { const c = producer(); c.setClassificationState('derived', 'olv.class.derived-heuristic@3', undefined, { filled: true }); return c; };
    const mixed = await open(xyz(filled()) + xyz(derived()));
    expect(mixed.classMark.state).toBe('derived');
    expect(mixed.classMark.filled).toBeUndefined();
    const same = await open(xyz(filled()) + xyz(filled()));
    expect(same.classMark).toMatchObject({ state: 'derived', filled: true });
    expect(warnings(same)).not.toMatch(/appended parts/);
    const plain = await open(xyz(producer()) + xyz(producer()));
    expect(plain.classMark.state).toBe('source');
    expect(plain.classMark.originUnknown).toBeUndefined();
  });

  const FOREIGN = /line 9\) does not start an OpenLiDARViewer export, so the rows after it may have been appended from another file\. The classes are marked derived, as the file states, but that is not known to hold for those rows\./;
  const EARLIER_BUILD = /earlier OpenLiDARViewer build/;

  it('keeps an OLV derived XYZ with a comment line among its rows derived, and says the comment may start another file', async () => {
    const text = xyz(derived());
    const lines = text.trimEnd().split('\n');
    // The note, the columns line, then 6 rows: the comment goes after row 4, at line 7.
    const commented = [...lines.slice(0, 6), '# survey points from contractor', ...lines.slice(6)].join('\n') + '\n';
    const pc = await open(commented);
    expect(pc.classificationProvenance).toBe('derived');
    expect(pc.classMark).toMatchObject({ state: 'derived', method: 'olv.class.derived-heuristic@3' });
    expect(pc.classMark.originUnknown).toBeUndefined();
    expect(warnings(pc)).toMatch(/line 7\) does not start an OpenLiDARViewer export/);
    expect(warnings(pc)).not.toMatch(/appended parts/);
    expect(warnings(pc)).not.toMatch(EARLIER_BUILD);
    // A re-export states the derived origin again, never an unknown one.
    const again = xyz(pc);
    expect(again).toContain('# classification: DERIVED');
    expect(again).not.toContain('ORIGIN UNKNOWN');
  });

  it('cat of an OLV derived XYZ and a third-party XYZ: derived, with a warning that is true', async () => {
    const third = '# exported by another tool\n# x y z intensity class\n1 2 3 100 5\n4 5 6 100 6\n';
    const pc = await open(xyz(derived()) + third);
    expect(pc.pointCount).toBe(N + 2);
    expect(pc.classMark).toMatchObject({ state: 'derived' });
    expect(pc.classMark.originUnknown).toBeUndefined();
    expect(warnings(pc)).toMatch(FOREIGN);
    expect(warnings(pc)).not.toContain(CLASS_ORIGIN_UNKNOWN_NOTE);
    expect(warnings(pc)).not.toMatch(EARLIER_BUILD);
    expect(xyz(pc)).not.toContain('ORIGIN UNKNOWN');
  });

  it('two OLV exports with different notes: unchanged, and no comment warning', async () => {
    const cleared = () => { const c = producer(); c.setClassificationState('cleared'); return c; };
    const pc = await open(xyz(derived()) + xyz(cleared()));
    expect(pc.classMark).toMatchObject({ state: 'derived', method: 'olv.class.derived-heuristic@3' });
    expect(warnings(pc)).toMatch(/different class origins \(derived, cleared\)/);
    expect(warnings(pc)).not.toMatch(/does not start an OpenLiDARViewer export/);
    const back = await open(xyz(producer()) + xyz(derived()));
    expect(warnings(back)).not.toMatch(/does not start an OpenLiDARViewer export/);
  });

  it('a comment among rows of a file with no class note gives no class warning', async () => {
    const pc = await open('1 2 3 100 2\n4 5 6 100 2\n# second strip\n7 8 9 100 6\n');
    expect(pc.classMark.state).toBe('source');
    expect(warnings(pc)).not.toMatch(/OpenLiDARViewer export/);
  });
});
