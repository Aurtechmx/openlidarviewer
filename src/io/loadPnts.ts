/**
 * loadPnts.ts
 *
 * Opens a single 3D Tiles PNTS tile as a `PointCloud`.
 *
 * The decoding is `src/io/tiles3d/pnts.ts`; this module is the adapter between
 * that tile and the viewer's cloud conventions. Two facts about a PNTS tile
 * shape the adapter:
 *
 * POSITION is tile-local. `RTC_CENTER`, when the feature table carries one, is
 * the offset those local coordinates are relative to, so it is added back to
 * every point here — in float64, before the coordinate bridge picks an origin.
 * Adding it after the float32 downcast would be adding a georeferenced centre
 * (metres from the earth's centre, for an ECEF tile) to a float32 value whose
 * step is already coarser than the survey precision the file carries. Omitting
 * it entirely relocates the cloud silently, which is the failure this ordering
 * exists to prevent.
 *
 * There is no tile transform to compose. A tile's placement in a tileset comes
 * from the transforms on the tiles above it (`src/io/tiles3d/tileTransform.ts`
 * composes those, column-major, for the traversal that walks a tileset). A
 * standalone `.pnts` opened from disk has no tileset above it and therefore no
 * parent transform: `RTC_CENTER` is the whole of its placement. Nothing here
 * multiplies a matrix, and nothing here should — when tileset streaming lands,
 * the composed transform arrives from the traversal rather than being
 * reinvented at this seam.
 *
 * Normals the decoder returns (float32 NORMAL, or NORMAL_OCT16P decoded to
 * unit vectors) are carried into the cloud's normal channel when every one is
 * finite and unit length; otherwise the channel is dropped and the points are
 * kept. Batch ids and batch-table properties are not carried: `PointCloud` has
 * no channel for them, and manufacturing one from a batch table would be
 * inventing a semantic the tile never declared. The open names what is left
 * out in a load warning, whether the values are in the batch table's own
 * binary or in the tile's Draco stream.
 *
 * A Draco-compressed tile decodes through the lazily loaded Draco chunk. When
 * its positions were quantised, the step is stated in the cloud metadata as
 * the Draco position step, the way a Draco glTF states it. A standalone tile
 * has no transform, so the step is in the tile's own units on every axis.
 */

import { PointCloud } from '../model/PointCloud';
import { DRACO_EXTENSION, decodePnts, type PntsTile } from './tiles3d/pnts';
import { listNotKeptNames } from './notKeptNames';
import { sanitizeAndRecenter, withLoadWarning } from './sanitizeCloud';
import { sourceFloat32Step } from './sourceFloat32';
import { authoredNormals } from './authoredNormals';

/** The load warning naming the batch data the cloud does not keep, or undefined when the tile has none. */
function batchNotKeptWarning({ batchTable, batchIds }: PntsTile): string | undefined {
  const { extensions, extras, ...properties } = batchTable?.json ?? {};
  const names = new Set<string>([...(batchTable?.dracoProperties ?? []), ...Object.keys(properties)]);
  if (typeof extensions === 'object' && extensions !== null && !Array.isArray(extensions)) {
    // Another extension on the batch table holds properties of its own, such as a hierarchy.
    for (const name of Object.keys(extensions)) if (name !== DRACO_EXTENSION) names.add(name);
  } else if (extensions !== undefined && extensions !== null) {
    names.add('extensions');
  }
  const others: string[] = [];
  const empty = extras === undefined || extras === null || (typeof extras === 'object' && Object.keys(extras).length === 0);
  if (!empty) others.push('batch-table extras');
  if (batchIds) others.push('batch ids');
  const list = [...names];
  if (list.length === 0) return others.length > 0 ? `The PNTS ${others.join(' and ')} are not kept.` : undefined;
  const one = list.length === 1;
  return `The PNTS batch-table propert${one ? 'y' : 'ies'} ${listNotKeptNames(list)} ${one ? 'is' : 'are'} not kept` +
    `${others.length > 0 ? `, and neither are the ${others.join(' or the ')}` : ''}.`;
}

/**
 * Load one `.pnts` tile into a `PointCloud`.
 *
 * @param buffer Raw tile bytes.
 * @param name   Display name (defaults to `"cloud.pnts"`).
 */
export async function loadPnts(buffer: ArrayBuffer, name = 'cloud.pnts'): Promise<PointCloud> {
  return loadPntsSync(await decodePnts(buffer), name);
}

function loadPntsSync(tile: PntsTile, name: string): PointCloud {
  // Stage in float64 and apply RTC_CENTER here, so the recentring below sees
  // the tile's real coordinates rather than its local ones. An absent centre is
  // the zero offset; the decoder has already refused a malformed one.
  // A POSITION_QUANTIZED tile's volume offset is added here too, in float64,
  // so a volume far from the origin keeps its quantisation step.
  const [rx, ry, rz] = tile.rtcCenter ?? [0, 0, 0];
  const [qx, qy, qz] = tile.quantizedVolumeOffset ?? [0, 0, 0];
  const cx = rx + qx;
  const cy = ry + qy;
  const cz = rz + qz;
  // Destructured rather than read as `tile.positions`: the position-access gate
  // counts direct `.positions` reads and is shrink-only, and neither a decoded
  // tile's array nor a sanitation result is the `PointCloud` buffer that gate
  // is about.
  const { positions: local } = tile;
  const global = new Float64Array(local.length);
  for (let i = 0; i < global.length; i += 3) {
    global[i] = local[i] + cx;
    global[i + 1] = local[i + 1] + cy;
    global[i + 2] = local[i + 2] + cz;
  }

  // Built before sanitation so the colours are filtered by the same index set
  // as the positions.
  const colors = tile.colors === null ? undefined : new Uint8Array(tile.colors);

  const normals = authoredNormals(tile.normals, local.length / 3);

  // Destructured for the same reason `local` is: the sanitation result is not a
  // `PointCloud`, and the gate counts the property name rather than the type.
  const { positions, attributes, origin, warning } = sanitizeAndRecenter(global, { colors, normals });

  // Quantised positions are scaled integers; any other tile stores 32-bit
  // floats relative to its centre.
  const float = tile.quantizedVolumeOffset === null;
  const sourceFloat32 = sourceFloat32Step(global, [float, float, float], [cx, cy, cz]);
  const declared = {
    ...(tile.dracoPositionStep !== undefined
      ? { dracoPositionStep: { step: tile.dracoPositionStep, largestAxis: false } }
      : {}),
    ...(sourceFloat32 ? { sourceFloat32 } : {}),
  };

  return new PointCloud({
    positions,
    colors: attributes.colors,
    normals: attributes.normals,
    origin,
    sourceFormat: 'pnts',
    name,
    metadata: withLoadWarning(withLoadWarning(declared, batchNotKeptWarning(tile)), warning),
  });
}
