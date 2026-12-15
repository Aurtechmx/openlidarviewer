/**
 * eptDetect.ts
 *
 * Detect + validate an EPT `ept.json` manifest. Two entry points:
 *
 *   1. `detectEptUrl(url)` — quick URL-based test for "this looks like an
 *      EPT entry point" (the URL ends in `/ept.json` or `ept.json`). Used
 *      by the file-open routing to decide whether to take the EPT branch.
 *
 *   2. `parseEptMetadata(text)` — the full schema validator. Returns a
 *      typed `EptDetection` discriminated union so callers handle the
 *      failure paths explicitly.
 *
 * Validation philosophy: be strict on the fields the viewer USES (version,
 * dataType, hierarchyType, schema X/Y/Z, bounds, points). Be lenient on
 * fields the spec defines but the viewer doesn't consume (srs, sources,
 * extra schema attributes). A malformed-but-loadable EPT shouldn't fail
 * just because a metadata extension we don't read is shaped oddly.
 *
 * Pure parser — no I/O, no three.js. Caller provides the manifest text;
 * caller is responsible for the network fetch and the typed errors that
 * arise from it.
 */

import type {
  EptDataType,
  EptDetection,
  EptHierarchyType,
  EptMetadata,
  EptSchemaField,
  EptSrsCodes,
} from './eptTypes';

/** Quick URL test for the EPT entrypoint. */
export function detectEptUrl(url: string): boolean {
  // Trim a hash / query, then check the pathname ends with /ept.json.
  // Both `https://server/path/to/ept.json` and `…/path/to/ept.json?token=x`
  // should match. Case-insensitive on the filename.
  try {
    const u = new URL(url);
    return /(?:^|\/)ept\.json$/i.test(u.pathname);
  } catch {
    // Not a parseable URL — fall through to plain-string match (handles
    // local file-system paths during dev).
    return /(?:^|\/)ept\.json(?:\?|#|$)/i.test(url);
  }
}

/** Most schema attributes an EPT manifest may list (see the check in {@link parseEptMetadata}). */
export const MAX_EPT_SCHEMA_FIELDS = 64;

/**
 * Validate + parse an EPT metadata document from the raw manifest text.
 *
 * Errors are returned as `{ isEpt: false, reason }` rather than thrown so
 * the file-open path can fall through to other format probes cleanly. The
 * reason string is the user-facing message — keep it short and concrete.
 */
export function parseEptMetadata(text: string): EptDetection {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (err) {
    return {
      isEpt: false,
      reason: `EPT manifest is not valid JSON (${err instanceof Error ? err.message : 'parse error'}).`,
    };
  }

  if (!isPlainObject(json)) {
    return { isEpt: false, reason: 'EPT manifest must be a JSON object.' };
  }

  // ── version ──────────────────────────────────────────────────────────────
  const version = json['version'];
  if (typeof version !== 'string') {
    return { isEpt: false, reason: 'EPT manifest is missing a "version" string.' };
  }
  if (!version.startsWith('1.')) {
    return {
      isEpt: false,
      reason: `Unsupported EPT version ${version}: only EPT 1.x is supported.`,
    };
  }

  // ── dataType ─────────────────────────────────────────────────────────────
  const dataType = json['dataType'];
  if (dataType !== 'laszip' && dataType !== 'binary' && dataType !== 'zstandard') {
    return {
      isEpt: false,
      reason: `Unsupported EPT dataType "${String(dataType)}": expected laszip / binary / zstandard.`,
    };
  }
  // The metadata schema admits 'zstandard', but the runtime tile decoder
  // (`src/io/ept/EptChunkDecoder.ts`) only handles 'laszip' and 'binary'.
  // Reject at detect time so we don't pay the hierarchy round-trip (often
  // hundreds of HTTP requests) before the user discovers the dataset can't
  // be streamed. The message points the user at the standard workaround.
  if (dataType === 'zstandard') {
    return {
      isEpt: false,
      reason:
        'zstandard-encoded EPT is not supported: re-encode the dataset to ' +
        'laszip with Entwine before streaming.',
    };
  }

  // ── hierarchyType ────────────────────────────────────────────────────────
  const hierarchyType = json['hierarchyType'];
  if (hierarchyType !== 'json') {
    return {
      isEpt: false,
      reason: `Unsupported EPT hierarchyType "${String(hierarchyType)}": expected json.`,
    };
  }

  // ── points + span ────────────────────────────────────────────────────────
  const points = json['points'];
  if (typeof points !== 'number' || !Number.isSafeInteger(points) || points < 0) {
    return { isEpt: false, reason: 'EPT manifest is missing a non-negative whole "points" count.' };
  }
  const span = json['span'];
  if (typeof span !== 'number' || !Number.isSafeInteger(span) || span <= 0) {
    return { isEpt: false, reason: 'EPT manifest is missing a positive whole "span".' };
  }
  // EPT's span is the octree's linear voxel resolution, and Entwine builds the
  // pyramid by repeated halving — so a real span is always a power of two. A
  // value that is not (say 100) would make `_spacingForDepth`'s `span / 2^depth`
  // describe a grid the tiles were never laid out on, silently mis-scoring
  // refinement. Refuse it here rather than let the wrong resolution propagate.
  if (!Number.isInteger(Math.log2(span))) {
    return { isEpt: false, reason: `EPT "span" ${span} is not a power of two.` };
  }

  // ── schema ───────────────────────────────────────────────────────────────
  const schema = json['schema'];
  if (!Array.isArray(schema)) {
    return { isEpt: false, reason: 'EPT manifest is missing a "schema" array.' };
  }
  // An EPT schema lists point dimensions. The PDAL dimension registry the
  // format draws on holds about 30 standard dimensions, and real manifests list
  // between 4 and about 20 of them plus a few extra-byte dimensions. 64 is
  // several times that, and bounds the work and the heap a hostile manifest
  // can ask for (the duplicate check below used to be quadratic in this length).
  if (schema.length > MAX_EPT_SCHEMA_FIELDS) {
    return {
      isEpt: false,
      reason: `EPT schema lists ${schema.length} attributes, more than the ${MAX_EPT_SCHEMA_FIELDS} this viewer accepts.`,
    };
  }
  const parsedSchema: EptSchemaField[] = [];
  const seenNames = new Set<string>();
  for (const entry of schema) {
    const field = parseSchemaField(entry);
    if (!field) {
      return {
        isEpt: false,
        reason: 'EPT schema contains an invalid field entry.',
      };
    }
    if (seenNames.has(field.name)) {
      return {
        isEpt: false,
        reason: `EPT schema declares "${field.name}" more than once.`,
      };
    }
    seenNames.add(field.name);
    parsedSchema.push(field);
  }
  // The viewer requires X/Y/Z to be present. A coordinate scale that is
  // present must be positive: a scale of 0 puts every point at the offset on
  // that axis, and a negative one mirrors it. An absent scale is 1.
  for (const need of ['X', 'Y', 'Z']) {
    const field = parsedSchema.find((f) => f.name === need);
    if (!field) {
      return {
        isEpt: false,
        reason: `EPT schema is missing the required "${need}" attribute.`,
      };
    }
    if (field.scale !== undefined && !(field.scale > 0)) {
      return {
        isEpt: false,
        reason: `EPT schema gives "${need}" a scale of ${field.scale}; a coordinate scale must be above 0.`,
      };
    }
  }

  // ── bounds ───────────────────────────────────────────────────────────────
  // EPT v1.0 carries `bounds` (the cube) and `boundsConforming` (the tight
  // data bounds) as two top-level arrays. v1.1 nests both under
  // `bounds.cubic` / `bounds.conforming`. Support both layouts.
  const bounds = json['bounds'];
  let conforming: readonly [number, number, number, number, number, number] | null = null;
  let cubic: readonly [number, number, number, number, number, number] | null = null;

  if (Array.isArray(bounds) && bounds.length === 6 && bounds.every(isFiniteNumber)) {
    cubic = bounds as [number, number, number, number, number, number];
    const conf = json['boundsConforming'];
    if (Array.isArray(conf) && conf.length === 6 && conf.every(isFiniteNumber)) {
      conforming = conf as [number, number, number, number, number, number];
    } else {
      // Some writers omit boundsConforming; fall back to the cube.
      conforming = cubic;
    }
  } else if (isPlainObject(bounds)) {
    const c = bounds['cubic'];
    const k = bounds['conforming'];
    if (Array.isArray(c) && c.length === 6 && c.every(isFiniteNumber)) {
      cubic = c as [number, number, number, number, number, number];
    }
    if (Array.isArray(k) && k.length === 6 && k.every(isFiniteNumber)) {
      conforming = k as [number, number, number, number, number, number];
    }
  }

  if (!cubic || !conforming) {
    return { isEpt: false, reason: 'EPT manifest is missing a valid bounds array.' };
  }
  // Six finite numbers are not yet a box. An inverted axis (min above max)
  // describes no volume, and every consumer downstream treats these as an
  // extent, so refuse it here rather than let it become a negative span.
  for (const [label, box] of [['bounds', cubic], ['boundsConforming', conforming]] as const) {
    for (let axis = 0; axis < 3; axis++) {
      if (!(box[axis] <= box[axis + 3])) {
        return {
          isEpt: false,
          reason: `EPT "${label}" is inverted on axis ${axis}: ${box[axis]} is above ${box[axis + 3]}.`,
        };
      }
    }
  }
  // The data bounds must share some volume with the cube. Touching or flat
  // boxes count; the data box need not lie wholly inside the cube.
  for (let axis = 0; axis < 3; axis++) {
    if (conforming[axis] > cubic[axis + 3] || conforming[axis + 3] < cubic[axis]) {
      return {
        isEpt: false,
        reason:
          `EPT "boundsConforming" (${conforming[axis]} to ${conforming[axis + 3]}) lies outside ` +
          `"bounds" (${cubic[axis]} to ${cubic[axis + 3]}) on axis ${axis}.`,
      };
    }
  }

  // ── srs (optional WKT string + authority codes) ──────────────────────────
  // The EPT spec's `srs` is an object with optional `wkt`, `authority`,
  // `horizontal`, and `vertical`. We read the WKT (richest) AND the codes, so
  // a dataset that names its CRS / vertical datum only by EPSG code is still
  // georeferenced. A bare string `srs` is treated as a WKT for older writers.
  let srs: string | undefined;
  let srsCodes: EptSrsCodes | undefined;
  const srsField = json['srs'];
  if (isPlainObject(srsField)) {
    const wkt = srsField['wkt'];
    if (typeof wkt === 'string' && wkt.trim().length > 0) {
      srs = wkt;
    }
    const authority = typeof srsField['authority'] === 'string' ? srsField['authority'] : undefined;
    // `srsCodes` is consumed (in `resolveEptCrs`) strictly as EPSG — fed to
    // `crsFromEpsg` / `isGeographicEpsg`. So a numeric `horizontal` / `vertical`
    // is an EPSG code ONLY when the manifest's authority says EPSG (or names no
    // authority, the EPT default). A dataset authored against another registry
    // (IAU planetary codes, an ESRI well-known id) reuses the same integer space
    // for entirely different systems; reading 30100 as "EPSG:30100" would place a
    // Mars cloud on Earth. When the authority is some other registry, refuse the
    // codes rather than mislabel them — the CRS then stays unresolved (null) here.
    const epsgAuthority = authority === undefined || authority.toUpperCase() === 'EPSG';
    const horizontalEpsg = epsgAuthority ? parseEpsgCode(srsField['horizontal']) : undefined;
    const verticalEpsg = epsgAuthority ? parseEpsgCode(srsField['vertical']) : undefined;
    if (authority !== undefined || horizontalEpsg !== undefined || verticalEpsg !== undefined) {
      srsCodes = { authority, horizontalEpsg, verticalEpsg };
    }
  } else if (typeof srsField === 'string' && srsField.trim().length > 0) {
    srs = srsField;
  }

  const metadata: EptMetadata = {
    version,
    dataType: dataType as EptDataType,
    hierarchyType: hierarchyType as EptHierarchyType,
    points,
    span,
    schema: parsedSchema,
    bounds: { conforming, cubic },
    srs,
    srsCodes,
  };
  return { isEpt: true, metadata };
}

/** Parse an EPT srs code, which the spec types as a STRING (e.g. "32612"). */
function parseEpsgCode(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isInteger(v) && v > 0) return v;
  if (typeof v === 'string' && /^\d+$/.test(v.trim())) {
    const n = Number.parseInt(v.trim(), 10);
    return n > 0 ? n : undefined;
  }
  return undefined;
}

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/**
 * Attribute widths `decodeEptBinaryTile` can actually read, per declared type.
 *
 * IEEE-754 has no 1-byte or 2-byte binary format, so `float` is legal only at
 * 4 and 8 bytes. `readAttr` in `src/io/ept/eptBinaryDecode.ts` switches on the
 * size first: a float declared at size 1 reaches `getUint8` and a float at
 * size 2 reaches `getUint16`, which read the bytes as unsigned integers and
 * return a number in range for the attribute. On X/Y/Z that is a coordinate
 * that looks valid and is wrong.
 */
const EPT_ATTRIBUTE_SIZES: Readonly<Record<EptSchemaField['type'], ReadonlySet<number>>> = {
  signed: new Set([1, 2, 4, 8]),
  unsigned: new Set([1, 2, 4, 8]),
  float: new Set([4, 8]),
};

function parseSchemaField(raw: unknown): EptSchemaField | null {
  if (!isPlainObject(raw)) return null;
  const name = raw['name'];
  const size = raw['size'];
  const type = raw['type'];
  if (typeof name !== 'string' || name.length === 0) return null;
  if (type !== 'signed' && type !== 'unsigned' && type !== 'float') return null;
  // The binary decoder reads 1, 2, 4 and 8 byte attributes and nothing else.
  // Accepting any positive number here let a size of 3, or a fractional size,
  // past the perimeter and into stride and byte-offset arithmetic, where it
  // fails far from the manifest that caused it. The width is checked against
  // the declared type, so a size the type cannot have is refused here too.
  if (typeof size !== 'number' || !EPT_ATTRIBUTE_SIZES[type].has(size)) return null;
  const out: { -readonly [K in keyof EptSchemaField]: EptSchemaField[K] } = {
    name,
    size,
    type,
  };
  // `scale` and `offset` are optional. An absent key takes the decoder default
  // (scale 1, offset 0 in `computeSchemaLayout`). A key that is present must
  // hold a finite number: treating a string, NaN or Infinity as absent applies
  // scale 1 to a dimension whose manifest declared 0.01, which scales every
  // coordinate on that axis by 100.
  const scale = raw['scale'];
  if (scale !== undefined) {
    if (!isFiniteNumber(scale)) return null;
    out.scale = scale;
  }
  const offset = raw['offset'];
  if (offset !== undefined) {
    if (!isFiniteNumber(offset)) return null;
    out.offset = offset;
  }
  return out;
}
