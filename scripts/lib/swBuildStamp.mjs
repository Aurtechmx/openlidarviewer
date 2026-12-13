/**
 * The service worker's build identifier.
 *
 * public/sw.js names its caches after the app version. Every build of one
 * version used to ship a byte-identical worker, so a browser that had saved
 * one build for offline use saw no changed worker when another build of the
 * same version replaced it, and kept serving the older copy offline. The build
 * writes a digest of its sw-precache.json (which lists the SHA-256 of
 * index.html and of every bundle) into the emitted worker. A different build
 * is then a changed worker with its own cache names; an identical build gets
 * the same identifier, so a rebuild of the same source does not churn caches.
 */
import { createHash } from 'node:crypto';

/** The line in public/sw.js that the build fills in. */
export const BUILD_ID_LINE = "const BUILD_ID = '';";

/** The build identifier for a precache manifest's text: 16 hex digits of its SHA-256. */
export function swBuildId(manifestText) {
  return createHash('sha256').update(manifestText).digest('hex').slice(0, 16);
}

/**
 * `source` with its empty BUILD_ID set to `id`. Throws unless the source holds
 * the empty line exactly once, so a build cannot ship an unstamped worker
 * after the line is edited.
 */
export function stampServiceWorker(source, id) {
  if (!/^[0-9a-f]{16}$/.test(id)) throw new Error(`not a build identifier: ${id}`);
  const parts = source.split(BUILD_ID_LINE);
  if (parts.length !== 2) {
    throw new Error(`sw.js must contain ${BUILD_ID_LINE} exactly once, found ${parts.length - 1}`);
  }
  return parts.join(`const BUILD_ID = '${id}';`);
}
