/**
 * layerFingerprintKey.ts — the canonical key built from a layer's source
 * fingerprint, apart from the identity registry in `layerIdentity.ts`.
 *
 * Pure functions with no state. They live in their own module so the lazily
 * loaded session code (`io/sessionOwnership.ts`) can build the same key without
 * a static edge into the registry module the startup shell owns; that edge made
 * the bundler fold the shared lazy-feature chunks into the entry chunk.
 */

import type { LayerFingerprint } from './layerIdentity';

/** Round an extent span so trivial float formatting never splits one fingerprint. */
function normSpan(v: number | undefined): string {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '';
  // 6 decimals is finer than any real survey extent needs and coarse enough to
  // absorb the last-bit noise of a recomputed bound.
  return v.toFixed(6);
}

/**
 * Build the canonical, order-stable key for a fingerprint. Filename is included
 * as a source fact — but because it rides alongside the content-distinguishing
 * fields (point count and extent spans), two different scans sharing a name
 * still key apart, and only genuinely identical source facts collide (which is
 * exactly the reopen-stability case).
 */
export function fingerprintKey(f: LayerFingerprint): string {
  const key = legacyFingerprintKey(f);
  const o = f.origin;
  const pos = o && o.every((c) => Number.isFinite(c)) ? o.map((c) => c.toFixed(3)).join(',') : '';
  const sha = (f.sha256 ?? '').trim().toLowerCase();
  if (!pos && !sha) return key;
  return [key, 'o', pos, sha].join('\0');
}

/** True when the fingerprint carries a position or a content digest. */
export function hasPlacementFacts(f: LayerFingerprint): boolean {
  return fingerprintKey(f) !== legacyFingerprintKey(f);
}

/**
 * The key built from the facts older session files stored: name, count, spans
 * and CRS, without position or digest. Used to match such a file, and only
 * where the match is unambiguous.
 */
export function legacyFingerprintKey(f: LayerFingerprint): string {
  return [
    'f',
    (f.fileName ?? '').trim(),
    typeof f.sourcePoints === 'number' && Number.isFinite(f.sourcePoints)
      ? String(f.sourcePoints)
      : '',
    normSpan(f.width),
    normSpan(f.depth),
    normSpan(f.height),
    typeof f.epsg === 'number' && Number.isFinite(f.epsg) ? String(f.epsg) : '',
    (f.crs ?? '').trim(),
  ].join('\0');
}


/** The scan facts a key was built from, read back for a comparison that tolerates rounding. */
export interface FingerprintKeyFacts {
  readonly fileName: string;
  readonly sourcePoints?: number;
  readonly width?: number;
  readonly depth?: number;
  readonly height?: number;
  readonly epsg?: number;
  readonly crs?: string;
}

/**
 * Read the facts back out of a key {@link fingerprintKey} or
 * {@link legacyFingerprintKey} built. Null for any other string. A fact the
 * key left empty is absent, never zero.
 */
export function factsOfFingerprintKey(key: string): FingerprintKeyFacts | null {
  const p = key.split('\0');
  if (p[0] !== 'f' || p.length < 8) return null;
  const num = (v: string | undefined): number | undefined => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined);
  const out: { -readonly [K in keyof FingerprintKeyFacts]: FingerprintKeyFacts[K] } = { fileName: p[1] ?? '' };
  const [sourcePoints, width, depth, height, epsg] = [num(p[2]), num(p[3]), num(p[4]), num(p[5]), num(p[6])];
  if (sourcePoints !== undefined) out.sourcePoints = sourcePoints;
  if (width !== undefined) out.width = width;
  if (depth !== undefined) out.depth = depth;
  if (height !== undefined) out.height = height;
  if (epsg !== undefined) out.epsg = epsg;
  if (p[7]) out.crs = p[7];
  return out;
}

/** The file name and declared point count of a key: the parts that stay the same when a file is read at another density. */
export const nameAndCount = (key: string): string => key.split('\0').slice(0, 3).join('\0');
