/**
 * Where the class codes came from survives a reopen: source, cleared, derived
 * (with its method) and hand-edited codes written to CSV, XYZ and LAS, opened
 * again through the app's real load path (page, parse worker, reply), and
 * written again. A LAS from any other writer, and an OpenLiDARViewer LAS of
 * source codes, stay `source` with no method.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadFile } from '../src/io/loadFile';
import { exportCloudBytes } from '../src/io/exporters';
import { convertCloud } from '../src/convert/convertCloud';
import { classificationDiffersFromSource } from '../src/export/fullResClassGuard';
import { OLV_DECLARATION_PREFIX, olvDeclarationLine, parseOlvDeclaration } from '../src/io/olvDeclaration';
import { fitProvenance } from '../src/convert/conversionEvents';
import { PointCloud } from '../src/model/PointCloud';
import { voxelDownsample } from '../src/process/voxelDownsample';
import { installInProcessParseWorker, type InProcessParseWorkerHandle } from './helpers/inProcessParseWorker';

const METHOD = 'olv.class.derived-heuristic@3';
const SOURCE_CODES = [2, 2, 3, 5, 6, 9];
const DERIVED_CODES = [2, 2, 3, 3, 2, 3];
const N = SOURCE_CODES.length;

let bridge: InProcessParseWorkerHandle;
beforeAll(async () => { bridge = await installInProcessParseWorker(); }, 30_000);
afterAll(() => bridge.restore());

function base(codes?: number[]): PointCloud {
  const positions = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) positions.set([i * 1.5, i * 0.25, 10 + i * 0.5], i * 3);
  return new PointCloud({
    positions,
    intensity: new Uint16Array(N).fill(100),
    ...(codes ? { classification: new Uint8Array(codes) } : {}),
    origin: [500000, 4000000, 100],
    sourceFormat: 'pcd',
    name: 'scan',
  });
}

interface Case {
  readonly name: string;
  readonly cloud: () => PointCloud;
  /** Points reclassified by hand in this session. */
  readonly handEdited: boolean;
  readonly codes: number[];
  readonly origin: string;
}

const editOne = (pc: PointCloud): PointCloud => { pc.classification![0] = 6; return pc; };
const EDITED_SOURCE = [6, ...SOURCE_CODES.slice(1)];
const EDITED_DERIVED = [6, ...DERIVED_CODES.slice(1)];

const CASES: Case[] = [
  { name: 'source', cloud: () => base(SOURCE_CODES), handEdited: false, codes: SOURCE_CODES, origin: 'source' },
  {
    name: 'derived',
    cloud: () => { const pc = base(); pc.attachDerivedClassification(new Uint8Array(DERIVED_CODES), METHOD); return pc; },
    handEdited: false, codes: DERIVED_CODES, origin: `derived:${METHOD}`,
  },
  {
    name: 'cleared',
    cloud: () => {
      const pc = base(SOURCE_CODES);
      const before = pc.classification!.slice();
      pc.classification!.fill(1);
      pc.setClassificationState('cleared', undefined, before);
      return pc;
    },
    handEdited: false, codes: new Array(N).fill(1), origin: 'cleared',
  },
  { name: 'source edited by hand', cloud: () => editOne(base(SOURCE_CODES)), handEdited: true, codes: EDITED_SOURCE, origin: 'edited' },
  {
    name: 'derived then edited by hand',
    cloud: () => { const pc = base(); pc.attachDerivedClassification(new Uint8Array(DERIVED_CODES), METHOD); return editOne(pc); },
    handEdited: true, codes: EDITED_DERIVED, origin: `derived:${METHOD}+edited`,
  },
];

type Target = 'csv' | 'xyz' | 'las14' | 'las';

/** The file the app writes for `pc`, with `handEdited` the session's hand-edit fact. */
function write(pc: PointCloud, target: Target, handEdited: boolean): Uint8Array {
  if (target === 'csv' || target === 'xyz') return exportCloudBytes(pc, target, false, undefined, undefined, undefined, undefined, handEdited);
  const edited = classificationDiffersFromSource(pc.classificationProvenance, handEdited ? 1 : 0);
  const { file, report } = convertCloud(pc, { format: target, classesEdited: edited, classesHandEdited: handEdited });
  expect(report.ok, JSON.stringify(report.log)).toBe(true);
  return file!.bytes;
}

const ext = (t: Target): string => (t === 'las14' ? 'las' : t);

async function reopen(bytes: Uint8Array, target: Target, name = 'scan'): Promise<PointCloud> {
  const { cloud } = await loadFile(new File([bytes.slice()], `${name}.${ext(target)}`));
  return cloud;
}

/** The class code and `classification_origin` of every CSV row. */
function csvRows(bytes: Uint8Array): { codes: number[]; origins: string[] } {
  const lines = new TextDecoder().decode(bytes).split('\n').filter((l) => l !== '' && !l.startsWith('#'));
  const head = lines[0].split(',');
  const c = head.indexOf('classification');
  const o = head.indexOf('classification_origin');
  expect(c).toBeGreaterThan(-1);
  expect(o).toBeGreaterThan(-1);
  const rows = lines.slice(1).map((l) => l.split(','));
  return { codes: rows.map((r) => Number(r[c])), origins: rows.map((r) => r[o]) };
}

/** The LAS Text Area Description text, read from the bytes. */
function textArea(bytes: Uint8Array): string {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let p = dv.getUint16(94, true);
  const count = dv.getUint32(100, true);
  for (let v = 0; v < count; v++) {
    const size = dv.getUint16(p + 20, true);
    if (dv.getUint16(p + 18, true) === 3) return new TextDecoder().decode(bytes.subarray(p + 54, p + 54 + size)).replace(/\0.*$/s, '');
    p += 54 + size;
  }
  return '';
}

/** The class codes of a LAS, from its records. */
function lasCodes(bytes: Uint8Array): number[] {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const offset = dv.getUint32(96, true);
  const format = bytes[104] & 0x3f;
  const len = dv.getUint16(105, true);
  const n = format >= 6 ? Number(dv.getBigUint64(247, true)) : dv.getUint32(107, true);
  return Array.from({ length: n }, (_, i) => (format >= 6 ? bytes[offset + i * len + 16] : bytes[offset + i * len + 15] & 0x1f));
}

/** Codes and origin of the CSV the reopened cloud writes, with no edits in the new session. */
function nextCsv(pc: PointCloud): { codes: number[]; origins: string[] } {
  return csvRows(write(pc, 'csv', false));
}

describe('class origin across a reopen through the parse worker', () => {
  for (const c of CASES) {
    for (const target of ['csv', 'xyz', 'las14', 'las'] as const) {
      it(`${c.name}: ${target} reopened writes the same codes and origin`, async () => {
        const first = write(c.cloud(), target, c.handEdited);
        const back = await reopen(first, target);
        expect(Array.from(back.classification!)).toEqual(c.codes);
        const csv = nextCsv(back);
        expect(csv.codes).toEqual(c.codes);
        expect(new Set(csv.origins)).toEqual(new Set([c.origin]));
        // The method travels only with derived codes.
        expect(back.derivedMethod).toBe(c.origin.startsWith('derived') ? METHOD : undefined);
      });
    }
  }

  for (const c of CASES) {
    it(`${c.name}: LAS reopened writes LAS that keeps the origin, the method and the edit record`, async () => {
      const first = write(c.cloud(), 'las14', c.handEdited);
      const back = await reopen(first, 'las14');
      const second = write(back, 'las14', false);
      expect(lasCodes(second)).toEqual(c.codes);
      const text = textArea(second);
      const derived = c.origin.startsWith('derived');
      if (derived) expect(text).toContain(`Classes: derived by the viewer (heuristic, ${METHOD})`);
      else expect(text).not.toContain('derived by the viewer');
      if (c.origin === 'source') {
        expect(text).toContain('Classes edited in app: no');
        expect(text).not.toContain(OLV_DECLARATION_PREFIX);
      } else if (c.handEdited) {
        expect(text).toMatch(/Classes edited in app: yes/);
        expect(text).toContain('class-edited=yes');
      } else {
        expect(text).toContain('Classes edited in app: yes');
      }
      // A third generation still reads the same.
      const third = await reopen(second, 'las14');
      expect(nextCsv(third).origins.every((o) => o === c.origin)).toBe(true);
    });
  }

  it('source codes edited in an earlier session say so in the next LAS, without a new edit', async () => {
    const c = CASES[3];
    const back = await reopen(write(c.cloud(), 'csv', true), 'csv');
    const text = textArea(write(back, 'las14', false));
    expect(text).toContain('Classes edited in app: yes, in an earlier session (as the source file records)');
    expect(text).toContain(`${OLV_DECLARATION_PREFIX} class-origin=source; class-edited=yes`);
  });
});

describe('a LAS the viewer did not write keeps its codes as the source', () => {
  it('a classified OpenLiDARViewer LAS of source codes reopens as source with no method', async () => {
    const back = await reopen(write(base(SOURCE_CODES), 'las14', false), 'las14');
    expect(back.classificationProvenance).toBe('source');
    expect(back.derivedMethod).toBeUndefined();
    expect(back.classMark.edited).toBeUndefined();
  });

  it('the same declaration under another System Identifier is ignored', async () => {
    const pc = base();
    pc.attachDerivedClassification(new Uint8Array(DERIVED_CODES), METHOD);
    const bytes = write(pc, 'las14', false).slice();
    expect(textArea(bytes)).toContain(`${OLV_DECLARATION_PREFIX} class-origin=derived; class-method=${METHOD}`);
    const other = new TextEncoder().encode('OtherTool'.padEnd(32, '\0'));
    bytes.set(other, 26);
    const back = await reopen(bytes, 'las14', 'native');
    expect(back.classificationProvenance).toBe('source');
    expect(back.derivedMethod).toBeUndefined();
    expect(new Set(nextCsv(back).origins)).toEqual(new Set(['source']));
  });
});

describe('the declaration line', () => {
  it('round-trips its facts and refuses what it does not know', () => {
    const line = olvDeclarationLine({ classOrigin: { state: 'derived', method: METHOD, filled: true, edited: true }, gpsTimeMeasured: true })!;
    expect(line).toBe(`${OLV_DECLARATION_PREFIX} class-origin=derived; class-method=${METHOD}; class-filled=yes; class-edited=yes; gps-time=measured`);
    expect(parseOlvDeclaration(`Other line\n${line}\nMore`)).toEqual({ classOrigin: { state: 'derived', method: METHOD, filled: true, edited: true }, gpsTimeMeasured: true });
    expect(olvDeclarationLine({ classOrigin: { state: 'source' } })).toBeNull();
    expect(parseOlvDeclaration('OpenLiDARViewer declaration v2: class-origin=derived')).toBeNull();
    expect(parseOlvDeclaration(`${OLV_DECLARATION_PREFIX} class-origin=invented`)).toBeNull();
    expect(parseOlvDeclaration(`${OLV_DECLARATION_PREFIX} class-origin=derived; class-method=bad method!`)).toEqual({ classOrigin: { state: 'derived' } });
  });

  it('is kept when the provenance text is trimmed to fit', () => {
    const pinned = [`${OLV_DECLARATION_PREFIX} class-origin=cleared`];
    const events = Array.from({ length: 3000 }, (_, i) => ({
      id: `e${i}`, kind: 'translated' as const, level: 'info' as const, points: 1, acknowledged: false, message: 'x'.repeat(40),
    }));
    const fit = fitProvenance(['Base line'], null, events, pinned);
    expect(fit.trimmed).toBe(true);
    expect(fit.lines[0]).toBe(pinned[0]);
  });
});

describe('a voxel-reduced cloud', () => {
  it('keeps the origin, the method and the edited mark of its codes', () => {
    const pc = base();
    pc.attachDerivedClassification(new Uint8Array(DERIVED_CODES), METHOD, { filled: true });
    pc.markClassesEdited();
    const reduced = voxelDownsample(pc, 2);
    expect(reduced.classificationProvenance).toBe('derived');
    expect(reduced.derivedMethod).toBe(METHOD);
    expect(reduced.classMark.filled).toBe(true);
    expect(reduced.classMark.edited).toBe(true);
    expect(reduced.derivedClassificationFrameInvalid).toBe(false);
  });

  it('keeps stale derived codes stale', () => {
    const pc = base();
    pc.attachDerivedClassification(new Uint8Array(DERIVED_CODES), METHOD);
    pc.markDerivedClassificationFrameInvalid();
    expect(voxelDownsample(pc, 2).derivedClassificationFrameInvalid).toBe(true);
  });
});
