/**
 * pickPointInfo.ts
 *
 * The per-point data the Inspect card and the live probe show for a pick: a
 * static layer's point by index, or a streaming node's point by its index in
 * the decoded chunk. A channel is read only when the source carries it, and a
 * value the attribute-invalid flags mark as missing shows no row. The Viewer
 * supplies what only the view knows: the camera distance, the layer id, the
 * frame of the scan and whether its horizontal axes are in degrees.
 *
 * The Inspect click can also ask for the point's Extra Bytes fields, which the
 * display load does not hold. The request reads nothing until it is run.
 */

import { measuredTimeAt, type PointCloud } from '../model/PointCloud';
import type { ChunkDecoder, DecodedChunk } from '../io/copc/copcChunkDecode';
import type { PointFieldsAnswer, PointFieldsRequest } from '../io/lasScalarFields';
import { loadPointFieldRead } from '../lazyChunks';
import { makePointInfo, type PointFrame, type PointInfo } from './pointInfo';
import type { StreamingPointCloud } from './streaming/StreamingPointCloud';

/** What the view adds to a static layer's pick. */
export interface StaticPickContext {
  /** True when the horizontal frame is in degrees, so the coordinates keep more decimals. */
  readonly geographicHorizontal: boolean;
  /** The frame of the layer, carried on the record for the readouts. */
  readonly frame?: PointFrame;
  readonly layerId: string | undefined;
  /** Camera distance to the placed pick. */
  readonly distance: number;
}

/** What the view adds to a streaming node's pick. */
export interface StreamingPickContext {
  readonly geographicHorizontal: boolean;
  /** The frame of the streamed scan, carried on the record for the readouts. */
  readonly frame?: PointFrame;
  /** The open streaming source, or undefined when none is attached. */
  readonly source: { readonly name: string; readonly pointFormat?: number; readonly renderOrigin: [number, number, number] } | undefined;
  readonly distance: number;
}

/** Display-ready point info for point `index` of a static layer. */
export function staticPickInfo(cloud: PointCloud, index: number, ctx: StaticPickContext): PointInfo {
  const normals = cloud.normals, flags = cloud.attributeInvalid?.[index] ?? 0;
  const rgb: [number, number, number] | null = cloud.colors && (flags & 1) === 0
    ? [cloud.colors[index * 3], cloud.colors[index * 3 + 1], cloud.colors[index * 3 + 2]]
    : null;
  return makePointInfo({
    geographicHorizontal: ctx.geographicHorizontal,
    layer: cloud.name, pointFormat: cloud.metadata?.pointFormat,
    layerId: ctx.layerId, frame: ctx.frame,
    index,
    // The placed pick would double-count the origin for a non-anchor mounted
    // layer. `worldXYZ` folds each cloud's own source origin.
    local: cloud.worldXYZ(index),
    origin: [0, 0, 0],
    distance: ctx.distance,
    intensity: cloud.intensity && (flags & 2) === 0 ? cloud.intensity[index] : null,
    classification: cloud.classification ? cloud.classification[index] : null, classificationDerived: cloud.classificationIsDerived,
    rgb,
    // inspection extras — passed only when the cloud carries them.
    returnNumber: cloud.returnNumber ? cloud.returnNumber[index] : undefined,
    returnCount: cloud.returnCount ? cloud.returnCount[index] : undefined,
    pointSourceId: cloud.pointSourceId ? cloud.pointSourceId[index] : undefined,
    gpsTime: measuredTimeAt(cloud.gpsTime, cloud.attributeInvalid, index),
    normal: normals
      ? [normals[index * 3], normals[index * 3 + 1], normals[index * 3 + 2]]
      : undefined,
  });
}

/**
 * Display-ready point info for point `index` of a decoded streaming chunk,
 * picked at `local` in the streaming render frame.
 */
export function streamingPickInfo(
  decoded: DecodedChunk,
  index: number,
  local: [number, number, number],
  streamingRefining: boolean,
  ctx: StreamingPickContext,
): PointInfo {
  const flags = decoded.attributeInvalid?.[index] ?? 0;
  const cloud = ctx.source;
  const origin: [number, number, number] = cloud ? cloud.renderOrigin : [0, 0, 0];
  const rgb: [number, number, number] | null = decoded.rgb && (flags & 1) === 0
    ? [decoded.rgb[index * 3], decoded.rgb[index * 3 + 1], decoded.rgb[index * 3 + 2]]
    : null;
  const nrm = decoded.normals; // a `.pnts` tile can state them; LAS never does
  return makePointInfo({
    geographicHorizontal: ctx.geographicHorizontal,
    layer: cloud ? cloud.name : 'COPC', pointFormat: cloud?.pointFormat,
    frame: ctx.frame, index,
    local,
    origin,
    distance: ctx.distance,
    intensity: decoded.intensity && (flags & 2) === 0 ? decoded.intensity[index] : null,
    classification: decoded.classification ? decoded.classification[index] : null,
    rgb,
    returnNumber: decoded.returnNumber ? decoded.returnNumber[index] : undefined,
    returnCount: decoded.returnCount ? decoded.returnCount[index] : undefined,
    pointSourceId: decoded.pointSourceId ? decoded.pointSourceId[index] : undefined,
    gpsTime: measuredTimeAt(decoded.gpsTime, decoded.attributeInvalid, index),
    normal: nrm ? [nrm[index * 3], nrm[index * 3 + 1], nrm[index * 3 + 2]] : undefined,
    streamingRefining,
  });
}

/**
 * A read of the Extra Bytes fields of point `index` of a static layer, or
 * undefined when the layer is not a LAS or LAZ whose header declares fields.
 */
export function staticFieldsRequest(cloud: PointCloud, index: number, held: () => boolean): PointFieldsRequest | undefined {
  if (cloud.sourceFormat !== 'las' && cloud.sourceFormat !== 'laz') return undefined;
  const s = cloud.metadata?.spectral;
  if (!s?.extraBytes || !(s.extraBytesFields?.length || s.extraBytesBlankFields)) return undefined;
  return { held, read: async (signal) => (await loadPointFieldRead()).readStaticPointFields(cloud, index, signal) };
}

/** Shown and copied for a streamed file whose Extra Bytes record could not be read. */
const FIELDS_NOT_DESCRIBED: PointFieldsAnswer = {
  reason: 'Not read: no header record that describes the extra fields of this file could be read, so it is not known whether the file flags the intensity, colour or GPS time of this point as not measured.',
};

/**
 * The same for a point of a streamed node. `session` gives the open stream and
 * `nodes` the resident nodes, which name the picked chunk. Only a COPC file
 * states where a node's records are stored and what fields they hold.
 */
export function streamingFieldsRequest(
  session: () => { readonly cloud: { readonly kind: string }; readonly decoder: ChunkDecoder } | null | undefined,
  nodes: Iterable<{ readonly decoded: DecodedChunk; readonly key: string }>,
  hit: { readonly decoded: DecodedChunk; readonly index: number },
): PointFieldsRequest | undefined {
  const open = session();
  if (open?.cloud.kind !== 'copc') return undefined;
  const cloud = open.cloud as StreamingPointCloud;
  const held = (): boolean => session()?.cloud === cloud;
  if (cloud.recordsNotRead.includes('extra-bytes')) return { held, read: () => Promise.resolve(FIELDS_NOT_DESCRIBED) };
  if (!cloud.extraBytesRecord?.length) return undefined;
  let key: string | undefined;
  for (const n of nodes) if (n.decoded === hit.decoded) { key = n.key; break; }
  if (key === undefined) return undefined;
  const id = key;
  return {
    held,
    read: async (signal) => (await loadPointFieldRead()).readCopcPointFields(cloud, open.decoder, id, hit.decoded, hit.index, signal),
  };
}
