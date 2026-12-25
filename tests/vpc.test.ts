/**
 * The local tile index: reading a manifest and matching its references to the
 * files the user chose. Nothing here opens, fetches or lists a file.
 */
import { describe, expect, it } from 'vitest';
import {
  VPC_MAX_BYTES, VPC_MAX_DEPTH, VPC_MAX_FEATURES, VPC_MAX_FILES, VpcError,
  parseVpc, resolveVpcAssets, selectionByPath, tilePath, type VpcIndex,
} from '../src/io/vpc';

const bytes = (v: unknown): Uint8Array => new TextEncoder().encode(typeof v === 'string' ? v : JSON.stringify(v));
const feature = (id: unknown, href: unknown, properties: Record<string, unknown> = {}): Record<string, unknown> => ({
  type: 'Feature', stac_version: '1.0.0', id, geometry: null, properties,
  assets: { data: { href } },
});
const collection = (...features: unknown[]): Record<string, unknown> => ({ type: 'FeatureCollection', features });
const index = (...features: unknown[]): VpcIndex => parseVpc(bytes(collection(...features)));

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(VpcError);
    expect((e as VpcError).message.length).toBeGreaterThan(10);
    expect((e as VpcError).action.length).toBeGreaterThan(5);
    return (e as VpcError).code;
  }
  return 'no error';
}

/** Files are stand-ins: the resolver never looks inside one. */
const chosen = (...paths: string[]) => selectionByPath(paths.map((path) => ({ path, file: { path } })));
const one = (href: unknown, ...paths: string[]) => resolveVpcAssets(index(feature('a', href)), chosen(...paths), new Map()).get('a')!;

describe('parseVpc limits', () => {
  it('states the limits', () => {
    expect([VPC_MAX_BYTES, VPC_MAX_FEATURES, VPC_MAX_FILES]).toEqual([8 * 1024 * 1024, 10_000, 10_000]);
  });

  it('refuses more than 8 MiB before the text is parsed, and reads exactly 8 MiB', () => {
    const at = (size: number): Uint8Array => {
      const out = new Uint8Array(size).fill(0x20);
      out.set(bytes(collection(feature('a', 'a.las'))));
      return out;
    };
    expect(parseVpc(at(VPC_MAX_BYTES)).tiles).toHaveLength(1);
    expect(codeOf(() => parseVpc(at(VPC_MAX_BYTES + 1)))).toBe('vpc.tooLarge');
    // The size is judged first: these bytes are not JSON either.
    expect(codeOf(() => parseVpc(new Uint8Array(VPC_MAX_BYTES + 1)))).toBe('vpc.tooLarge');
  });

  it('reads 10,000 features and refuses 10,001', () => {
    const many = (n: number) => bytes(collection(...Array.from({ length: n }, (_, i) => feature(`t${i}`, `t${i}.las`))));
    expect(parseVpc(many(VPC_MAX_FEATURES)).tiles).toHaveLength(10_000);
    expect(codeOf(() => parseVpc(many(VPC_MAX_FEATURES + 1)))).toBe('vpc.tooManyFeatures');
  });

  it('refuses nesting past the limit without parsing it, and ignores brackets inside text', () => {
    const nested = (d: number): string => '['.repeat(d) + ']'.repeat(d);
    expect(codeOf(() => parseVpc(bytes(`{"type":"FeatureCollection","features":[],"x":${nested(VPC_MAX_DEPTH)}}`)))).toBe('vpc.tooDeep');
    expect(codeOf(() => parseVpc(bytes('['.repeat(1_000_000))))).toBe('vpc.tooDeep');
    expect(index({ ...feature('a', 'a.las'), title: `\\"${'['.repeat(200)}` }).tiles).toHaveLength(1);
  });
});

describe('parseVpc structure', () => {
  it.each([
    ['an empty file', new Uint8Array(0), 'vpc.notJson'],
    ['text that is not JSON', bytes('LASF'), 'vpc.notJson'],
    ['bytes that are not UTF-8', new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]), 'vpc.notText'],
    ['a list', bytes('[]'), 'vpc.notCollection'],
    ['null', bytes('null'), 'vpc.notCollection'],
    ['another type', bytes({ type: 'Feature', features: [] }), 'vpc.notCollection'],
    ['features that are not a list', bytes({ type: 'FeatureCollection', features: {} }), 'vpc.notCollection'],
    ['a type found only on the prototype', bytes('{"__proto__":{"type":"FeatureCollection","features":[]}}'), 'vpc.notCollection'],
    ['no features', bytes(collection()), 'vpc.noFeatures'],
    ['a feature that is not an object', bytes(collection(7)), 'vpc.badFeature'],
    ['an entry of another type', bytes(collection({ ...feature('a', 'a.las'), type: 'Item' })), 'vpc.badFeature'],
    ['a missing identifier', bytes(collection(feature(undefined, 'a.las'))), 'vpc.badId'],
    ['an empty identifier', bytes(collection(feature('', 'a.las'))), 'vpc.badId'],
    ['an identifier that is an object', bytes(collection(feature({}, 'a.las'))), 'vpc.badId'],
    ['a repeated identifier', bytes(collection(feature('a', 'a.las'), feature('a', 'b.las'))), 'vpc.duplicateId'],
    ['a number repeating a text identifier', bytes(collection(feature('7', 'a.las'), feature(7, 'b.las'))), 'vpc.duplicateId'],
  ])('refuses %s', (_name, input, code) => {
    expect(codeOf(() => parseVpc(input))).toBe(code);
  });

  it('reads a byte order mark, and identifiers named after object members', () => {
    const text = JSON.stringify(collection(feature('constructor', 'a.las'), feature('toString', 'b.las'), feature('__proto__', 'c.las')));
    const got = parseVpc(bytes(`\uFEFF${text}`));
    expect(got.tiles.map((t) => t.id)).toEqual(['constructor', 'toString', '__proto__']);
    const r = resolveVpcAssets(got, chosen('a.las', 'c.las'), new Map());
    expect([...r].map(([id, v]) => [id, v.state])).toEqual([['constructor', 'linked'], ['toString', 'missing'], ['__proto__', 'linked']]);
  });

  it('does not read assets, properties or an href from a prototype key', () => {
    const got = parseVpc(bytes('{"type":"FeatureCollection","features":[{"type":"Feature","id":"a","__proto__":{"assets":{"data":{"href":"a.las"}}},"properties":{"__proto__":{"pc:count":5}}}]}'));
    expect(got.tiles[0]!.asset).toMatchObject({ kind: 'none' });
    expect(got.tiles[0]!.declared.count).toBeNull();
    expect(({} as Record<string, unknown>)['pc:count']).toBeUndefined();
    // Only the entry's own values count, also when a page script has added to Object.prototype.
    Object.defineProperty(Object.prototype, 'pc:count', { value: 5, configurable: true });
    try {
      expect(index(feature('b', 'b.las')).tiles[0]!.declared.count).toBeNull();
    } finally {
      delete (Object.prototype as Record<string, unknown>)['pc:count'];
    }
  });
});

describe('what the index states about a tile', () => {
  it('keeps the count, the native bounds, the system and the map footprint apart', () => {
    const t = index({
      ...feature('a', './a.laz', { 'pc:count': 900, 'proj:bbox': [1, 2, 3, 4, 5, 6], 'proj:epsg': 32613, 'proj:wkt2': 'PROJCRS["x"]', title: '<img src=x onerror=alert(1)>' }),
      bbox: [-105, 40, -104, 41],
    }).tiles[0]!;
    expect(t.declared).toEqual({
      count: 900, bounds: { min: [1, 2, 3], max: [4, 5, 6] }, epsg: 32613, wkt: 'PROJCRS["x"]', footprint: [-105, 40, -104, 41], notes: [],
    });
    expect(t.title).toBe('<img src=x onerror=alert(1)>');
  });

  it('reads plan bounds with no heights, and a code written as text', () => {
    const d = index(feature('a', 'a.las', { 'proj:bbox': [1, 2, 4, 5], 'proj:code': 'EPSG:32613' })).tiles[0]!.declared;
    expect(d.bounds).toEqual({ min: [1, 2, null], max: [4, 5, null] });
    expect(d.epsg).toBe(32613);
  });

  it('leaves out a figure it cannot use and says so', () => {
    const d = index(feature('a', 'a.las', { 'pc:count': -4, 'proj:bbox': [4, 2, 1, 5], 'proj:epsg': 'abc' })).tiles[0]!.declared;
    expect([d.count, d.bounds, d.epsg]).toEqual([null, null, null]);
    expect(d.notes).toHaveLength(3);
    for (const bad of [1.5, Number.MAX_SAFE_INTEGER + 1, '900', {}]) {
      expect(index(feature('a', 'a.las', { 'pc:count': bad })).tiles[0]!.declared.count).toBeNull();
    }
    for (const bad of [[1, 2, 3], [1, 2, 'x', 5], 'x', [1, 2, null, 5]]) {
      expect(index(feature('a', 'a.las', { 'proj:bbox': bad })).tiles[0]!.declared.bounds).toBeNull();
    }
  });

  it('prefers the data asset, else the one point file, else reports the choice', () => {
    const withAssets = (assets: unknown) => index({ type: 'Feature', id: 'a', properties: {}, assets }).tiles[0]!.asset;
    expect(withAssets({ thumb: { href: 'x.png' }, data: { href: 'a.laz' }, other: { href: 'b.laz' } })).toMatchObject({ kind: 'path', path: 'a.laz' });
    expect(withAssets({ thumb: { href: 'x.png' }, cloud: { href: './t/b.copc.laz' } })).toMatchObject({ kind: 'path', path: 't/b.copc.laz' });
    expect(withAssets({ one: { href: 'a.laz' }, two: { href: 'b.las' } })).toMatchObject({ kind: 'several' });
    expect(withAssets({ one: { href: 'a.laz' }, two: { href: './a.laz' } })).toMatchObject({ kind: 'path', path: 'a.laz' });
    expect(withAssets({ thumb: { href: 'x.png' } })).toMatchObject({ kind: 'none' });
    expect(withAssets(undefined)).toMatchObject({ kind: 'none' });
    expect(withAssets([{ href: 'a.laz' }])).toMatchObject({ kind: 'none' });
    expect(withAssets({ data: { href: 5 } })).toMatchObject({ kind: 'none' });
  });

  it('keeps every refused reference refused, under any asset name', () => {
    const got = (assets: unknown) => {
      const idx = index({ type: 'Feature', id: 'a', properties: {}, assets });
      const link = resolveVpcAssets(idx, new Map(), new Map([['a', 'picked']])).get('a')!;
      return [idx.tiles[0]!.asset.kind, link.state, link.state === 'linked' ? '' : link.code];
    };
    expect(got({ x: { href: '../a.las' }, y: { href: '/etc/b.laz' } })).toEqual(['refused', 'rejected', 'vpc.path.parent']);
    expect(got({ x: { href: 'https://example.com/a.laz?sig=1' } })).toEqual(['refused', 'rejected', 'vpc.path.scheme']);
    expect(got({ x: { href: 'https://example.com/a.copc.laz#part' } })).toEqual(['refused', 'rejected', 'vpc.path.scheme']);
    expect(got({ x: { href: 'https://example.com/a%2elaz' } })).toEqual(['refused', 'rejected', 'vpc.path.encoded']);
    expect(got({ x: { href: '../a.las ' } })).toEqual(['refused', 'rejected', 'vpc.path.parent']);
    expect(got({ x: { href: '..\\a.las\\' } })).toEqual(['refused', 'rejected', 'vpc.path.separator']);
    expect(got({ x: { href: 'a.las\u0000' } })).toEqual(['refused', 'rejected', 'vpc.path.control']);
    // An image named after a scan is not a point file, and one usable reference can still be linked.
    expect(got({ thumb: { href: 'a.las.png' }, other: { href: 'scan.las/thumb.png' } })).toEqual(['none', 'linked', '']);
    expect(got({ thumb: { href: 'a.las.png' }, cloud: { href: '../a.las' } })).toEqual(['refused', 'rejected', 'vpc.path.parent']);
    expect(got({ x: { href: 'a.las' }, y: { href: '../b.las' } })).toEqual(['several', 'linked', '']);
    expect(got({ x: { href: '../b.las' }, y: { href: 'a.las' } })).toEqual(['several', 'linked', '']);
  });

  it('says that an address is one, and how many references are refused', () => {
    const detail = (assets: unknown) => {
      const a = index({ type: 'Feature', id: 'a', properties: {}, assets }).tiles[0]!.asset;
      return a.kind === 'path' ? '' : a.detail;
    };
    expect(detail({ x: { href: 'https://example.com/a.laz?sig=secret' } })).toMatch(/address/);
    expect(detail({ x: { href: 'https://example.com/a.laz?sig=secret' } })).not.toContain('secret');
    expect(detail({ x: { href: '../a.las' }, y: { href: '/etc/b.laz' } })).toBe('The index names 2 point files for this tile and none can be used. The reference leaves the folder of the index.');
  });
});

describe('tilePath', () => {
  it.each([
    ['a.las', 'a.las'], ['./a.las', 'a.las'], ['././a.las', 'a.las'], ['t/b/c.LAZ', 't/b/c.LAZ'],
    ['my tile (1).laz', 'my tile (1).laz'], ['my%20tile.laz', 'my%20tile.laz'], ['a..b.las', 'a..b.las'], ['...a.las', '...a.las'],
    ['cafe\u0301.las', 'caf\u00e9.las'],
  ])('reads %j', (href, path) => {
    expect(tilePath(href)).toEqual({ ok: true, path });
  });

  it.each([
    ['../a.las', 'vpc.path.parent'], ['t/../../a.las', 'vpc.path.parent'], ['t/../a.las', 'vpc.path.parent'], ['.. /a.las', 'vpc.path.parent'], ['t/.../a.las', 'vpc.path.parent'],
    ['/a.las', 'vpc.path.absolute'], ['//host/share/a.las', 'vpc.path.share'], ['\\\\host\\share\\a.las', 'vpc.path.share'],
    ['t\\a.las', 'vpc.path.separator'], ['..\\a.las', 'vpc.path.separator'], ['t//a.las', 'vpc.path.form'], ['t/./a.las', 'vpc.path.form'],
    ['C:\\a.las', 'vpc.path.drive'], ['c:/a.las', 'vpc.path.drive'], ['C:a.las', 'vpc.path.drive'], ['./C:/a.las', 'vpc.path.drive'],
    ['file:///a.las', 'vpc.path.scheme'], ['https://example.com/a.las', 'vpc.path.scheme'], ['HTTP:a.las', 'vpc.path.scheme'], ['s3://b/a.las', 'vpc.path.scheme'],
    ['javascript:alert(1).las', 'vpc.path.scheme'], ['data:x.las', 'vpc.path.scheme'], ['./https://example.com/a.las', 'vpc.path.scheme'], ['a.las:stream.las', 'vpc.path.scheme'],
    ['t%2fa.las', 'vpc.path.encoded'], ['t%2Fa.las', 'vpc.path.encoded'], ['t%5ca.las', 'vpc.path.encoded'], ['%2e%2e/a.las', 'vpc.path.encoded'],
    ['%252e%252e/a.las', 'vpc.path.encoded'], ['%25252fa.las', 'vpc.path.encoded'], ['a%00.las', 'vpc.path.encoded'], ['a%0d%0a.las', 'vpc.path.encoded'],
    ['a\u0000.las', 'vpc.path.control'], ['a\n.las', 'vpc.path.control'], ['a\u007f.las', 'vpc.path.control'], ['a\u0085.las', 'vpc.path.control'], ['\u202esal.las', 'vpc.path.control'],
    ['', 'vpc.path.form'], ['.', 'vpc.path.form'], ['t/', 'vpc.path.form'], [`${'a'.repeat(1100)}.las`, 'vpc.path.form'],
    ['a.tif', 'vpc.path.type'], ['a.las.exe', 'vpc.path.type'], ['.las', 'vpc.path.type'], ['a.las?x=1', 'vpc.path.type'],
  ])('refuses %j with %s', (href, code) => {
    const got = tilePath(href);
    expect(got.ok ? got.path : got.code).toBe(code);
    if (!got.ok) expect(got.detail.length).toBeGreaterThan(10);
  });
});

describe('resolveVpcAssets', () => {
  it('matches relative paths with their case', () => {
    expect(one('./t/a.las', 't/a.las')).toMatchObject({ state: 'linked', path: 't/a.las', by: 'path' });
    expect(one('t/a.las', 't/A.las')).toMatchObject({ state: 'missing' });
    expect(one('a.LAS', 'a.las')).toMatchObject({ state: 'missing' });
  });

  it('matches a flat selection only for a simple file name', () => {
    expect(one('./a.las', 'a.las')).toMatchObject({ state: 'linked' });
    const nested = one('t/a.las', 'a.las');
    expect(nested).toMatchObject({ state: 'missing', code: 'vpc.link.missing' });
    expect(nested.state === 'missing' && nested.detail).toMatch(/folder/);
    // A simple reference is not looked for inside other folders.
    expect(one('a.las', 't/a.las')).toMatchObject({ state: 'missing' });
  });

  it('refuses two chosen files that come to one path', () => {
    expect(one('a.las', 'a.las', './a.las')).toMatchObject({ state: 'ambiguous', code: 'vpc.link.duplicate' });
    expect(one('caf\u00e9.las', 'cafe\u0301.las', 'caf\u00e9.las')).toMatchObject({ state: 'ambiguous' });
  });

  it('uses an explicit link for a missing or ambiguous reference, and never for a refused one', () => {
    const idx = index(feature('gone', 't/a.las'), feature('two', 'b.las'), feature('bad', '../c.las'), { type: 'Feature', id: 'none', assets: {} });
    const file = { path: 'picked.las' };
    const links = new Map(idx.tiles.map((t) => [t.id, file]));
    const got = resolveVpcAssets(idx, chosen('b.las', './b.las'), links);
    expect(got.get('gone')).toEqual({ state: 'linked', by: 'user', path: null, file });
    expect(got.get('two')).toMatchObject({ state: 'linked', by: 'user' });
    expect(got.get('none')).toMatchObject({ state: 'linked', by: 'user' });
    expect(got.get('bad')).toMatchObject({ state: 'rejected', code: 'vpc.path.parent' });
  });

  it('never puts the reference of a refused path in its explanation', () => {
    const got = one('/data/someone/private/a.las');
    expect(got.state).toBe('rejected');
    expect(JSON.stringify(got)).not.toContain('someone');
  });

  it('links one file to every tile that names it', () => {
    const got = resolveVpcAssets(index(feature('a', 'a.las'), feature('b', './a.las')), chosen('a.las'), new Map());
    const a = got.get('a')!;
    const b = got.get('b')!;
    expect(a.state === 'linked' && b.state === 'linked' && a.file === b.file).toBe(true);
  });

  it('has no entry for a path named after an object member', () => {
    expect(one('constructor/a.las', 'a.las')).toMatchObject({ state: 'missing' });
    expect(one('__proto__/a.las', '__proto__/a.las')).toMatchObject({ state: 'linked' });
  });
});
