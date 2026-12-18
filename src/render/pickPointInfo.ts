/**
 * pickPointInfo.ts
 *
 * The per-point data the Inspect card and the live probe show for a pick: a
 * static layer's point by index, or a streaming node's point by its index in
 * the decoded chunk. A channel is read only when the source carries it, and a
 * value the attribute-invalid flags mark as missing shows no row. The Viewer
 * supplies what only the view knows: the camera distance, the layer id and
 * whether the horizontal frame is in degrees.
 */

import type { PointCloud } from '../model/PointCloud';
import type { DecodedChunk } from '../io/copc/copcChunkDecode';
import { makePointInfo, type PointInfo } from './pointInfo';

/** What the view adds to a static layer's pick. */
export interface StaticPickContext {
  /** True when the horizontal frame is in degrees, so the coordinates keep more decimals. */
  readonly geographicHorizontal: boolean;
  readonly layerId: string | undefined;
  /** Camera distance to the placed pick. */
  readonly distance: number;
}

/** What the view adds to a streaming node's pick. */
export interface StreamingPickContext {
  readonly geographicHorizontal: boolean;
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
    layerId: ctx.layerId,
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
    gpsTime: cloud.gpsTime ? cloud.gpsTime[index] : undefined,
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
    index,
    local,
    origin,
    distance: ctx.distance,
    intensity: decoded.intensity && (flags & 2) === 0 ? decoded.intensity[index] : null,
    classification: decoded.classification ? decoded.classification[index] : null,
    rgb,
    returnNumber: decoded.returnNumber ? decoded.returnNumber[index] : undefined,
    returnCount: decoded.returnCount ? decoded.returnCount[index] : undefined,
    pointSourceId: decoded.pointSourceId ? decoded.pointSourceId[index] : undefined,
    gpsTime: decoded.gpsTime ? decoded.gpsTime[index] : undefined,
    normal: nrm ? [nrm[index * 3], nrm[index * 3 + 1], nrm[index * 3 + 2]] : undefined,
    streamingRefining,
  });
}
