/**
 * profileFileRead.ts: reads one profile's corridor from the open COPC file and
 * holds it for that profile. The corridor test is the profile's own, so the
 * returns kept are the ones the section would keep from a whole cloud. A read
 * that lacks one node, or was made for a line or scan that has changed since,
 * is refused: nothing partial is ever held.
 */
import { renderLocalPositions } from '../model/pointFrames';
import { AreaRefusedError, readCopcCorridor, type CorridorReadResult } from '../io/copc/copcAreaReader';
import { withdrawValidityBits } from '../io/copc/copcChunkDecode';
import { formatByteSize } from '../io/formatByteSize';
import { buildProfileFrame } from '../render/measure/profileGeometry';
import { createProfileHitScratch, profileCorridorAccepts, PROFILE_HIT_CHAINAGE } from '../render/measure/profileCorridor';
import { Float64List } from '../render/measure/profileStationReads';
import { spatialContextFrom } from '../geo/SpatialContext';
import { corridorRing, streamRefusal } from './groundCompareStream';

import type { HeldFileRead, ProfileSectionSeam } from '../render/measure/profileSectionSeam';
import type { MeasureController } from '../render/measure/MeasureController';
import type { StreamingPointCloud } from '../render/streaming/StreamingPointCloud';
import type { ProfileReturnsPorts } from './profileReturnsExport';
import type { Vec3 } from '../render/measure/types';

/** Most returns one profile holds: about 160 MB with every channel of point format 7. */
const MAX_HELD_RETURNS = 4_000_000;
/** The section numbers its sources in 16 bits. */
const MAX_HELD_NODES = 65_535;

/** Least time between progress lines. */
const PROGRESS_MS = 500;

const SMALLER = 'Draw a shorter line or a narrower corridor.';

/** Why a corridor is not read from the file. */
export const FILE_READ_REASONS = {
  closed: 'Not read: no streamed COPC scan with this profile is open.',
  ept: 'Not read: this scan is streamed from EPT, and a line can be read only from a COPC file. Open a COPC copy of it.',
  tiles: 'Not read: this file is streamed from its own index, and a line can be read only from a COPC file. Open a COPC copy of it.',
  mesh: 'Not read: this scan is streamed as 3D Tiles, and a line can be read only from a COPC file. Open the COPC file it came from.',
  beside: 'Not read: another scan is open, and this profile may draw on both. Close the other scans first.',
  units: 'Not read: the linear unit of this scan is not known, so the corridor has no known width in the file. Set the coordinate system first.',
  // The words of the ground comparison for the same frames.
  degrees: 'Not read: the scan\'s coordinates are in degrees.',
  mercator: 'Not read: the scan is on a world or ocean-wide Mercator grid (Web Mercator, World Mercator), whose lengths are not ground lengths.',
  geocentric: 'Not read: the scan\'s frame has no valid local vertical.',
  axis: 'Not read: this profile is not cut along the file’s Z axis.',
  length: 'Not read: the line has no horizontal length.',
  empty: 'Not read: the file has no returns in this corridor.',
  withheld: 'Not read: every return of the file in this corridor is flagged Withheld.',
  hierarchy: 'Not read: the list of nodes in this file (its hierarchy) is incomplete or contradicts itself, so returns could be missed or counted twice.',
  loading: 'Not read: the list of nodes in this file is still loading. Read again when it has finished.',
  unread: 'Not read: part of the list of nodes in this file could not be loaded, so returns could be missed. Use Retry missing tiles in the streaming panel, then read again.',
  replaced: 'Not read: the file on the server changed while it was open, so part of its list of nodes could not be loaded. Open the file again.',
  limit: 'Not read: the list of nodes in this file is over the size limit and was read only in part, so returns could be missed.',
  nodes: `Not read: the corridor crosses more than ${MAX_HELD_NODES.toLocaleString('en-US')} nodes. ${SMALLER}`,
  changed: 'Not read: the line, the corridor, the coordinate system or the open scans changed during the read. Read again.',
} as const;

/** A reason the corridor is not read, in words for the user. */
export class FileReadRefusal extends Error {
  override readonly name = 'FileReadRefusal';
}

export interface FileReadPorts {
  readonly returns: ProfileReturnsPorts;
  measure(): Pick<MeasureController, 'readProfileAgain' | 'settleFileReads' | 'getMeasurements' | 'settledPoints'>;
  seam(): Pick<ProfileSectionSeam, 'holdFileRead' | 'dropFileRead' | 'fileRead'>;
}

interface FileReadRequest {
  readonly id: string;
  readonly signal: AbortSignal;
  readonly onStatus?: (text: string) => void;
  /** Ceiling overrides (tests). */
  readonly maxKept?: number;
  readonly maxNodes?: number;
}

const count = (n: number): string => n.toLocaleString('en-US');

/** Why a scan with no ground distances has none. */
function unitRefusal(crs: ReturnType<ProfileReturnsPorts['crs']>): 'degrees' | 'mercator' | 'geocentric' | 'units' {
  const context = spatialContextFrom(crs);
  if (context.metricValidity === 'grid-only') return 'mercator';
  if (context.isGeographic) return 'degrees';
  return context.kind === 'geocentric' ? 'geocentric' : 'units';
}

/** What a read is only valid under: the line, its width, the scene origin, the units, the CRS and the open scan. */
function readKey({ returns: ports, measure: lines }: FileReadPorts, id: string): string | null {
  const measure = ports.measure();
  const m = measure.getMeasurements().find((x) => x.id === id);
  const stream = ports.streamed?.() ?? null;
  if (!m?.points[0] || !m.points[1] || !stream || streamRefusal(stream)) return null;
  const crs = ports.crs();
  // A vertex drag that is still open may be cancelled: the line changes when it ends.
  const [a, b] = lines().settledPoints(m);
  return JSON.stringify([
    a, b, measure.profileCorridorOf(m), measure.sceneOrigin, ports.metresPerUnit(),
    (stream.cloud as StreamingPointCloud).renderOrigin,
    crs ? [crs.kind, crs.name, crs.epsg, crs.wkt, crs.linearUnitToMetres, crs.verticalEpsg, crs.verticalDatum, crs.verticalUnitToMetres, crs.verticalAxisDown] : null,
  ]);
}

/**
 * Read the corridor of profile `id` from the file. Null when cancelled. Throws
 * a {@link FileReadRefusal} when it cannot be read whole. Changes nothing: the
 * caller holds the result with {@link applyFileRead}.
 */
export async function readProfileFromFile(ports: FileReadPorts, r: FileReadRequest): Promise<HeldFileRead | null> {
  const refuse = (why: string): never => { throw new FileReadRefusal(why); };
  const { returns } = ports;
  const measure = returns.measure();
  const m = measure.getMeasurements().find((x) => x.id === r.id);
  const stream = returns.streamed?.() ?? null;
  const p = m?.points[0], q = m?.points[1];
  if (!m || !p || !q || !stream) return refuse(FILE_READ_REASONS.closed);
  const why = streamRefusal(stream);
  if (why) return refuse(FILE_READ_REASONS[why]);
  if (returns.metresPerUnit() === null) return refuse(FILE_READ_REASONS[unitRefusal(returns.crs())]);
  const a: Vec3 = [p[0], p[1], p[2]], b: Vec3 = [q[0], q[1], q[2]];
  const up = measure.unitFrameOf(m).up ?? [0, 0, 1];
  if (!(Math.abs(up[0]) + Math.abs(up[1]) < 1e-9 && up[2] > 0)) return refuse(FILE_READ_REASONS.axis);
  const frame = buildProfileFrame(a, b, up);
  const halfWidth = measure.profileCorridorOf(m);
  if (!(frame.horizontalLength > 0) || halfWidth === null || !(halfWidth > 0)) return refuse(FILE_READ_REASONS.length);
  const cloud = stream.cloud as StreamingPointCloud;
  const hierarchy = (): void => {
    const gap = cloud.octree.indexGap();
    if (gap) refuse(FILE_READ_REASONS[gap.cause === 'fault' ? 'hierarchy' : gap.cause]);
  };
  hierarchy();
  const key = readKey(ports, r.id);
  const sameScene = (): boolean => returns.streamed?.()?.cloud === cloud && readKey(ports, r.id) === key;

  const hit = createProfileHitScratch();
  const bandSq = halfWidth * halfWidth;
  // Where the Withheld records lie, for the count each station leaves out. Past the cap they are not stated.
  const withheldAt = new Float64List();
  let read: CorridorReadResult;
  try {
    r.onStatus?.('Finding the nodes of the file this corridor meets.');
    let told = performance.now();
    read = await readCopcCorridor({
      source: cloud.source, decoder: stream.decoder!, renderOrigin: cloud.renderOrigin, signal: r.signal,
      ring: corridorRing({ cloud, frame, along: halfWidth, offset: halfWidth }),
      accepts: (x, y, z) => profileCorridorAccepts(frame, halfWidth, bandSq, x, y, z, hit),
      onWithheld: () => { if (withheldAt.length < MAX_HELD_RETURNS) withheldAt.push(hit[PROFILE_HIT_CHAINAGE]!); },
      maxKept: r.maxKept ?? MAX_HELD_RETURNS,
      rgbEightBit: () => cloud.rgbEightBit,
      validity: cloud.decodeValidity,
      onCost: (c) => {
        if (c.nodes > (r.maxNodes ?? MAX_HELD_NODES)) refuse(FILE_READ_REASONS.nodes);
        r.onStatus?.(`Reading ${count(c.nodes)} nodes from the file: ${count(c.points)} records, ${formatByteSize(c.bytes)}.`);
      },
      onProgress: (s) => {
        if (s.phase !== 'points' || s.done === 0 || performance.now() - told < PROGRESS_MS) return;
        told = performance.now();
        r.onStatus?.(`Reading the file: ${count(s.done)} of ${count(s.total ?? 0)} nodes.`);
      },
    });
  } catch (error) {
    if (r.signal.aborted) return null;
    if (error instanceof AreaRefusedError) return refuse(`Not read: ${error.message.charAt(0).toLowerCase()}${error.message.slice(1)}`);
    throw error;
  }
  if (r.signal.aborted) return null;
  // What the nodes read showed about the validity fields counts for the whole
  // source, as a node decoded for the display does. A field any node of the
  // source showed not to hold flags masks nothing here either.
  for (const node of read.seen) cloud.validityEvidence.noteNode(node.id, node.pointCount, node.validityNotFlag);
  let maskedBy = 0;
  for (const { chunk } of read.nodes) maskedBy |= withdrawValidityBits(chunk, cloud.validityNotFlagBits);
  if (!read.complete) return refuse(`Not read: not every return in this corridor could be read from the file (${read.problems[0]}).`);
  hierarchy();
  // A field these returns are masked by that later shows a value that is not a flag ends the read.
  const current = (): boolean => sameScene() && (cloud.validityNotFlagBits & maskedBy) === 0;
  if (!current()) return refuse(FILE_READ_REASONS.changed);
  if (read.kept === 0) return refuse(read.withheld > 0 ? FILE_READ_REASONS.withheld : FILE_READ_REASONS.empty);
  return {
    a, b, up: [up[0], up[1], up[2]], halfWidth, current,
    record: Object.freeze({
      readAt: new Date().toISOString(), sourceName: cloud.name,
      nodes: read.nodesRead, tested: read.tested, inCorridor: read.inCorridor, withheld: read.withheld,
    }),
    nodes: read.nodes.map(({ id, chunk }) => ({ key: id, positions: renderLocalPositions(chunk), channels: chunk })),
    ...(withheldAt.length === read.withheld ? { withheldChainage: withheldAt.finish() } : {}),
  };
}

/** Hold `held` and draw the profile from it. False, with nothing held, when the profile could not be drawn from it. */
export function applyFileRead(ports: FileReadPorts, id: string, held: HeldFileRead): boolean {
  if (!held.current()) return false;
  ports.seam().holdFileRead(held);
  if (ports.measure().readProfileAgain(id, held.record)) return true;
  releaseFileRead(ports);
  return false;
}

/** Whether profile `id` is drawn from `held` and the seam still holds it: its chart and its section are of that read. */
export function fileReadStands(ports: FileReadPorts, id: string, held: HeldFileRead): boolean {
  return ports.seam().fileRead()?.record === held.record
    && ports.measure().getMeasurements().find((m) => m.id === id)?.profileProvenance?.fileRead === held.record;
}

/** Let the held read go; its profile reads the loaded points again. */
export function releaseFileRead(ports: FileReadPorts): void {
  ports.seam().dropFileRead();
  ports.measure().settleFileReads();
}
