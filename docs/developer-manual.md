# OpenLiDARViewer developer manual

OpenLiDARViewer is an open-source point-cloud viewer that runs as a single
page in the browser. This manual is the reference for building and testing
the project, for extending it with analysis modules, and for shipping a build.

- Project README: [`../README.md`](../README.md)
- Architecture map: [`architecture.md`](architecture.md)
- Contributing guide: [`../.github/CONTRIBUTING.md`](../.github/CONTRIBUTING.md)
- Release history: [`../CHANGELOG.md`](../CHANGELOG.md)

---

## 1. Purpose

OpenLiDARViewer opens drone LiDAR surveys, terrestrial laser scans and phone
scans by drag-and-drop, with no install. Local files are read and rendered in
the browser and are not uploaded. An open scan can be navigated in 3D,
recoloured, measured, described by the Scan Intelligence report, and exported.

---

## 2. Requirements

### 2.1 Functional requirements

| ID | Requirement |
|------|-------------|
| FR-1 | Open a scan by dropping a single file anywhere on the window. |
| FR-2 | Import twelve static formats: `.las`, `.laz`, `.e57`, `.ply`, `.obj`, `.glb`, `.gltf`, `.xyz`, `.csv`, `.pcd`, `.ptx`, `.pts`. |
| FR-3 | Detect format from magic bytes first, file extension second. |
| FR-4 | Parse and downsample off the main thread, in a Web Worker. |
| FR-5 | Recenter georeferenced clouds to a shared local origin, doing the subtraction in float64 before the float32 downcast, within a small bounded error. |
| FR-6 | Keep clouds within a point budget (voxel-downsampling, or stride decoding when far over budget) and always display the `shown / total` count. |
| FR-7 | Render with three.js using WebGPU, with an automatic WebGL 2 fallback. |
| FR-8 | Color by RGB, height, intensity, classification, or surface normal; auto-select the best mode on load; offer only the modes the file contains. |
| FR-9 | Hold multiple clouds in one scene, placed in a shared project frame. |
| FR-10 | Navigate the cloud in Orbit, Walk, and Fly modes, with WASD movement and pointer-lock mouse-look. |
| FR-11 | Measure distance, polyline, area, height, angle, slope, profile, box and volume inside the cloud; support point editing, a metric/imperial toggle, and JSON session export/import. |
| FR-12 | Run validation modules (Health Check, Scan Report) through an open analysis-module API and show the results in the Scan Intelligence panel. |
| FR-13 | Export the cloud to PLY, OBJ, XYZ, or CSV, and save the current view as a PNG, all client-side. |
| FR-14 | Save and restore named camera views. |
| FR-15 | Support an embed mode (`?embed=1`) that strips the chrome for `<iframe>` use. |
| FR-16 | Inspect a picked point: show its real-world coordinates and attributes, with one-click copy to the clipboard. |
| FR-17 | Close the current scan: clear every loaded cloud and return to the empty state, ready for another file. |
| FR-18 | Render with Eye Dome Lighting depth shading, adaptive or fixed point sizing, and antialiased round points: with Eye Dome Lighting and antialiasing set in the Performance control's Advanced panel, and point size and EDL strength in the Rendering panel. |
| FR-19 | Plan a LAS/LAZ load from its header: fast-load huge clouds by stride decoding, guard against out-of-memory, report staged progress, and allow the load to be cancelled mid-flight. |
| FR-20 | Stream hierarchical point-cloud datasets (`COPC` `.copc.laz`, local or remote, and `EPT` `ept.json`, remote) through a view-dependent scheduler with bounded residency. |
| FR-21 | Generate multi-page PDF technical reports: three built-in templates (Survey Summary, Technical Report, Scan QA), cover + dataset summary + image exports + annotations + measurements + technical notes, with branding (accent + logo) and metric/imperial unit awareness. |
| FR-22 | Round-trip the full working state (camera, render settings, colour mode, annotations, measurements, named views, scan metadata) through a `.olvsession` JSON package. |
| FR-23 | Export the Visual Export Studio image modes (view capture, height map, intensity, classification, depth, normal, and contour) with legend customisation. |

### 2.2 Non-functional requirements

| ID | Requirement |
|------|-------------|
| NFR-1 | Privacy: local files are read and rendered client-side and are not uploaded; no accounts, no telemetry. Remote datasets and location search fetch from their listed providers. |
| NFR-2 | Performance: parsing runs in a worker; clouds are capped by voxel downsampling at a point budget. |
| NFR-3 | Compatibility: works on modern evergreen browsers; WebGPU where available, WebGL 2 everywhere else. |
| NFR-4 | Zero friction: usable with no install and no file conversion. |
| NFR-5 | Quality: strict TypeScript; the algorithmic core is test-first; CI gates every change. |
| NFR-6 | Licensing: AGPL-3.0-only; citable via `CITATION.cff`. |
| NFR-7 | Deployability: builds to static files hostable on any CDN or GitHub Pages. |
| NFR-8 | Maintainability: one responsibility per file; analysis modules never import the renderer. |

---

## 3. Tech stack

| Layer | Choice | Why |
|-------|--------|-----|
| Language | TypeScript (strict) | Type safety across the IO, model, render, and UI layers. |
| Build / dev | Vite 8 | Fast dev server, built-in Web Worker and WASM handling. |
| Rendering | three.js 0.187 (`three/webgpu`, `three/tsl`) | WebGPU renderer with a built-in WebGL 2 fallback; `three/tsl` node graphs drive the point material and the Eye Dome Lighting post-processing pass on both backends. |
| Parsing | loaders.gl (`ply`, `obj`, `gltf`) + `laz-perf` + in-repo LAS and E57 parsers | loaders.gl reads PLY, OBJ and glTF; LAS point records are decoded in-repo; `laz-perf` WASM decodes LAZ; E57 is parsed by an in-repo TypeScript module set. |
| Unit tests | Vitest | Fast, ESM-native, Node environment for the algorithmic core. |
| E2E tests | Playwright | Drives the built app in a real browser. |

---

## 4. Prerequisites

- Node.js `^22.18.0` or `>=24.11.0` (the `engines` field in `package.json`) and npm 10 or later.
- A modern browser for development (Chrome or Edge recommended for WebGPU).

### 4.1 Windows

The `windows` job in `.github/workflows/ci.yml` runs a subset of the checks on
a `windows-latest` runner and blocks merges through `ci-green`.

#### Run natively, verified in CI on Windows

- `npm ci`, `npm install`
- `npm run dev`, `npm run build`, `npm run preview`
- `npm run typecheck`
- `npm run test:buckets:verify`
- `npm run test:unit`: the suite runs, but one case fails (see below). CI
  runs shard 1/3; the other buckets use the same runner.
- `npm run lint:position-access`, `lint:layer-boundaries`,
  `lint:main-deferral`, `lint:inline-imports`, `lint:unsafe-html`,
  `lint:no-host-paths`
- `npm run test:smoke:widths`: the startup smoke spec at 320, 375, 767, 768
  and 1440 px

#### Need WSL or Git Bash

These five npm scripts invoke `bash`, and `build:live` also uses
`date +%s` and shell arithmetic:

- `npm run gate` (`bash scripts/gate.sh`)
- `npm run package` and `npm run package:source` (`bash scripts/package.sh`)
- `npm run build:live`
- `npm run evidence`

`npm run test:release:execute` chains `build:live`, so the release gate needs
bash too. With Git Bash on PATH they should work as elsewhere; this has not
been run in CI.

#### What has not been tested on Windows

None of these is known to be broken; they have never been run on Windows:

- The remaining test buckets (`test:export`, `test:terrain`, `test:ui`,
  `test:slow`) and `npm run test:e2e`.
- `npm run coverage`, `npm run test:build`, `npm run test:smoke:live` and the
  other scripts that set an environment variable inline
  (`VAR=1 command`). npm runs scripts through `cmd.exe` on Windows, which does
  not parse that form.
- `npm run docs:build`, `npm run mutation`, and every `benchmark:` script.

#### Known Windows gaps in the tooling

- `scripts/test-bucket.mjs` kills a timed-out shard by killing the child
  directly. On POSIX it kills the whole process group, which also reclaims
  vitest's workers. Windows has no process groups, so a shard that hangs may
  leave workers behind.
- `tests/releaseAssetVerifier.test.ts` builds its fixtures with the `zip` CLI,
  which Windows does not ship. Its eight suites skip when `zip` is not on PATH
  (on any platform), so the Windows leg does not cover release-asset
  verification; its 37 assertions run on the Linux release job.

  `npm run release:verify` also needs `unzip`, and
  `npm run validation:defects:replay` needs `ln`. Neither ships with Windows.
- One case in `tests/defectChronology.test.ts` fails on Windows even with
  full history.
- `npm run benchmark:clean-clone` and `npm run benchmark:archive-portability`
  call `tar`. Windows 10 and later ship bsdtar under that name; these scripts
  are untested on Windows.
- Line endings must stay LF. `.gitattributes` sets `* text=auto eol=lf`, so a
  normal clone has LF whatever `core.autocrlf` says. With CRLF, vitest cannot
  parse the `scripts/*.mjs` modules the lint suites import
  (`SyntaxError: Invalid or unexpected token`), and bash refuses `gate.sh` and
  `package.sh`.

---

## 5. Getting started

```bash
git clone https://github.com/aurtechmx/openlidarviewer.git
cd openlidarviewer
npm install
npm run dev
```

Open the printed local URL and drop a scan, or press "Launch a sample", which streams the swissSURFACE3D sample (87.9 MB) over the network.

---

## 6. Project structure

```
src/
  io/                    One file per format or per IO concern.
    sniffFormat.ts         Format detection (magic bytes -> extension).
    lasHeader.ts           LAS public-header parser.
    coordinateBridge.ts    f64 -> f32 recentre (precision-critical).
    loadPlan.ts            Budget-aware load planning (pure, unit-tested).
    strideSample.ts        Stratified jittered stride sampling (pure, unit-tested).
    loadProgress.ts        Staged-progress vocabulary (pure, unit-tested).
    loadTelemetry.ts       Per-stage load timing (pure, unit-tested).
    loadLas/E57/Ply/Obj/Gltf/Xyz/Pcd/Ptx/Pts.ts   Format -> PointCloud loaders.
    e57/                   From-scratch E57 parser: header de-paging,
                           a minimal XML reader, and a CompressedVector decoder.
    copc/                  COPC source + worker decoder + chunk decode.
    ept/                   EPT detection, types, hierarchy walk, binary +
                           laszip tile decoders, chunk decoder, URL validation.
    range/                 RangeSource interface + Local/HTTP/Instrumented
                           range sources for streaming reads.
    parseBuffer.ts         Loader dispatch + budget-aware routing (DOM-free).
    loadFile.ts            File -> PointCloud: preflight + the parse worker.
    parseWorker.ts         The persistent Web Worker entry.
    lazPerfWasm.ts         laz-perf WASM glue for LAZ decoding.
    draco/                 Draco decoding for glTF and PNTS tiles: the plan
                           read from the JSON, the embedded draco3d decoder,
                           the shared quantisation helpers and the decode steps.
    exporters.ts           PointCloud -> PLY / OBJ / XYZ / CSV text.
    session.ts             Versioned `.olvsession` schema + serialise/parse helpers.
  model/
    PointCloud.ts          Normalized in-memory cloud model.
  process/
    voxelDownsample.ts     Voxel-grid downsampling.
  render/
    Viewer.ts              three.js WebGPU / WebGL 2 scene + EDL pipeline.
    colorModes.ts          RGB / height / intensity / classification / normal.
    edl.ts                 Pure Eye Dome Lighting maths (unit-tested).
    pointStyle.ts          Pure adaptive point-size curve (unit-tested).
    navMath.ts             Pure navigation math (unit-tested).
    NavController.ts       Orbit / Walk / Fly, keyboard, pointer-lock, tweens.
    measure/               Measurement toolkit: pure geometry, formatting,
                           serialisation, label layout, plus the controller
                           and SVG overlay.
    annotate/              Annotation model + store + controller + overlay.
    streaming/             Scheduler, octree, cache, node store, renderer,
                           streaming source contract, pure pick selection,
                           and the device-profile / tier-adaptation helpers.
    InspectTool.ts         Click a point to read its attributes.
    LiveProbe.ts           Live coord/attribute readout under the cursor.
    pointInfo.ts           Pure picked-point data + serialisation (unit-tested).
  export/                  Visual Export Studio: orthographic-RGB, height,
                           intensity, classification, depth, normal, contour
                           exporters + legend renderer + scan-report card.
  report/                  PDF Report Engine: types, branding, three
                           templates, section builders, asset composer,
                           pdf-lib renderer. All lazy-chunked.
  analysis/
    ModuleApi.ts           Analysis-module interface + registry.
    modules/               healthCheck.ts, scanReport.ts.
  ui/
    Stage / DropZone / Inspector / NavBar / ProjectCard / MeasurePanel /
    StreamingPanel / ToolDock / HelpOverlay / DebugOverlay / embedBridge / dom.ts
  lazyChunks.ts            Dynamic-import seam (kept outside the live
                           source-transform so Vite can statically analyse
                           every code-split boundary).
  main.ts                  Wires the viewer, navigation, UI, and modules.
tests/                     Vitest unit tests; tests/e2e/ holds Playwright specs.
```

The tree shows the main modules, not every file. Each `src/io/*` file owns one
format or one concern, `Viewer.ts` owns all three.js state, and analysis
modules and the measurement core consume plain data and never import three.js.
The Scan Intelligence panel is built in `src/ui/Inspector.ts`.

---

## 7. Architecture

Data flow for a dropped file:

```
drop -> preflight { head-slice sniff -> LAS/LAZ header -> load plan }
     -> persistent Web Worker { decode per plan -> coordinate bridge
        -> voxel downsample } -> PointCloud -> Viewer (WebGPU / WebGL 2)
                                            -> analysis modules -> Scan Intelligence
```

Three decisions shape the rest:

1. Coordinate bridge. UTM-scale coordinates overflow 32-bit floats, so every
   cloud is recentred to an integer local origin, with the subtraction in
   float64 before the float32 downcast. `.las`/`.laz` records are decoded
   straight into that local frame.
2. Preflight, then parse in a worker. The format and, for LAS/LAZ, the load
   plan are decided on the main thread from a 16 KB head slice, so an
   unsupported file fails before any large read. Parsing and downsampling run
   in a long-lived worker reused across loads.
3. Analysis API. A module is `{ id, label, run(cloud, selection?) }` returning
   pass/warn/fail rows, a pure function over `PointCloud` with no renderer
   dependency.

See [`architecture.md`](architecture.md) for the full map.

---

## 8. Commands

| Command | Purpose |
|---------|---------|
| `npm run dev` | Vite dev server with hot reload. |
| `npm run build` | Typecheck then produce the static production build in `dist/`. |
| `npm run build:live` | The deployment build: same as `build`, plus a source-transform pass on the project's own code (Vite mode `live`). Used only for the public live site. |
| `npm run preview` | Serve the production build locally. |
| `npm run typecheck` | `tsc --noEmit`: strict type checking. |
| `npm test` | Run the Vitest unit suite once. |
| `npm run test:watch` | Vitest in watch mode. |
| `npm run test:e2e` | Playwright end-to-end tests (run `npx playwright install --with-deps chromium` first). |
| `npm run test:smoke:widths` | The startup smoke spec at five viewport widths: 320, 375, 767, 768, 1440. One build and one preview server serve all five. |
| `npm run test:e2e:devices` | Opt-in, not run in CI: the phone, tablet and device-agnostic specs under phone and tablet device emulation (`config/playwright.devices.config.ts`). Cases pinned to a desktop viewport carry the `@desktop-only` tag and are excluded. A pass under emulation covers layout and touch handling. It does not show how the renderer behaves on real phone or tablet hardware. |

A `?debug=1` URL parameter logs a per-stage load-timing breakdown (read, decode, downsample, GPU upload, total) to the browser console.

---

## 9. Testing strategy

- Unit (Vitest, Node). The algorithmic core is test-first: the loaders and
  parsers, coordinate bridge, `PointCloud`, voxel downsampling, load planning
  and stride sampling, colour modes, navigation maths, EDL and point-size
  maths, the measurement core, the exporters and the analysis modules. Tests
  use deterministic fixtures (including `tests/fixtures/synthetic.e57`,
  generated by `scripts/make-e57-fixture.mjs`) with ground truth in
  `tests/fixtures/FIXTURES.md`.
- End-to-end (Playwright), in `tests/e2e/`. For example, `viewer.spec.ts`
  loads samples and an E57, closes and reopens a scan and checks embed mode;
  `measure.spec.ts` covers the measurement toolbar and a session round trip;
  `rendering.spec.ts` toggles EDL, point size and antialiasing.
- Browser-only: `Viewer.ts`, `NavController.ts`, the measurement controller
  and SVG overlay, `InspectTool.ts` and the worker entry need a browser or GPU
  and are covered by E2E and manual checks. Their pure logic is in
  `navMath.ts`, `pointInfo.ts` and `render/measure/`, which are unit-tested.

---

## 10. Quality gates (CI)

`.github/workflows/ci.yml` runs on every pull request, every push to `main` and
every release tag. The `ci-green` job is the required check, and it passes only
when each of these jobs succeeds:

- `verify`: typecheck, static lints and both build contracts.
- `test`: the Vitest suite, sharded.
- `smoke`: smoke tests of the built app in Chromium, at desktop and phone widths.
- `e2e-deterministic`, `e2e-firefox`, `e2e-webkit`: Playwright suites.
- `windows`: the Node and browser checks on a Windows runner.
- `npm-audit`: `npm audit --omit=dev --audit-level=high` over the runtime
  dependencies.

`e2e-gpu`, `e2e-journeys` (the UX journey specs in `tests/e2e/journeys`, run
locally with `npm run test:e2e:journeys`) and `coverage` report results without
blocking a merge.

Pre-merge checklist for any PR into `main`: all review threads resolved,
`ci-green` passing, branch rebased on the latest `main`.

The release workflow (`.github/workflows/release.yml`) does not repeat the
Firefox, WebKit and Windows legs. Its `ci-at-tag` job checks through the GitHub
API that a CI run at the tagged commit completed with `ci-green` and every job
it needs at `success`, and `release-ready` depends on that job.

### Protected statements

Two steps of the `verify` job keep the statements listed in
`scripts/protected-phrases.json` (caveats, limits and method IDs the app must
keep showing or writing) in the app. `npm run check:protected-phrases` reads
`src/**/*.ts` with comments removed. `npm run check:protected-phrases:built`
runs the same rules plus `built` on the plain build that `npm run test:build`
writes to `dist/`. The release gate (`scripts/gates.json`) runs both, the
built one between `test:build` and `build:live`.

| Rule | Fails when |
|------|------------|
| `ui` | the phrase is no longer anywhere in `src/` |
| `export` | an export phrase is left only in UI code other than `src/ui/ExportPanel.ts` |
| `use` | an entry's `constant` is referenced nowhere but its definition, an import or a re-export |
| `built` | a `ui` or `export` phrase is in no JavaScript or HTML file under `dist/`, because the bundler kept no code that holds it |

`built` catches text whose last caller was removed. It needs the plain build:
the live build's string-array pass keeps a dropped function's text, so there
the rule can pass text that nothing shows.

None of the rules checks that a statement is shown. A phrase passes while any
code the bundler keeps holds it, so these leave every rule green:

- one display site removed while another still shows the same text;
- a caption that is still built but no longer appended to its panel;
- on-screen text removed while an export still writes it.

Most entries name no `constant`, so `use` does not apply to them. DOM tests
that read the text from the rendered element remain the guard for display.

---

## 11. Coding standards

- Strict TypeScript: `verbatimModuleSyntax` (use `import type` for
  type-only imports), `erasableSyntaxOnly` (no `enum`, no `namespace`), and
  full `strict` mode.
- Conventional Commits: `type(scope): description`; `feat`, `fix`,
  `docs`, `test`, `ci`, `chore`, `refactor`, `perf`.
- Branching: trunk-based; short-lived `feature/*` and `fix/*` branches,
  merged into `main` via pull request.

---

## 12. Extending: writing an analysis module

A module receives a `PointCloud` and returns rows; it never touches the
renderer. Save it as `src/analysis/modules/myModule.ts`:

```ts
import type { AnalysisModule } from '../ModuleApi';

export const myModule: AnalysisModule = {
  id: 'my-module',
  label: 'My Module',
  run(cloud) {
    return {
      rows: [
        { label: 'Points', value: String(cloud.pointCount), status: 'info' },
      ],
    };
  },
};
```

Register it in `createAnalysisModuleRegistry` in
`src/app/analysisModuleRegistry.ts`, after the shipped modules:

```ts
import { myModule } from '../analysis/modules/myModule';

export function createAnalysisModuleRegistry(): ModuleRegistry {
  const registry = new ModuleRegistry();
  registry.register(healthCheck);
  registry.register(scanReport);
  registry.register(myModule);
  return registry;
}
```

Modules run in registration order, and each `id` must be unique: registering
a second module with the same `id` throws. Add a matching
`tests/myModule.test.ts`.

---

## 13. Security & privacy

- Local files are read, parsed and rendered in the browser and are not
  uploaded; there is no backend.
- No telemetry, no accounts. The network requests OpenLiDARViewer makes are:
  its own static assets; a remote dataset or image layer you open (fetched from
  that provider's host); the location or area search you initiate (Microsoft Planetary Computer); and, when you
  open a search result, a request to Planetary Computer's signing service with
  that tile's address.
- Runtime dependencies, as `package.json` lists them:

  | Package | Role |
  |---------|------|
  | `three` | WebGPU and WebGL 2 rendering |
  | `@loaders.gl/core` | Loader entry point for the loaders.gl parsers |
  | `@loaders.gl/ply` | PLY parsing |
  | `@loaders.gl/obj` | OBJ parsing |
  | `@loaders.gl/gltf` | glTF and GLB parsing |
  | `draco3d` | Draco-compressed glTF and PNTS decoding |
  | `laz-perf` | LAZ decompression (WASM) |
  | `las-laz-js` | LAZ compression for exports |
  | `pdf-lib` | PDF report rendering |
  | `@pdf-lib/fontkit` | Font embedding for PDF exports |
  | `pdfjs-dist` | PDF preview |
  | `proj4` | Coordinate reprojection |
  | `@fontsource/jetbrains-mono` | Monospace typeface |

- CI installs from the lockfile. `npm audit --omit=dev --audit-level=high`
  runs on every pull request, every push to `main` and every release tag, and
  `ci-green` requires it.

---

## 14. Browser & platform support

| Browser | WebGPU | WebGL 2 fallback |
|---------|--------|------------------|
| Chrome / Edge | Default | Yes |
| Firefox | Windows; macOS on arm64 | Yes |
| Safari | iOS / macOS 26+ | Yes |

Where WebGPU is unavailable the viewer automatically uses WebGL 2. The active backend is shown in the UI.

The build targets ES2022 (`vite.config.ts`), so the oldest browsers it runs in are Safari 16.4 (iOS and iPadOS 16.4), Chrome and Edge 98 and Firefox 114; full styling needs Chrome 111 and Firefox 121 (`color-mix()` and `:has()`). `public/browser-check.js` runs before the app and shows a plain message in an older browser, and `browserBelowFloor()` in `src/app/staleChunkReload.ts` keeps an old browser's parse failure out of the stale-deploy reload.

### Cross-browser end-to-end results

The deterministic Playwright set (`grepInvert: /@gpu|@bench|@soak/`) runs on
all three engines in `ci.yml`, and all three block merges through `ci-green`.
Firefox and WebKit skip more specs than Chromium, all for one capability,
clipboard read. Five specs check camera movement by copying the "Copy view
link" share link and reading the pose back from the clipboard. Firefox and
WebKit reject `grantPermissions(['clipboard-read'])` with "Unknown
permission", and WebKit's `navigator.clipboard.readText()` resolves to an
empty string. The three specs that ask for the permission skip on both
engines; the two that read without asking skip on WebKit only, because on
Firefox the failed `writeText` makes the app put the state in the address bar,
which the test can read. The maths stays covered on every engine by
`tests/navMath.test.ts`, `tests/panMath.test.ts` and
`tests/touchGesture.test.ts`.

WebKit's WebGPU runs on a software backend and is much slower. Under CPU
pressure a WebKit spec can time out at `page.goto`; CI retries each spec once.

On a Mac, Playwright's WebKit returns a real WebGPU adapter, while headless
Chromium and Firefox fall back to WebGL 2. `edlDefaultEnabled` turns Eye Dome
Lighting on for desktop WebGPU only, so EDL starts on under WebKit and off
under the other two. Specs must not assume either starting state.

---

## 15. Deployment

`npm run build` emits static files in `dist/`. Host them on any static host, object store or CDN;
there is no server component. When you upload a new version, leave the earlier release's `assets/`
files on the server so that open tabs keep working. For embedding, serve the same build and link with `?embed=1`.

Embedding from another origin needs two settings. A host that can send headers
widens `frame-ancestors` in `public/_headers` and `public/.htaccess`, and the
build sets `OLV_EMBED_ORIGINS` to a comma-separated list of the origins that
may embed the viewer (`https://portal.example.org`). A host that cannot send
headers (GitHub Pages, a bucket) relies on that list alone. It is a build-time
constant (`__OLV_EMBED_ORIGINS__`, empty by default); the viewer's own origin
is always trusted, and `?embedParent=` / `?embedOrigins=` can only narrow the
list. A framed page that no rule allows shows a notice instead of starting.
The policy is in `src/ui/embedPolicy.ts` (tested in
`tests/embedPolicy.test.ts`) and the notice in `src/ui/frameGuard.ts`.
`src/ui/frameGuardBoot.ts` runs first, because `src/main.ts` imports
`src/ui/embedConfig.ts` first and that module imports the guard first. If the
policy cannot be evaluated, the guard fails closed for a framed page. See
[usage.md](usage.md#embedding-origin-and-security) and the
[threat model](threat-model.md).

---

## 16. Release history

The full per-release record (what shipped, where, and the supporting
test counts and build metrics) lives in [`../CHANGELOG.md`](../CHANGELOG.md).
The [docs index](README.md) links the current release's notes.

---

## 17. Known limitations

OpenLiDARViewer does not provide survey-grade processing. Measurement is for
visual inspection, large files are bound by browser memory
and GPU limits, and OBJ/glTF meshes are shown as their vertices. See
[`limitations.md`](limitations.md) for the full list.
