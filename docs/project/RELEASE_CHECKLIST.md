# Release checklist

Run through this before tagging a release.

## Version bump

`npm run release:prepare` moves the tree from the current pre-release to the
release in one change:

```bash
npm run release:prepare -- --version <X.Y.Z> --date <YYYY-MM-DD> --doi <version DOI> --dry-run
npm run release:prepare -- --version <X.Y.Z> --date <YYYY-MM-DD> --doi <version DOI>
```

It stops on a working tree with uncommitted changes: commit them first, or pass
`--allow-dirty` to keep them in the same change. A version that is tagged, or
already dated in `CHANGELOG.md` with another date, is refused.

With `--dry-run` it prints every change and writes nothing. Without it, it sets
the version in `package.json` and `package-lock.json`, renames the release
documents and the docs-site release page with `git mv`, removes the
`<!-- release-notes: draft -->` marker, and updates `public/sw.js`,
`CITATION.cff`, `codemeta.json`, `.zenodo.json`, `CHANGELOG.md`, the README and
the other files that name the current release, the claim register and its
docs-site table, the SBOM root and the ASCII export snapshot digests. It then
runs the release lints and lists the lines that still read as a pre-release,
which are a hand edit. It does not regenerate
`docs/validation/test-evidence.json`; `npm run evidence` does.

`sbom.json` records the version in its root component, `bom-ref` and `purl`, so
a bump leaves it stale and `lint:sbom` fails. `npm run gen:provenance`
(`scripts/sync-provenance.mjs`) moves those fields and the dependency graph
references to the new version and changes nothing else; `release:prepare` uses
the same writer. When the dependency set changes, regenerate the SBOM in full:

```bash
npx @cyclonedx/cyclonedx-npm@6.0.1 --omit dev --package-lock-only --output-file sbom.json
```

`--package-lock-only` reads `package-lock.json`, so the SBOM lists the optional
canvas binding of pdf.js with its build for every platform, not only the one
npm installed on this machine.

The generator version is pinned to `6.0.1`, the version the SBOM's own
`metadata.tools` records, so an unpinned `npx` cannot pick up a newer release
between regenerations. Run it with the pinned toolchain: Node 22.18.0
(`.nvmrc`) and npm 10.9.3 (`packageManager` in `package.json`). The SBOM records
the npm that produced it in `metadata.tools`, and `lint:sbom` does not check
that field.

A merge from `main` into a version-bump branch can bring back the old version
in `sbom.json`. Run `npm run gen:provenance` after each such merge and commit the
result: `package.sh` builds the archive from `git archive HEAD`, so an
uncommitted fix never reaches the zip.

## 1. Version sync (do these together)

- [ ] `npm run release:prepare -- ... --dry-run` read through, then run without
      `--dry-run`; every release lint it runs at the end passes.
- [ ] `package.json` `version` bumped, and `package-lock.json` matches:
      `node -e "const l=require('./package-lock.json'); console.log(l.version, l.packages[''].version)"` → both the new version.
- [ ] `README.md` "current release" line and the version-history section updated.
- [ ] `CHANGELOG.md` has a dated section for this version.
- [ ] `RELEASE_NOTES_v<X.Y.Z>.md` written, and the lines `release:prepare` lists
      as still reading as a pre-release edited in it and the other release documents.
- [ ] `npm run evidence` run, so `docs/validation/test-evidence.json` records the new version.

## 2. Gate battery (must be green)

- [ ] When `lint:monolith-size`, `lint:module-graph` or `lint:architecture-truth`
      fails after code shrinks, `npm run baselines:update` banks the drop
      and rewrites the figures `docs/architecture/architecture-map.md` and the
      current `KNOWN_LIMITATIONS_v<X.Y.Z>.md` state, then runs those lints and
      `lint:release-truth` again. It stops when a number grew: a rise is a hand
      edit to the baseline file, so it shows in the diff.
- [ ] `npm run typecheck`
- [ ] `npm run lint:main-deferral`
- [ ] `npm run build`
- [ ] `npm run build:live` (the obfuscated bundle the deploy ships)
- [ ] `npm run check:bundle` (bundle budget)
- [ ] `npm run test:build` (plain-build chunk-isolation contract + orbit smoke)
- [ ] `npm run test:buckets:verify`
- [ ] `npm run test:unit && npm run test:export && npm run test:terrain && npm run test:ui && npm run test:slow`
- [ ] `npm run test:smoke`, then `npm run test:smoke:live` (boots the obfuscated artifact users get), and `npm run test:e2e` (need a browser/GPU; run where available)
- [ ] `npm audit --omit=dev --audit-level=high` clean
- [ ] No embed allow-list in the archive. `OLV_EMBED_ORIGINS` is compiled into the build, so one left exported in the packaging shell would make every archive trust those origins to frame the viewer. `scripts/package.sh` and `scripts/smoke-deploy-zip.mjs` fail when the pages carry a list; `OLV_ALLOW_EMBED_ORIGINS=1` acknowledges a list that is intended (a host that cannot send `frame-ancestors`). Unset `OLV_EMBED_ORIGINS` for a general release.

## 3. Local-first / security gates

- [ ] No new third-party origins in the shipped bundle. After `npm run build`,
      grep `dist/` for unexpected hosts (`unpkg`, `cdn`, `jsdelivr`, `googleapis`,
      `analytics`); the only outbound calls should be user-initiated dataset/
      catalog fetches. The `loaderConfig.test.ts` guard keeps loaders.gl workers
      off: keep it passing.
- [ ] No secrets added: skim the diff for credentials/tokens before pushing
      (the repo ships local-first, with no keys or backend).
- [ ] CSP: the deploy ships an enforcing `Content-Security-Policy` (`.htaccess`
      and `_headers`): `script-src 'self' 'wasm-unsafe-eval'`, `style-src 'self'
      'unsafe-inline'`, `connect-src 'self' https:`. Confirm the headers are at the
      deploy-zip root and the console stays clean on a real deploy.

## 4. Package + verify the artifact

- [ ] `npm run package` produces the deploy + source zips with web-safe modes
      (644 files / 755 dirs) and passes its own integrity check.
- [ ] Spot-check the deploy zip: `index.html`, `assets/`, `.htaccess`, `_headers`
      at the archive root.

## 5. Release asset set (attach all to the release)

Every asset must be produced from the exact final tagged commit, and the
staged set must contain all of:

- [ ] source ZIP (`openlidarviewer-v<X.Y.Z>-source-<timestamp>.zip`)
- [ ] deploy ZIP (`openlidarviewer-v<X.Y.Z>-deploy-<timestamp>-root.zip`)
- [ ] `sbom.json`
- [ ] release manifest (`release-manifest-v<X.Y.Z>.json`)
- [ ] `SHA256SUMS`
- [ ] `gate.log`
- [ ] `gate.log.sha256`
- [ ] `test-evidence-v<X.Y.Z>.json`
- [ ] `smoke-deploy-v<X.Y.Z>.json`
- [ ] `RELEASE_NOTES_v<X.Y.Z>.md`

Assertions before publishing:

- [ ] `test-evidence-v<X.Y.Z>.json` records the same commit as the tag.
- [ ] The `gate.log` hash recorded in evidence/manifest matches the attached log
      (`shasum -a 256 -c gate.log.sha256`).
- [ ] The SBOM root version equals `package.json` `version`.
- [ ] Source and deploy ZIP checksums verify against `SHA256SUMS`.
- [ ] The source archive may exclude generated `release/` output, but the GitHub
      release attaches the evidence files (`sbom.json`, manifest,
      `test-evidence-v<X.Y.Z>.json`, `smoke-deploy-v<X.Y.Z>.json`, `gate.log`,
      `gate.log.sha256`, `SHA256SUMS`) separately.
- [ ] No working notes are published.

## 6. Tag + push

- [ ] Commit, tag `v<X.Y.Z>`, push branch + tag, publish the release notes.

The tag push starts both the CI workflow and the release workflow at the same
commit. The release workflow's gate installs Chromium only, so its `ci-at-tag`
job (`scripts/check-ci-for-sha.mjs`) reads the CI runs for the tagged commit
through the GitHub API and waits for them. `release-ready` needs it: a CI run
that is missing after 15 minutes, still pending after 120 minutes, or has
`ci-green` or any job `ci-green` needs cancelled, skipped or failed keeps the
release not ready, and the draft release is not created. Publishing the draft
stays a manual step.

## Adding a cross-implementation reference

When a reference output is generated by the procedure in
`docs/validation/cross-implementation.md`:

1. Commit the reference file under `tests/fixtures/reference/` with a short
   `README` naming the tool, version, command, and the source cloud's licence.
2. Change that slot's `status` from `pending` to `supplied` in `REFERENCE_SLOTS`
   (`src/validation/crossCheck.ts`).
3. Add a test that loads both grids and asserts the `crossCheck` verdict.
4. If the verdict is `agree`, raise the claim's `currentEvidence` to
   `E4_CROSS_IMPLEMENTATION_VALIDATED` and set `externalValidationStatus:
   partial` in `claim-register.yaml`, citing the reference tool and version.
   If it is `disagree`, leave the claim where it is and open an issue with the
   `crossCheck` report.
