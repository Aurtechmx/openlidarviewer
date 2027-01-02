# Dependencies (v0.7.3-alpha.1)

This is the committed dependency baseline for OpenLiDARViewer. The tables below
state the ranges in `package.json` and the versions in the committed
`package-lock.json`.

The exact commit, toolchain and lockfile hash for a published release are in
the release manifest and the evidence attached to that release.

`pdfjs-dist` draws the export preview and loads only when an export dialog
opens. `draco3d` is declared directly because the app embeds
its decoder. `las-laz-js` compresses LAZ exports and loads only when a LAZ
export starts; the app uses its LASzip chunk compressor, VLR builder and chunk
table encoder.

The accessibility tests use one development dependency,
`@axe-core/playwright` 4.14.1 (MPL-2.0), pinned exactly, with `axe-core`
4.14.1 (MPL-2.0) under it. It runs only in the accessibility tests and does
not reach the deployed app or the production component set.

| Field | Value |
|---|---|
| Release line | v0.7.3-alpha.1 |
| Canonical Node | 22.18.0 (`.nvmrc`) |
| Canonical npm | 10.9.3 (`package.json` `packageManager`) |
| `package-lock` lockfileVersion | 3 |
| SBOM | CycloneDX 1.6, root `openlidarviewer@0.7.3-alpha.1`, 51 components besides the root and 2 nested in them (`--omit dev --package-lock-only`) |

The CycloneDX bill of materials for the production dependency set is in
[sbom.json](../../sbom.json). Licences are credited in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Direct runtime dependencies

These ship in the deploy archive.

| Package | Declared range | Resolved | License |
|---|---|---|---|
| @fontsource/jetbrains-mono | ^5.3.1 | 5.3.1 | OFL-1.1 |
| @loaders.gl/core | ^4.5.5 | 4.5.5 | MIT |
| @loaders.gl/gltf | ^4.5.5 | 4.5.5 | MIT |
| @loaders.gl/obj | ^4.5.5 | 4.5.5 | MIT |
| @loaders.gl/ply | ^4.5.5 | 4.5.5 | MIT |
| @pdf-lib/fontkit | 1.1.1 | 1.1.1 | MIT |
| las-laz-js | 0.26.1 | 0.26.1 | MIT AND Apache-2.0 |
| laz-perf | ^0.0.7 | 0.0.7 | Apache-2.0 |
| pdf-lib | ^1.17.1 | 1.17.1 | MIT |
| draco3d | 1.5.9 | 1.5.9 | Apache-2.0 |
| pdfjs-dist | 6.5.438 | 6.5.438 | Apache-2.0 |
| proj4 | ^2.23.0 | 2.23.0 | MIT |
| three | ^0.187.0 | 0.187.0 | MIT |

## Direct development dependencies

Build, test, docs, and mutation tooling. None reaches the deployed app.

| Package | Declared range | Resolved | License |
|---|---|---|---|
| @axe-core/playwright | 4.14.1 | 4.14.1 | MPL-2.0 |
| @loaders.gl/las | ^4.5.5 | 4.5.5 | MIT |
| @playwright/test | ^1.66.1 | 1.66.1 | Apache-2.0 |
| @stryker-mutator/core | ^10.2.0 | 10.2.0 | Apache-2.0 |
| @stryker-mutator/vitest-runner | ^10.2.0 | 10.2.0 | Apache-2.0 |
| @types/three | ^0.187.0 | 0.187.0 | MIT |
| @vitest/coverage-v8 | ^5.1.2 | 5.1.2 | MIT |
| meshoptimizer | 1.3.0 | 1.3.0 | MIT |
| rollup-plugin-visualizer | ^7.3.0 | 7.3.0 | MIT |
| typescript | ~7.1.2 | 7.1.2 | Apache-2.0 |
| vite | ^8.4.4 | 8.4.4 | MIT |
| vite-plugin-javascript-obfuscator | ^3.1.0 | 3.1.0 | MIT |
| vitepress | 1.6.4 | 1.6.4 | MIT |
| vitest | ^5.0.5 | 5.1.2 | MIT |

## Security status

The `npm-audit` job in `.github/workflows/ci.yml` runs
`npm audit --omit=dev --audit-level=high` on every pull request, every push to
`main` and every release tag, and fails on a high or critical advisory in the
production set. `.github/workflows/security.yml` repeats it weekly. This audit
covers the files users receive. The full development tree is not audited in
CI; run `npm audit` for its current state.

## Overrides

`package.json` overrides these transitive packages. All sit under development
tooling and none reaches the deploy archive.

| Package | Resolved | Reason |
|---|---|---|
| vite (under vitepress) | 6.4.6 | GHSA-p4f5-76q4-ffq7, remote code execution through a dev server exposed to the network; dev-server path traversal, `server.fs.deny` bypass, launch-editor NTLM disclosure; also brings esbuild 0.25.12, fixing dev-server permissive CORS |
| zod (under mutation-server-protocol) | 4.6.7 | memory exhaustion validating oversized constrained collections |
| qs | 6.17.1 | `qs.stringify` denial of service; array-limit bypass and `isBuffer` denial of service |
| brace-expansion (under minimatch 3) | 1.1.21 | CVE-2026-13149, exponential-time expansion; GHSA-mh99-v99m-4gvg, unbounded expansion |
| minimatch (under @stryker-mutator/core) | 11.0.31 | GHSA-g3hv-75wg-m249, GHSA-3924-r96c-gp9w and GHSA-p9q2-3w37-w9wr, denial of service through glob patterns; Stryker 10.2.0 asks for `~10.2.4` |
| laz-perf (under @loaders.gl/las) | 0.0.7 | holds the LAS loader on the same `laz-perf` as the app, so one copy is installed |
| rolldown | 1.5.1 | the bundler Vite builds with; Vite 8.4.4 needs `~1.5.0`, and the pin stays exact so a rolldown patch cannot change the entry chunk size without a reviewed lockfile change |
| texture-compressor | local stub | no package in the current tree depends on it, so the override has no effect |

The `vite` override applies to `vitepress` alone, so the application builds on
Vite 8.4.4, and `npm run docs:build` passes on the overridden tree. The current
entry-chunk size is `bundle.liveEntryKiB` in `docs/validation/test-evidence.json`.

`@napi-rs/canvas` (about 28 MB installed) is not stubbed. `pdfjs-dist` declares
it as an optional dependency for drawing pages under Node. The app runs pdf.js
only in the browser, where that Node branch never runs, and the Node tests
replace pdf.js with a mock.

## Held versions

VitePress stays at 1.6.4, the latest stable release; 2.0.0 has only alpha
builds.

## How to reproduce

```
nvm use          # 22.18.0, from .nvmrc
npm ci
npm audit --omit=dev --audit-level=high   # production set: expect 0
npm audit                                 # full development tree
```
