/**
 * compareExport.ts: the Compare elevation run over the chosen Before/After
 * pair, and how each side is named in the header, the difference file name
 * and its metadata. Two scans with the same file name are told apart by their
 * whole-file SHA-256, resolved at export time.
 */
import type { CrsService } from '../geo/CrsService';
import { resolveLayerCrs } from '../geo/CrsService';
import { layerIdentityRefusal } from './layerFrames';
import { verticalMetresPerUnit } from '../geo/SpatialContext';
import type { PointCloud } from '../model/PointCloud';
import type { Inspector } from '../ui/Inspector';
import { chunkFailureText, classifyLoadError } from './staleChunkReload';
import { distinctPrefixLength, fileBase, sha256Hex } from './comparePair';
import { MAX_ENTRY_NAME_BYTES, safeEntryName } from '../export/safeText';
import { epochUnitMismatchLines, prepareEpochFrames } from './epochFramePrep';
import type { StableClip } from '../terrain/change/stableGround';
import type { EpochComparison } from '../terrain/change/compareDtms';
import type { VerticalCorrection } from '../terrain/change/propagatedLod';

export { compareSuggestionAllowed } from './epochFramePrep';
import {
  loadAlignEpochs,
  loadChangeRaster,
  loadCompareDtms,
  loadCompareEpochs,
  loadEpochComparison,
  loadExportDigests,
} from '../lazyChunks';

/** How one side of a comparison is named in the header, file name and metadata. */
export interface CompareSourceName {
  /** Header text, e.g. "tile [3fa9c2e1]". */
  readonly label: string;
  /** File-name part, e.g. "tile-3fa9c2e1". */
  readonly stem: string;
  /** Metadata text: the file name plus its whole-file digest, e.g. "tile.las (sha256:3fa9...)". */
  readonly metadata: string;
}

export type CompareNaming =
  | { readonly ok: true; readonly before: CompareSourceName; readonly after: CompareSourceName }
  | { readonly ok: false; readonly message: string; readonly before: CompareSourceName; readonly after: CompareSourceName };

export interface CompareSide {
  readonly name: string;
  /** Whole-file SHA-256 (hex or `sha256:<hex>`), or null when it could not be computed. */
  readonly sha256: string | null;
}

const stemOf = (n: string): string => fileBase(n).replace(/\.[^.]+$/, '');

/** Why a same-named pair gets no difference file. */
export const sameNameRefusal = (name: string): string =>
  `No difference file: both scans are named "${name}" and their whole-file SHA-256 digests could not tell them apart. Reopen the files under distinct names, then compare again.`;

/**
 * The longest file-name part one side may take: the difference download is
 * `<before>-to-<after>-difference` plus its longest suffix ("-metadata.txt"),
 * and the whole must stay under the download sanitizer's cap, so neither
 * side's tag is cut away.
 */
export const COMPARE_STEM_MAX_BYTES = Math.floor((MAX_ENTRY_NAME_BYTES - '-to-'.length - '-difference'.length - '-metadata.txt'.length) / 2);

const utf8 = new TextEncoder();
/** Cut `s` to `max` UTF-8 bytes on a whole code point. */
function cutBytes(s: string, max: number): string {
  if (utf8.encode(s).length <= max) return s;
  let out = '';
  for (const ch of s) {
    if (utf8.encode(out + ch).length > max) break;
    out += ch;
  }
  return out;
}

/** A scan name as it will appear in the downloaded file name, cut to `max` bytes. */
const safeStem = (name: string, max: number): string => cutBytes(safeEntryName(stemOf(name), 'scan'), max);

/** Short FNV-1a hex of a name, to tell apart two names the sanitizer makes equal when no digest can. */
function nameTag(name: string): string {
  let h = 0x811c9dc5;
  for (const ch of name) { h ^= ch.codePointAt(0)!; h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}

/**
 * Names for the before and after scans. When both share a base name, each
 * carries the shortest prefix (8 hex digits or more) of its whole-file SHA-256
 * that differs from the other's. With a digest missing or both digests equal,
 * the pair cannot be attributed and the naming is refused. Two different names
 * that become one file-name part once sanitized or shortened (for example
 * "tile-09:30" and "tile-09_30") also carry a tag, the digest prefix when the
 * digests differ or else a short hash of the name, so the forward and reverse
 * downloads never share a name.
 */
export function nameCompareSources(before: CompareSide, after: CompareSide): CompareNaming {
  const hb = sha256Hex(before.sha256), ha = sha256Hex(after.sha256);
  const meta = (s: CompareSide, h: string | null): string => `${fileBase(s.name)} (${h ? `sha256:${h}` : 'sha256: not available'})`;
  const tagged = (s: CompareSide, h: string | null, tag: string): CompareSourceName =>
    ({ label: `${stemOf(s.name)} [${tag}]`, stem: `${safeStem(s.name, COMPARE_STEM_MAX_BYTES - 1 - tag.length)}-${tag}`, metadata: meta(s, h) });
  if (stemOf(before.name) !== stemOf(after.name)) {
    const sb = safeStem(before.name, COMPARE_STEM_MAX_BYTES), sa = safeStem(after.name, COMPARE_STEM_MAX_BYTES);
    const plain = (s: CompareSide, h: string | null, stem: string): CompareSourceName => ({ label: stemOf(s.name), stem, metadata: meta(s, h) });
    if (sb !== sa) return { ok: true, before: plain(before, hb, sb), after: plain(after, ha, sa) };
    // Distinct names, one file-name part: the labels stay as named, the stems gain a tag.
    const byDigest = !!hb && !!ha && hb !== ha;
    const tb = byDigest ? hb.slice(0, distinctPrefixLength([hb, ha])) : nameTag(fileBase(before.name));
    const ta = byDigest ? ha.slice(0, distinctPrefixLength([hb, ha])) : nameTag(fileBase(after.name));
    return { ok: true, before: { ...tagged(before, hb, tb), label: stemOf(before.name) }, after: { ...tagged(after, ha, ta), label: stemOf(after.name) } };
  }
  if (!hb || !ha || hb === ha) {
    return { ok: false, message: sameNameRefusal(fileBase(before.name)), before: tagged(before, hb, 'before'), after: tagged(after, ha, 'after') };
  }
  const n = distinctPrefixLength([hb, ha]);
  return { ok: true, before: tagged(before, hb, hb.slice(0, n)), after: tagged(after, ha, ha.slice(0, n)) };
}

/** A cloud's whole-file SHA-256, hashed (or read from the cache) on demand. */
export type CompareDigestOf = (cloud: object) => Promise<string | null>;

const defaultDigestOf: CompareDigestOf = async (cloud) => {
  const { sourceDigestOf } = await loadExportDigests();
  return (await sourceDigestOf({ key: cloud, streamed: false })).sha256;
};

/** Await both scans' whole-file digests, then name the pair. */
export async function resolveCompareNames(
  a: { readonly name: string },
  b: { readonly name: string },
  digestOf: CompareDigestOf = defaultDigestOf,
): Promise<CompareNaming> {
  const safe = (c: object): Promise<string | null> => digestOf(c).catch(() => null);
  const [ha, hb] = await Promise.all([safe(a), safe(b)]);
  return nameCompareSources({ name: a.name, sha256: ha }, { name: b.name, sha256: hb });
}

/** The identity refusal the Compare result box shows, with the pair it was given for. */
let shownRefusal: { text: string; a: PointCloud; b: PointCloud; inspector: Pick<Inspector, 'setCompareResult'>; crsService: CrsService } | null = null;

/**
 * The layers' frames changed: a Compare refusal for a pending or unverified
 * correction is checked again, and replaced or cleared when it no longer
 * holds. A comparison result is left to its own staleness check.
 */
export function refreshCompareRefusal(): void {
  const r = shownRefusal;
  if (!r) return;
  const now = layerIdentityRefusal(r.crsService, [r.a, r.b], 'compare again');
  if (now === r.text) return;
  shownRefusal = now ? { ...r, text: now } : null;
  r.inspector.setCompareResult(now ? [now] : []);
}

/** The text of the "Remove the stable-ground offset" control, with the offset and its cell count. */
export function stableOffsetLabel(vc: VerticalCorrection): string {
  const t = vc.offsetM.toFixed(3);
  const signed = Number(t) === 0 ? (0).toFixed(3) : Number(t) > 0 ? `+${t}` : t;
  return `Remove the stable-ground offset (${signed} m, ${vc.cells} stable cells)`;
}

export interface CompareRunDeps {
  readonly inspector: Inspector;
  readonly viewer: {
    clouds(): string[];
    getCloud(id: string): PointCloud | undefined;
    /** The clip box: a Keep-inside box marks ground the user calls stable, for the stable-ground check. */
    getClip?(): StableClip | null;
    /** A layer's offset into the shared project frame (the clip box's frame), or null when unplaced. */
    layerProjectOffset?(id: string): readonly [number, number, number] | null;
  };
  readonly crsService: CrsService;
  readonly digestOf?: CompareDigestOf;
}

/**
 * Two-epoch change detection over the chosen Before/After pair (load order by
 * default). The ground filters run on the main thread, deferred a frame so the
 * "working" line paints. A run whose token or layers changed is dropped.
 */
export function compareLoadedLayers({ inspector, viewer, crsService, digestOf }: CompareRunDeps): void {
  shownRefusal = null;
  const start = inspector.beginCompareRun(viewer.clouds(), (id) => viewer.getCloud(id));
  if (!start.ok) { inspector.setDifferenceAvailable(false); inspector.setCompareResult([start.message]); return; }
  const { current } = start, ids = [start.beforeId, start.afterId] as const;
  const a = viewer.getCloud(ids[0]), b = viewer.getCloud(ids[1]);
  if (!a || !b) return;
  // A stored correction that could still change either epoch's CRS, or one that
  // cannot be verified: compare once it settles or the CRS is confirmed.
  const pending = layerIdentityRefusal(crsService, [a, b], 'compare again');
  if (pending) { inspector.setDifferenceAvailable(false); inspector.setCompareResult([pending]); shownRefusal = { text: pending, a, b, inspector, crsService }; return; }
  inspector.setCompareResult(['Comparing elevations… running ground filters.']);
  inspector.setDifferenceAvailable(false);
  inspector.compareDifference.begin(ids, a, b);
  // The clip box as the run starts: a Keep-inside box marks the stable ground
  // the diagnostic offset check reads. The box is in the project frame; the
  // before epoch's source origin less its project offset returns it to world.
  const clip = viewer.getClip?.() ?? null;
  const offset = viewer.layerProjectOffset?.(ids[0]) ?? [0, 0, 0];
  const projectToWorld = [0, 1, 2].map((k) => a.sourceOrigin[k] - offset[k]) as [number, number, number];
  // The digests hash in a worker while the ground filters run.
  const naming = resolveCompareNames(a, b, digestOf);
  void (async () => {
    try { // the load is inside, so a failed chunk replaces the working line; a frame's yield lets that line paint before the synchronous compute
      const [{ withheldEpochs }, { summarizeAlignment, buildRegistrationArtifact, summarizeRegistration }, { summarizeChange }, { packageChangeRaster, ChangeRasterRefusal }, { runEpochComparison, stableAreaFromClip, stableGroundLines, acquisitionOrder, acquisitionOrderLines }] =
        await Promise.all([loadCompareEpochs(), loadAlignEpochs(), loadCompareDtms(), loadChangeRaster(), loadEpochComparison()]);
      await new Promise((resolve) => setTimeout(resolve, 16));
      if (!current()) return;
      const { ctxA, comparable, reason, frameRefusal, frames, beforeCloud, afterCloud, lines, span, beforePoints, afterPoints } = withheldEpochs(prepareEpochFrames(crsService, a, b), a, b);
      if (!comparable) {
        const n = await naming;
        if (!current()) return;
        inspector.setCompareResult(epochUnitMismatchLines(`${n.before.label} (before) → ${n.after.label} (after)`, reason ?? 'vertical-unit', frameRefusal ?? undefined));
        inspector.setDifferenceAvailable(false);
        return;
      }
      // The sequence lives in terrain/change/epochComparison.ts, which the tests run too. Z keeps its OWN declared scale.
      const run = runEpochComparison({ beforeCloud, afterCloud, span, frames, verticalUnitToMetres: ctxA.verticalUnitToMetres, verticalUnitKnown: verticalMetresPerUnit(ctxA, 'horizontal-when-known') !== undefined, stableArea: stableAreaFromClip(clip, projectToWorld) });
      if (!run.ok) {
        inspector.setCompareResult([...lines, 'Could not compare: a layer has no ground points.']);
        return;
      }
      const { alignment, dtms, cmp } = run;
      const stableGround = run.stableGround;
      const names = await naming;
      // A layer removed, replaced or re-chosen while the hashes ran drops the run.
      if (!current()) return;
      const header = `${names.before.label} (before) → ${names.after.label} (after)`;
      // When each scan was recorded, from its point times: a pair picked the wrong way round is named, never swapped.
      const order = acquisitionOrder(a, b);
      const leadLines = [header, ...acquisitionOrderLines(order), summarizeAlignment(alignment), summarizeRegistration(buildRegistrationArtifact(alignment, { targetId: ids[0], targetName: a.name, sourceId: ids[1], sourceName: b.name }, Date.now())), ...lines];
      const gridUnitToMetres = frames.horizontalUnitToMetres ?? 1;
      const crsOf = (c: PointCloud) => resolveLayerCrs(crsService, c), rasterCrs = crsOf(a);
      // Publish one comparison: the one computed, or the one with the
      // stable-ground offset removed when the user turns that on. The result
      // lines, the held comparison and the difference file all come from it
      // (the parameter shadows the run's `cmp` on purpose).
      const publish = (cmp: EpochComparison): void => {
        const applied = !!cmp.verticalCorrection;
        const resultLines = [...leadLines, ...summarizeChange(cmp, { registrationSigmaM: 0, horizontalUnitToMetres: frames.horizontalUnitToMetres }), ...(stableGround ? stableGroundLines(stableGround, undefined, { applied }) : [])];
        inspector.setCompareResult(resultLines);
        // A georeferenced .asc of the signed difference, origin at the world-frame
        // corner. Cell values are converted from metres to the source linear unit so
        // they match the grid geometry (1 for a metre CRS: a byte-identical no-op).
        // The whole co-registration verdict, not just a proven frame clash: see
        // EpochComparison.coregistered for why the file is stricter than the panel.
        if (!cmp.coregistered || cmp.result.stats.comparable === 0) {
          // An all-NaN raster is not a difference; it was offered for download.
          inspector.setDifferenceAvailable(false);
          return;
        }
        // Two same-named scans the digests cannot tell apart give no attributable file.
        if (!names.ok) { inspector.setDifferenceAvailable(false); inspector.setCompareResult([...resultLines, names.message]); return; }
        const ascDiff = gridUnitToMetres === 1 ? cmp.result.diff : cmp.result.diff.map((v) => v / gridUnitToMetres);
        const grid = { diff: ascDiff, ncols: dtms.cols, nrows: dtms.rows, cellSizeM: dtms.cellSizeM, xllCorner: dtms.before.originH1, yllCorner: dtms.before.originH2 };
        try {
          inspector.compareDifference.hold({ comparison: { cmp, horizontalUnitToMetres: gridUnitToMetres, resultLines, acquisitionOrder: order, ...(stableGround ? { stableGround } : {}) }, stem: `${names.before.stem}-to-${names.after.stem}-difference`, ...packageChangeRaster(grid, { crs: rasterCrs, afterCrs: crsOf(b), valueUnit: gridUnitToMetres === 1 ? 'metre' : rasterCrs.linearUnit, beforeScan: names.before.metadata, afterScan: names.after.metadata, beforePoints, afterPoints, levelOfDetection: cmp.levelOfDetection, acquisitionOrder: order, ...(stableGround ? { stableGround: { check: stableGround, valueUnitToMetres: gridUnitToMetres } } : {}), ...(cmp.verticalCorrection ? { verticalCorrection: { correction: cmp.verticalCorrection, valueUnitToMetres: gridUnitToMetres } } : {}) }) });
        } catch (err) {
          if (!(err instanceof ChangeRasterRefusal)) throw err;
          inspector.setDifferenceAvailable(false); inspector.setCompareResult([...resultLines, err.message]); return;
        }
        inspector.setDifferenceAvailable(true);
      };
      const computed = cmp;
      publish(computed);
      // Off by default: offered only when the stable-ground check gave figures (30 cells or more).
      const corrected = run.corrected;
      if (corrected?.verticalCorrection) {
        const offer = (applied: boolean): void => inspector.setStableOffsetOption({
          label: stableOffsetLabel(corrected.verticalCorrection!),
          applied,
          onChange: (on) => {
            if (!current()) return;
            publish(on ? corrected : computed);
            offer(on);
          },
        });
        offer(false);
      }
    } catch (err) {
      if (current()) inspector.setCompareResult([classifyLoadError(err) === 'stale-chunk' ? chunkFailureText('Compare') : `Compare failed: ${err instanceof Error ? err.message : String(err)}`]);
    }
  })();
}
