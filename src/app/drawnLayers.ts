/**
 * drawnLayers.ts: the scene origin each layer was last drawn from.
 *
 * Work is local to the origin its layer is drawn from, and it stays in the
 * scene when the layer closes. So the origin is kept by the layer's stable
 * record id after the layer closes, and is the one its work moves from when the
 * file opens again and is drawn from another origin. A file read at another
 * density, or streamed, opens under a record of its own; it is matched by name,
 * declared point count and content fingerprint. The origins are dropped once no
 * scan is open.
 */
import type { SessionLayerRecord } from '../io/sessionFrame';
import { sameSource } from './sessionViewFrame';

type Vec3 = readonly [number, number, number];

/** A layer whose scene origin changed: the origins its coordinates were and are local to. */
export interface MovedLayer {
  readonly id: string;
  readonly from: Vec3;
  readonly to: Vec3;
  /** Set when the layer was closed meanwhile: the record id its work names, and the record it is open under. */
  readonly reopened?: { readonly was: string; readonly record: SessionLayerRecord };
}

/** An open layer as one frame pass placed it. `record` is null for a layer with no proven identity. */
export interface DrawnLayer {
  readonly id: string;
  readonly origin: Vec3;
  readonly record: SessionLayerRecord | null;
}

const differ = (a: Vec3, b: Vec3): boolean => a.some((c, k) => c !== b[k]);

export interface DrawnLayers {
  /**
   * Note where the open layers are drawn, and return those drawn from another
   * origin than the last time. `stream` is the record of the streamed scan;
   * `empty` is true when no scan of any kind is open.
   */
  follow(layers: readonly DrawnLayer[], stream: SessionLayerRecord | null, empty: boolean): MovedLayer[];
  /** The record of a layer or a stream met since a scan was first open, by its id, and the origin it was last drawn from. */
  at(recordId: string): { readonly record: SessionLayerRecord; readonly origin: Vec3 } | undefined;
}

export function createDrawnLayers(): DrawnLayers {
  /** Each open layer by viewer id. */
  let open = new Map<string, Vec3>();
  /** Each layer and stream met since a scan was first open, by record id. */
  const last = new Map<string, { readonly record: SessionLayerRecord; readonly origin: Vec3 }>();

  return {
    at: (recordId) => last.get(recordId),
    follow(layers, streamed, empty) {
      if (empty) last.clear();
      // The fingerprint of a stream arrives after the stream.
      const stream = streamed?.contentFingerprint ? streamed : null;
      const held = new Set([...layers.map((l) => l.record?.layerId), stream?.layerId]);
      const moved: MovedLayer[] = [];
      /** The scan `id` has just opened as `record`: the closed layers of its file continue on it. */
      const reopen = (id: string, record: SessionLayerRecord, to: Vec3): void => {
        for (const [was, l] of [...last]) {
          const same = was === record.layerId;
          if (!same && (held.has(was) || !sameSource(l.record, record))) continue;
          if (!same) last.delete(was);
          if (!same || differ(l.origin, to)) moved.push({ id, from: l.origin, to, reopened: { was, record } });
        }
      };
      const next: typeof open = new Map();
      for (const { id, origin, record } of layers) {
        const from = open.get(id);
        // A layer is met with its record: a pass before it has one cannot tell that its file opened again.
        if (from || record) next.set(id, origin);
        if (from) { if (differ(from, origin)) moved.push({ id, from, to: origin }); }
        else if (record) reopen(id, record, origin);
        if (record) last.set(record.layerId, { record, origin });
      }
      open = next;
      // Each open of a streamed file has a record of its own, drawn from one origin.
      if (stream && !last.has(stream.layerId)) reopen(stream.layerId, stream, stream.sourceOrigin);
      if (stream) last.set(stream.layerId, { record: stream, origin: stream.sourceOrigin });
      return moved;
    },
  };
}
