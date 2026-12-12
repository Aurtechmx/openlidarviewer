# Reproducibility: OpenLiDARViewer 0.7.2-alpha.1

This is a development cut on the way to v0.7.2, released on 2026-12-12. Its
version DOI is https://doi.org/10.5281/zenodo.25102988.

## Baseline

Develops from v0.7.1, tag `v0.7.1`, commit `1efd64f6703abcc81b7e9c6e8ebd67ff2e43a3a2`.

## Validation baseline

The frozen validation snapshot under `validation/snapshot/` is the 0.6.2
validation baseline, carried forward, so its `snapshot.json` names candidate
version 0.6.2 and its copied `CITATION.cff` the 0.6.2 release date. Later
releases did not re-run it, so its defect registry, portability record and build
identity are the 0.6.2 ones. Its checks still hold on its own bytes
(`npm run validation:snapshot:verify`); it is a baseline this release inherits, not a 0.7.2-alpha.1 run.

## Toolchain

The toolchain is pinned by `.nvmrc`, `package.json` `engines` and
`package-lock.json`. `docs/governance/REPRODUCIBILITY.md` gives the commands to build, test and
reproduce the reported figures from a clean clone. Run
`OLV_GATE_MODE=release npm run gate`; exit status 0 means pass.

## Dependency set

`docs/project/DEPENDENCIES.md` records the dependency review and follows the
lockfile. The runtime set moved in this release. three.js advanced from 0.186.1
to 0.187.0 and proj4 from 2.22.0 to 2.23.0. `@loaders.gl/core`, `gltf`, `obj`
and `ply` moved together from 4.5.4 to 4.5.5. `pdfjs-dist` 6.5.438 and `draco3d` 1.5.7 are
now direct runtime dependencies, and `@fontsource-variable/inter` was removed.
`pdf-lib` 1.17.1, `@pdf-lib/fontkit` 1.1.1, `laz-perf` 0.0.7 and
`@fontsource/jetbrains-mono` 5.3.0 did not change.

## Evidence identity

Test counts, the browser matrix and package digests are in
`test-evidence-v0.7.2-alpha.1.json`, the test record for this release. It is attached to the GitHub release with `gate.log`,
`gate.log.sha256`, `sbom.json`, the release manifest and `SHA256SUMS`. It names
the tagged commit and the SHA-256 of the lockfile and the SBOM it measured.
Check the log with `shasum -a 256 -c gate.log.sha256`, and the archives against
`SHA256SUMS`. `docs/validation/test-evidence.json` in the repository is a
development record, not release evidence. The v0.7.1 record, `test-evidence-v0.7.1.json`, describes v0.7.1 only.

## Build identity

The source archive holds `source-identity.json`, which names its commit, and
`SOURCE_FILES.sha256`, the digest of every other file. Check the files with
`node scripts/source-identity.mjs check .` or
`shasum -a 256 -c SOURCE_FILES.sha256`. Compare `fileListSha256` and the commit
with the release's own record: the two files alone do not prove who wrote them.

A build without git reports that commit while every file matches. If a listed
file differs, or a new one sits where the build reads, the build is marked
`+dirty`. With no identity the commit is `unknown` and `dirty` is `null`. Older
passports may show `dirty: false` with an unknown commit; read that as unknown.

The deployed site serves `build-identity.json`, with the version, full commit and
tree state of the bundle beside it. The build time and the archive times follow
`SOURCE_DATE_EPOCH`, which defaults to the commit time, or to the recorded one
when packaging from an unmodified source archive.
