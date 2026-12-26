/**
 * vpcTiles.ts: read the header of each linked tile and say how it compares
 * with the index.
 *
 * Only headers and their coordinate system records are read, and no point
 * record is decoded. Two files that agree in name, size, time, count and
 * bounds are read whole when their paths cannot tell them apart. Every count is
 * the one a header declares. Bounds are compared only where the header and the
 * index are shown to share one projected system.
 */
import { compareSpatialFrames } from '../geo/frameCompatibility';
import { spatialContextFrom, type SpatialContext } from '../geo/SpatialContext';
import { epsgCrsKind } from '../convert/epsg';
import { displayEntryName } from '../export/safeText';
import { compareCrsDefinitions } from '../model/layerCompatibility';
import { crsFromEpsg, crsFromWkt, linearUnitLabel, type CrsInfo, type CrsLinearUnit } from './crs';
import { readLasFileHeader } from './lasRecordWalk';
import { LoadError } from './loadErrors';
import type { Triple, VpcDeclared, VpcIndex, VpcLink, VpcTile } from './vpc';

/** Headers read at the same time. */
export const VPC_HEADER_READS = 2;
/** The least difference in bounds that counts, in the unit of the coordinates, for files stored finer than this. */
const BOUNDS_STEP = 0.001;
/** The largest file compared byte for byte. */
export const COMPARE_MAX_BYTES = 1024 ** 3;
const COMPARE_STEP_BYTES = 4 * 1024 ** 2;

export interface TileHeader {
  readonly count: number;
  readonly min: Triple;
  readonly max: Triple;
  readonly scale: Triple;
  readonly compressed: boolean;
  readonly versionMinor: number;
  readonly pointFormat: number;
  readonly crs: CrsInfo | null;
  readonly size: number;
  readonly lastModified: number;
}
export type TileCheck = { readonly ok: true; readonly header: TileHeader } | { readonly ok: false; readonly detail: string };

export type TileStatus = 'pending' | 'missing' | 'ambiguous' | 'rejected' | 'unreadable' | 'incompatible' | 'mismatch' | 'ready';

export interface TileRow<F> {
  readonly tile: VpcTile;
  readonly status: TileStatus;
  readonly file: F | null;
  readonly linkedBy: 'path' | 'user' | null;
  readonly header: TileHeader | null;
  /** Index into {@link TileReport.frames}, or null without a header. */
  readonly frame: number | null;
  /** The cause of the state first, then what was not compared. */
  readonly notes: readonly string[];
  /** The earlier tile that uses the same file. */
  readonly sameFileAs: string | null;
}

export interface TileFrame {
  readonly label: string;
  /** False for files whose coordinate system is not named: they are not shown to share one. */
  readonly verified: boolean;
  readonly tiles: number;
}

export interface TileReport<F> {
  readonly rows: readonly TileRow<F>[];
  readonly frames: readonly TileFrame[];
  /** Ready tiles, the files behind them, and the points those headers declare, each file once. */
  readonly ready: { readonly tiles: number; readonly files: number; readonly points: number };
  /** Tiles that are neither ready nor waiting for their header. */
  readonly unresolved: number;
  readonly pending: number;
}

const count = (n: number): string => n.toLocaleString('en-US');

/** Read one tile's header. Never throws. */
export async function readTileHeader(file: File, read: typeof readLasFileHeader = readLasFileHeader): Promise<TileCheck> {
  try {
    const { header: h, compressed } = await read(file);
    if (!(h.pointCount > 0)) return { ok: false, detail: 'The header declares no points.' };
    for (let i = 0; i < 3; i++) {
      if (!(Number.isFinite(h.min[i]) && Number.isFinite(h.max[i]) && h.min[i]! <= h.max[i]!)) {
        return { ok: false, detail: 'The bounds in the header are not finite and ordered.' };
      }
    }
    return {
      ok: true,
      header: {
        count: h.pointCount, min: [...h.min], max: [...h.max], scale: [...h.scale], compressed,
        versionMinor: h.versionMinor, pointFormat: h.pointFormat, crs: h.crs, size: file.size, lastModified: file.lastModified,
      },
    };
  } catch (e) {
    if (e instanceof DOMException) return { ok: false, detail: 'The file could not be read. It may have moved or changed; choose it again.' };
    return { ok: false, detail: e instanceof LoadError ? e.message : 'The header could not be read as LAS or LAZ.' };
  }
}

/** At most {@link VPC_HEADER_READS} reads at once, however many checks share it. A stopped check's running reads count. */
export class HeaderSlots {
  private free = VPC_HEADER_READS;
  private readonly waiting: (() => void)[] = [];

  /** Run `read` when a slot is free. */
  async run<T>(read: () => Promise<T>): Promise<T> {
    if (this.free > 0) this.free--;
    else await new Promise<void>((go) => this.waiting.push(go));
    try {
      return await read();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.free++;
    }
  }
}

export interface CheckOptions {
  readonly signal?: AbortSignal;
  /** Shared by checks that can overlap. */
  readonly slots?: HeaderSlots;
  readonly onChecked: (file: File, check: TileCheck) => void;
  readonly read?: (file: File) => Promise<TileCheck>;
}

/** Read the header of each distinct file, two at a time. Nothing is reported after `signal` aborts. */
export async function checkTileFiles(files: Iterable<File>, o: CheckOptions): Promise<void> {
  const queue = new Set(files).values();
  const read = o.read ?? readTileHeader;
  const slots = o.slots ?? new HeaderSlots();
  const run = async (): Promise<void> => {
    for (const file of queue) {
      const check = await slots.run(async () => (o.signal?.aborted ? null : read(file)));
      if (!check || o.signal?.aborted) return;
      o.onChecked(file, check);
    }
  };
  await Promise.all(Array.from({ length: VPC_HEADER_READS }, run));
}

/** Whether two readings describe one unchanged file. */
export function sameTile(a: TileCheck | undefined, b: TileCheck): boolean {
  return !!a && a.ok && b.ok && JSON.stringify(a.header) === JSON.stringify(b.header);
}

/** The facts a listing and a header give about a file. Two files can share them all. */
export const fileFacts = (file: { readonly name: string }, h: TileHeader): string =>
  JSON.stringify([file.name, h.size, h.lastModified, h.count, h.min, h.max]);

/**
 * Whether two files hold the same bytes: true after all of them were compared,
 * false at the first difference. Null when a read failed or was stopped, and
 * for files over {@link COMPARE_MAX_BYTES} whose first 4 MiB agree.
 */
export async function sameContent(a: File, b: File, signal?: AbortSignal): Promise<boolean | null> {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  const whole = a.size <= COMPARE_MAX_BYTES;
  const end = whole ? a.size : COMPARE_STEP_BYTES;
  try {
    for (let at = 0; at < end; at += COMPARE_STEP_BYTES) {
      if (signal?.aborted) return null;
      const to = Math.min(end, at + COMPARE_STEP_BYTES);
      const [x, y] = (await Promise.all([a.slice(at, to).arrayBuffer(), b.slice(at, to).arrayBuffer()])).map((buf) => new Uint8Array(buf)) as [Uint8Array, Uint8Array];
      if (x.length !== to - at || y.length !== to - at) return null;
      for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
    }
  } catch {
    return null;
  }
  return whole ? true : null;
}

/** The system a code names, or null when it is not a horizontal one that can be compared. */
function crsOfCode(epsg: number): CrsInfo | null {
  const { kind } = epsgCrsKind(epsg);
  return kind === 'projected' || kind === 'geographic' || kind === 'geocentric' ? crsFromEpsg(epsg, { isGeographic: kind === 'geographic' }) : null;
}

/** The systems the index states for a tile: none, one, or two when its code and its definition name different ones. */
function readDeclaredSystems(d: VpcDeclared): SpatialContext[] {
  const byCode = d.epsg === null ? null : crsOfCode(d.epsg);
  if (d.wkt === null) return byCode ? [spatialContextFrom(byCode)] : [];
  const crs = crsFromWkt(d.wkt);
  const byText = spatialContextFrom(crs);
  if (byCode) {
    const code = spatialContextFrom(byCode);
    if (relation(code, byText) === 'different') return [code, byText];
    if (crs.epsg === undefined) return [spatialContextFrom({ ...crs, epsg: byCode.epsg })];
  }
  return [byText];
}

type Relation = 'same' | 'different' | 'unproven';

function relation(a: SpatialContext, b: SpatialContext): Relation {
  const c = compareSpatialFrames(a, b);
  // Two known units that differ are two systems, however they are named.
  if (c.horizontalUnitKnown && c.horizontalUnitToMetres === undefined) return 'different';
  if (c.horizontalFrameUnverified) return 'unproven';
  if (!c.horizontalFrameConflict) return 'same';
  if (a.isGeographic !== b.isGeographic) return 'different';
  // A code beside a definition that carries none proves nothing, and two names without a code can be two spellings.
  if ((a.epsg === undefined) !== (b.epsg === undefined)) return 'unproven';
  return a.epsg === undefined && compareCrsDefinitions(a.crsDefinition, b.crsDefinition) !== 'different' ? 'unproven' : 'different';
}

/** The largest amount by which two boxes differ past the tolerance, over the axes given. */
function boundsDifference(h: TileHeader, d: NonNullable<VpcDeclared['bounds']>, axes: readonly number[]): number {
  let worst = 0;
  for (const i of axes) {
    const step = Math.max(Math.abs(h.scale[i]!), BOUNDS_STEP) * 1.0001;
    for (const [seen, stated] of [[h.min[i]!, d.min[i]], [h.max[i]!, d.max[i]]] as const) {
      if (typeof stated !== 'number') continue;
      const by = Math.abs(seen - stated);
      if (by > step) worst = Math.max(worst, by);
    }
  }
  return worst;
}

/** Read once per declaration or header, since a report is drawn again as headers arrive. */
function once<K extends object, V>(read: (key: K) => V): (key: K) => V {
  const held = new WeakMap<K, { readonly value: V }>();
  return (key) => {
    let got = held.get(key);
    if (!got) {
      got = { value: read(key) };
      held.set(key, got);
    }
    return got.value;
  };
}
const contextOf = once<CrsInfo, SpatialContext>((crs) => spatialContextFrom(crs));
const declaredSystems = once(readDeclaredSystems);

/** A unit that is known, by name or by its size in metres. */
const unitName = (unit: CrsLinearUnit | undefined, toMetres: number | undefined): string =>
  linearUnitLabel(unit ?? 'unknown', { linearUnitByFactor: true, linearUnitToMetres: toMetres });

function unitsOf(c: SpatialContext | null, heights: boolean): string {
  const linear = c?.linearUnitKnown ? unitName(c.linearUnit, c.linearUnitToMetres) : null;
  const plan = c?.isGeographic ? 'degrees' : linear;
  const height = c?.verticalScaleKnown ? unitName(c.verticalLinearUnit, c.verticalUnitToMetres) : null;
  if (!heights || (plan === null && height === null)) return plan ?? 'unit not named';
  if (plan !== null && plan === height) return plan;
  const heightText = height === null ? 'height unit not named' : `height in ${height}`;
  return `${plan ?? 'plan unit not named'}; ${heightText}`;
}
/** The unit of the bounds in a header, as text. */
export const boundsUnits = (crs: CrsInfo | null, heights: boolean): string => unitsOf(crs && contextOf(crs), heights);
/** The unit of the bounds in the index, as text. */
export function indexBoundsUnits(d: VpcDeclared): string {
  const heights = d.bounds !== null && d.bounds.min[2] !== null;
  const units = new Set(declaredSystems(d).map((s) => unitsOf(s, heights)));
  return units.size > 1 ? 'the index names two units' : [...units][0] ?? unitsOf(null, heights);
}

interface Compared {
  readonly status: 'incompatible' | 'mismatch' | 'ready';
  readonly notes: string[];
}

const NOT_ONE = 'They are not shown to be one system.';

/** Compare one header with what the index states about its tile. */
function compareWithIndex(h: TileHeader, own: SpatialContext | null, d: VpcDeclared): Compared {
  const wrong: string[] = [];
  const notes: string[] = [];
  const systems = declaredSystems(d);
  const stated = (): string => systems.map(frameName).join(' and ') || `EPSG:${d.epsg}`;
  const relations = own ? systems.map((s) => relation(own, s)) : [];
  const incompatible = relations.length > 0 && relations.every((r) => r === 'different');
  if (systems.length > 1) {
    // One header cannot agree with two systems, so it differs from at least one of them.
    const header = own ? `The header states ${frameName(own)}.` : 'The header names none.';
    (relations.includes('different') ? wrong : notes).push(`Coordinate system: the index states two, ${stated()}. ${header}`);
  } else if (!own) notes.push('The header names no coordinate system.');
  else if (incompatible) wrong.push(`Coordinate system: the index states ${stated()}, the header ${frameName(own)}.`);
  else if ((systems.length > 0 || d.epsg !== null) && relations[0] !== 'same') notes.push(`Coordinate system: the index states ${stated()}, the header ${frameName(own)}. ${NOT_ONE}`);
  // Beside a definition, a compound, vertical or unknown code has nothing to be compared with.
  if (d.epsg !== null && d.wkt !== null && systems.length === 1 && systems[0]!.epsg !== d.epsg) notes.push(`EPSG:${d.epsg} in the index was not compared: it is not the code of one horizontal system known here.`);
  if (d.count !== null && d.count !== h.count) wrong.push(`Point count: the index states ${count(d.count)}, the header ${count(h.count)}.`);
  if (d.bounds && !incompatible) {
    const c = own && relations.length === 1 && relations[0] === 'same' ? compareSpatialFrames(own, systems[0]!) : null;
    if (systems.length > 1) notes.push('The bounds in the index were not compared: the index states two coordinate systems.');
    else if (!c) notes.push('The bounds in the index were not compared: the index and the header are not shown to use one coordinate system.');
    else if (!c.planimetricComparable) notes.push('The bounds in the index were not compared: the coordinates are not in a projected system with a known unit.');
    else {
      const differ = (by: number, unit: string, where: string): void => {
        if (by > 0) wrong.push(`Bounds: the index and the header differ by up to ${by.toLocaleString('en-US', { maximumFractionDigits: 3 })} ${unit} in ${where}.`);
      };
      differ(boundsDifference(h, d.bounds, [0, 1]), unitName(own!.linearUnit, own!.linearUnitToMetres), 'easting or northing');
      if (d.bounds.min[2] !== null) {
        if (c.verticalComparable) differ(boundsDifference(h, d.bounds, [2]), unitName(own!.verticalLinearUnit, own!.verticalUnitToMetres), 'height');
        else notes.push('The heights in the index were not compared: one vertical system is not shown.');
      }
    }
  }
  const agreement = wrong.length > 0 ? 'mismatch' : 'ready';
  return { status: incompatible ? 'incompatible' : agreement, notes: [...wrong, ...notes, ...d.notes] };
}

/** A system by name, cleaned and cut to length since it is text from a file, with its code. */
const frameName = (c: SpatialContext): string => {
  const name = displayEntryName(c.crsName, 200);
  return c.epsg === undefined || name.includes(String(c.epsg)) ? name : `${name} (EPSG:${c.epsg})`;
};

/** A file on disk, as far as it is known, with the first tile that uses it. */
interface UsedFile<F> {
  readonly file: F;
  readonly id: string;
  /** A file found by its path is in here. */
  byPath: boolean;
}

/**
 * The state of every tile. Pure: draw it again whenever a link or a check changes.
 *
 * Two paths are two files. A file linked by hand can be one that is already
 * here, so where the facts agree `same` says whether the bytes do; null means
 * that is not known, and the two are then counted apart.
 */
export function tileReport<F extends { readonly name: string; readonly size: number; readonly lastModified: number }>(
  index: VpcIndex,
  links: ReadonlyMap<string, VpcLink<F>>,
  checks: ReadonlyMap<F, TileCheck>,
  same: (a: F, b: F) => boolean | null = () => null,
): TileReport<F> {
  const frames: { ctx: SpatialContext | null; label: string; tiles: number; files: Set<string> }[] = [];
  const frameByKey = new Map<string, number>();
  const frameOf = (h: TileHeader, file: string): number => {
    const ctx = h.crs && contextOf(h.crs);
    const named = ctx && relation(ctx, ctx) === 'same' ? ctx : null;
    const key = named ? `${named.epsg ?? ''}|${named.crsName}|${named.crsDefinition ?? ''}|${named.linearUnitToMetres}` : '';
    let at = frameByKey.get(key);
    if (at === undefined) {
      at = frames.findIndex((f) => (named ? f.ctx !== null && relation(f.ctx, named) === 'same' : f.ctx === null));
      if (at < 0) at = frames.push({ ctx: named, label: named ? frameName(named) : 'Coordinate system not named', tiles: 0, files: new Set() }) - 1;
      frameByKey.set(key, at);
    }
    frames[at]!.tiles++;
    frames[at]!.files.add(file);
    return at;
  };

  const usedFiles = new Map<F, UsedFile<F>>();
  const usedFacts = new Map<string, UsedFile<F>[]>();
  /** The file already used that this one is, and the tile of one that it may be. */
  const useOf = (file: F, id: string, byPath: boolean, facts: string): { readonly used: UsedFile<F>; readonly maybe: string | null } => {
    const known = usedFiles.get(file);
    if (known) return { used: known, maybe: null };
    const alike = usedFacts.get(facts) ?? [];
    let maybe: string | null = null;
    for (const used of alike) {
      if (byPath && used.byPath) continue;
      const answer = same(used.file, file);
      if (answer) {
        used.byPath ||= byPath;
        usedFiles.set(file, used);
        return { used, maybe: null };
      }
      if (answer === null) maybe ??= used.id;
    }
    const used = { file, id, byPath };
    usedFiles.set(file, used);
    alike.push(used);
    usedFacts.set(facts, alike);
    return { used, maybe };
  };
  const drafts = index.tiles.map((tile) => {
    const link = links.get(tile.id)!;
    if (link.state !== 'linked') return { tile, status: link.state, file: null, linkedBy: null, header: null, frame: null, notes: [link.detail, ...tile.declared.notes], sameFileAs: null, key: '' };
    const base = { tile, file: link.file, linkedBy: link.by, sameFileAs: null, key: '' };
    const check = checks.get(link.file);
    if (!check) return { ...base, status: 'pending' as const, header: null, frame: null, notes: ['The header is not read yet.'] };
    if (!check.ok) return { ...base, status: 'unreadable' as const, header: null, frame: null, notes: [check.detail] };
    const h = check.header;
    const { used, maybe } = useOf(link.file, tile.id, link.by === 'path', fileFacts(link.file, h));
    const compared = compareWithIndex(h, h.crs && contextOf(h.crs), tile.declared);
    const notes = [...compared.notes];
    if (used.id !== tile.id && used.file !== link.file) notes.push(`Every byte of this file is the same as in the file of ${displayEntryName(used.id)}.`);
    if (maybe !== null) notes.push(`This may be the file of ${displayEntryName(maybe)}: the name, size, time, point count and bounds agree, and the whole content was not compared. It is counted on its own.`);
    return { ...base, status: compared.status, header: h, frame: frameOf(h, used.id), notes, sameFileAs: used.id === tile.id ? null : used.id, key: used.id };
  });

  // The system most files share; the first listed wins a tie.
  let common = -1;
  frames.forEach((f, i) => { if (f.ctx && (common < 0 || f.files.size > frames[common]!.files.size)) common = i; });
  const main = common < 0 ? null : frames[common]!;
  const named = frames.reduce((sum, f) => sum + (f.ctx ? f.files.size : 0), 0);
  const others = main && `${main.files.size * 2 > named ? 'most' : 'other'} files that name a system use ${main.label}`;
  const ready = { tiles: 0, files: new Set<string>(), points: 0 };
  let unresolved = 0;
  let pending = 0;
  const rows = drafts.map(({ key, ...d }): TileRow<F> => {
    let row: TileRow<F> = d;
    const f = d.frame === null ? null : frames[d.frame]!;
    if (f && main && f !== main && d.header?.crs) {
      const uses = `Coordinate system: this file uses ${frameName(contextOf(d.header.crs))}; ${others}.`;
      row = f.ctx && relation(f.ctx, main.ctx!) === 'different'
        ? { ...d, status: 'incompatible', notes: [uses, ...d.notes] }
        : { ...d, notes: [...d.notes, `${uses} ${NOT_ONE}`] };
    }
    if (row.status === 'ready') {
      ready.tiles++;
      if (!ready.files.has(key)) ready.points += row.header!.count;
      ready.files.add(key);
    } else if (row.status === 'pending') pending++;
    else unresolved++;
    return row;
  });
  return {
    rows,
    frames: frames.map((f) => ({ label: f.label, verified: f.ctx !== null, tiles: f.tiles })),
    ready: { tiles: ready.tiles, files: ready.files.size, points: ready.points },
    unresolved,
    pending,
  };
}
