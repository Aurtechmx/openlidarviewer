/**
 * vpc.ts: read a virtual point cloud manifest (.vpc) and match its references
 * to files the user chose.
 *
 * A manifest is untrusted text. Its references are compared with the chosen
 * paths and nothing else: no address is fetched and no folder is listed. What
 * it states about a tile (count, bounds, coordinate system) is kept under
 * `declared`, apart from anything read from the tile's own header.
 *
 * Pure data. No DOM, no file access.
 */

export const VPC_MAX_BYTES = 8 * 1024 * 1024;
export const VPC_MAX_FEATURES = 10_000;
/** The most LAS or LAZ files one index is matched against. */
export const VPC_MAX_FILES = 10_000;
/** The deepest nesting accepted, checked before the text is parsed. */
export const VPC_MAX_DEPTH = 64;
const MAX_PATH = 1024;
const MAX_ID = 512;

/** A manifest that cannot be used: a stable code, the cause and what to do. */
export class VpcError extends Error {
  readonly code: string;
  readonly action: string;
  constructor(code: string, message: string, action = 'Export the index again, or choose another .vpc file.') {
    super(message);
    this.name = 'VpcError';
    this.code = code;
    this.action = action;
  }
}

export type Triple<T = number> = readonly [T, T, T];

/** What the index states about a tile. Nothing here was read from the tile. */
export interface VpcDeclared {
  readonly count: number | null;
  /** In the tile's own coordinate system. `null` heights: the index gives plan bounds only. */
  readonly bounds: { readonly min: Triple<number | null>; readonly max: Triple<number | null> } | null;
  readonly epsg: number | null;
  readonly wkt: string | null;
  /** Longitude and latitude of the catalogue footprint: west, south, east, north. */
  readonly footprint: readonly [number, number, number, number] | null;
  /** Figures the index gives in a form that cannot be used. */
  readonly notes: readonly string[];
}

export type VpcAsset =
  | { readonly kind: 'path'; readonly path: string }
  | { readonly kind: 'refused'; readonly code: string; readonly detail: string }
  | { readonly kind: 'none'; readonly detail: string }
  | { readonly kind: 'several'; readonly detail: string };

export interface VpcTile {
  readonly id: string;
  /** Plain text from the index, or null. */
  readonly title: string | null;
  readonly asset: VpcAsset;
  readonly declared: VpcDeclared;
}

export interface VpcIndex {
  readonly tiles: readonly VpcTile[];
}

type Json = Record<string, unknown>;

const isRecord = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
/** The object's own value: a name such as `constructor` or `__proto__` is never found on the prototype. */
const own = (o: unknown, key: string): unknown => (isRecord(o) && Object.hasOwn(o, key) ? o[key] : undefined);

/** Whether `text` nests past the limit. Brackets inside strings do not count. */
function tooDeep(bytes: Uint8Array): boolean {
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i];
    if (quoted) {
      if (c === 0x5c) i++;
      else if (c === 0x22) quoted = false;
    } else if (c === 0x22) quoted = true;
    else if (c === 0x7b || c === 0x5b) {
      if (++depth > VPC_MAX_DEPTH) return true;
    } else if (c === 0x7d || c === 0x5d) depth--;
  }
  return false;
}

/** Control characters, and the marks that reorder or hide text. */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
/** An encoded control character, dot, slash or backslash, through any number of encodings of the percent sign. */
const ENCODED = /%(?:25)*(?:[01][0-9a-f]|7f|2e|2f|5c)/i;

/**
 * The normal form of a reference: no leading `./`, NFC text, case kept.
 * Percent sequences are compared as written and never decoded.
 */
export function tilePath(href: string): { readonly ok: true; readonly path: string } | { readonly ok: false; readonly code: string; readonly detail: string } {
  const no = (code: string, detail: string): { ok: false; code: string; detail: string } => ({ ok: false, code: `vpc.path.${code}`, detail });
  if (href.length > MAX_PATH) return no('form', `The reference is longer than ${MAX_PATH} characters.`);
  if (CONTROL.test(href)) return no('control', 'The reference holds a control character.');
  if (ENCODED.test(href)) return no('encoded', 'The reference holds an encoded dot, separator or control character.');
  const path = href.replace(/^(?:\.\/)+(?=[^/])/, '').normalize('NFC');
  if (/^(?:\\\\|\/\/)/.test(path)) return no('share', 'The reference names a network share.');
  if (/^[a-z]:/i.test(path)) return no('drive', 'The reference names a drive.');
  if (path.includes(':')) return no('scheme', 'The reference is an address or holds a colon. Only files beside the index are used.');
  if (path.includes('\\')) return no('separator', 'The reference uses a backslash.');
  if (path.startsWith('/')) return no('absolute', 'The reference is an absolute path. Only files beside the index are used.');
  const parts = path.split('/');
  // Windows drops trailing dots and spaces, so ".. " and "..." also climb.
  if (parts.some((p) => /^\.\.[. ]*$/.test(p))) return no('parent', 'The reference leaves the folder of the index.');
  if (parts.some((p) => p === '' || p === '.')) return no('form', 'The reference is not a plain relative path.');
  if (!/[^/]\.(?:las|laz)$/i.test(path)) return no('type', 'The reference does not name a LAS or LAZ file.');
  return { ok: true, path };
}

/** A reference to a LAS or LAZ file, also with a query, a fragment or other text after the name. `a.las.png` is not one. */
const NAMES_POINTS = /(?:\.|%(?:25)*2e)(?:las|laz)(?:$|[^a-z0-9._\-/\\]|[/\\]+$)/i;

/**
 * The tile's point file: the `data` asset, else the only LAS or LAZ asset.
 * When every reference is refused, so is the tile, however many there are.
 */
function readAsset(assets: unknown): VpcAsset {
  const fromHref = (href: string): VpcAsset => {
    const p = tilePath(href);
    return p.ok ? { kind: 'path', path: p.path } : { kind: 'refused', code: p.code, detail: p.detail };
  };
  const data = own(own(assets, 'data'), 'href');
  if (typeof data === 'string') return fromHref(data);
  const found = new Map<string, VpcAsset>();
  for (const key of isRecord(assets) ? Object.keys(assets) : []) {
    const href = own(own(assets, key), 'href');
    if (typeof href !== 'string' || !NAMES_POINTS.test(href)) continue;
    const asset = fromHref(href);
    found.set(asset.kind === 'path' ? asset.path : `refused ${href}`, asset);
  }
  if (found.size === 0) return { kind: 'none', detail: 'The index names no LAS or LAZ file for this tile.' };
  const first = [...found.values()][0]!;
  if (found.size === 1) return first;
  if (first.kind === 'refused' && [...found.values()].every((a) => a.kind === 'refused')) {
    return { ...first, detail: `The index names ${found.size} point files for this tile and none can be used. ${first.detail}` };
  }
  return { kind: 'several', detail: `The index names ${found.size} point files for this tile and does not mark one as its data.` };
}

const numbers = (v: unknown): number[] | null =>
  Array.isArray(v) && v.length <= 6 && v.every((n) => typeof n === 'number' && Number.isFinite(n)) ? (v as number[]) : null;

/** Ordered bounds from `[minX, minY, maxX, maxY]` or the same with heights, or null. */
function readBounds(v: unknown): VpcDeclared['bounds'] {
  const n = numbers(v);
  if (!n || (n.length !== 4 && n.length !== 6)) return null;
  const d = n.length / 2;
  for (let i = 0; i < d; i++) if (n[i]! > n[i + d]!) return null;
  return d === 3
    ? { min: [n[0]!, n[1]!, n[2]!], max: [n[3]!, n[4]!, n[5]!] }
    : { min: [n[0]!, n[1]!, null], max: [n[2]!, n[3]!, null] };
}

function readDeclared(f: Json): VpcDeclared {
  const p = own(f, 'properties');
  const notes: string[] = [];
  const stated = (key: string): unknown => own(p, key) ?? undefined;

  const rawCount = stated('pc:count');
  const count = typeof rawCount === 'number' && Number.isSafeInteger(rawCount) && rawCount >= 0 ? rawCount : null;
  if (rawCount !== undefined && count === null) notes.push('The point count in the index is not a whole number and is not used.');

  const rawBounds = stated('proj:bbox');
  const bounds = readBounds(rawBounds);
  if (rawBounds !== undefined && bounds === null) notes.push('The bounds in the index are not ordered finite numbers and are not used.');

  const rawEpsg = stated('proj:epsg') ?? stated('proj:code');
  const code = typeof rawEpsg === 'string' ? Number(/^EPSG:(\d{4,6})$/i.exec(rawEpsg)?.[1] ?? NaN) : rawEpsg;
  const epsg = typeof code === 'number' && Number.isInteger(code) && code > 0 && code < 1_000_000 ? code : null;
  if (rawEpsg !== undefined && epsg === null) notes.push('The coordinate system code in the index is not an EPSG code and is not used.');

  const rawWkt = stated('proj:wkt2');
  const wkt = typeof rawWkt === 'string' && rawWkt.trim() !== '' ? rawWkt : null;
  if (epsg === null && wkt === null && stated('proj:projjson') !== undefined) notes.push('The index gives the coordinate system only as PROJJSON, which is not read.');

  const g = readBounds(own(f, 'bbox'));
  return { count, bounds, epsg, wkt, footprint: g ? [g.min[0]!, g.min[1]!, g.max[0]!, g.max[1]!] : null, notes };
}

/** Read a manifest. Throws a {@link VpcError}; size and nesting are checked before the text is parsed. */
export function parseVpc(bytes: Uint8Array): VpcIndex {
  if (bytes.byteLength > VPC_MAX_BYTES) throw new VpcError('vpc.tooLarge', 'The index is larger than 8 MiB.', 'Split the index into smaller ones.');
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new VpcError('vpc.notText', 'The index is not UTF-8 text.');
  }
  if (tooDeep(bytes)) throw new VpcError('vpc.tooDeep', `The index nests more than ${VPC_MAX_DEPTH} levels deep.`);
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    throw new VpcError('vpc.notJson', 'The index is not valid JSON.');
  }
  const features = own(root, 'features');
  if (own(root, 'type') !== 'FeatureCollection' || !Array.isArray(features)) {
    throw new VpcError('vpc.notCollection', 'The file is not a virtual point cloud index: it is not a GeoJSON FeatureCollection.');
  }
  if (features.length === 0) throw new VpcError('vpc.noFeatures', 'The index lists no tiles.');
  if (features.length > VPC_MAX_FEATURES) {
    throw new VpcError('vpc.tooManyFeatures', `The index lists ${features.length.toLocaleString('en-US')} tiles. The most that can be read is 10,000.`, 'Split the index into smaller ones.');
  }
  const ids = new Set<string>();
  const tiles = features.map((f: unknown, i): VpcTile => {
    if (!isRecord(f) || own(f, 'type') !== 'Feature') throw new VpcError('vpc.badFeature', `Entry ${i + 1} of the index is not a feature.`);
    const raw = own(f, 'id');
    const id = typeof raw === 'number' && Number.isFinite(raw) ? String(raw) : raw;
    if (typeof id !== 'string' || id.trim() === '' || id.length > MAX_ID) throw new VpcError('vpc.badId', `Entry ${i + 1} of the index has no usable identifier.`);
    if (ids.has(id)) throw new VpcError('vpc.duplicateId', `Entry ${i + 1} of the index repeats the identifier of an earlier entry.`);
    ids.add(id);
    const title = own(f, 'title') ?? own(own(f, 'properties'), 'title');
    return { id, title: typeof title === 'string' && title.trim() !== '' ? title : null, asset: readAsset(own(f, 'assets')), declared: readDeclared(f) };
  });
  return { tiles };
}

/** A chosen file with its path below the folder of the index; the bare name for a flat selection. */
export interface Selected<T> {
  readonly path: string;
  readonly file: T;
}

/** The chosen files by normal path. A path held twice keeps both, and is ambiguous. Paths that cannot be referenced are left out. */
export function selectionByPath<T>(files: Iterable<Selected<T>>): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const s of files) {
    const p = tilePath(s.path);
    if (!p.ok) continue;
    const held = out.get(p.path);
    if (held) held.push(s.file);
    else out.set(p.path, [s.file]);
  }
  return out;
}

export type VpcLink<T> =
  | { readonly state: 'linked'; readonly by: 'path' | 'user'; readonly path: string | null; readonly file: T }
  | { readonly state: 'missing' | 'ambiguous' | 'rejected'; readonly code: string; readonly detail: string };

/**
 * Match every tile to one of the chosen files. An explicit link wins, except
 * over a refused reference, which stays refused. A name found only in another
 * folder is not a match.
 */
export function resolveVpcAssets<T>(
  index: VpcIndex,
  files: ReadonlyMap<string, readonly T[]>,
  links: ReadonlyMap<string, T>,
): Map<string, VpcLink<T>> {
  const out = new Map<string, VpcLink<T>>();
  for (const t of index.tiles) out.set(t.id, resolveOne(t, files, links.get(t.id)));
  return out;
}

function resolveOne<T>(t: VpcTile, files: ReadonlyMap<string, readonly T[]>, link: T | undefined): VpcLink<T> {
  const a = t.asset;
  if (a.kind === 'refused') return { state: 'rejected', code: a.code, detail: a.detail };
  if (link !== undefined) return { state: 'linked', by: 'user', path: null, file: link };
  if (a.kind === 'none') return { state: 'missing', code: 'vpc.asset.none', detail: a.detail };
  if (a.kind === 'several') return { state: 'ambiguous', code: 'vpc.asset.several', detail: a.detail };
  const found = files.get(a.path) ?? [];
  if (found.length === 1) return { state: 'linked', by: 'path', path: a.path, file: found[0]! };
  if (found.length > 1) return { state: 'ambiguous', code: 'vpc.link.duplicate', detail: `${found.length} of the chosen files have this path.` };
  const name = a.path.split('/').pop()!;
  return {
    state: 'missing',
    code: 'vpc.link.missing',
    detail: name !== a.path && files.has(name)
      ? 'A chosen file has this name, but the index gives it inside a folder. Choose the folder, or link the file.'
      : 'This file is not among the chosen files.',
  };
}
