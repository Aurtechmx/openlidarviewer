# Dependency audit (v0.7.2-alpha.1)

This is the committed dependency baseline for OpenLiDARViewer, re-verified for
v0.6.9 on 2026-09-16 (UTC) from the committed `package-lock.json`. The v0.6.9
cycle added, removed and moved no runtime package: the production set is the
same 56 components either side, and the direct runtime table below is unchanged.
Every move this cycle is development tooling: `@loaders.gl/las` 4.4.5 to 4.5.1,
`@playwright/test` 1.62.1 to 1.63.0, `vitest` and `@vitest/coverage-v8` from 4 to
5, `vite` 8.2.1 to 8.2.2, and the `rolldown` pin at 1.2.3 that the bundler pulls.
None of it reaches the deployed app, which is why the production component set is
unaffected. It is a baseline, not the per-release record: the exact commit,
toolchain, and lockfile hash for a published release live in the release manifest
and the exact-tag evidence attached to that release. A committed document cannot
name the commit it ships in; those generated records can.

In the v0.7.0 cycle the whole loaders.gl family moved to 4.5.2 together
(`@loaders.gl/core` from 4.4.5, `gltf` from 4.4.3, `obj`, `ply` and `las` from
4.5.1); every 4.5.2 package requires core ~4.5.0, so they cannot move one at a
time. `apache-arrow` 21.2.0 dropped its command-line dependencies and
`@loaders.gl/textures` no longer depends on `texture-compressor`, so the
production set went from 56 to 37 components. `@loaders.gl/gltf` now depends on
`meshoptimizer` 1.2.0 (MIT).

Since v0.6.0 the three bundled font packages moved from 5.2.8 to 5.3.0. No
package was added or removed, and no other bundled package changed.

The accessibility audit added one development dependency,
`@axe-core/playwright` 4.14.1 (MPL-2.0), pinned exactly, with `axe-core`
4.14.1 (MPL-2.0) under it. It runs only in `tests/e2e/ceA11y.spec.ts` and does
not reach the deployed app or the production component set.

| Field | Value |
|---|---|
| Release line | v0.7.2-alpha.1 |
| Baseline date (UTC) | 2026-07-25 |
| Canonical Node | 22.18.0 (`.nvmrc`) |
| Canonical npm | 10.9.3 (`package.json` `packageManager`) |
| `package-lock` lockfileVersion | 3 |
| SBOM | CycloneDX 1.6, root `openlidarviewer@0.7.2-alpha.1`, 36 components besides the root |

The CycloneDX bill of materials for the production dependency set is in
[sbom.json](../../sbom.json). Licences are credited in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Direct runtime dependencies

These ship in the deploy archive.

| Package | Declared range | Resolved | License |
|---|---|---|---|
| @fontsource-variable/inter | ^5.3.0 | 5.3.0 | OFL-1.1 |
| @fontsource/jetbrains-mono | ^5.3.0 | 5.3.0 | OFL-1.1 |
| @loaders.gl/core | ^4.5.5 | 4.5.5 | MIT |
| @loaders.gl/gltf | ^4.5.5 | 4.5.5 | MIT |
| @loaders.gl/obj | ^4.5.5 | 4.5.5 | MIT |
| @loaders.gl/ply | ^4.5.5 | 4.5.5 | MIT |
| @pdf-lib/fontkit | 1.1.1 | 1.1.1 | MIT |
| laz-perf | ^0.0.7 | 0.0.7 | Apache-2.0 |
| pdf-lib | ^1.17.1 | 1.17.1 | MIT |
| proj4 | ^2.23.0 | 2.23.0 | MIT |
| three | ^0.187.0 | 0.187.0 | MIT |

## Direct development dependencies

Build, test, docs, and mutation tooling. None reaches the deployed app.

| Package | Declared range | Resolved | License |
|---|---|---|---|
| @axe-core/playwright | 4.14.1 | 4.14.1 | MPL-2.0 |
| @loaders.gl/las | ^4.5.5 | 4.5.5 | MIT |
| @playwright/test | ^1.65.1 | 1.65.1 | Apache-2.0 |
| @stryker-mutator/core | ^10.1.1 | 10.1.1 | Apache-2.0 |
| @stryker-mutator/vitest-runner | ^10.1.1 | 10.1.1 | Apache-2.0 |
| @types/proj4 | ^2.19.0 | 2.19.0 | MIT |
| @types/three | ^0.187.0 | 0.187.0 | MIT |
| @vitest/coverage-v8 | ^5.1.2 | 5.1.2 | MIT |
| rollup-plugin-visualizer | ^7.3.0 | 7.3.0 | MIT |
| typescript | ~7.0.2 | 7.0.2 | Apache-2.0 |
| vite | ^8.4.0 | 8.4.0 | MIT |
| vite-plugin-javascript-obfuscator | ^3.1.0 | 3.1.0 | MIT |
| vitepress | 1.6.4 | 1.6.4 | MIT |
| vitest | ^5.0.5 | 5.1.2 | MIT |

## Production security status

```
npm audit --omit=dev --audit-level=high
found 0 vulnerabilities
```

Run under Node 22.17.1 / npm 10.9.2, the toolchain canonical on the baseline date. The deploy archive
carries no known advisories. This audit describes the artifact users receive;
the release workflow repeats it on the exact tagged commit and records the
result in the attached evidence.

## Development-tooling advisories

```
npm audit
3 moderate severity vulnerabilities
```

All three are one advisory. GHSA-g3hv-75wg-m249 is a denial of service through
glob pattern amplification in minimatch before 11.0.1. `@stryker-mutator/core`
installs minimatch 10.2.5, and npm also reports `@stryker-mutator/core` and
`@stryker-mutator/vitest-runner` because they depend on it. npm offers no fix.

Stryker runs for mutation testing only and takes its glob patterns from this
repository's configuration. It is not in the deploy archive. The advisory stays
open with no forced upgrade until Stryker publishes a compatible release.

The production dependency set is clean as well: `npm audit --omit=dev` reports
zero.

## Resolved by override

Seven advisories that previously sat here are closed. `package.json` pins them
through `overrides` rather than waiting on the packages that depend on them:

| Package | Was | Now | Advisory |
|---|---|---|---|
| vite (under vitepress) | 5.4.21 | 6.4.5 | dev-server path traversal, `server.fs.deny` bypass (including with query strings), launch-editor NTLM disclosure |
| zod (under mutation-server-protocol) | 4.4.3 | 4.6.7 | memory exhaustion validating oversized constrained collections |
| esbuild (under vitepress) | 0.21.5 | 0.25.12 | dev-server permissive CORS |
| qs (under typed-rest-client) | 6.15.1 | 6.16.0 | `qs.stringify` denial of service; array-limit bypass and `isBuffer` denial of service |
| brace-expansion (under minimatch 3) | 1.1.15 | 1.1.21 | CVE-2026-13149, exponential-time expansion; GHSA-mh99-v99m-4gvg, unbounded expansion |
| brace-expansion (under minimatch 10) | 5.0.8 | 5.0.12 | GHSA-mh99-v99m-4gvg, unbounded expansion; resolved inside the existing range, no override needed |
| minimatch (under @stryker-mutator/core) | 10.2.5 | 11.0.10 | GHSA-g3hv-75wg-m249, denial of service through globparts amplification; Stryker 10.1.1 pins `~10.2.4`, so the override holds until a Stryker release accepts 11 |

Three further development-tree advisories were closed inside the existing
version ranges, with a lockfile refresh and no override. All three sit under
development tooling only (`vitepress` for the documentation site, and `ajv`
under `@stryker-mutator/core` and `vite-plugin-javascript-obfuscator`), and none
reaches the deploy archive:

| Package | Was | Now | Advisory |
|---|---|---|---|
| vue, @vue/server-renderer (under vitepress) | 3.5.39 | 3.5.44 | cross-site scripting through a missing CR in the attribute-name blacklist |
| source-map-js (under @vue/compiler-core) | 1.2.1 | 1.2.2 | event-loop denial of service through indexed source-map section offsets |
| fast-uri (under ajv) | 3.1.7 | 3.1.8 | inconsistent host case normalization through percent-encoded octets |

One further override is not an advisory. `rolldown` is pinned to 1.2.3, the
bundler Vite builds with. Vite accepts any 1.2.x, and 1.2.7 emits an entry chunk
14 KiB larger from identical source, which exceeds the 812 KiB ceiling in
`scripts/check-bundle-budget.mjs`. The pin holds until the entry chunk has
headroom again, and the lazy report seam that would provide it is recorded in
that file as a refactor of its own.

For the size itself, read `bundle.liveEntryKiB` in
`docs/validation/test-evidence.json`, which the gate writes from the build it
just measured. This paragraph used to carry the number instead and said
805 KiB long after the shell had grown past it.

The `vite` override is scoped to `vitepress` alone, so the application still
builds on Vite 8.2.2. `npm run docs:build` passes on the
overridden tree.

## Stubbed to prune

From loaders.gl 4.5.2, `@loaders.gl/textures` no longer depends on
`texture-compressor`, so nothing in the tree resolves it and the override below
is inert. `texture-compressor` was replaced by a local empty stub through a
`file:vendor-stubs/texture-compressor` override. It sits under
`@loaders.gl/textures` on the encode path only, which shells out to `npx
texture-compressor`. OLV decodes glTF and never encodes, so it never invokes
that CLI, and there are zero references to it in the built `dist`. The real
package pulls `image-size@0.7.5`, which carries CVE-2025-71329 and
CVE-2025-71330 (HIGH, denial of service) with no fixed upstream version. The
stub removes `image-size` and its own transitives (`argparse`, `sprintf-js`)
from the installed tree rather than accepting an advisory with no available fix.

## Deferred upgrades

Remaining open Dependabot bumps are major-version migrations that would
invalidate the build and test contract this release line was validated
against, so they wait for a dedicated update:

- Dependabot #10, #27, #28, #29, #30 (GitHub Actions), #33 (Three.js 0.185.x):
  not merged into this release line.

VitePress itself stays at 1.6.4, which is the latest stable release; 2.0.0 has
only alpha builds.

The TypeScript 7 / Vite 8.2.1 toolchain bump is no longer deferred. Dependabot
#40 landed as a dedicated toolchain update: TypeScript 7.0.2, Vite 8.2.1, and
Playwright 1.62.1, with no application source change. It was taken on its own
rather than alongside the migrations above so the build and test contract could
be re-validated against one variable.

## How to reproduce

```
nvm use          # 22.18.0, from .nvmrc
npm ci
npm audit --omit=dev --audit-level=high   # production set: expect 0
npm audit                                 # full dev tree: expect 0
```
