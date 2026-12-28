# Reproducibility: OpenLiDARViewer 0.7.3-alpha.1

**This is a development cut on the way to v0.7.3.** It has no tag, no DOI
and no publication date. Its figures follow the current source; the
published record of v0.7.2 is
[REPRODUCIBILITY_v0.7.2.md](https://github.com/Aurtechmx/openlidarviewer/blob/v0.7.2/docs/releases/REPRODUCIBILITY_v0.7.2.md) and does not change.

## Baseline

Develops from v0.7.2, tag `v0.7.2`, commit `ac1be3c60f3f6b7ebe30d5de9e111154424ea032`.

## Validation baseline

The frozen validation snapshot under `validation/snapshot/` is the 0.6.2
validation baseline, carried forward, so its `snapshot.json` names candidate
version 0.6.2 and its copied `CITATION.cff` the 0.6.2 release date. Later
releases did not re-run it, so its defect registry, portability record and build
identity are the 0.6.2 ones. Its checks still hold on its own bytes
(`npm run validation:snapshot:verify`); it is a baseline this release inherits, not a 0.7.3 run.

## Toolchain

The toolchain is pinned by `.nvmrc`, `package.json` `engines` and
`package-lock.json`. `docs/governance/REPRODUCIBILITY.md` gives the commands to build, test and
reproduce the reported figures from a clean clone. Run
`OLV_GATE_MODE=release npm run gate`; exit status 0 means pass.

## Dependency set

`docs/project/DEPENDENCIES.md` records the dependency review and follows the
lockfile. Since v0.7.2:

- Runtime: las-laz-js 0.26.1 is new; draco3d is 1.5.9 and
  @fontsource/jetbrains-mono 5.3.1.
- Development: meshoptimizer 1.3.0 is new; @playwright/test is 1.66.1,
  @stryker-mutator/core and @stryker-mutator/vitest-runner 10.2.0, vite 8.4.4
  (6.4.6 under vitepress), typescript 7.1.2, rolldown 1.5.1 and semver 7.8.6.

## Evidence identity

Test counts, the browser matrix and package digests are in
`test-evidence-v0.7.3-alpha.1.json`, the test record for this release. It is attached to the GitHub release with `gate.log`,
`gate.log.sha256`, `sbom.json`, the release manifest and `SHA256SUMS`. It names
the tagged commit and the SHA-256 of the lockfile and the SBOM it measured.
Check the log with `shasum -a 256 -c gate.log.sha256`, and the archives against
`SHA256SUMS`. `docs/validation/test-evidence.json` in the repository is a
development record, not release evidence. The v0.7.2 record, `test-evidence-v0.7.2.json`, describes v0.7.2 only.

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
