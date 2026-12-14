# Reproducibility

How to reproduce the build, the tests and the reported figures. Release-specific baseline, toolchain and identity notes are in [REPRODUCIBILITY_v0.7.3-alpha.1.md](../releases/REPRODUCIBILITY_v0.7.3-alpha.1.md).

## Environment

- Node.js 22.18.0, pinned in `.nvmrc`; the published figures come from it. `package.json` `engines` also admits `>=24.11.0`. npm 10.9.3, from `packageManager`. Release-mode evidence refuses any other Node or npm version.
- `npm ci` installs the locked set from `package-lock.json`; `npm install` does not.
- Git, required: lints in the static gate call it, inside an extracted archive too.
- Bash for `npm run gate` and `npm run package`, tar for the archive-portability check in the static gate, and shasum: the gate and packaging call `shasum -a 256`. `sha256sum -c` also reads a published `SHA256SUMS`.
- zip, unzip and rsync for `npm run package` (rsync only without git); unzip and Git for `npm run release:verify`.
- Python 3.11 standard library for the readers `npm run dem:package` runs. matplotlib 3.9.2 (`validation/requirements-repro.txt`) only for `npm run repro:figures`.
- Optional: Playwright browsers (see [End-to-end browsers](#end-to-end-browsers)), and PROJ, PDAL or GDAL. With `projinfo`, `pdal` or `gdal` on PATH, extra comparison tests run; without them they skip. The `projinfo` test expects PROJ 9.8 output.
- The network: `npm ci`, the matplotlib install and the release-mode gate, whose production audit runs `npm audit`. The tests and `npm run repro` run offline.

```bash
nvm use            # picks up .nvmrc (Node 22)
npm ci
```

## Commands

| Purpose | Command |
| --- | --- |
| Type check | `npm run typecheck` |
| Unit + integration tests (partitioned) | `npm run test:unit && npm run test:export && npm run test:terrain && npm run test:ui && npm run test:slow` |
| Plain build + chunk-isolation contract | `npm run test:build` |
| Production (obfuscated) build | `npm run build:live` |
| Bundle budget check | `npm run check:bundle` |
| Static stage of the release gate (all of the above + lints + plain & live smoke) | `npm run test:release` |
| Release gate (static stage, e2e, docs build, production audit, fixture checksums, coverage) | `OLV_GATE_MODE=release npm run gate` |
| Re-read the committed scientific records, and write JSON/CSV/Markdown reports | `npm run verify:scientific-records` |
| Recompute the evidence the scientific records hold, then re-read them | `npm run validate:scientific` |
| Regenerate analysis/benchmark figures | `npm run repro` |
| Package source + deploy archives | `npm run package` |

`npm run verify:scientific-records` reads what is already committed: it runs the dataset register, study, evidence-record, claim-register and freeze checks in one pass, records the commit and the tool versions it ran against, and recomputes nothing. It is the only form of this check an extracted source archive can answer. `npm run validate:scientific` recomputes the records first, then runs the verifier (about a minute).

The authoritative deterministic gate is `OLV_GATE_MODE=release npm run gate`. Its verdict is its exit status. `npm run test:release` is the static stage that gate runs first (typecheck, lints, all test buckets, both builds, bundle budget, plus plain and live-obfuscated smoke); run on its own it prints no `GATE EXIT:` line and refreshes no evidence. The broader browser matrix that a device varies, the full end-to-end suite and the mobile responsive job, runs in CI (`.github/workflows/ci.yml`), not in `test:release`. The remaining physical-device coverage gaps for a tagged release are recorded in `docs/releases/VALIDATION_REPORT_v0.7.3-alpha.1.md`.

### Release gate from the source archive

The published source archive has no `.git`, so a gate run inside it cannot ask git which commit and tag it describes. Release mode takes them from the environment instead, or from the release manifest published beside the archive (`release-manifest-v<version>.json`, downloaded into the directory the archive was extracted into, or into the directory named by `OLV_RELEASE_MANIFEST_DIR`). With the manifest in place the whole reproduction is one command, run from the extracted source directory after `npm ci` and `npm run e2e:browsers`:

```bash
OLV_GATE_MODE=release npm run gate
```

Without the manifest, name the identity directly; both values are required and the commit is the full 40-character sha:

```bash
OLV_GATE_MODE=release OLV_RELEASE_COMMIT=<sha> OLV_RELEASE_TAG=v<version> npm run gate
```

The record it writes to `release/test-evidence-v<version>.json` notes that the identity came from the manifest or the environment. The figures are the same. A manifest for a different version in the same directory is reported and not used.

### End-to-end browsers

`npm ci` installs the Playwright *package* but not its browsers, so a fresh
clone stops partway into `npm run test:e2e` or the full release gate. Install
them once first:

```bash
npm run e2e:browsers
```

That installs Chromium, Firefox and WebKit; the release gate uses only
Chromium. On Linux, `npx playwright install --with-deps chromium` also
installs the system libraries.

## Determinism

- The analysis reproduction pack (`tests/reproPack.test.ts`, run via `npm run repro`) is deterministic: every input is generated from a fixed seed (an LCG plus Box–Muller), so the emitted metrics under `benchmarks/out/` reproduce exactly under the Node version pinned in `.nvmrc`. Another Node or V8 version can change the last digits of floating-point results. The report digest is an unkeyed SHA-256 over the report body, not a signature: it catches accidental edits but not deliberate ones. A report signed with the optional "Sign this report" key also detects a change to the report's figures or signed metadata after signing, but the signature does not show who holds the key or when it was made (see `docs/threat-model.md`).
- Test fixtures under `tests/` are synthetic and seed-generated (see `scripts/make-*.py` and `tests/fixtures/FIXTURES.md`), or explicitly licensed (see `docs/project/THIRD_PARTY_NOTICES.md`).
- Build identity is reproducible: the build honours `SOURCE_DATE_EPOCH`, and when git metadata is unavailable the commit is reported as `unknown`.

## Not deterministic

- GPU/browser performance figures in `docs/benchmarks.md` depend on hardware, driver, and browser, and are described there as field observations, not a formal benchmark. They are not part of the reproducible metric set above.

## Expected outputs

`npm run repro` writes `metrics.{json,md}`, the calibration file and the registration-bias file under `benchmarks/out/`. That directory is generated and git-ignored, not committed: the expected values live in the assertions of `tests/reproPack.test.ts`, which the pack checks on every run, so a clean run under the pinned Node version writes the same figures it asserts. To compare two runs, keep the first `benchmarks/out/` and diff it against the second.
