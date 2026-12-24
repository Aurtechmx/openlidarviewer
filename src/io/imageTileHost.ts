/**
 * imageTileHost.ts: answers the image tile worker's messages. Holds the open
 * rasters by session, one abort controller per request, and nothing else.
 *
 * Kept apart from `imageTileWorker.ts` so the same code runs in tests.
 */
import { GeoTiffError, type TileImageDecoder } from './geotiffRead';
import type { DrawnWindow, TileMessage, TileReply, TileRequest, TileSource } from './imageTileProtocol';
import { openRaster, type OpenRaster } from './rasterWindow';
import { drawWindow, drawWindows, tiledImageInfo } from './rasterDisplay';
import { LocalFileRangeSource } from './range/LocalFileRangeSource';
import { HttpRangeSource } from './range/HttpRangeSource';
import { RangeReadError } from './range/RangeSource';

/** Directory pieces read from a remote file. */
const REMOTE_METADATA_READ = 64 * 1024;
/** Most bytes of directory fields and block tables fetched from a remote file: room for about two million tiles. */
const REMOTE_METADATA_MAX = 32 * 1024 * 1024;

export interface ImageTileHostOptions {
  readonly fetchImpl?: typeof fetch;
  readonly tileDecoder?: TileImageDecoder;
}

/** A read the host answered with a client-error status is a refusal, not a host out of reach. */
const rangeCode = (e: RangeReadError): string => (e.code === 'transport' && (e.status ?? 0) >= 400 ? 'http-status' : e.code);

/** The code of a read that failed for another reason than a stop. */
function failureCode(e: unknown): string {
  if (e instanceof RangeReadError) return rangeCode(e);
  return e instanceof GeoTiffError ? 'file' : 'failed';
}

export function createImageTileHost(post: (reply: TileReply, transfer: Transferable[]) => void, options: ImageTileHostOptions = {}): (message: TileMessage) => void {
  const rasters = new Map<string, OpenRaster>();
  const running = new Map<number, { readonly session: string; readonly abort: AbortController }>();

  async function open(session: string, from: TileSource, signal: AbortSignal): Promise<unknown> {
    const decoder = options.tileDecoder ? { tileDecoder: options.tileDecoder } : {};
    let raster: OpenRaster;
    let versionChecked = true;
    if ('file' in from) {
      raster = await openRaster(new LocalFileRangeSource(from.file), signal, decoder);
    } else {
      const source = new HttpRangeSource(from.url, { requireContentRange: true, ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}) });
      await source.probe(signal);
      raster = await openRaster(source, signal, { ...decoder, metadataReadBytes: REMOTE_METADATA_READ, maxMetadataBytes: REMOTE_METADATA_MAX, joinReads: true });
      versionChecked = source.hasVersion();
    }
    if (signal.aborted) {
      await raster.close();
      signal.throwIfAborted();
    }
    try {
      const info = tiledImageInfo(raster, versionChecked);
      rasters.set(session, raster);
      return info;
    } catch (e) {
      await raster.close();
      throw e;
    }
  }

  async function answer(m: TileRequest, signal: AbortSignal): Promise<unknown> {
    if (m.kind === 'open') return open(m.session, m.source, signal);
    const raster = rasters.get(m.session);
    if (!raster) throw new GeoTiffError('The image is closed.');
    if (m.kind === 'windows') return drawWindows(raster, m.windows, m.stretch, signal);
    return (await drawWindow(raster, m.window, null, signal)).stretch;
  }

  return (m) => {
    if (m.kind === 'cancel') {
      running.get(m.id)?.abort.abort();
      return;
    }
    if (m.kind === 'close') {
      for (const r of running.values()) if (r.session === m.session) r.abort.abort();
      void rasters.get(m.session)?.close();
      rasters.delete(m.session);
      return;
    }
    const abort = new AbortController();
    running.set(m.id, { session: m.session, abort });
    answer(m, abort.signal).then(
      (value) => {
        if (abort.signal.aborted) return post({ id: m.id, ok: false, code: 'aborted', error: 'The read was stopped.' }, []);
        post({ id: m.id, ok: true, value }, m.kind === 'windows' ? (value as DrawnWindow[]).map((w) => w.rgba.buffer) : []);
      },
      (e: unknown) => {
        const code = abort.signal.aborted ? 'aborted' : failureCode(e);
        post({ id: m.id, ok: false, code, error: e instanceof Error ? e.message : String(e) }, []);
      },
    ).finally(() => running.delete(m.id));
  };
}
