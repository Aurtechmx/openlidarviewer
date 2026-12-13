/**
 * Fill unclassified keeps the producer classes and derives only the gaps.
 * That mixed origin survives the text products: the CSV states each row's
 * origin (`source` for a kept producer class, `derived:<method>+filled` for a
 * filled gap), the XYZ adds a FILLED note, and both reopen as filled, so a
 * LAS made from them records `class-filled=yes` and the kept producer
 * classes. The 240 producer codes are checked row by row.
 */
import { describe, it, expect } from 'vitest';
import { loadXyz } from '../src/io/loadXyz';
import { loadLas } from '../src/io/loadLas';
import { PointCloud } from '../src/model/PointCloud';
import { exportCloudBytes, classificationOriginValue } from '../src/io/exporters';
import { convertCloud } from '../src/convert/convertCloud';
import { xyzCrsOf } from '../src/convert/writeAscii';

const METHOD = 'olv.class.derived-heuristic@3';
const N = 360;
const PRODUCER = [2, 3, 5, 6, 9];

const buf = (b: Uint8Array | string): ArrayBuffer => {
  const u = typeof b === 'string' ? new TextEncoder().encode(b) : b;
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;
};
const text = (b: Uint8Array): string => new TextDecoder().decode(b);
const latin1 = (b: Uint8Array): string => new TextDecoder('latin1').decode(b);

/** Every third point a gap (class 0 or 1): 120 gaps, 240 producer codes. */
const isGap = (i: number): boolean => i % 3 === 2;
const original = (): Uint8Array => Uint8Array.from({ length: N }, (_, i) => (isGap(i) ? i % 2 : PRODUCER[i % PRODUCER.length]!));

function filledScan(): PointCloud {
  const positions = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) positions.set([(i % 20) * 0.5, Math.floor(i / 20) * 0.5, 100 + (i % 7) * 0.1], i * 3);
  const pc = new PointCloud({ positions, classification: original(), origin: [500000, 4000000, 0], sourceFormat: 'las', name: 'scan.las' });
  const codes = original().map((c, i) => (isGap(i) ? (i % 4 === 0 ? 2 : 3) : c));
  pc.attachDerivedClassification(codes, METHOD, { filled: true });
  return pc;
}

/** The 240 producer codes, by row, are the original ones; every gap holds a derived class. */
function expectProducerKept(codes: ArrayLike<number>): void {
  const o = original();
  expect(codes.length).toBe(N);
  let kept = 0;
  for (let i = 0; i < N; i++) {
    if (isGap(i)) expect([2, 3]).toContain(codes[i]);
    else { expect(codes[i]).toBe(o[i]); kept++; }
  }
  expect(kept).toBe(240);
}

async function lasOf(pc: PointCloud): Promise<{ text: string; cloud: PointCloud }> {
  const bytes = convertCloud(pc, { format: 'las' }).file!.bytes;
  return { text: latin1(bytes), cloud: await loadLas(buf(bytes), 'las', 'out.las') };
}

function expectFilledLas(l: { text: string; cloud: PointCloud }): void {
  expect(l.text).toContain(`class-origin=derived; class-method=${METHOD}; class-filled=yes`);
  expect(l.text).toContain('Classes: producer classes kept; unclassified points derived by the viewer');
  expect(l.cloud.classMark).toMatchObject({ state: 'derived', method: METHOD, filled: true });
  expectProducerKept(l.cloud.classification!);
}

describe('Fill unclassified through CSV and XYZ', () => {
  it('the CSV states each row: source for the 240 kept codes, filled for the 120 gaps', async () => {
    const csv = text(exportCloudBytes(filledScan(), 'csv', false)).split('\n').filter((l) => l !== '');
    const head = csv[0]!.split(',');
    const at = head.indexOf('classification_origin');
    const cls = head.indexOf('classification');
    const rows = csv.slice(1).map((l) => l.split(','));
    expect(rows).toHaveLength(N);
    rows.forEach((r, i) => {
      expect(r[at]).toBe(isGap(i) ? `derived:${METHOD}+filled` : 'source');
      if (!isGap(i)) expect(Number(r[cls])).toBe(original()[i]);
    });
  });

  it('CSV -> reopen -> LAS keeps the filled flag and the kept producer classes', async () => {
    const reopened = await loadXyz(buf(exportCloudBytes(filledScan(), 'csv', false)), 'scan.csv');
    expect(reopened.classMark).toMatchObject({ state: 'derived', method: METHOD, filled: true });
    expect(reopened.metadata?.loadWarnings ?? []).not.toContainEqual(expect.stringContaining('more than one value'));
    expectProducerKept(reopened.classification!);
    expectFilledLas(await lasOf(reopened));
    // The next CSV, with no per-row record left, states the fill for the whole file.
    expect(classificationOriginValue(reopened)).toBe(`derived:${METHOD}+filled`);
    const second = await loadXyz(buf(exportCloudBytes(reopened, 'csv', false)), 'scan2.csv');
    expect(second.classMark).toMatchObject({ state: 'derived', method: METHOD, filled: true });
    expectFilledLas(await lasOf(second));
  });

  it('XYZ -> reopen -> LAS keeps the filled flag and the kept producer classes', async () => {
    const xyz = text(exportCloudBytes(filledScan(), 'xyz', false, undefined, undefined, undefined, xyzCrsOf(null)));
    expect(xyz).toContain('# classification: FILLED (producer classes kept; only unclassified points were derived)');
    expect(xyz).toContain(`# classification: DERIVED (heuristic ground/vegetation/building, ${METHOD}`);
    const reopened = await loadXyz(buf(xyz), 'scan.xyz');
    expect(reopened.classMark).toMatchObject({ state: 'derived', method: METHOD, filled: true });
    expectFilledLas(await lasOf(reopened));
  });

  it('the direct LAS keeps the same facts', async () => {
    expectFilledLas(await lasOf(filledScan()));
  });

  it('a whole derive is not marked filled, and +filled is read only on derived values', async () => {
    const pc = filledScan();
    const whole = new PointCloud({ positions: pc.positions.slice(), origin: [0, 0, 0], sourceFormat: 'las', name: 'w.las' });
    whole.attachDerivedClassification(pc.classification!.slice(), METHOD);
    const csv = text(exportCloudBytes(whole, 'csv', false));
    expect(csv).not.toContain('+filled');
    const again = await loadXyz(buf(csv), 'w.csv');
    expect(again.classMark.filled).toBeUndefined();
    const bad = await loadXyz(buf('x,y,z,classification,classification_origin\n1,2,3,2,cleared+filled\n'), 'bad.csv');
    expect(bad.classificationProvenance).toBe('source');
    expect((bad.metadata?.loadWarnings ?? []).join(' ')).toContain('cleared+filled');
  });

  it('a fill edited by hand writes one value for the whole file', () => {
    expect(classificationOriginValue(filledScan(), true)).toBe(`derived:${METHOD}+filled+edited`);
  });
});

describe('an appended CSV is filled only when every row kept a producer class or filled a gap', () => {
  const lines = (pc: PointCloud): string[] => text(exportCloudBytes(pc, 'csv', false)).trim().split('\n');
  function wholeDerive(): PointCloud {
    const pc = filledScan();
    const whole = new PointCloud({ positions: pc.positions.slice(), classification: original(), origin: [500000, 4000000, 0], sourceFormat: 'las', name: 'w.las' });
    const before = whole.classification!.slice();
    whole.classification!.set(pc.classification!);
    whole.setClassificationState('derived', METHOD, before);
    return whole;
  }
  function cleared(): PointCloud {
    const pc = new PointCloud({ positions: filledScan().positions.slice(), classification: original(), origin: [500000, 4000000, 0], sourceFormat: 'las', name: 'c.las' });
    const before = pc.classification!.slice();
    pc.classification!.fill(1);
    pc.setClassificationState('cleared', undefined, before);
    return pc;
  }
  const appended = (a: PointCloud, b: PointCloud): string => [...lines(a), ...lines(b).slice(1)].join('\n') + '\n';

  for (const [name, part] of [['a whole-scan derive', wholeDerive], ['a cleared scan', cleared]] as const) {
    it(`${name} appended to a fill reopens derived, not filled, and no export claims the producer classes kept`, async () => {
      const csv = appended(part(), filledScan());
      const r = await loadXyz(buf(csv), 'appended.csv');
      expect(r.classificationProvenance).toBe('derived');
      expect(r.classMark.filled).toBeFalsy();
      expect((r.metadata?.loadWarnings ?? []).join(' ')).toContain('more than one value');
      const xyz = text(exportCloudBytes(r, 'xyz', false, undefined, undefined, undefined, xyzCrsOf(null)));
      expect(xyz).not.toContain('FILLED');
      const las = latin1(convertCloud(r, { format: 'las' }).file!.bytes);
      expect(las).not.toContain('class-filled=yes');
      expect(las).not.toContain('producer classes kept');
      // One more round trip: the false claim does not appear once the warning is gone.
      const again = await loadXyz(buf(xyz), 'again.xyz');
      expect(again.classMark.filled).toBeFalsy();
    });
  }

  it('two fills with the same method still reopen filled', async () => {
    const r = await loadXyz(buf(appended(filledScan(), filledScan())), 'two.csv');
    expect(r.classMark).toMatchObject({ state: 'derived', method: METHOD, filled: true });
    expect(r.metadata?.loadWarnings ?? []).not.toContainEqual(expect.stringContaining('more than one value'));
  });

  it('rows of unknown origin beside a fill are not read as kept producer classes', async () => {
    const csv = `x,y,z,classification,classification_origin\n1,2,3,6,unknown\n2,2,3,2,derived:${METHOD}+filled\n3,2,3,5,source\n`;
    const r = await loadXyz(buf(csv), 'u.csv');
    expect(r.classificationProvenance).toBe('derived');
    expect(r.classMark.filled).toBeFalsy();
  });
});

