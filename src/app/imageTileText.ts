/**
 * imageTileText.ts: what the Layers row and the open dialog say about an image
 * drawn in windows. A remote image is named by its host alone: no path, query,
 * fragment or sign-in part of its address is shown.
 */
import type { TiledImageInfo } from '../io/imageTileProtocol';
import { sanitizeUrlForDisplay } from '../io/range/RangeSource';
import type { TileStatus } from './imageTileScheduler';

const px = (n: number): string => n.toLocaleString('en-US');

/** A stretch limit with four significant digits. */
export const stretchValue = (x: number): string => Number(x.toPrecision(4)).toLocaleString('en-US');

/** The host of a valid address, or a general label. */
export function remoteHost(url: string): string {
  try {
    return new URL(sanitizeUrlForDisplay(url)).host || 'the remote host';
  } catch {
    return 'the remote host';
  }
}

/** Why a remote image could not be opened or read, without its address. */
export function remoteReadFailure(code: string, message: string, host: string): string {
  switch (code) {
    case 'file':
    case 'range-unsupported':
    case 'resource-changed':
      return message;
    case 'transport':
      return `${host} could not be reached. Check the address, and that the host allows cross-origin (CORS) requests from this site.`;
    case 'timeout':
      return `${host} did not answer in time.`;
    case 'http-status':
      return `${host} refused the request. The file may be missing or not public, its link may have expired, or the host may be limiting requests.`;
    case 'server-error':
      return `${host} returned a server error.`;
    case 'content-mismatch':
    case 'out-of-range':
      return `${host} returned other bytes than the ones asked for.`;
    default:
      return 'The image could not be read.';
  }
}

/** What the image drawn does not take from the file, or takes by a rule: the mask left out, and how a 16-bit alpha band was read. */
export function drawingNotes(o: { readonly maskNotApplied?: string; readonly alphaNote?: string }): string[] {
  return [
    ...(o.maskNotApplied ? [`internal mask not applied (${o.maskNotApplied.replace(/\.$/, '')})`] : []),
    ...(o.alphaNote ? [o.alphaNote] : []),
  ];
}

/** The size, frame and drawing of an image, on one line. */
export function tiledDetail(info: TiledImageInfo, status: TileStatus | null, remote: boolean): string {
  const level = status?.level ?? null;
  const ratio = level ? Math.round(info.width / level.width) : 1;
  const parts = [`${px(info.width)} × ${px(info.height)} px`];
  if (info.crs) parts.push(info.crs.name);
  const detail = ratio > 1 ? `1:${ratio}` : 'full detail';
  parts.push(level ? `drawn in windows at ${detail}` : 'drawn in windows');
  if (status?.stretch) parts.push(`drawn from ${stretchValue(status.stretch.low)} (black) to ${stretchValue(status.stretch.high)} (white)`);
  parts.push(...drawingNotes({ maskNotApplied: level?.maskNotApplied, alphaNote: info.alphaNote }));
  if (remote && !info.versionChecked) parts.push('file version not verifiable: the host gives neither an ETag nor a modification date');
  return parts.join(', ');
}

/** What is missing from the view, or an empty text when nothing is. */
export function tiledStatusText(s: TileStatus, host: string | null): string {
  if (s.problem === 'stopped') return 'The image reader stopped. Remove this layer and open it again.';
  if (s.problem === 'detail') {
    return 'Not drawn for this view: no version of the image in the file is small enough for the memory kept for images. Zoom in, remove another image layer, or add overviews to the file.';
  }
  if (s.failed > 0) {
    const why = host && s.failure ? remoteReadFailure(s.failure, 'The host did not return the bytes asked for.', host) : 'Those parts of the file are damaged, or the file cannot be read any more.';
    return `${s.failed} of ${s.wanted} windows in view could not be read and are hatched. ${why}`;
  }
  return s.ready < s.wanted ? 'Loading the image for this view.' : '';
}
