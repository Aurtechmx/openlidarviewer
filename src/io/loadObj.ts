/**
 * OBJ loader.
 *
 * Reads a Wavefront OBJ with `@loaders.gl/obj` and treats its vertex
 * positions as a point set. OBJ files can carry global survey coordinates —
 * this app's own exporter writes them — so positions are staged in float64
 * and recentred through the coordinate bridge before the float32 downcast.
 *
 * loaders.gl only emits geometry referenced by f/l/p statements, so a
 * vertex-only OBJ (a point cloud, including this app's own exports) parses
 * to zero points there; the `v` records are the point set in that case, and
 * they are read from the text in float64 — the loader narrows every
 * coordinate to float32 during parsing, which would quantise survey-scale
 * values onto a ~0.25 m grid before recentring could save them. A mesh is
 * the points its f/l/p statements emit, resolved against those float64 `v`
 * records; a `v` record no statement references is left out.
 *
 * A `v x y z r g b` record carries a vertex colour, the form this app's OBJ
 * export writes (channels 0 to 1). Colour follows its vertex, so a face that
 * references a vertex gets that vertex's colour. A vertex whose channels are
 * all within 0 to 1 is read as fractions; one with a channel above 1 as 0 to
 * 255. A vertex without colour in a file where others have it is marked
 * colour unavailable, never black.
 */

import { withUpReading } from '../terrain/meshUpReading';
import { parse } from '@loaders.gl/core';
import { OBJLoader } from '@loaders.gl/obj';
import { LOCAL_ONLY_LOADER_OPTIONS } from './loaderConfig';
import { ATTR_COLOUR_INVALID, PointCloud } from '../model/PointCloud';
import { sanitizeAndRecenter, withLoadWarning } from './sanitizeCloud';
import { coarserFloat32Step, sourceFloat32Step } from './sourceFloat32';
import { largestCoordinates, statedFloat32Step, statedSteps, type StatedStep } from './statedSourceStep';

/** The `v` records in float64 and the vertex references the f/l/p statements make. */
interface ObjRecords {
  /** Interleaved xyz of every `v` record, in file order. */
  vertices: Float64Array;
  /**
   * Zero-based vertex index of every point the f/l/p statements emit, in the
   * order the parser emits them; -1 for a reference that names no vertex.
   */
  refs: number[];
  /** Interleaved rgb of every `v` record as written, NaN where it has none; null when no record has colour. */
  colours: Float64Array | null;
}

/** An f, l or p statement: the keyword alone, then whitespace or the line end. */
const REFERENCE_RECORD = /^[ \t]*[flp](?:[ \t]|$)/;

/**
 * The OBJ text both readers are given. CRLF becomes LF and a backslash line
 * continuation joins its lines. On f, l and p lines an inline `#` comment is
 * removed and each run of spaces and tabs becomes one space, since the parser
 * splits `l` and `p` on single spaces and would read a tab-separated list as
 * one index and repeated spaces as empty ones. Other lines are unchanged.
 */
function normaliseObjText(source: string): string {
  let text = source;
  if (text.includes('\r\n')) text = text.replace(/\r\n/g, '\n');
  if (text.includes('\\\n')) text = text.replace(/\\\n/g, '');
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!REFERENCE_RECORD.test(line)) continue;
    const hash = line.indexOf('#');
    lines[i] = (hash >= 0 ? line.slice(0, hash) : line).replace(/[ \t]+/g, ' ').trim();
  }
  return lines.join('\n');
}

/**
 * Read an OBJ's `v` records in float64 and its f/l/p vertex references.
 *
 * Mirrors the loaders.gl tokenisation and expansion on the text from
 * {@link normaliseObjText}, so the result can be checked point for point
 * against its output: a face is split into a fan of triangles from its first
 * corner (one point per triangle corner, so a shared vertex repeats), `l` and
 * `p` emit one point per listed vertex, and a negative index counts back from
 * the vertices read so far.
 */
function readObjRecords(text: string): ObjRecords {
  const vertices: number[] = [];
  const refs: number[] = [];
  const colours: number[] = [];
  let anyColour = false;
  const ref = (token: string | undefined): number => {
    const index = parseInt(token ?? '', 10);
    const count = vertices.length / 3;
    const at = index >= 0 ? index - 1 : index + count;
    return Number.isInteger(at) && at >= 0 && at < count ? at : -1;
  };
  for (const raw of text.split('\n')) {
    const line = raw.trimStart();
    const first = line.charAt(0);
    if (first === 'v') {
      const tok = line.split(/\s+/);
      if (tok[0] === 'v') {
        vertices.push(Number(tok[1]), Number(tok[2]), Number(tok[3]));
        const rgb = tok.length >= 7 ? [Number(tok[4]), Number(tok[5]), Number(tok[6])] : null;
        if (rgb && rgb.every((c) => Number.isFinite(c))) {
          colours.push(rgb[0]!, rgb[1]!, rgb[2]!);
          anyColour = true;
        } else {
          colours.push(NaN, NaN, NaN);
        }
      }
    } else if (first === 'f') {
      const corners = line.slice(1).trim().split(/\s+/).filter((t) => t.length > 0).map((t) => t.split('/')[0]);
      for (let j = 1; j < corners.length - 1; j++) refs.push(ref(corners[0]), ref(corners[j]), ref(corners[j + 1]));
    } else if (first === 'l') {
      const parts = line.slice(1).trim().split(' ');
      for (const part of parts) {
        const v = part.split('/')[0];
        if (!line.includes('/') || v !== '') refs.push(ref(v));
      }
    } else if (first === 'p') {
      for (const part of line.slice(1).trim().split(' ')) refs.push(ref(part));
    }
  }
  return { vertices: Float64Array.from(vertices), refs, colours: anyColour ? Float64Array.from(colours) : null };
}

/**
 * The emitted points in float64, resolved from the `v` records, or `null` when
 * they do not match the parser's output point for point (each float64 value
 * must narrow to the parser's float32 value).
 */
function referencedVertices(records: ObjRecords, parsed: ArrayLike<number>): Float64Array | null {
  const { vertices, refs } = records;
  if (refs.length * 3 !== parsed.length) return null;
  const out = new Float64Array(refs.length * 3);
  for (let i = 0; i < refs.length; i++) {
    const r = refs[i];
    for (let a = 0; a < 3; a++) {
      const v = r < 0 ? NaN : vertices[r * 3 + a];
      const p = parsed[i * 3 + a];
      if (!(Math.fround(v) === p || (Number.isNaN(v) && Number.isNaN(p)))) return null;
      out[i * 3 + a] = v;
    }
  }
  return out;
}

/** How many vertices the records name, each counted once. A reference below 0 names none. */
function usedVertices({ vertices, refs }: ObjRecords): number {
  const seen = new Uint8Array(vertices.length / 3);
  let used = 0;
  for (const r of refs) {
    if (r < 0 || seen[r]) continue;
    seen[r] = 1;
    used++;
  }
  return used;
}

/**
 * Per-point colour bytes and the colour-unavailable mask for `order` (vertex
 * index per point, -1 for none), or null when the file carries no colour.
 */
function pointColours(colours: Float64Array | null, order: ArrayLike<number>): { colors: Uint8Array; invalid?: Uint8Array } | null {
  if (!colours) return null;
  const n = order.length;
  const colors = new Uint8Array(n * 3);
  let invalid: Uint8Array | undefined;
  for (let i = 0; i < n; i++) {
    const v = order[i]!;
    const r = v < 0 ? NaN : colours[v * 3]!;
    if (!Number.isFinite(r)) {
      invalid ??= new Uint8Array(n);
      invalid[i] = ATTR_COLOUR_INVALID;
      continue;
    }
    // Per vertex, the common convention: channels all within 0 to 1 are
    // fractions (this app writes them so); any channel above 1 makes the
    // vertex 0 to 255. A fraction is never read as a byte.
    const fraction = colours[v * 3]! <= 1 && colours[v * 3 + 1]! <= 1 && colours[v * 3 + 2]! <= 1;
    const scale = fraction ? 255 : 1;
    for (let a = 0; a < 3; a++) {
      const byte = Math.round(colours[v * 3 + a]! * scale);
      if (byte >= 0 && byte <= 255) colors[i * 3 + a] = byte;
      else (invalid ??= new Uint8Array(n))[i] = ATTR_COLOUR_INVALID;
    }
  }
  return { colors, ...(invalid ? { invalid } : {}) };
}

/** Characters of the text read for its leading comments. */
const HEADER_CHARS = 65_536;

/** The source steps this app's OBJ export states in the comments before its first record. */
function statedInComments(text: string): StatedStep[] {
  const comments: string[] = [];
  for (const line of text.slice(0, HEADER_CHARS).split('\n')) {
    if (line.trim() !== '' && !line.startsWith('#')) break;
    comments.push(line.replace(/^#+\s*/, ''));
  }
  return comments[0]?.trim() === 'OpenLiDARViewer point-cloud export' ? statedSteps(comments) : [];
}

/**
 * Load a `.obj` file into a `PointCloud` made of its mesh vertices.
 *
 * @param buffer Raw file bytes.
 * @param name   Display name (defaults to `"cloud.obj"`).
 */
export async function loadObj(buffer: ArrayBuffer, name = 'cloud.obj'): Promise<PointCloud> {
  const source = new TextDecoder().decode(buffer);
  const text = normaliseObjText(source);
  const input = text === source ? buffer : (new TextEncoder().encode(text).buffer as ArrayBuffer);
  const mesh = await parse(input, OBJLoader, LOCAL_ONLY_LOADER_OPTIONS);

  const positionAttr = mesh.attributes.POSITION;
  if (!positionAttr) {
    throw new Error('OBJ file has no POSITION attribute');
  }

  // Stage in float64. A vertex-only OBJ (no f/l/p, so the parser emitted
  // nothing) is its `v` records. A mesh is the points its statements emit,
  // resolved against the float64 `v` records so survey coordinates keep their
  // precision; a vertex no statement references is not part of it. Should the
  // resolved points ever disagree with the parser's, the parser's points are
  // used, widened: the right vertices at float32 precision.
  const meshPositions = positionAttr.value;
  const records = readObjRecords(text);
  const resolved = meshPositions.length === 0 ? records.vertices : referencedVertices(records, meshPositions);
  const global = resolved ?? Float64Array.from(meshPositions);
  // Colour follows the vertex each point came from; with the parser's points
  // used as a fallback, which vertex each came from is not known.
  const order = meshPositions.length === 0 ? Int32Array.from({ length: records.vertices.length / 3 }, (_, i) => i) : records.refs;
  const colour = resolved ? pointColours(records.colours, order) : null;

  // A file can hold loose vertices beside its faces, as a scan with a few drawn surfaces does.
  const used = meshPositions.length > 0 ? usedVertices(records) : 0;
  const loose = used > 0 ? records.vertices.length / 3 - used : 0;
  const unused = loose > 0
    ? `${loose.toLocaleString('en-US')} of ${(records.vertices.length / 3).toLocaleString('en-US')} vertices belong to no face, line or point record and were not read. `
      + 'To open them all, remove those records from the file.'
    : undefined;

  // Drop unplaceable vertices (a short or non-numeric `v` record parses to
  // NaN), then recentre about a floored-min origin.
  const clean = sanitizeAndRecenter(global, colour ? { colors: colour.colors, attributeInvalid: colour.invalid } : {});

  const parserFloat = resolved === null;
  const stated = statedInComments(text);
  const sourceFloat32 = coarserFloat32Step(
    sourceFloat32Step(global, [parserFloat, parserFloat, parserFloat]),
    stated.length > 0 ? statedFloat32Step(stated, null, largestCoordinates(global)) : undefined,
  );

  const positions = clean.positions;
  return new PointCloud({
    positions,
    ...(clean.attributes.colors ? { colors: clean.attributes.colors } : {}),
    ...(clean.attributes.attributeInvalid ? { attributeInvalid: clean.attributes.attributeInvalid } : {}),
    origin: clean.origin,
    sourceFormat: 'obj',
    name,
    metadata: withUpReading(positions, withLoadWarning(withLoadWarning(sourceFloat32 ? { sourceFloat32 } : undefined, unused), clean.warning)),
  });
}
