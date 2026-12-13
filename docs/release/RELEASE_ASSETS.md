# Release assets: what a published OpenLiDARViewer release contains

This page lists the assets attached to a published release and how to check
them. The source archive excludes generated `release/` output, so this page,
which ships inside it, is the index; the generated hashes live in the attached
manifest.

## The closed asset set

A published release, stable or prerelease, attaches only these:

| Asset | What it is |
|---|---|
| `openlidarviewer-v<version>-source-<ts>.zip` | The source tree, from `git archive` of the tagged commit |
| `openlidarviewer-v<version>-deploy-<ts>-root.zip` | The built site, contents at the archive root (not wrapped in `dist/`) |
| `sbom.json` | CycloneDX 1.6 SBOM for the production dependency set |
| `test-evidence-v<version>.json` | The authoritative record of the exact-tag gate run |
| `smoke-deploy-v<version>.json` | The record of the deploy archive being started in a browser, bound to that archive's SHA-256 |
| `gate.log` | The full gate output the evidence was derived from |
| `gate.log.sha256` | Hash of that log |
| `release-manifest-v<version>.json` | Binds tag, commit, toolchain, and every payload hash |
| `SHA256SUMS` | Hashes of every asset, manifest included |
| `RELEASE_NOTES_v<version>.md` | The human-readable notes |

The workflow requires exactly one of each and refuses a set with a missing or
extra asset, such as a leftover zip from an earlier build.

## The deploy archive is started in a browser

`smoke-deploy-v<version>.json` records that a browser opened the packaged
archive itself; every other check reads the zip as a file. A
Content-Security-Policy problem can show only in the packaged build, because
`vite preview` applies no CSP.

The workflow runs `npm run test:smoke:deploy -- <the packaged zip>` after
packaging and before the payload is assembled, and nothing rebuilds or
repackages afterwards. The result names the archive, its SHA-256, the commit and
the checks that ran. `release:verify` requires it to be present, to record a
pass, to name executed checks, and to match the staged archive by both filename
and digest, at the release's own tag and commit. A missing, failed, stale or
mismatched result fails the closed-set check, which blocks release-ready and so
blocks publication.

## How the hashes chain

```
release-manifest → hashes every payload asset (zips, sbom, evidence,
                   gate.log, gate.log.sha256, release notes, deploy smoke)
                  (never itself, never SHA256SUMS)
SHA256SUMS       → hashes everything, the manifest included
```

Each covers what the other cannot. `npm run release:verify` walks both
directions, so a tampered file fails one side or the other whichever it is.

## One commit across the set

The source archive holds `source-identity.json` (commit and file count) and
`SOURCE_FILES.sha256` (the digest of every other file). The deploy archive holds
`build-identity.json` (version, full commit, tree state). `release:verify`
requires both to name the manifest's commit, the deploy build to come from a
verified clean tree, the manifest to bind the staged source zip, deploy zip,
evidence and gate log, and `SHA256SUMS` to list every file.

## Verifying a download

```bash
# 1. every asset is intact and matches the published list
shasum -a 256 -c SHA256SUMS
shasum -a 256 -c gate.log.sha256

# 2. the set is complete and self-consistent: no rebuild required
npm run release:verify -- --dir <downloaded-assets>
```

`release:verify` also checks that the manifest and the evidence
name the same commit as the tag, that the evidence is authoritative and was
produced on the canonical toolchain, that the E4 claims recorded in the evidence are
exactly the ones the claim register lists, that the bundle is under its ceiling, that the source archive
carries its required files and none of the forbidden ones, and that the deploy
archive is the site root.

## Why the evidence is an attached asset, not a committed file

A committed evidence record would describe the commit before the one it ships
in, so the tag could not be shown to be the tested commit. The release workflow
never commits it. It gates the checked-out tag, generates the record from that
checkout, and attaches it with the archives packaged from the same unchanged tree.

`docs/validation/test-evidence.json` remains in the repository as the last
committed **development** record. It is marked `releaseAuthoritative: false`
and must not be cited as release evidence.

## The Software Heritage identifier

`.zenodo.json` carries one Software Heritage relation: `isSupplementTo` a
snapshot of the repository (`swh:1:snp:`), the same snapshot `CITATION.cff` and
`codemeta.json` name, as `lint:archive-metadata` checks. It carries no identity
relation (`isIdenticalTo` or `isVersionOf`) at tag time, and `lint:license`
refuses one that names anything other than a release or a directory: no
archival visit can precede the tag, so an identity relation written before it
names a different state.

The release identifier (`swh:1:rel:`, resolved from the tag) is added to the
Zenodo record as a metadata edit once the tag is archived. Zenodo permits
metadata edits without a new version, so the deposit's files and DOI are
unchanged.

## Reproducing the source archive

The source archive is byte-reproducible: names and entry timestamps come from
the commit, not the wall clock.

```bash
git checkout v<version>
SOURCE_DATE_EPOCH="$(git show -s --format=%ct HEAD)" bash scripts/package.sh out --source-only
shasum -a 256 out/*source*.zip     # matches the published hash
```

The release workflow sets `SOURCE_DATE_EPOCH` to the tagged commit's committer
time before the gate, the packaging and the manifest binding, and the manifest
records that value as `sourceDateEpoch`. `release:verify` refuses a release
manifest that records none.

The deploy archive is **not** claimed to be byte-reproducible: the obfuscator
is free to vary between runs. Verify it by hash against the manifest, not by
rebuilding.
