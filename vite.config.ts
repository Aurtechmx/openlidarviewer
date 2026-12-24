// Before anything runs git: the build identity is this project's commit or
// 'unknown', never a parent repository's (scripts/lib/confineGit.mjs).
import './scripts/lib/confineGit.mjs';
import { defineConfig, minifySync, transformWithOxc, type Plugin, type PluginOption, type TransformResult } from 'vite';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import liveSourceTransform from 'vite-plugin-javascript-obfuscator';
import { visualizer } from 'rollup-plugin-visualizer';
import { resolveBuildSource, type BuildSource } from './scripts/lib/buildSource.mjs';
import { buildSwPrecacheManifest } from './scripts/lib/swPrecacheManifest.mjs';
import { stampServiceWorker, swBuildId } from './scripts/lib/swBuildStamp.mjs';
import { stampSourceLinks } from './scripts/lib/sourceLink.mjs';
import { lasLazJsAlias } from './scripts/lib/lasLazJsAlias.mjs';
import { embedOriginsStamp, parseEmbedOrigins, testSeamEnabled } from './scripts/lib/viteDefines.mjs';
import {
  workerExcludePatterns,
  workerChunkPins,
} from './src/workers/workerRegistry.ts';

const ROOT = fileURLToPath(new URL('.', import.meta.url));

// Single source of truth for the app version — read from package.json at
// build time and exposed to the app as the `__APP_VERSION__` global.
const pkg = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf8'),
) as { version: string };

/**
 * Resolve the SINGLE build-time identity, frozen into the bundle as the
 * `__BUILD_IDENTITY__` global (see src/build/buildIdentity.ts). This is what
 * lets an export record which BUILD produced it, not just which release.
 *
 * The commit and the state of the tree come from scripts/lib/buildSource.mjs:
 * git for a checkout (and only this project's, by the confineGit import above),
 * the archive's own verified record for a source archive, and otherwise
 * `commit: 'unknown'` with `dirty: null`. `builtAt` honours `SOURCE_DATE_EPOCH`
 * so a reproducible build can pin the timestamp.
 */
function resolveBuildIdentity(mode: string, source: BuildSource): {
  version: string;
  commit: string;
  dirty: boolean | null;
  builtAt: string;
  node: string;
  channel: string;
} {
  const epoch = process.env.SOURCE_DATE_EPOCH;
  const builtAt =
    epoch && /^\d+$/.test(epoch)
      ? new Date(Number(epoch) * 1000).toISOString()
      : new Date().toISOString();
  const channel = mode === 'live' ? 'live' : mode === 'development' ? 'dev' : 'plain';
  return { version: pkg.version, commit: source.commit, dirty: source.dirty, builtAt, node: process.version, channel };
}

/**
 * The live-deployment source-transform plugin.
 *
 * Applied ONLY to the live deployment build — `npm run build:live` (Vite mode
 * `live`). A normal `npm run build`, which is what a GitHub checkout produces,
 * is a plain, readable build with no extra transform; the extra transform is
 * a property of the deployed site, not of the repository.
 *
 * It rewrites the project's own source so the live site ships compact,
 * unstructured JS while the readable source lives on GitHub. Third-party
 * libraries under `node_modules` (three.js, loaders.gl) are excluded by the
 * plugin's defaults — they stay plain-minified.
 *
 * Scope: this runs on the main bundle only. The Web Worker (the file parsers)
 * and `loadFile.ts` are left plain — see the `exclude` note and the `worker`
 * field below. Transforming the worker-loading path breaks worker startup, so
 * it is deliberately not attempted.
 *
 * Conservative settings only: the aggressive transforms — control-flow
 * flattening, dead-code injection, self-defending, and debug-protection — are
 * intentionally OFF. They bloat the bundle, slow the app, risk subtle
 * breakage, and (debug-protection) are anti-DevTools theatre that does not
 * actually protect anything.
 */
function liveSourceTransformPlugin(): Plugin {
  const transform = liveSourceTransform({
    apply: 'build',
    // POSITIVE allow-list: only this project's own TypeScript is transformed.
    //
    // The exclusions below are a deny-list that grew one entry at a time,
    // each added after something broke. That is the wrong shape here: a new
    // vendor dependency, a generated registry or a WASM shim is transformed
    // BY DEFAULT and only stops once someone notices. Naming the project's
    // own sources up front means anything else — vendor code, three.js,
    // pdf-lib, the LAZ WASM shim, generated output — is never a candidate,
    // and the entries below narrow that further for the reasons each gives.
    //
    // Worker exclusions are NO LONGER hand-listed here. Every worker's client
    // module (`new Worker(new URL(...))`) and async bridge (`import('./client')`)
    // is declared once in `src/workers/workerRegistry.ts`, and
    // `workerExcludePatterns()` derives the exact set. A worker missing from
    // that single source can no longer ship an un-excluded specifier — the
    // class of defect behind the #266 crash. The stringArray pass rewrites
    // those literals, which breaks Vite's static analysis and the
    // chunk/worker never gets emitted; the registry keeps every one covered.
    //
    // The remaining literal entries below are the NON-worker split points that
    // carry an `import()` specifier Vite must read statically:
    //   - `lazyChunks.ts`      — the COPC/streaming `import()` split points
    //   - `perf/navDriverLoader.ts` — the `?benchmark=nav` camera driver
    //   - `app/testSeam/testSeamLoader.ts`: the `?test=1` Playwright seam
    //   - `render/perf/governorLoader.ts` — the `?governor=on` frame budget governor
    //   - `render/contextRecoveryLoader.ts` — the WebGL context-restore rebuild
    //   - `parseBuffer.ts` / `loaderRegistry.ts` — the loader chain reached
    //     from the main thread (the format converter's full-resolution
    //     decode), so their `import('./loadXyz' | './lazDecode')` split points
    //     must stay literal here too. `loadLas.ts` carries such a split point
    //     as well, but it is now covered by the worker registry above: it is
    //     the async bridge that lazy-imports the LAZ chunk-decode worker
    //     client, so `workerExcludePatterns()` already excludes it.
    include: [/src\/.*\.ts$/],
    exclude: [
      /node_modules/,
      // Worker client + async-bridge modules, derived from the single-source
      // worker registry (src/workers/workerRegistry.ts).
      ...workerExcludePatterns(),
      /lazyChunks\.ts/,
      /navDriverLoader\.ts/,
      /testSeamLoader\.ts/,
      /governorLoader\.ts/,
      /contextRecoveryLoader\.ts/,
      /parseBuffer\.ts/,
      /loaderRegistry\.ts/,
      // `governorHook.ts` exports the `?governor=on` slot name for its tests.
      // The string array would keep that name in the shipped table after the
      // export itself is dropped, so the module stays out of the transform.
      /render\/perf\/governorHook\.ts/,
      // The sheet font loader reaches the transform with its four
      // `new URL(...)` asset references already replaced by asset
      // placeholders whose ids vary from build to build. The seeded
      // string array then lays the module out differently each time, and
      // the chunk names that import it change with it, so two builds of
      // the same source differed in 31 file names.
      /export\/sheetKit\/fonts\.ts/,
      // ── Performance exclusions (v0.5.3) ────────────────────────────────
      // The stringArray pass rewrites property access (`obj.prop` →
      // `obj[decode(n)]`) and built-in calls (`Math.hypot` →
      // `Math[decode(n)]`) into decode-wrapper calls. Inside per-POINT loops
      // that is one wrapper call per point per access — on a multi-million-
      // point cloud the deployed site burned whole seconds a plain build
      // does not (profiled on a 2.5 M-pt PLY: load-path long task 6.6 s →
      // 10.2 s, single pick 56 ms → 178 ms). Each module below carries an
      // O(N)-per-point hot loop and is excluded from the transform; the
      // remaining app surface stays transformed.
      //   - healthCheck.ts   — duplicate/outlier/finite whole-cloud scans
      //     at scan attach (~2 s of pure decoder overhead when transformed).
      //   - PointCloud.ts    — bounds() min/max walk; the loop condition
      //     alone made two wrapper calls per iteration (~0.5 s per load).
      //   - colorEncode.ts   — per-point colour buffer building on attach
      //     and on every colour-mode switch (60 ms → 519 ms when transformed).
      //   - navMath.ts       — nearestPointAlongRay, the O(N) pick walked on
      //     every measure/probe hover frame and dblclick-focus; the
      //     transformed build wrapped `Math.hypot` per point (3.2× per pick).
      //   - Viewer.ts        — scan-attach buffer plumbing + the per-frame
      //     render loop; its chunk's decoder burned ~1 s per load transformed.
      //   - pointMeshGeometry.ts: the per-point attribute copies of the
      //     Viewer's point mesh, run on every scan attach and streaming node.
      //   - measure/snap.ts  — the snap grid built over every point at scan
      //     attach (min/max walk + per-point cell insert; ~1.1 s of decoder
      //     overhead per load when transformed).
      //   - panMath.ts       — the hand-tool drag geometry (v0.5.5 P1):
      //     ray-plane math run on every captured pointermove of a grab
      //     (120+ Hz pointers); sibling of navMath.ts, excluded for the
      //     same per-event Math-wrapper reason.
      //   - measure/classEditHistory.ts: the undo diff walks every point
      //     twice per class edit (snapshot compare + delta build), and Clear
      //     classifications / Auto-classify make that a whole-scan edit.
      /analysis\/modules\/healthCheck\.ts/,
      /model\/PointCloud\.ts/,
      /render\/colorEncode\.ts/,
      /render\/navMath\.ts/,
      /render\/panMath\.ts/,
      /render\/Viewer\.ts/,
      /render\/pointMeshGeometry\.ts/,
      /render\/measure\/snap\.ts/,
      /render\/measure\/classEditHistory\.ts/,
    ],
    options: {
      // A fixed RNG seed makes the transform deterministic — every
      // `build:live` produces an identical bundle, rather than varying run to
      // run. This particular value also happens to yield the leaner of the
      // plugin's output sizes.
      seed: 7,
      compact: true,
      controlFlowFlattening: false,
      deadCodeInjection: false,
      debugProtection: false,
      selfDefending: false,
      // The string array keeps literals out of the code that reads them.
      // Its entries stay plain text: base64 encoding them hid nothing the
      // public source does not show, and the decoder plus the encoded table
      // cost about 124 KiB on the index chunk and 48 KiB on Viewer.
      stringArray: true,
      stringArrayThreshold: 0.75,
      stringArrayEncoding: [],
      stringArrayRotate: false,
      identifierNamesGenerator: 'hexadecimal',
      numbersToExpressions: false,
      simplify: true,
      splitStrings: false,
      transformObjectKeys: false,
      unicodeEscapeSequence: false,
    },
  }) as Plugin & { transform: (this: unknown, code: string, id: string) => TransformResult | undefined };
  const obfuscate = transform.transform;
  let define: Record<string, string> = {};
  return {
    ...transform,
    configResolved(config) {
      define = Object.fromEntries(
        Object.entries(config.define ?? {}).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]),
      );
    },
    // Apply the build's `define` values and fold each module with the
    // bundle's own minifier before the transform reads it. A branch the build
    // turns off (the `__OLV_TEST_SEAM__` seam, the maintainer flags) is then
    // gone before the string array is built, so none of its literals reach
    // the shipped string table.
    async transform(code: string, id: string) {
      if (!/src\/.*\.ts$/.test(id) || /node_modules/.test(id)) return undefined;
      const defined = await transformWithOxc(code, `${id}.js`, { lang: 'js', define });
      const folded = minifySync(id, defined.code, {
        compress: true,
        mangle: false,
        codegen: { removeWhitespace: false },
      });
      return obfuscate.call(this, folded.errors.length > 0 ? code : folded.code, id);
    },
  };
}

/**
 * Fails the build if any of the required code-split chunks went missing —
 * a structural regression guard for the v0.3.0 lazyChunks bug, where the
 * live transform's stringArray pass scrambled dynamic `import()` literals
 * and Rolldown silently failed to emit the chunks. Runs on every build,
 * not just `build:live`, so a refactor on the plain build can't introduce
 * the same hazard either.
 *
 * The required list is the union of every module that is dynamically
 * imported from a hot path — losing any of them would mean a runtime
 * "Failed to fetch dynamically imported module" the v0.3.1 error classifier
 * surfaces as a "resource-load" toast, but never silently.
 */
/**
 * Auto-derive the chunk names lazyChunks.ts is contracted to emit.
 *
 * Every dynamic-import seam lives in `src/lazyChunks.ts` (that is the whole
 * point of the module — see its header). The guard used to pin a hand-copied
 * subset of those chunk names, which drifted as loaders were added: by v0.5.3
 * the module carried ~20 loaders (kmlExport, compareEpochs, alignEpochs,
 * session, viewCube, WorkflowConfigPanel, reportVerifier, …) the guard never
 * checked. Parsing the import() specifiers at config time makes the pinned
 * list structurally impossible to under-cover — a new loader is guarded the
 * moment it is written, and a scrambled specifier still fails the build.
 *
 * Rollup names each split chunk after the imported module's basename, so the
 * basename is the guard key (same `.includes` match as the static pins).
 */
function lazyChunkNames(): string[] {
  const src = readFileSync(new URL('./src/lazyChunks.ts', import.meta.url), 'utf8');
  // Strip comments so documentation examples (e.g. `import('./literal')`)
  // never leak into the contract.
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const specifiers = [...code.matchAll(/import\(\s*'([^']+)'\s*\)/g)].map((m) => m[1]);
  const names = [...new Set(specifiers.map((s) => s.split('/').pop() as string))];
  if (names.length < 20) {
    // Refactor tripwire — lazyChunks.ts holds far more seams than this; a
    // tiny parse result means the regex or the module moved out from under us.
    throw new Error(
      `chunkEmissionGuard: parsed only ${names.length} dynamic-import seams from src/lazyChunks.ts — expected 20+. ` +
        'The lazyChunks parse in vite.config.ts no longer matches the module; fix the parser, do not ship unguarded.',
    );
  }
  return names;
}

/**
 * Carry THIRD_PARTY_NOTICES.md into the build.
 *
 * The shipped bundle contains three.js, loaders.gl, proj4, pdf-lib, laz-perf
 * and three typefaces. The notice naming each author and reproducing each
 * licence lived only in the repository, so anyone who received the built site
 * got the work without the names attached to it. The deploy archive is a copy
 * of dist/, so emitting it here is what puts it in front of the people who
 * actually download the viewer.
 */
type NoticeEmitter = {
  emitFile: (file: { type: 'asset'; fileName: string; source: string }) => void;
};

function thirdPartyNotices() {
  return {
    name: 'olv-third-party-notices',
    apply: 'build' as const,
    generateBundle(this: NoticeEmitter): void {
      const source = readFileSync(new URL('./docs/project/THIRD_PARTY_NOTICES.md', import.meta.url), 'utf8');
      this.emitFile({ type: 'asset', fileName: 'THIRD_PARTY_NOTICES.md', source });
      // The AGPL text travels with the build, so the deployed site and the
      // deploy archive carry the licence the work is offered under.
      const licence = readFileSync(new URL('./LICENSE', import.meta.url), 'utf8');
      this.emitFile({ type: 'asset', fileName: 'LICENSE', source: licence });
      const privacy = readFileSync(new URL('./docs/governance/PRIVACY.md', import.meta.url), 'utf8');
      this.emitFile({ type: 'asset', fileName: 'PRIVACY.md', source: privacy });
    },
  };
}

/**
 * Write `sw-precache.json` beside index.html: every content-hashed app bundle
 * under assets/ (entry, lazy chunks, workers, wasm, fonts) with its byte size,
 * plus the total. public/sw.js caches the list only when the user runs "Make
 * available offline"; the page shows `totalBytes` before starting. Read from disk after the
 * write so worker sub-build outputs are included.
 */
/**
 * Point the credits page's source links at the commit this build was cut
 * from, so the source offer names the running version rather than whatever
 * the default branch holds later.
 */
function creditsSourceLink(identity: { version: string; commit: string; dirty: boolean | null }) {
  let outDir = 'dist';
  return {
    name: 'olv-credits-source-link',
    apply: 'build' as const,
    writeBundle(options: { dir?: string }): void {
      if (options.dir) outDir = options.dir;
    },
    closeBundle(): void {
      const target = join(outDir, 'credits.html');
      const source = readFileSync(new URL('./public/credits.html', import.meta.url), 'utf8');
      if (!existsSync(outDir)) return;
      writeFileSync(target, stampSourceLinks(source, identity));
    },
  };
}

/** The build's identity as a file, so a served or archived build can be matched to its release. */
function buildIdentityFile(identity: object, source: BuildSource) {
  return {
    name: 'olv-build-identity-file',
    apply: 'build' as const,
    writeBundle(options: { dir?: string }): void {
      const record = { project: 'openlidarviewer', ...identity, commitFull: source.commitFull, sourceKind: source.sourceKind, sourceFileListSha256: source.fileListSha256 };
      writeFileSync(join(options.dir ?? 'dist', 'build-identity.json'), `${JSON.stringify(record, null, 2)}\n`);
    },
  };
}

function swPrecacheManifest() {
  return {
    name: 'olv-sw-precache-manifest',
    apply: 'build' as const,
    writeBundle(options: { dir?: string }): void {
      const dir = options.dir ?? 'dist';
      const manifest = JSON.stringify(buildSwPrecacheManifest(dir)) + '\n';
      writeFileSync(join(dir, 'sw-precache.json'), manifest);
      // The emitted worker carries this build's identifier (see swBuildStamp.mjs).
      // Stamped from the source file, so a repeated write gives the same bytes.
      const source = readFileSync(new URL('./public/sw.js', import.meta.url), 'utf8');
      writeFileSync(join(dir, 'sw.js'), stampServiceWorker(source, swBuildId(manifest)));
    },
  };
}

/**
 * Preload Olv Font 400/500 (the header and empty-state weights) so the first
 * paint is already in Olv Font and the header does not shift on the swap.
 *
 * The preload must name the exact file the @font-face rule loads, or the font
 * downloads twice. In a build that is the content-hashed asset Vite emitted
 * for the CSS url(), found in the bundle; in dev it is the source path the
 * dev server serves the CSS url() from.
 */
const PRELOAD_FONTS = ['OlvFont-Regular-Latin', 'OlvFont-Medium-Latin'];

function fontPreload() {
  const tag = (href: string) => ({
    tag: 'link',
    attrs: { rel: 'preload', href, as: 'font', type: 'font/woff2', crossorigin: '' },
    injectTo: 'head-prepend' as const,
  });
  return {
    name: 'olv-font-preload',
    transformIndexHtml: {
      order: 'post' as const,
      handler(_html: string, ctx: { bundle?: Record<string, { fileName: string }> }) {
        if (!ctx.bundle) {
          return PRELOAD_FONTS.map((n) => tag(`/src/fonts/olv-font/${n}.woff2`));
        }
        const files = Object.values(ctx.bundle).map((o) => o.fileName);
        return PRELOAD_FONTS.map((n) => {
          const hit = files.find((f) => f.startsWith('assets/') && f.endsWith('.woff2') && f.includes(`${n}-`));
          if (!hit) throw new Error(`olv-font-preload: no emitted asset for ${n}.woff2`);
          return tag(`./${hit}`);
        });
      },
    },
  };
}

/**
 * Records a non-empty embed allow-list in every built page as a `<meta>`, so a
 * packaging check can see that `OLV_EMBED_ORIGINS` reached the build. Adds
 * nothing when the list is empty, which is the default.
 */
function embedOriginsStampPlugin(origins: readonly string[]) {
  const stamp = embedOriginsStamp(origins);
  return {
    name: 'olv-embed-origins-stamp',
    transformIndexHtml: {
      order: 'post' as const,
      handler() {
        return stamp ? [{ tag: 'meta', attrs: stamp, injectTo: 'head' as const }] : [];
      },
    },
  };
}

function chunkEmissionGuard(devFlags: boolean, testSeam: boolean) {
  const required = [
    // Every lazyChunks.ts seam, derived from the module itself at config
    // time — see lazyChunkNames(). The static pins below cover only what
    // lazyChunks.ts cannot know about: worker files reached through
    // `new Worker(new URL(...))`, dynamic imports living in other excluded
    // modules, and the manualChunks vendor splits.
    ...lazyChunkNames(),
    // Worker chunks reached through `new Worker(new URL(...))`, plus the client
    // chunks of workers reached through a dynamic import — DERIVED from the
    // single-source worker registry (src/workers/workerRegistry.ts), never
    // hand-copied. Their URL/import literals live in the excluded worker-client
    // modules, not lazyChunks.ts. Losing one means the worker 404s at runtime
    // (COPC/EPT tile decodes reject; terrain-core / classification offload
    // silently falls back to main-thread compute) — a regression that drops
    // one fails the build loudly here, and can no longer arise from a worker
    // missed off a hand-maintained list.
    ...workerChunkPins(),
    // `loadLas.ts` lazy-imports `lazDecode` (the embedded WASM and the decode
    // glue; the laz-perf JS rides vendor-laz) so uncompressed `.las` files
    // never download the decompressor.
    'lazDecode',
    // `perf/navDriverLoader.ts` lazy-imports the `?benchmark=nav` camera driver.
    // The live build compiles `?benchmark=nav` out (__OLV_DEV_FLAGS__), so the
    // chunk is required only where the flag exists.
    ...(devFlags ? ['navDriver'] : []),
    // `app/testSeam/testSeamLoader.ts` lazy-imports the `?test=1` Playwright
    // seam, compiled in only where `__OLV_TEST_SEAM__` is true.
    ...(testSeam ? ['testSeamMount'] : []),
    // `render/contextRecoveryLoader.ts` lazy-imports the context-restore rebuild.
    'contextRecovery',
    // Vendor chunks pinned via manualChunks. The presence of these
    // chunks proves the manualChunks rule is still active — losing them
    // would re-inflate the loadLas / report chunks.
    'vendor-pdf',
    'vendor-laz',
    'vendor-three-webgpu',
    // Pinned for its own budget line in scripts/check-bundle-budget.mjs.
    'epsgWkt',
  ];

  // Application-owned source modules that must NEVER end up in the
  // initial shell chunk (`index-*.js`). The shell is whatever first paints
  // the empty-state UI; the listed modules are heavy or feature-gated and
  // must arrive through a dynamic import().
  const forbiddenInShell = [
    // pdf-lib + standard fonts must only arrive via the report chunk.
    '/pdf-lib/',
    '/@pdf-lib/',
    '/pako/',
    // pdf.js must only arrive with an export dialog's preview.
    '/pdfjs-dist/',
    // laz-perf decompressor must only arrive via lazDecode.
    '/laz-perf/',
    'src/io/lazPerfWasm.ts',
    'src/io/lazDecode.ts',
    // The Draco decoder must only arrive when a Draco glTF or PNTS tile is opened.
    '/draco3d/',
    'src/io/draco/dracoDecoderWasm.ts',
    'src/io/draco/dracoDecoderModule.ts',
    'src/io/draco/dracoQuantization.ts',
    'src/io/draco/gltfDracoDecode.ts',
    'src/io/draco/pntsDracoDecode.ts',
    // The meshopt decoder must only arrive when a meshopt-compressed glTF is opened.
    '/three/examples/jsm/libs/meshopt_decoder',
    'src/io/meshopt/gltfMeshoptDecode.ts',
    // Visual Export Studio orchestration must only arrive via export chunk.
    'src/export/index.ts',
    'src/export/ExportRegistry.ts',
    'src/export/BaseExportMode.ts',
    // PNG figure provenance (text-chunk writer + builder + Blob stamper)
    // rides the export chunk too — main.ts's saveSnapshot reaches it through
    // the loadExportStudio() seam, never a static import.
    'src/export/pngTextChunks.ts',
    'src/export/figureProvenance.ts',
    'src/export/figureMetadata.ts',
    // The Viewer + three.js renderer ride a separate chunk.
    'src/render/Viewer.ts',
    'node_modules/three/build/',
    // EPT subsystem.
    'src/io/ept/EptStreamingPointCloud.ts',
    'src/io/ept/EptChunkDecoder.ts',
    // Debug overlay + streaming benchmark are dev/diagnostic-only chunks.
    'src/ui/DebugOverlay.ts',
    'src/render/streaming/streamingBenchmark.ts',
    // v0.3.7 chunk-isolation hardening — heavy report subsystem
    // (PDF renderer + asset composer + engine + per-section
    // composers) must arrive through the report chunk. Paths reflect
    // the current src/report layout — legacy `ReportComposer.ts`
    // and the `src/report/templates/` directory are gone (rolled
    // into `ReportAssetComposer.ts` and the flat `ReportTemplates.ts`
    // respectively). `ReportTemplates.ts` itself is intentionally
    // shell-eligible because the Inspector reads the lightweight
    // template-id metadata for the dropdown.
    'src/report/ReportPdfRenderer.ts',
    'src/report/ReportAssetComposer.ts',
    'src/report/ReportEngine.ts',
    'src/report/ReportMetadataSection.ts',
    'src/report/ReportMeasurementSection.ts',
    'src/report/ReportAnnotationSection.ts',
    'src/report/ReportBranding.ts',
    // Measurements panel + its profile-as-deliverable chain (sampler + summary)
    // are lazy-mounted on first scan load via `loadMeasurePanel()` /
    // `ensureMeasurePanel()`. No measurement can exist in the empty-state boot,
    // so the panel and its profile modules must arrive through that seam, never a
    // static import from main.ts. profileSampler is otherwise reached only from
    // the (already lazy) Viewer chunk, so it must not sit in the eager shell.
    'src/ui/MeasurePanel.ts',
    'src/render/measure/profileSummary.ts',
    'src/render/measure/profileSampler.ts',
    // Session-restore orchestration (v0.7 shell headroom) — lazy-mounted on
    // the first `.olvsession` file the shell actually sees, via
    // `loadSessionIo()`. No scan needs any of it before a session file is
    // offered. `scanFactsFromStatic`/`scanFactsFromStreaming` moved out to
    // `src/app/sessionScanFacts.ts` (deliberately eager: the hot scan-open path in
    // `openScan.ts` calls `scanFactsFromStatic` synchronously on every load).
    'src/app/sessionIo.ts',
    // The WKT definitions of about 5,200 projected EPSG codes are read only by
    // the export and terrain package chunks.
    'src/io/epsgWkt.ts',
    'src/io/epsgWktTable.ts',
    'src/io/epsgProjectedWkt.ts',
    'src/io/epsgProjectedWktTable.ts',
  ];

  return {
    name: 'olv-chunk-emission-guard',
    apply: 'build' as const,
    generateBundle(
      this: { error: (m: string) => never },
      _options: unknown,
      bundle: Record<string, unknown>,
    ): void {
      const filenames = Object.keys(bundle);
      const missing = required.filter(
        (req) => !filenames.some((name) => name.includes(req)),
      );
      if (missing.length > 0) {
        const detail = missing.join(', ');
        // `this.error` is provided by Rollup's plugin context — it stops the
        // build with the message.
        this.error(
          `OpenLiDARViewer chunk-emission guard: missing required code-split chunks: ${detail}.\n` +
            `This typically means a dynamic import() literal was scrambled — see lazyChunks.ts.`,
        );
      }

      // Shell-isolation guard. The shell is the chunk that whoever opens
      // index.html downloads first; finding any of `forbiddenInShell`
      // inside it means the lazy boundary leaked.
      const shellName = filenames.find(
        (n) => n.includes('index-') && n.endsWith('.js'),
      );
      if (shellName) {
        // The shell's static-import closure: every chunk the browser fetches
        // (and index.html preloads) before main.ts runs. A forbidden module in
        // a shared chunk the shell imports statically loads at startup just as
        // surely as one inlined into the shell itself.
        type ChunkInfo = { modules?: Record<string, unknown>; imports?: string[] };
        const closure = new Set([shellName]);
        for (const name of closure) {
          for (const dep of (bundle[name] as ChunkInfo | undefined)?.imports ?? []) closure.add(dep);
        }
        const leaked: string[] = [];
        for (const name of closure) {
          const modules = Object.keys((bundle[name] as ChunkInfo).modules ?? {});
          for (const forbidden of forbiddenInShell) {
            if (modules.some((m) => m.includes(forbidden))) leaked.push(`${forbidden} (in ${name})`);
          }
        }
        if (leaked.length > 0) {
          this.error(
            `OpenLiDARViewer chunk-emission guard: forbidden modules leaked into the startup closure of ${shellName}: ${leaked.join(', ')}.\n` +
              `Each entry must arrive through a dynamic import() — check the static import graph from src/main.ts.`,
          );
        }
      }
    },
  };
}

/**
 * Optional bundle visualizer, gated on `ANALYZE=1`. Produces a treemap at
 * `bundle-stats.html` so we can see what's pulling which chunk. The file is
 * .gitignored — it is a build diagnostic, not a shipped artifact.
 *
 *   ANALYZE=1 npm run build && open bundle-stats.html
 */
function bundleAnalyzer(): PluginOption {
  if (process.env.ANALYZE !== '1') return null;
  return visualizer({
    filename: 'bundle-stats.html',
    template: 'treemap',
    gzipSize: true,
    brotliSize: false,
    sourcemap: false,
    open: false,
  });
}

export default defineConfig(({ mode }) => {
  const buildSource = resolveBuildSource(ROOT, { version: pkg.version });
  const buildIdentity = resolveBuildIdentity(mode, buildSource);
  const { origins: embedOrigins, dropped: embedDropped } = parseEmbedOrigins(process.env.OLV_EMBED_ORIGINS);
  if (embedDropped.length > 0) {
    console.warn(`[embed] OLV_EMBED_ORIGINS ignored (not http(s) origins): ${embedDropped.join(', ')}`);
  }
  return {
  base: './',
  // Defense-in-depth against duplicate runtime copies. These packages are
  // correctness-sensitive to being single-instance (three's WebGPU/TSL
  // classes fail `instanceof` across two copies; proj4/laz-perf split state).
  // The install tree is already single-copy today — this is a no-op that
  // keeps it that way if a transitive bump ever nests a second copy. The CI
  // guard `npm run check:deps` (scripts/check-dep-singletons.mjs) is the
  // hard gate; this just biases Vite's resolver toward the hoisted copy.
  // The alias resolves the three las-laz-js modules the LAZ writer imports by
  // path (scripts/lib/lasLazJsAlias.mjs says why).
  resolve: { dedupe: ['three', 'proj4', 'laz-perf'], alias: lasLazJsAlias },
  // The worker build is left un-transformed: it is a separate Vite pass, and
  // transforming the worker-loading path breaks worker startup. The worker
  // carries the file-format parsers (open standards — E57/ASTM, LAS/ASPRS).
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    // three.webgpu is intentionally isolated as a vendor chunk.
    // It is large because Three.js WebGPU/TSL runtime is heavy
    // (~1.1 MB pre-min, ~800 KB post-min). The Vite warning that fires
    // is acceptable as long as `vendor-three-webgpu` (and the lazy vendor-fontkit) are the ONLY chunks
    // breaching the 500 KB threshold and no app-owned workflows
    // (report, export, EPT, LAZ, COPC, debug, benchmark) leak into the
    // startup shell.
    //
    // We deliberately do NOT raise `chunkSizeWarningLimit` — the warning
    // is the canary. If a refactor adds the warning back on a different
    // chunk, that chunk is mis-architected, not the threshold.
    rollupOptions: {
      // Keep shared modules in their own chunks instead of folding them into
      // the entry. With rolldown's chunk optimization on, every module the
      // shell shares with a lazy chunk is merged into index-*.js, doubling
      // the shell chunk the bundle budget measures. The startup download is
      // the same modules either way; this keeps the shell itself small and
      // the shared code cacheable apart from it.
      experimental: { chunkOptimization: false },
      output: {
        // Manual chunk strategy — pin heavy vendor libraries to dedicated
        // chunks so the application-owned chunks that import them stay small.
        //
        //   vendor-pdf       — pdf-lib + @pdf-lib/* + pako. Only reached
        //                       through `report/ReportPdfRenderer.ts`, so it
        //                       only downloads when the user clicks
        //                       Generate PDF. Splitting it off keeps the
        //                       `report-*` chunk small enough to stay under
        //                       the Vite warning threshold.
        //
        //   vendor-laz       — laz-perf JS bindings. Reached through
        //                       `io/lazDecode.ts` (LAZ open + EPT laszip
        //                       tile decode). The 286 KB base64 WASM in
        //                       `lazPerfWasm.ts` is not in this chunk: it
        //                       is inlined in the `lazDecode` chunk that
        //                       imports it. manualChunks applies to the
        //                       main build only, so each worker build that
        //                       decodes LAZ (parse, COPC, EPT laszip, LAZ
        //                       chunk, out-of-core indexer) inlines its own
        //                       copy of the bindings and the WASM.
        //
        //   vendor-three-*   — `three.webgpu.js` is the unavoidable warning
        //                       (~1.1 MB). Pinning it lets the smaller
        //                       `three.core.js` ride along in the same
        //                       chunk it already shares.
        //
        // Modules outside these prefixes fall through to Rollup's default
        // splitting, which respects every dynamic import() boundary the
        // application already declares (Viewer, exporters, EPT, debug, etc.).
        manualChunks(id: string): string | undefined {
          // pdf-lib runtime + vendored fonts/PNG/zlib it pulls in.
          if (id.includes('node_modules/pdf-lib/')) return 'vendor-pdf';
          // fontkit is the one @pdf-lib package that is large (about 700 KB
          // minified), and only the watershed report needs it. Its own chunk keeps
          // the other PDF exports from downloading it.
          if (id.includes('node_modules/@pdf-lib/fontkit/')) return 'vendor-fontkit';
          if (id.includes('node_modules/@pdf-lib/')) return 'vendor-pdf';
          if (id.includes('node_modules/pako/')) return 'vendor-pdf';
          // LAZ decompressor (JS glue). The WASM blob in
          // src/io/lazPerfWasm.ts is not matched here, so it is inlined in
          // the `lazDecode` chunk that imports it.
          if (id.includes('node_modules/laz-perf/')) return 'vendor-laz';
          // Three.js webgpu backend — vendor-only, unavoidable size.
          if (id.includes('node_modules/three/build/three.webgpu')) {
            return 'vendor-three-webgpu';
          }
          // Three core lives alongside webgpu — they're never used separately.
          if (id.includes('node_modules/three/build/three.core')) {
            return 'vendor-three-webgpu';
          }
          // cellConfidence is a ~20 KiB confidence/grading module shared across
          // the lazy terrain chunks (no eager importer). Pin it to its own chunk
          // so a new static import edge — e.g. the colourblind confidence overlay
          // reaching gradeForConfidence — can't let the heuristic hoist it into
          // the eager index bundle and blow its budget.
          if (id.includes('/terrain/ground/cellConfidence')) return 'cellConfidence';
          // The cell-status leaf reads only cellConfidence and is shared by the
          // analysis chunk and the DEM export chunk; keeping it beside
          // cellConfidence stops it becoming one more chunk the shell lists.
          if (id.includes('/terrain/quality/dtmCellStatus')) return 'cellConfidence';
          // The EPSG WKT tables are shared by the converter and the terrain
          // packages. The fixed name is the one the bundle budget reads.
          if (/\/src\/io\/epsg(Projected)?Wkt(Table)?\.ts$/.test(id)) return 'epsgWkt';
          // Two leaves that several lazy chunks of a streaming open share. Beside
          // loadErrors, which the shell loads, they cost no request of their own.
          if (/\/src\/(io\/loadErrors|io\/ept\/eptBinaryDispatch|perf\/streamMarksHook)\.ts$/.test(id)) return 'loadErrors';
          // LocalFileRangeSource is reached only through lazyChunks' dynamic
          // import, and rolldown emits it as its own chunk today. Pinning it
          // states that boundary explicitly: rolldown 1.2.6 changed its
          // inlining heuristic and began folding this module into the shell,
          // putting the out-of-core reader into the bundle every visitor
          // downloads first. Same reason cellConfidence is pinned above.
          if (id.includes('/io/range/LocalFileRangeSource')) {
            return 'LocalFileRangeSource';
          }
          // The refinement phase and the scheduler cadence share one chunk. Both
          // are read by the Viewer, the streaming scheduler and the lazy frame
          // budget governor (`?governor=on`); left to the heuristic, the cadence
          // splits into a chunk of its own and the shell's preload list grows.
          if (id.includes('/render/refinementPhase.') || id.includes('/render/streaming/schedulerCadence')) {
            return 'refinementPhase';
          }
          // The export digest record, its resolver, the CRS-origin leaf and the
          // points hasher are shared by every provenance-carrying export chunk.
          // One chunk keeps the shell's preload list to one more entry.
          if (/\/(export\/exportDigests|science\/exportDigestRecord|science\/crsOrigin|science\/pointsSha256|io\/heavy\/worker\/localOocIndexerWorkerClient)\./.test(id)) {
            return 'exportDigests';
          }
          return undefined;
        },
      },
    },
  },
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __BUILD_IDENTITY__: JSON.stringify(buildIdentity),
    // The Playwright seam in src/main.ts (`?test=1` mounts
    // `window.__OLV_TEST_API__`) is compiled in only for the dev server and
    // for a build that opts in with OLV_TEST_SEAM=1, which is what the
    // playwright.config.ts webServer sets. Every other build, plain or live,
    // substitutes `false` here and the minifier drops the block, so no
    // artifact a user can be served carries the API surface. `?test=1` in
    // such a build parses as before and mounts nothing.
    __OLV_TEST_SEAM__: JSON.stringify(testSeamEnabled(mode, process.env)),
    // Origins, besides its own, that may frame the viewer and drive the embed
    // bridge. Set OLV_EMBED_ORIGINS=https://a.example,https://b.example when
    // building for a host that cannot send `frame-ancestors`; empty (the
    // default) trusts same-origin framing only. A visitor's URL cannot add to it.
    __OLV_EMBED_ORIGINS__: JSON.stringify(embedOrigins.join(',')),
    // Maintainer A/B switches: `?benchmark=nav` (scripted camera driver and
    // frame probe), `?governor=on` and the src/perf/devFlags.ts URL flags.
    // On for the dev server and for plain builds (the bench project and
    // scripts/governor-ab.mjs drive `npm run build && npm run preview`); off
    // for the deployed `live` build, where the minifier drops the handling.
    // scripts/check-no-dev-flags.mjs asserts the live output is clean.
    __OLV_DEV_FLAGS__: JSON.stringify(mode !== 'live'),
  },
  // The chunk-emission guard runs on every build; the live source transform only on `live`.
  plugins: [
    chunkEmissionGuard(
      mode !== 'live',
      testSeamEnabled(mode, process.env),
    ) as PluginOption,
    thirdPartyNotices() as PluginOption,
    creditsSourceLink(buildIdentity) as PluginOption,
    fontPreload() as PluginOption,
    embedOriginsStampPlugin(embedOrigins) as PluginOption,
    buildIdentityFile(buildIdentity, buildSource) as PluginOption,
    swPrecacheManifest() as PluginOption,
    ...(mode === 'live' ? [liveSourceTransformPlugin() as PluginOption] : []),
    bundleAnalyzer(),
  ].filter(Boolean) as PluginOption[],
  };
});
