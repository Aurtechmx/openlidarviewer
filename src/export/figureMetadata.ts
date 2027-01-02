/**
 * figureMetadata.ts
 *
 * The one-call bridge between a rendered PNG `Blob` and its embedded
 * provenance: fill in the build identity, build the ordered text-chunk
 * entries, splice them into the PNG bytes, hand back a stamped Blob.
 *
 * Used by BOTH figure surfaces so they can never drift:
 *   - `runStudioExport` (this chunk) stamps every Studio image export;
 *   - `saveSnapshot` in app/snapshotAction.ts reaches it through the `loadExportStudio()`
 *     seam, so the stamping code stays in the lazy export chunk and adds
 *     nothing to the eager shell.
 *
 * Fault tolerance is the load-bearing property: metadata is an ENRICHMENT
 * of an export that already succeeded at the GPU layer. Any failure here —
 * a payload that is not actually a PNG, a decode quirk, an exotic Blob
 * implementation — returns the input Blob unchanged with a console warning,
 * never a rejection. Mirrors the compose helpers in ScanReportRenderer.
 */

import { buildIdentityProvenance } from '../build/buildIdentity';
import { buildFigureProvenance } from './figureProvenance';
import { encodePngTextChunks } from './pngTextChunks';
import { buildPresentationProvenance, type PresentationMode } from './presentationMode';
import type { FigureCameraPose, FigureClassification, FigureClipSummary, FigureProvenanceSource } from './types';
import { exportDigests, type ExportDigests, type SourceDigest } from '../science/exportDigestRecord';
import { sourceDigestOf } from './exportDigests';

/** Source digest and CRS origin for a single-source figure; none for a multi-layer one. */
async function figureDigests(p: FigureProvenanceSource | null | undefined, waited: SourceDigest | undefined): Promise<ExportDigests | null> {
  if (!p) return null;
  return exportDigests(waited ?? await sourceDigestOf(p.source), p.crs);
}

/** The per-figure facts a caller supplies; build identity is filled here. */
export interface FigureStampContext {
  readonly crs?: { name: string; unit: string; epsg?: number } | null;
  readonly colorMode?: string | null;
  readonly palette?: string | null;
  readonly camera?: FigureCameraPose | null;
  readonly clip?: FigureClipSummary | null;
  readonly sourceInterpretation?: { readonly interpretationLevel: string; readonly dataBasis: string } | null;
  /**
   * How the pixels in THIS capture were produced.
   *
   * The mode of the artefact rather than of the live view, so a capture that
   * suspended reconstruction records what it contains. Absent means `source`,
   * which is what every build with no capability enabled produces.
   */
  readonly presentation?: PresentationMode | null;
  /**
   * Share of drawn pixels this capture closed from neighbours, when a census
   * counted them. Absent when nothing counted, which is not the same as zero.
   */
  readonly reconstructedShare?: number | null;
  /** The rendered source and CRS origin; null when several layers are visible. */
  readonly provenanceSource?: FigureProvenanceSource | null;
  /** The digest of that source when the caller has waited for it; read here otherwise. */
  readonly sourceDigest?: SourceDigest;
  /** The reference plane drawn in the capture, as its readout line; absent when none was. */
  readonly referencePlane?: string | null;
  /** Credits the rendered sources' publishers ask for. */
  readonly sourceCredits?: readonly string[];
  /**
   * The one rendered source's classification facts, for the
   * `olv:classification` chunk. Stamped only when `colorMode` is
   * `'classification'`, see {@link FigureProvenanceInput.classification}.
   */
  readonly classification?: FigureClassification | null;
}

/**
 * Embed figure provenance into a PNG Blob as `tEXt`/`iTXt` chunks. The
 * timestamp parameter exists for deterministic tests; production callers
 * take the default. MUST be the LAST step of an export pipeline — any later
 * canvas decode/re-encode would strip the chunks.
 */
export async function stampFigureProvenanceOntoBlob(
  png: Blob,
  context: FigureStampContext,
  timestamp: string = new Date().toISOString(),
): Promise<Blob> {
  try {
    const entries = buildFigureProvenance({
      build: buildIdentityProvenance(),
      timestamp,
      crs: context.crs ?? null,
      colorMode: context.colorMode ?? null,
      palette: context.palette ?? null,
      camera: context.camera ?? null,
      clip: context.clip ?? null,
      sourceInterpretation: context.sourceInterpretation ?? null,
      digests: await figureDigests(context.provenanceSource, context.sourceDigest),
      referencePlane: context.referencePlane ?? null,
      sourceCredits: context.sourceCredits ?? [],
      classification: context.classification ?? null,
    });
    entries.push(
      ...buildPresentationProvenance(
        context.presentation ?? 'source',
        context.reconstructedShare ?? null,
      ),
    );
    const bytes = new Uint8Array(await png.arrayBuffer());
    const stamped = encodePngTextChunks(bytes, entries);
    return new Blob([stamped as unknown as BlobPart], { type: 'image/png' });
  } catch (err) {
    console.warn('[export] figure provenance stamping skipped:', err);
    return png;
  }
}
