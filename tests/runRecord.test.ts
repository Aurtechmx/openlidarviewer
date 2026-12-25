/**
 * runRecord.test.ts: parameter digests over closed schemas, strict JSON
 * reading, the basis of a run, input keys and the ticket that refuses a late
 * completion.
 */
import { afterEach, describe, it, expect, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { readClosedJson, schemaProblem, type ClosedSchema } from '../src/process/closedSchema';
import { BASIS_SCHEMA, basisOf, basisProblem, basisWarnings, inputKey, parametersSha256, RunSequence, runKey } from '../src/process/runRecord';
import type { AnalysedArea, AnalysedBasis } from '../src/terrain/export/analysedBasis';

const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
const num: ClosedSchema = { type: 'number' };
const text: ClosedSchema = { type: 'text' };
const record = (fields: Record<string, ClosedSchema>): ClosedSchema => ({ type: 'record', fields });

describe('parameter digest', () => {
  it('hashes compact JSON with keys in UTF-16 order at every level', () => {
    const schema = record({ b: num, a: record({ z: num, B: num }), 'é': text, list: { type: 'list', of: num } });
    const value = { list: [3, 1, 2], 'é': 'ß', b: 0.1, a: { z: 1, B: 2 } };
    expect(parametersSha256(schema, value)).toBe(sha('{"a":{"B":2,"z":1},"b":0.1,"list":[3,1,2],"é":"ß"}'));
  });

  it('sorts by code unit, not by code point', () => {
    // U+1F600 starts with the surrogate D83D, which sorts before U+FF5E.
    const schema = record({ '\uFF5E': num, '\u{1F600}': num });
    expect(parametersSha256(schema, { '\uFF5E': 1, '\u{1F600}': 2 })).toBe(sha('{"\u{1F600}":2,"\uFF5E":1}'));
  });

  it('gives negative zero and zero one digest, and array order two', () => {
    expect(parametersSha256(record({ v: num }), { v: -0 })).toBe(parametersSha256(record({ v: num }), { v: 0 }));
    const list = record({ v: { type: 'list', of: num } });
    expect(parametersSha256(list, { v: [1, 2] })).not.toBe(parametersSha256(list, { v: [2, 1] }));
  });

  it.each([
    ['NaN', { v: NaN }, /parameters\.v is not a finite number/],
    ['infinity', { v: -Infinity }, /not a finite number/],
    ['an unknown field', { v: 1, w: 2 }, /unknown field "w"/],
    ['a missing field', {}, /parameters\.v is missing/],
    ['undefined', { v: undefined }, /not a number/],
    ['text for a number', { v: '1' }, /not a number/],
    ['a bigint', { v: 1n }, /not a number/],
    ['a symbol key', { v: 1, [Symbol('s')]: 1 }, /unknown field/],
    ['a class instance', new (class { v = 1; })(), /not a record/],
    ['a field from the prototype', Object.create({ v: 1 }) as object, /not a record/],
  ])('refuses %s', (_what, value, message) => {
    expect(() => parametersSha256(record({ v: num }), value)).toThrow(message);
  });

  it('refuses unpaired surrogates and accepts a pair', () => {
    const schema = record({ t: text });
    for (const t of ['\uD83D', 'a\uDE00b', '\uDE00\uD83D']) expect(() => parametersSha256(schema, { t })).toThrow(/invalid Unicode/);
    expect(parametersSha256(schema, { t: '\u{1F600}' })).toMatch(/^[0-9a-f]{64}$/);
  });

  it('refuses a list that is not a plain array, or has a hole', () => {
    const list = record({ v: { type: 'list', of: num } });
    expect(() => parametersSha256(list, { v: new Float32Array(2) })).toThrow(/not a list/);
    expect(() => parametersSha256(list, { v: new Array(2) })).toThrow(/not a number/);
  });
});

describe('strict JSON', () => {
  const schema = record({ a: num, b: { type: 'nullable', of: record({ a: num }) } });
  const read = (s: string) => readClosedJson(new TextEncoder().encode(s), schema);
  it('reads a record that fits, with the same key at two levels', () => {
    expect(read('{"a":1,"b":{"a":2}}')).toEqual({ ok: true, value: { a: 1, b: { a: 2 } } });
  });
  it.each([
    ['a repeated key', '{"a":1,"b":null,"a":2}', /"a" is written twice/],
    ['a repeated key written with an escape', '{"a":1,"b":null,"\\u0061":2}', /"a" is written twice/],
    ['a repeated key in a nested record', '{"a":1,"b":{"a":1,"a":1}}', /written twice/],
    ['text that is not JSON', '{"a":1', /not JSON/],
    ['an escaped unpaired surrogate as a key', '{"a":1,"b":null,"\\ud800":1}', /unknown field/],
    ['a number too large to hold', '{"a":1e999,"b":null}', /not a finite number/],
    ['deep nesting', `${'['.repeat(40)}${']'.repeat(40)}`, /more than 32 levels/],
  ])('refuses %s', (_what, s, message) => {
    const r = read(s);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problem).toMatch(message);
  });
  it('refuses bytes that are not UTF-8, and a byte-order mark', () => {
    expect(readClosedJson(new Uint8Array([0x22, 0xff, 0x22]), text)).toEqual({ ok: false, problem: 'it is not UTF-8 text' });
    expect(readClosedJson(new Uint8Array([0xef, 0xbb, 0xbf, 0x31]), num).ok).toBe(false);
  });
  it('is not misled by braces, commas and quotes inside text', () => {
    const s = record({ a: text, b: text });
    expect(readClosedJson(new TextEncoder().encode('{"a":"{\\"b\\":1,\\"b\\"","b":"\\\\"}'), s).ok).toBe(true);
  });
});

describe('basis', () => {
  const plain: AnalysedBasis = { analysedPointCount: 90, declaredPointCount: 100, coverage: 'sampled', loadStride: null };
  const area = {
    name: 'North field', polygon: [[0, 0], [10, 0], [10, 10]], edgeTolerance: 1e-6, nodesRequired: 4, nodesRead: 3, complete: false, pastSource: true,
  } as unknown as AnalysedArea;

  it('maps a whole-source run and an area run', () => {
    expect(basisOf(plain)).toEqual({ coverage: 'sampled', scope: 'source', analysed: 90, declared: 100, area: null });
    const b = basisOf({ ...plain, area });
    expect(b.scope).toBe('area');
    expect(b.area).toMatchObject({ requiredNodes: 4, readNodes: 3, complete: false, pastSource: true });
    expect(b.area!.selectionSha256).toBe(sha('{"edgeTolerance":0.000001,"heightRange":null,"polygon":[[0,0],[10,0],[10,10]]}'));
    expect(schemaProblem(BASIS_SCHEMA, b)).toBeNull();
    expect(basisProblem(b)).toBeNull();
    expect(JSON.stringify(b)).not.toContain('North field');
  });

  it('gives another ring, height range or edge tolerance another selection digest', () => {
    const digest = (over: Partial<AnalysedArea>) => basisOf({ ...plain, area: { ...area, ...over } }).area!.selectionSha256;
    const all = [digest({}), digest({ polygon: [[0, 0], [10, 0], [10, 11]] }), digest({ heightRange: [0, 5] }), digest({ edgeTolerance: 1e-5 })];
    expect(new Set(all).size).toBe(4);
  });

  it('names a clip box, several scans and an area read in part', () => {
    expect(basisWarnings(plain)).toEqual([]);
    expect(basisWarnings({ ...plain, scanCount: 2, clip: {} as never })).toHaveLength(2);
    expect(basisWarnings({ ...plain, area })).toEqual(['Some points of the selected area could not be read.', 'The selected area reaches past the scan, and nothing was read there.']);
  });

  it('refuses a basis that contradicts itself', () => {
    const ok = basisOf({ ...plain, area });
    expect(basisProblem({ ...ok, scope: 'source' })).toMatch(/disagree/);
    expect(basisProblem({ ...ok, area: null })).toMatch(/disagree/);
    expect(basisProblem({ ...ok, area: { ...ok.area!, complete: true } })).toMatch(/nodes unread/);
    expect(basisProblem({ ...ok, area: { ...ok.area!, readNodes: 5 } })).toMatch(/more nodes/);
    expect(basisProblem({ ...ok, analysed: 101 })).toMatch(/more points than/);
    expect(basisProblem({ ...ok, analysed: 100 })).toBeNull();
    expect(basisProblem({ ...ok, analysed: 101, declared: null })).toBeNull();
  });
});

describe('run tickets', () => {
  it('gives every run its own job id and generation, and aborts the one before', () => {
    const seq = new RunSequence();
    const a = seq.begin();
    const b = seq.begin();
    expect(a.jobId).not.toBe(b.jobId);
    expect(b.generation).toBeGreaterThan(a.generation);
    expect(a.signal.aborted).toBe(true);
    expect([seq.isCurrent(a), seq.isCurrent(b)]).toEqual([false, true]);
    seq.invalidate();
    expect(seq.isCurrent(b)).toBe(false);
  });

  it('drops a completion that lands after a newer run began, whether it resolves or rejects', async () => {
    const seq = new RunSequence();
    const a = seq.begin();
    let settle!: (v: number) => void;
    let fail!: (e: unknown) => void;
    const late = seq.current(a, new Promise<number>((r) => { settle = r; }));
    const lateFailure = seq.current(a, new Promise<number>((_, r) => { fail = r; }));
    const b = seq.begin();
    settle(1);
    fail(new Error('read'));
    expect(await late).toBeNull();
    expect(await lateFailure).toBeNull();
    expect(await seq.current(b, Promise.resolve(2))).toEqual({ value: 2 });
    await expect(seq.current(b, Promise.reject(new Error('read')))).rejects.toThrow('read');
  });

  it('fits a tagged record to the schema its tag names, and to no other', () => {
    const rec = (fields: Record<string, ClosedSchema>): ClosedSchema => ({ type: 'record', fields: { op: { type: 'text' }, ...fields } });
    const s: ClosedSchema = { type: 'variant', tag: 'op', of: { a: rec({ n: { type: 'number' } }), b: rec({}) } };
    expect(schemaProblem(s, { op: 'a', n: 1 })).toBeNull();
    expect(schemaProblem(s, { op: 'b' })).toBeNull();
    for (const v of [{ op: 'b', n: 1 }, { op: 'a' }, { op: 'c' }, { op: 'constructor' }, {}, null, ['a']]) expect(schemaProblem(s, v)).not.toBeNull();
  });

  it('refuses an input listed twice and keys an input without a file hash to this session', () => {
    const seq = new RunSequence();
    const file = inputKey('scan', 'a'.repeat(64));
    expect(file).toEqual({ id: 'scan', identity: 'sha256', value: 'a'.repeat(64) });
    const local = inputKey('scan', null);
    expect(local.identity).toBe('session-only');
    expect(local.value).toMatch(/^[0-9a-f-]{36}:scan$/);
    const method = { id: 'olv.test', version: 1 };
    expect(runKey(seq.begin(), [file], 'b'.repeat(64), method)).toMatchObject({ inputs: [file], method });
    expect(() => runKey(seq.begin(), [file, local], 'b'.repeat(64), method)).toThrow('the input "scan" is listed twice');
  });
});

describe('a page served over plain HTTP, where crypto.randomUUID does not exist', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

  it('loads, and gives every run and page load an ID of its own', async () => {
    const real = globalThis.crypto;
    vi.stubGlobal('crypto', { getRandomValues: real.getRandomValues.bind(real) });
    const load = async () => { vi.resetModules(); return import('../src/process/runRecord'); };
    const a = await load();
    const seq = new a.RunSequence();
    const jobs = [seq.begin().jobId, seq.begin().jobId];
    for (const id of jobs) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(jobs[0]).not.toBe(jobs[1]);
    const key = a.inputKey('scan', null).value;
    expect(key).toMatch(/^[0-9a-f-]{36}:scan$/);
    expect((await load()).inputKey('scan', null).value).not.toBe(key);
  });
});
